import { encryptionKey, SEALED_PREFIX as PREFIX, sealField } from '@aahar/auth';
import { logger } from '@aahar/logging';
import type { PrismaClient } from '@prisma/client';

// Sealing moved to @aahar/auth (2026-12-23): the auth service seals sign-in codes too.
export { openField, sealField } from '@aahar/auth';

/** The columns sealed at rest, per Prisma model. */
const SEALED_COLUMNS = {
  hospital: ['payuClientSecret', 'razorpayKeySecret'],
  paymentMachine: ['pinelabSecurityToken'],
  restaurant: ['accountNumber'],
} as const;

type SealedTable = {
  findMany(args: object): Promise<Array<Record<string, unknown>>>;
  updateMany(args: object): Promise<{ count: number }>;
};

/**
 * Seals every value still in plain text (saved before the key was set). Runs at start-up; safe
 * on several pods at once, as a row is only rewritten while it still holds what was read.
 * Returns the number of rows sealed.
 */
export async function encryptStoredSecrets(prisma: PrismaClient): Promise<number> {
  if (!encryptionKey()) {
    if (process.env.NODE_ENV === 'production') {
      logger.warn(
        'field_encryption_off: FIELD_ENCRYPTION_KEY is not set; gateway secrets stay in plain text',
      );
    }
    return 0;
  }

  let sealed = 0;

  for (const [model, fields] of Object.entries(SEALED_COLUMNS)) {
    const table = (prisma as unknown as Record<string, SealedTable>)[model]!;
    const rows = await table.findMany({
      select: { id: true, updatedAt: true, ...Object.fromEntries(fields.map((f) => [f, true])) },
      // case matters: the sealed-value prefix is exact, not a search.
      where: { OR: fields.map((field) => ({ [field]: { not: { startsWith: PREFIX } } })) },
    });

    for (const row of rows) {
      const { count } = await table.updateMany({
        // updatedAt as it was: sealing is not an edit anyone made.
        data: {
          updatedAt: row.updatedAt,
          ...Object.fromEntries(fields.map((f) => [f, sealField(row[f] as string | null)])),
        },
        where: { id: row.id, ...Object.fromEntries(fields.map((f) => [f, row[f]])) },
      });
      sealed += count;
    }
  }

  if (sealed) {
    logger.info({ rows: sealed }, 'field_encryption_backfill');
  }

  return sealed;
}
