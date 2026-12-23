import { strict as assert } from 'node:assert';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { test, vi } from 'vitest';
import type { AuthAuditLogService } from '../common/audit/auth-audit-log.service';
import type { PrismaService } from '../common/prisma/prisma.service';
import type { OtpService } from '../auth/services/otp.service';
import { hashDeskPassword, OtpDeskService } from './otp-desk.service';

const secret = 'test-access-secret-that-is-long-enough';
const ravi = {
  email: 'ravi@max.in',
  employeeCode: 'E7',
  id: '11111111-1111-4111-8111-111111111111',
  mobile: '9876543210',
  name: 'Ravi Kumar',
};

function desk(accounts: string | undefined = `desk@max.in:${hashDeskPassword('Correct horse 1')}`) {
  const record = vi.fn((_entry: { action: string; summary?: string }) => Promise.resolve());
  const now = Date.now();
  const sends = [
    {
      action: 'OTP_FAILED',
      createdAt: new Date(now - 60_000),
      entityId: ravi.id,
      id: 'a2',
      newValue: { channel: 'mobile', reason: 'delivery_failed', target: '******3210' },
    },
    {
      action: 'OTP_SENT',
      createdAt: new Date(now - 600_000),
      entityId: ravi.id,
      id: 'a1',
      newValue: { channel: 'mobile', target: '******3210' },
    },
  ];
  const prisma = {
    auditLog: { findMany: vi.fn(() => Promise.resolve(sends)) },
    user: {
      findFirst: vi.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id === ravi.id ? ravi : null),
      ),
      findMany: vi.fn(() => Promise.resolve([ravi])),
    },
  };
  const otp = {
    readCode: vi.fn((target: { value: string }) =>
      Promise.resolve(
        target.value === ravi.mobile ? { code: '482913', expiresAt: now + 200_000 } : null,
      ),
    ),
  };
  const service = new OtpDeskService(
    new ConfigService({ JWT_ACCESS_SECRET: secret, OTP_DESK_ACCOUNTS: accounts }),
    new JwtService({}),
    otp as unknown as OtpService,
    prisma as unknown as PrismaService,
    { record } as unknown as AuthAuditLogService,
  );

  return { otp, prisma, record, service };
}

test('a desk account signs in with its email and password; a wrong one is refused and logged', async () => {
  const { record, service } = desk();

  const { token } = await service.signIn(' Desk@Max.in ', 'Correct horse 1', '10.0.0.9');
  assert.equal(service.deskOf(`Bearer ${token}`), 'desk@max.in');

  for (const [email, password] of [
    ['desk@max.in', 'wrong'],
    ['someone@max.in', 'Correct horse 1'],
  ]) {
    await assert.rejects(service.signIn(email!, password!, '10.0.0.9'), UnauthorizedException);
  }
  assert.deepEqual(
    record.mock.calls.map(([entry]) => entry.action),
    ['OTP_DESK_SIGN_IN', 'OTP_DESK_SIGN_IN_FAILED', 'OTP_DESK_SIGN_IN_FAILED'],
  );
});

test('only a desk token opens the desk: a dashboard token, a forged or missing one does not', () => {
  const { service } = desk();
  const dashboard = new JwtService({}).sign({ sub: ravi.id }, { secret });

  for (const header of [undefined, 'Bearer nonsense', `Bearer ${dashboard}`]) {
    assert.throws(() => service.deskOf(header), UnauthorizedException);
  }
});

test('with no desk accounts on the server the desk says it is not set up', async () => {
  const { service } = desk('');

  await assert.rejects(service.signIn('desk@max.in', 'x', '1.1.1.1'), ServiceUnavailableException);
});

test('lists the day’s sends, newest first; only the latest per user shows a code is waiting', async () => {
  const { prisma, service } = desk();

  const rows = await service.list();

  assert.deepEqual(
    rows.map((row) => [row.id, row.status, row.reason, row.waiting]),
    [
      ['a2', 'FAILED', 'delivery_failed', true],
      ['a1', 'SENT', null, false],
    ],
  );
  assert.deepEqual(rows[0]!.user, { employeeCode: 'E7', id: ravi.id, name: 'Ravi Kumar' });
  assert.equal(rows[0]!.sentTo, '******3210');
  // The codes themselves are never in the list.
  assert.ok(!JSON.stringify(rows).includes('482913'));
  const [query] = prisma.auditLog.findMany.mock.calls[0] as unknown as [
    { where: { action: { in: string[] } } },
  ];
  assert.deepEqual(query.where.action.in, ['OTP_SENT', 'OTP_FAILED']);
});

test('showing a code returns it and records which desk account saw whose code', async () => {
  const { record, service } = desk();

  const shown = await service.show(
    { channel: 'mobile', userId: ravi.id },
    'desk@max.in',
    '10.0.0.9',
  );

  assert.equal(shown.code, '482913');
  const [entry] = record.mock.calls.at(-1)!;
  assert.equal(entry.action, 'OTP_CODE_VIEWED');
  assert.equal(entry.summary, 'OTP desk desk@max.in viewed the sign-in code of Ravi Kumar (E7)');
  await assert.rejects(
    service.show({ channel: 'email', userId: ravi.id }, 'desk@max.in', '10.0.0.9'),
    /No sign-in code is waiting/,
  );
});
