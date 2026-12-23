import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Gateway secrets and bank account numbers are stored sealed (AES-256-GCM), so a database dump
 * or backup does not give them away. FIELD_ENCRYPTION_KEY is 32 bytes, base64
 * (`openssl rand -base64 32`); losing it means entering those values again.
 * ponytail: one key, no rotation; the v1 tag leaves room for a v2 key when one is needed.
 */
export const SEALED_PREFIX = 'enc:v1:';
const PREFIX = SEALED_PREFIX;

export function encryptionKey(): Buffer | null {
  const raw = process.env.FIELD_ENCRYPTION_KEY?.trim();

  if (!raw) {
    return null;
  }

  const key = Buffer.from(raw, 'base64');

  if (key.length !== 32) {
    throw new Error('FIELD_ENCRYPTION_KEY must be 32 bytes, base64 (openssl rand -base64 32)');
  }

  return key;
}

/** The value as it is stored: sealed when a key is set; null, blank and sealed values as given. */
export function sealField<T extends string | null | undefined>(value: T): T {
  const key = encryptionKey();

  if (!value || !key || value.startsWith(PREFIX)) {
    return value;
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);

  return `${PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}` as T;
}

/** The stored value in plain text. A value saved before encryption is read as it is. */
export function openField(value: string | null): string | null {
  if (!value?.startsWith(PREFIX)) {
    return value;
  }

  const key = encryptionKey();

  if (!key) {
    throw new Error('FIELD_ENCRYPTION_KEY is not set, so a stored secret cannot be read');
  }

  const data = Buffer.from(value.slice(PREFIX.length), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));

  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}
