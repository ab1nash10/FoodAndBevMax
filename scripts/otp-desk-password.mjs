// Makes one OTP desk account line for OTP_DESK_ACCOUNTS (auth-service):
//   node scripts/otp-desk-password.mjs desk@maxhealthcare.com
// It asks for the password (not echoed into shell history) and prints `email:hash`.
// Several accounts: join the lines with commas. Same scheme as hashDeskPassword in otp-desk.service.ts.
import { randomBytes, scryptSync } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

const email = process.argv[2]?.trim().toLowerCase();
if (!email?.includes('@')) {
  console.error('Usage: node scripts/otp-desk-password.mjs <email>');
  process.exit(1);
}
const rl = createInterface({ input: process.stdin, output: process.stderr });
const password = await rl.question('Password (12+ characters): ');
rl.close();
if (password.length < 12) {
  console.error('Use at least 12 characters.');
  process.exit(1);
}
const salt = randomBytes(16);
const hash = scryptSync(password, salt, 32);
console.log(`${email}:scrypt.${salt.toString('base64url')}.${hash.toString('base64url')}`);
