import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { openField, sealField } from '@aahar/auth';
import { logger, maskPhone } from '@aahar/logging';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../common/redis/redis.service';
import { MailService } from './mail.service';
import { SmsService } from './sms.service';

type OtpChannel = 'email' | 'mobile';

export interface OtpTarget {
  channel: OtpChannel;
  value: string;
}

const DEV_OTP = '000000';
// A 6-digit code has a million values, and the per-IP throttle alone does not stop guesses
// spread across many addresses. Five misses burns the code.
const MAX_FAILED_ATTEMPTS = 5;
// Per number, not per IP: the IP throttle alone let anyone flood one phone from many addresses.
const RESEND_COOLDOWN_SECONDS = 30;
// The miss count above is per code, and every new code starts it afresh: a code every 30 seconds
// bought five more guesses each time. These two are counted over a day, and a new code does not
// reset them. Sends are per number or email, so one number takes at most 10 x 5 = 50 guesses a
// day from everywhere together. Wrong codes are per number AND address: counted per number alone,
// a stranger could make 15 wrong guesses and lock the real person out for the day.
const DAY_SECONDS = 24 * 60 * 60;
const MAX_DAILY_FAILED_ATTEMPTS = 15;
const MAX_DAILY_SENDS = 10;

@Injectable()
export class OtpService {
  constructor(
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly redis: RedisService,
    private readonly sms: SmsService,
  ) {}

  getTarget(input: { email?: string; mobile?: string }): OtpTarget {
    if (input.mobile) {
      return {
        channel: 'mobile',
        value: input.mobile,
      };
    }

    if (input.email) {
      return {
        channel: 'email',
        value: input.email.toLowerCase(),
      };
    }

    throw new BadRequestException('Mobile number or email is required');
  }

  /**
   * Mobile codes go out by SMS, email codes by Microsoft Graph mail. Without its channel only
   * development with ALLOW_DEV_OTP can work, signing in with the fixed code; anywhere else the
   * request is refused rather than answering "OTP sent" for a code nobody will ever receive.
   */
  assertCanDeliver(target: OtpTarget): void {
    if (!this.canDeliver(target) && !this.devOtpAllowed()) {
      throw new ServiceUnavailableException('OTP sign-in is not available right now');
    }
  }

  private canDeliver(target: OtpTarget): boolean {
    return target.channel === 'mobile' ? this.sms.isConfigured() : this.mail.isConfigured();
  }

  // Both are needed: NODE_ENV=development alone once let any misconfigured server take 000000.
  private devOtpAllowed(): boolean {
    return (
      this.config.get<string>('NODE_ENV') === 'development' &&
      this.config.get<string>('ALLOW_DEV_OTP') === 'true'
    );
  }

