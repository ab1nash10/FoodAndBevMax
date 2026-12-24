import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, test } from 'vitest';
import { CreatePosDeviceDto } from './create-pos-device.dto';
import { UpdatePosDeviceDto } from './update-pos-device.dto';

const base = { code: 'POS001', hospitalId: 'd2d2f99b-0d2d-4c94-8c8a-21d4f90c4f80', name: 'POS' };
const hostNameErrors = (hostName: unknown) =>
  validateSync(plainToInstance(CreatePosDeviceDto, { ...base, hostName })).filter(
    (error) => error.property === 'hostName',
  );

// Any name goes (the user, 2026-12-24): only its length is held to the column.
describe('POS device host name', () => {
  test.each(['MAX-LKO-POS-01', 'pos01.max.local', 'POS 01', '6th_Floor_Counter', '.', ''])(
    'accepts %j',
    (hostName) => {
      expect(hostNameErrors(hostName)).toEqual([]);
      expect(validateSync(plainToInstance(UpdatePosDeviceDto, { hostName }))).toEqual([]);
    },
  );

  test('refuses one over 253 characters', () => {
    expect(hostNameErrors('x'.repeat(254))).not.toEqual([]);
  });
});
