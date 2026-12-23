import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { NO_ENTITY_ID } from '@aahar/logging';
import { AuthAuditLogService } from '../common/audit/auth-audit-log.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { OtpService } from '../auth/services/otp.service';

/**
 * The OTP desk (the user, 2026-12-23): when SMS or mail is down, a few trusted people read a
 * waiting sign-in code out to the user. Its own page and its own sign-in (email + password), so it
 * works while OTP sign-in does not. Desk accounts live only in server config, OTP_DESK_ACCOUNTS:
 * `email:<hashDeskPassword(...)>`, comma-separated, made with scripts/otp-desk-password.mjs. It
 * may show anyone's code, Super Admins' too (the user's choice), so every sign-in and every code
 * shown is in the activity log.
 */
const SESSION_SECONDS = 30 * 60;
const KEY_LENGTH = 32;
// A wrong email costs the same time as a wrong password: no telling which emails are desks.
const DUMMY = `scrypt.${'A'.repeat(22)}.${'A'.repeat(43)}`;

/** `scrypt.<salt>.<hash>`, base64url: no `:` or `,`, so it sits in OTP_DESK_ACCOUNTS as is. */
export function hashDeskPassword(password: string, salt = randomBytes(16)): string {
  const hash = scryptSync(password, salt, KEY_LENGTH);
  return `scrypt.${salt.toString('base64url')}.${hash.toString('base64url')}`;
}

function passwordMatches(password: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split('.');
  if (kind !== 'scrypt' || !salt || !hash) return false;

  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(password, Buffer.from(salt, 'base64url'), KEY_LENGTH);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface DeskSend {
  at: Date;
  channel: 'email' | 'mobile';
  id: string;
  /** Why sending failed (delivery_failed, cooldown, not_registered…); null when it went out. */
  reason: string | null;
  /** Masked phone or email, as the activity log keeps it. */
  sentTo: string;
  status: 'FAILED' | 'SENT';
  user: { employeeCode: string; id: string; name: string } | null;
  /** A code is waiting for this user on this channel (only on their latest send). */
  waiting: boolean;
}

@Injectable()
export class OtpDeskService {
  constructor(
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly otp: OtpService,
    private readonly prisma: PrismaService,
    private readonly auditLog: AuthAuditLogService,
  ) {}

  async signIn(rawEmail: string, password: string, ipAddress?: string) {
    const accounts = this.accounts();
    if (!accounts.size) {
      throw new ServiceUnavailableException('The OTP desk is not set up on this server.');
    }

    const email = rawEmail.trim().toLowerCase();
    const stored = accounts.get(email);
    const ok = passwordMatches(password, stored ?? DUMMY) && Boolean(stored);

    await this.auditLog.record({
      action: ok ? 'OTP_DESK_SIGN_IN' : 'OTP_DESK_SIGN_IN_FAILED',
      entityId: NO_ENTITY_ID,
      entityName: 'otp_desk',
      ipAddress,
      summary: ok ? `OTP desk ${email} signed in` : `OTP desk sign-in refused for ${email}`,
    });
    if (!ok) throw new UnauthorizedException('Wrong email or password.');

    const expiresAt = Date.now() + SESSION_SECONDS * 1000;
    const token = this.jwt.sign(
      { desk: email },
      { expiresIn: SESSION_SECONDS, secret: this.secret() },
    );
    return { email, expiresAt, token };
  }

  /** The desk account behind `Authorization: Bearer <desk token>`; refused for anything else. */
  deskOf(header: string | undefined): string {
    const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
    try {
      const { desk } = this.jwt.verify<{ desk?: string }>(token, { secret: this.secret() });
      // Signed in before an account was taken off the server: out at once.
      if (desk && this.accounts().has(desk)) return desk;
    } catch {
      // Falls through to the refusal below.
    }
    throw new UnauthorizedException('Sign in to the OTP desk again.');
  }

  /** The last day's code sends, newest first. Never the codes. */
  async list(): Promise<DeskSend[]> {
    // ponytail: the last 200 sends of a day; page it if a day ever holds more.
    const logs = await this.prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      select: { action: true, createdAt: true, entityId: true, id: true, newValue: true },
      take: 200,
      where: {
        action: { in: ['OTP_SENT', 'OTP_FAILED'] },
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        entityName: 'users',
      },
    });
    const users = await this.prisma.user.findMany({
      select: { email: true, employeeCode: true, id: true, mobile: true, name: true },
      where: { id: { in: [...new Set(logs.map((log) => log.entityId))] } },
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    const latest = new Set<string>();

    return Promise.all(
      logs.map(async (log) => {
        const value = (log.newValue ?? {}) as {
          channel?: string;
          reason?: string;
          target?: string;
        };
        const channel = value.channel === 'email' ? 'email' : 'mobile';
        const user = byId.get(log.entityId);
        const key = `${log.entityId}:${channel}`;
        const isLatest = Boolean(user) && !latest.has(key);
        latest.add(key);
        const address = user && (channel === 'email' ? user.email?.toLowerCase() : user.mobile);

        return {
          at: log.createdAt,
          channel,
          id: log.id,
          reason: log.action === 'OTP_FAILED' ? (value.reason ?? 'error') : null,
          sentTo: value.target ?? '',
          status: log.action === 'OTP_FAILED' ? 'FAILED' : 'SENT',
          user: user ? { employeeCode: user.employeeCode, id: user.id, name: user.name } : null,
          waiting: Boolean(
            isLatest && address && (await this.otp.readCode({ channel, value: address })),
          ),
        } satisfies DeskSend;
      }),
    );
  }

  async show(
    input: { channel: 'email' | 'mobile'; userId: string },
    desk: string,
    ipAddress?: string,
  ) {
    const user = await this.prisma.user.findFirst({
      select: { email: true, employeeCode: true, id: true, mobile: true, name: true },
      where: { deletedAt: null, id: input.userId },
    });
    const address = input.channel === 'email' ? user?.email?.toLowerCase() : user?.mobile;
    const waiting = address
      ? await this.otp.readCode({ channel: input.channel, value: address })
      : null;
    if (!user || !waiting) {
      throw new NotFoundException(
        'No sign-in code is waiting for this user. Ask them to request one, then refresh.',
      );
    }

    await this.auditLog.record({
      action: 'OTP_CODE_VIEWED',
      entityId: user.id,
      entityName: 'users',
      ipAddress,
      newValue: { channel: input.channel, desk },
      summary: `OTP desk ${desk} viewed the sign-in code of ${user.name} (${user.employeeCode})`,
    });

    return waiting;
  }

  private accounts(): Map<string, string> {
    const raw = this.config.get<string>('OTP_DESK_ACCOUNTS') ?? '';
    return new Map(
      raw
        .split(',')
        .map((entry) => entry.trim().split(':'))
        .filter(([email, hash]) => email && hash)
        .map(([email, hash]) => [email!.toLowerCase(), hash!]),
    );
  }

  /** Not the dashboard's key: a dashboard token never opens the desk, nor a desk token the dashboard. */
  private secret(): string {
    return createHmac('sha256', this.config.getOrThrow<string>('JWT_ACCESS_SECRET'))
      .update('otp-desk')
      .digest('hex');
  }
}
