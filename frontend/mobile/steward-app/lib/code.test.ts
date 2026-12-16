import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeFromScan, codeFromSms } from './code.ts';

test("reads the six digits from a guest's delivery QR, and nothing from any other QR", () => {
  assert.equal(codeFromScan('fandb-delivery:482913'), '482913');
  assert.equal(codeFromScan(' fandb-delivery:004213 '), '004213');
  // Not a delivery QR: a bed's ordering QR, a payment, a stray number.
  assert.equal(codeFromScan('https://fandb.example/order/room/abc'), null);
  assert.equal(codeFromScan('upi://pay?pa=max@upi&am=210'), null);
  assert.equal(codeFromScan('482913'), null);
  assert.equal(codeFromScan('fandb-delivery:48291'), null);
});

test('reads the sign-in code from the OTP text message, and no code from other numbers', () => {
  // The DLT-registered wording (backend/packages/auth/src/sms.service.ts).
  const otp =
    'Dear User, 042917 is your OTP for logging into App Name valid for 5 minutes. Please do not share this OTP with anyone. Thanks, Max Healthcare';
  assert.equal(codeFromSms(otp), '042917');
  // Six digits standing alone, never a slice of a longer number such as a mobile.
  assert.equal(codeFromSms('Call 9876543210 for help'), null);
  assert.equal(codeFromSms('Your order 12345 is ready'), null);
  assert.equal(codeFromSms('Code: 482913.'), '482913');
  assert.equal(codeFromSms(''), null);
});
