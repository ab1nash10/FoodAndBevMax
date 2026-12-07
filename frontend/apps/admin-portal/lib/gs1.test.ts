import { describe, expect, it } from 'vitest';
import { parseGs1, readScan } from './gs1';

const GS = '\u001d';

describe('parseGs1', () => {
  it('reads the human-readable form', () => {
    expect(parseGs1('(01)08901234567890(17)271026(10)B-201')).toEqual({
      batch: 'B-201',
      expiry: '2027-10-26',
      expiryMonthOnly: false,
      gtin: '08901234567890',
    });
  });

  it('reads what a gun types: symbology prefix, separator after a variable field', () => {
    expect(parseGs1(`]C101089012345678901027-A${GS}17271026`)).toMatchObject({
      batch: '27-A',
      expiry: '2027-10-26',
      gtin: '08901234567890',
    });
    expect(parseGs1(`]d2010890123456789017271026` + `10LOT9${GS}21SER1`)).toMatchObject({
      batch: 'LOT9',
    });
  });

  it('ends a batch at the end of the scan when the gun drops the separator', () => {
    expect(parseGs1('01089012345678901727102610B-201')).toMatchObject({
      batch: 'B-201',
      expiry: '2027-10-26',
    });
  });

  it('takes day 00 as the whole month (GS1: the last day)', () => {
    expect(parseGs1('(17)271000(10)X')).toMatchObject({
      expiry: '2027-10-31',
      expiryMonthOnly: true,
    });
    expect(parseGs1('(17)280200(10)X')).toMatchObject({ expiry: '2028-02-29' });
  });

  it('is null for anything that is not GS1: a retail EAN-13, an item code, a typed batch', () => {
    expect(parseGs1('8901234567890')).toBeNull();
    expect(parseGs1('ITM0004')).toBeNull();
    expect(parseGs1('B-201')).toBeNull();
    expect(parseGs1('')).toBeNull();
    expect(parseGs1('(17)271350')).toBeNull();
  });
});

describe('readScan', () => {
  const known = ['B-201', 'B-2', 'LOT9'];

  it('finds the batch it names among the known ones, case aside', () => {
    expect(readScan('(01)08901234567890(17)271026(10)b-201', known)).toEqual({
      batch: 'B-201',
      expiry: '2027-10-26',
      expiryMonthOnly: false,
      scanned: 'b-201',
    });
  });

  it('splits a batch from the fields a dropped separator glued onto it', () => {
    expect(readScan('010890123456789010B-20117271026', known)).toMatchObject({
      batch: 'B-201',
      expiry: '2027-10-26',
    });
  });

  it('takes a batch typed by hand when the barcode will not scan', () => {
    expect(readScan(' lot9 ', known)).toEqual({
      batch: 'LOT9',
      expiry: null,
      expiryMonthOnly: false,
      scanned: 'lot9',
    });
  });

  it('says what it read when no known batch matches', () => {
    expect(readScan('(10)ZZ-9(17)271026', known)).toEqual({
      batch: null,
      expiry: '2027-10-26',
      expiryMonthOnly: false,
      scanned: 'ZZ-9',
    });
    expect(readScan('8901234567890', known)).toMatchObject({ batch: null, scanned: null });
  });
});