  /**
   * Refuses a new code while the previous one for this number is still fresh, and past ten a
   * day. Claiming the slot and counting are atomic steps, so two requests on different
   * instances cannot both send.
   */
  async claimSendSlot(target: OtpTarget): Promise<void> {
    if (
      !(await this.redis.setIfAbsent(this.getCooldownKey(target), '1', RESEND_COOLDOWN_SECONDS))
    ) {
      throw new HttpException(
        `Please wait ${RESEND_COOLDOWN_SECONDS} seconds before requesting another OTP`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // ponytail: a failed delivery still counts towards the ten; refund it if the gateway's
    // failures ever lock real users out.
    if (
      (await this.redis.increment(this.getDailySendsKey(target), DAY_SECONDS)) > MAX_DAILY_SENDS
    ) {
      throw new HttpException(
        'Too many OTPs requested for this account today. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async send(target: OtpTarget): Promise<void> {
    const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const ttlSeconds = this.config.get<number>('OTP_TTL_SECONDS') ?? 300;

    await this.redis.setWithExpiry(this.getOtpKey(target), this.hashCode(target, otp), ttlSeconds);
    // For the OTP desk (2026-12-23): the code itself, sealed, gone with the code it belongs to.
    await this.redis.setWithExpiry(
      this.getDeskKey(target),
      JSON.stringify({ code: sealField(otp), expiresAt: Date.now() + ttlSeconds * 1000 }),
      ttlSeconds,
    );
    await this.redis.delete(this.getAttemptsKey(target));

    if (this.canDeliver(target)) {
      try {
        await (target.channel === 'mobile'
          ? this.sms.sendOtp(target.value, otp)
          : this.mail.sendOtp(target.value, otp, Math.round(ttlSeconds / 60)));
      } catch (error) {
        // Nothing was delivered: the cooldown goes so the user can retry at once, but the code
        // stays for the OTP desk to read out while the sender is down (the user, 2026-12-23).
        await this.redis.delete(this.getCooldownKey(target));
        throw error;
      }
    }

    // Local development (NODE_ENV=development and ALLOW_DEV_OTP=true) prints the code in the
    // terminal (the user, 2026-12-23); anywhere else it is never logged. In the message, not a
    // field: the logger redacts a field named otp.
    if (this.devOtpAllowed()) {
      const who = target.channel === 'mobile' ? maskPhone(target.value) : target.value;
      logger.warn(`Sign-in code for ${who}: ${otp}`);
    }

    logger.debug(
      {
        channel: target.channel,
        target: target.channel === 'mobile' ? maskPhone(target.value) : target.value,
      },
      'auth_otp_generated',
    );
  }

  /** `address` is the caller's IP: a day of wrong codes locks out that address, not the number. */
  async verify(
    input: { email?: string; mobile?: string; otp: string },
    address?: string,
  ): Promise<OtpTarget> {
    const target = this.getTarget(input);

    if (this.devOtpAllowed() && input.otp === DEV_OTP) {
      return target;
    }

    // Every guess takes its place in both counts before the code is looked at: checking first
    // and counting after let a burst of guesses all pass the check (security audit run 2).
    // Past the day's limit even the right code is refused until the window ends.
    const dailyKey = this.getDailyFailuresKey(target, address);
    if ((await this.redis.increment(dailyKey, DAY_SECONDS)) > MAX_DAILY_FAILED_ATTEMPTS) {
      throw new HttpException(
        'Too many wrong codes for this account. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const key = this.getOtpKey(target);
    const attemptsKey = this.getAttemptsKey(target);
    const ttlSeconds = this.config.get<number>('OTP_TTL_SECONDS') ?? 300;
    const attempts = await this.redis.increment(attemptsKey, ttlSeconds);
    const storedOtp = attempts > MAX_FAILED_ATTEMPTS ? null : await this.redis.get(key);

    if (!storedOtp) {
      // No code to guess at: tapping verify after it expired must not use up the day.
      if (attempts <= MAX_FAILED_ATTEMPTS) {
        await this.redis.decrement(attemptsKey);
        await this.redis.decrement(dailyKey);
      }
      throw new UnauthorizedException('Invalid or expired OTP');
    }

    if (!otpMatches(storedOtp, this.hashCode(target, input.otp))) {
      if (attempts >= MAX_FAILED_ATTEMPTS) await this.burnCode(target, attempts);
      throw new UnauthorizedException('Invalid or expired OTP');
    }

    // Consume exactly once: two requests racing with the same code cannot both sign in.
    if (!(await this.redis.delete(key))) {
      throw new UnauthorizedException('Invalid or expired OTP');
    }

    await this.redis.delete(this.getAttemptsKey(target));
    await this.redis.delete(this.getDeskKey(target));
    await this.redis.delete(dailyKey);

    return target;
  }

  // The fifth miss burns the code; a new one has to be sent.
  private async burnCode(target: OtpTarget, attempts: number): Promise<void> {
    await this.redis.delete(this.getOtpKey(target));
    await this.redis.delete(this.getDeskKey(target));
    await this.redis.delete(this.getAttemptsKey(target));
    logger.warn(
      {
        attempts,
        channel: target.channel,
        target: target.channel === 'mobile' ? maskPhone(target.value) : target.value,
      },
      'otp_lockout',
    );
  }

  /**
   * Redis keeps this, never the code. Keyed with the server secret: a plain hash of a 6-digit
   * code is reversed by trying all million, so reading Redis must not be enough.
   */
  private hashCode(target: OtpTarget, code: string): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET'))
      .update(`otp:${target.channel}:${target.value}:${code}`)
      .digest('hex');
  }

  /** The live code for the OTP desk, or null once it is used, burnt or expired. */
  async readCode(target: OtpTarget): Promise<{ code: string; expiresAt: number } | null> {
    const [stored, hash] = await Promise.all([
      this.redis.get(this.getDeskKey(target)),
      this.redis.get(this.getOtpKey(target)),
    ]);
    if (!stored || !hash) return null;

    const { code, expiresAt } = JSON.parse(stored) as { code: string; expiresAt: number };
    return { code: openField(code) ?? '', expiresAt };
  }

  private getDeskKey(target: OtpTarget): string {
    return `auth:otp-desk:${target.channel}:${target.value}`;
  }

  private getCooldownKey(target: OtpTarget): string {
    return `auth:otp-cooldown:${target.channel}:${target.value}`;
  }

  private getAttemptsKey(target: OtpTarget): string {
    return `auth:otp-attempts:${target.channel}:${target.value}`;
  }

  private getDailyFailuresKey(target: OtpTarget, address = 'unknown'): string {
    return `auth:otp-daily-failures:${target.channel}:${target.value}:${address}`;
  }

  private getDailySendsKey(target: OtpTarget): string {
    return `auth:otp-daily-sends:${target.channel}:${target.value}`;
  }

  private getOtpKey(target: OtpTarget): string {
    return `auth:otp:${target.channel}:${target.value}`;
  }
}

function otpMatches(stored: string, supplied: string): boolean {
  const expected = Buffer.from(stored);
  const actual = Buffer.from(supplied);

  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
