import assert from 'node:assert/strict';
import { availableParallelism } from 'node:os';
import { test } from 'node:test';
import { prismaPgSettings, uniqueViolationTarget } from './prisma-adapter';

void test('carries the Prisma 6 URL options over and strips them from the pg URL', () => {
  const settings = prismaPgSettings(
    'postgresql://u:p%40ss@db.example.com:5432/aahar?schema=public&connection_limit=10&connect_timeout=8&pool_timeout=20&application_name=fandb',
  );

  assert.equal(
    settings.pool.connectionString,
    'postgresql://u:p%40ss@db.example.com:5432/aahar?application_name=fandb',
  );
  assert.equal(settings.pool.max, 10);
  // The longer of the two: node-postgres uses this one timeout for both.
  assert.equal(settings.pool.connectionTimeoutMillis, 20_000);
  assert.equal(settings.schema, 'public');
  assert.equal(settings.sslmode, 'prefer');
  // TLS, when used, checks the server's certificate: otherwise anyone on the path could pose as it.
  assert.deepEqual(settings.pool.ssl, { rejectUnauthorized: true });
});

void test('only sslaccept=accept_invalid_certs, said outright, skips the certificate check', () => {
  assert.deepEqual(
    prismaPgSettings('postgresql://h/db?sslmode=require&sslaccept=accept_invalid_certs').pool.ssl,
    { rejectUnauthorized: false },
  );
});

void test('an RDS database insists on TLS, so the connection cannot be talked down to plain text', () => {
  const rds = 'postgresql://u:p@fandb.abc123.ap-south-1.rds.amazonaws.com:5432/aahar';

  assert.equal(prismaPgSettings(rds).sslmode, 'require');
  assert.deepEqual(prismaPgSettings(rds).pool.ssl, { rejectUnauthorized: true });
  assert.equal(prismaPgSettings(`${rds}?sslmode=disable`).sslmode, 'disable');
});

void test('defaults match Prisma 6 when the URL has no options', () => {
  const settings = prismaPgSettings('postgresql://u:p@localhost:5433/aahar');

  assert.equal(settings.pool.max, availableParallelism() * 2 + 1);
  // node-postgres has one timeout for connecting and for waiting for a free connection; Prisma 6
  // waited up to pool_timeout (10 s) for one, so a burst queues instead of failing at 5 s.
  assert.equal(settings.pool.connectionTimeoutMillis, 10_000);
  assert.equal(settings.schema, undefined);
  assert.equal(settings.sslmode, 'prefer');
});

void test('sslmode and sslaccept map to node-postgres ssl options', () => {
  assert.equal(prismaPgSettings('postgresql://h/db?sslmode=disable').pool.ssl, false);
  assert.equal(prismaPgSettings('postgresql://h/db?sslmode=disable').sslmode, 'disable');
  assert.equal(prismaPgSettings('postgresql://h/db?sslmode=require').sslmode, 'require');
  assert.deepEqual(
    prismaPgSettings('postgresql://h/db?sslmode=require&sslaccept=strict').pool.ssl,
    {
      rejectUnauthorized: true,
    },
  );
  assert.equal(
    prismaPgSettings('postgresql://h/db?connect_timeout=0').pool.connectionTimeoutMillis,
    0,
  );
});

void test('uniqueViolationTarget reads both the Prisma 6 and the driver adapter shapes', () => {
  assert.equal(uniqueViolationTarget({ target: ['mobile'] }), 'mobile');
  assert.equal(uniqueViolationTarget({ target: 'users_email_key' }), 'users_email_key');
  assert.equal(
    uniqueViolationTarget({
      driverAdapterError: {
        cause: { constraint: { index: 'users_mobile_key' }, kind: 'UniqueConstraintViolation' },
      },
      modelName: 'User',
    }),
    'users_mobile_key',
  );
  assert.equal(
    uniqueViolationTarget({
      driverAdapterError: { cause: { constraint: { fields: ['item_code'] } } },
    }),
    'item_code',
  );
  assert.equal(uniqueViolationTarget(undefined), '');
});
