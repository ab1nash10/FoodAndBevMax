import { expect, test } from 'vitest';
import { findPacks } from './pack-scan';

const pack = (itemName: string, batchNumber: string) => ({
  batch: { batchNumber, expiryDate: '2027-03-31' },
  item: { itemName },
});
const cola = pack('Cola', 'L-7');
const cola8 = pack('Cola', 'L-8');
const juice = pack('Juice', 'L-7');
const all = [cola, cola8, juice];
const gs1 = (batch: string, expiry = '270331') => `]C1010890123456789017${expiry}10${batch}`;

test('a scan names its batch, and both items when two share the number', () => {
  expect(findPacks(gs1('L-8'), all)).toEqual({ packs: [cola8] });
  expect(findPacks(gs1('L-7'), all)).toEqual({ packs: [cola, juice] });
  expect(findPacks('l-7', all)).toEqual({ packs: [cola, juice] });
  expect(findPacks(gs1('L-9'), all)).toEqual({ batch: 'L-9', problem: 'batch' });
});

test('a retail barcode carries no batch; a batch number that is all digits is one', () => {
  expect(findPacks('4006381333931', all)).toEqual({ problem: 'noBatch' });
  const digits = pack('Water', '20260101');
  expect(findPacks('20260101', [digits])).toEqual({ packs: [digits] });
});

test('another expiry is another pack, and any other text is none', () => {
  expect(findPacks(gs1('L-7', '280331'), all)).toMatchObject({
    expected: '2027-03-31',
    expiry: '2028-03-31',
    problem: 'expiry',
  });
  expect(findPacks('veg thali', all)).toBeNull();
});
