import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateServiceEnv } from './index';

const valid = {
  DATABASE_URL: 'postgresql://aahar:secret@localhost:5432/aahar',
  JWT_ACCESS_SECRET: 'a-real-access-secret-0123456789-abcdefghij',
  JWT_REFRESH_SECRET: 'a-real-refresh-secret-0123456789-abcdefghij',
  NODE_ENV: 'production',
  PORT: 4001,
};

const refused = (pattern: RegExp) => (error: unknown) =>
  error instanceof Error && pattern.test(error.message);

void test('the placeholder JWT secrets from the example files are refused', () => {
  for (const placeholder of [
    'replace-with-a-strong-access-secret-before-deploying',
    'REPLACE_ME_minimum_32_characters_long_value',
    'change-me-change-me-change-me-change-me',
  ]) {
    assert.throws(
      () => validateServiceEnv({ ...valid, JWT_ACCESS_SECRET: placeholder }),
      refused(/JWT_ACCESS_SECRET/),
      placeholder,
    );
    assert.throws(
      () => validateServiceEnv({ ...valid, JWT_REFRESH_SECRET: placeholder }),
      refused(/JWT_REFRESH_SECRET/),
      placeholder,
    );
  }
});

void test('the access and refresh secrets must differ', () => {
  assert.throws(
    () => validateServiceEnv({ ...valid, JWT_REFRESH_SECRET: valid.JWT_ACCESS_SECRET }),
    refused(/JWT_REFRESH_SECRET: must differ from JWT_ACCESS_SECRET/),
  );
  assert.ok(validateServiceEnv(valid));
});

void test('unset CORS_ORIGINS allows the local origins outside production and none in it', () => {
  assert.equal(validateServiceEnv(valid).CORS_ORIGINS, '');
  assert.equal(validateServiceEnv({ ...valid, NODE_ENV: undefined }).CORS_ORIGINS, '');
  for (const NODE_ENV of ['development', 'test']) {
    assert.match(
      validateServiceEnv({ ...valid, NODE_ENV }).CORS_ORIGINS,
      /http:\/\/localhost:3000/,
    );
  }
  assert.equal(
    validateServiceEnv({ ...valid, CORS_ORIGINS: 'https://fandb.example.in' }).CORS_ORIGINS,
    'https://fandb.example.in',
  );
});

void test('in production, URLs that carry credentials or money must be https', () => {
  const keys = ['ERP_REVENUE_URL', 'PAYU_POSTSERVICE_URL', 'PINELABS_BASE_URL', 'SMS_API_URL'];

  for (const key of keys) {
    assert.throws(
      () => validateServiceEnv({ ...valid, [key]: 'http://provider.example.in/api' }),
      refused(new RegExp(`${key}: must be https`)),
      key,
    );
    assert.throws(
      () =>
        validateServiceEnv({ ...valid, NODE_ENV: undefined, [key]: 'http://provider.example.in' }),
      refused(new RegExp(key)),
      `${key} with NODE_ENV unset`,
    );
    assert.ok(validateServiceEnv({ ...valid, [key]: 'https://provider.example.in/api' }), key);
    // Local stubs (and the integration tests' loopback servers) may stay on http.
    for (const NODE_ENV of ['development', 'test']) {
      assert.ok(validateServiceEnv({ ...valid, NODE_ENV, [key]: 'http://127.0.0.1:9000' }), key);
    }
  }
  assert.ok(validateServiceEnv({ ...valid, ERP_REVENUE_URL: '' }));
});

void test('ALLOW_DEV_OTP is only "true" or "false"', () => {
  assert.equal(validateServiceEnv({ ...valid, ALLOW_DEV_OTP: 'true' }).ALLOW_DEV_OTP, 'true');
  assert.equal(validateServiceEnv(valid).ALLOW_DEV_OTP, undefined);
  assert.throws(
    () => validateServiceEnv({ ...valid, ALLOW_DEV_OTP: 'yes' }),
    refused(/ALLOW_DEV_OTP/),
  );
});

void test('THROTTLE_ADDRESS_LIMIT is a whole number of sign-in requests a minute, 6,000 when unset', () => {
  assert.equal(validateServiceEnv(valid).THROTTLE_ADDRESS_LIMIT, 6_000);
  assert.equal(
    validateServiceEnv({ ...valid, THROTTLE_ADDRESS_LIMIT: '20000' }).THROTTLE_ADDRESS_LIMIT,
    20_000,
  );
  assert.throws(
    () => validateServiceEnv({ ...valid, THROTTLE_ADDRESS_LIMIT: '0' }),
    refused(/THROTTLE_ADDRESS_LIMIT/),
  );
});

// Under `pnpm dev` a service reads only the settings this schema keeps: one left out never
// reaches it, as the ERP's GRN key and secret once did ("ERP access is not set up").
void test('the ERP GRN API key and secret reach the service', () => {
  const env = validateServiceEnv({
    ...valid,
    ERP_API_KEY: 'erp-key',
    ERP_API_SECRET: 'erp-secret',
  }) as Record<string, unknown>;
  assert.equal(env.ERP_API_KEY, 'erp-key');
  assert.equal(env.ERP_API_SECRET, 'erp-secret');
});

// The till offered PayU nowhere (2026-12-09): an unlisted setting is dropped here, so PayU's
// settings never reached organization-service. Its key and salt are each location's own.
void test("PayU's invoice email and service reach the services", () => {
  const payu = {
    PAYU_INVOICE_EMAIL: 'fnb@example.in',
    PAYU_POSTSERVICE_URL: 'https://test.payu.in/merchant/postservice.php?form=2',
  };

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(validateServiceEnv({ ...valid, ...payu })).filter(([key]) =>
        key.startsWith('PAYU_'),
      ),
    ),
    payu,
  );
});
