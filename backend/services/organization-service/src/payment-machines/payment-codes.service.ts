import { BadRequestException, Injectable } from '@nestjs/common';
import { NO_ENTITY_ID } from '@aahar/logging';
import { AuditLogService } from '../common/audit/audit-log.service';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { PINELABS_CODES } from '../pos/online-payment-providers';
import type { PaymentCodesDto, PinelabsModeDto } from './dto/payment-codes.dto';
import { PINELABS_MODES } from './pinelabs-modes';

/** The Pine Labs payment codes (the user, 2026-12-23): one setting for every location. */
@Injectable()
export class PaymentCodesService {
  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
  ) {}

  async get(): Promise<PaymentCodesDto> {
    const saved = await this.prisma.paymentCodeSetting.findUnique({ where: { id: 1 } });

    return {
      pinelabsCardCode: saved?.pinelabsCardCode ?? PINELABS_CODES.CARD,
      pinelabsModes: (saved?.pinelabsModes as PinelabsModeDto[] | null) ?? [...PINELABS_MODES],
      pinelabsUpiCode: saved?.pinelabsUpiCode ?? PINELABS_CODES.UPI,
    };
  }

  /** One code per payment method, and the card and UPI codes only from the list. */
  private check(dto: PaymentCodesDto) {
    const byCode = new Map<string, string>();

    for (const { code, name } of dto.pinelabsModes) {
      const taken = byCode.get(code);

      if (taken) {
        throw new BadRequestException(
          `Code ${code} is given to ${taken} and ${name}: give each its own.`,
        );
      }
      byCode.set(code, name.trim());
    }

    for (const [label, value] of [
      ['Card', dto.pinelabsCardCode],
      ['UPI', dto.pinelabsUpiCode],
    ] as const) {
      const missing = value.split(/[|,]/).find((code) => !byCode.has(code));

      if (missing !== undefined) {
        throw new BadRequestException(
          `${label} code ${missing} is not in the payment method list: add it there first.`,
        );
      }
    }

    return dto.pinelabsModes.map(({ code, name }) => ({ code, name: name.trim() }));
  }

  async save(dto: PaymentCodesDto, context: ActorContext) {
    const pinelabsModes = this.check(dto);
    const before = await this.get();
    const data = {
      pinelabsCardCode: dto.pinelabsCardCode,
      pinelabsModes,
      pinelabsUpiCode: dto.pinelabsUpiCode,
      updatedBy: context.actorId,
    };

    await this.prisma.paymentCodeSetting.upsert({
      create: { id: 1, ...data },
      update: data,
      where: { id: 1 },
    });
    await this.auditLog.record({
      action: 'PAYMENT_CODES_UPDATE',
      actorId: context.actorId,
      entityId: NO_ENTITY_ID,
      entityName: 'payment_code_settings',
      ipAddress: context.ipAddress,
      newValue: await this.get(),
      oldValue: before,
    });

    return this.get();
  }
}
