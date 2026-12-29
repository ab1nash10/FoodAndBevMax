import { strict as assert } from 'node:assert';
import type { PosBill, PosBillLine } from '@aahar/api-client';
import { beforeEach, test, vi } from 'vitest';
import { printHtml } from '@/lib/print';
import {
  counterLabel,
  formatMoney,
  printBill,
  printBillCopy,
  printKot,
  printKotCopy,
  printPlaced,
  upiPayLink,
} from './shared';

// Printing is swapped for a spy so the printed HTML can be read; the QR is its link as text.
vi.mock('@/lib/print', async (original) => ({
  ...(await original<object>()),
  printHtml: vi.fn(),
}));
// Each counted print asks the server which copy it is.
const api = vi.hoisted(() => ({ recordBillPrint: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<object>()),
  organizationApi: api,
}));
vi.mock('qrcode', () => ({
  default: {
    toString: (text: string) =>
      Promise.resolve(`<svg data-qr="${encodeURIComponent(text)}"></svg>`),
  },
}));

beforeEach(() => {
  vi.mocked(printHtml).mockClear();
  api.recordBillPrint.mockReset();
  api.recordBillPrint.mockResolvedValue({ data: { copy: 1, invoicePrints: 1, kotPrints: 0 } });
});

/** The last printed document: its title, and its body with the markup's line breaks dropped. */
function printed() {
  const [title, body] = vi.mocked(printHtml).mock.calls.at(-1)!;
  return { body: body.replace(/\n/g, ''), title };
}

const line = (extra: Partial<PosBillLine>): PosBillLine => ({
  discountAmount: 0,
  gstAmount: 0,
  gstPercent: 0,
  hsnCode: '996331',
  id: 'l',
  isDiscountable: true,
  isGstInclusive: false,
  itemId: 'i',
  itemName: 'Item',
  lineTotal: 0,
  menuId: 'm',
  menuItemCode: 'M1',
  note: null,
  quantity: 1,
  taxableAmount: 0,
  unitPrice: 0,
  ...extra,
});

// Two Cokes with 10% staff discount, a Red Bull (no discount, 5% GST) and a sandwich (5% GST):
// list prices 260 + 117.14 + 80 = 457.14, less 26 discount, plus 9.86 GST = 441.
const bill = (extra: Partial<PosBill> = {}): PosBill =>
  ({
    bedNumber: null,
    billNumber: 'INV/0007',
    channel: 'COUNTER',
    cashierCode: 'E100',
    complimentaryReason: null,
    counter: { counterCode: 'C1', counterName: 'Counter 1', id: 'c1' },
    discountPercent: 10,
    discountTotal: 26,
    grandTotal: 441,
    gstTotal: 9.86,
    hospital: { address: null, city: null, hospitalName: 'Max Saket', id: 'h1', state: 'Delhi' },
    instructions: null,
    isComplimentary: false,
    kotNumber: 'COUNTER-01/261026/0003',
    lines: [
      line({ discountAmount: 26, itemName: 'Coke <can>', quantity: 2, taxableAmount: 234 }),
      line({
        gstAmount: 5.86,
        gstPercent: 5,
        isDiscountable: false,
        itemName: 'Red Bull',
        taxableAmount: 117.14,
      }),
      line({
        gstAmount: 4,
        gstPercent: 5,
        itemName: 'Sandwich',
        note: 'no onion',
        taxableAmount: 80,
      }),
    ],
    onlineProvider: null,
    orderNumber: 'A 12',
    paymentMode: 'UPI',
    paymentReference: 'TXN9',
    placedAt: '2026-10-26T06:30:00Z',
    restaurant: {
      accountNumber: null,
      address: 'Ground floor',
      fssaiNumber: null,
      gstAddress: null,
      gstNumber: '07AAACM1234A1Z5',
      id: 'r1',
      ifscCode: null,
      legalEntity: null,
      legalName: null,
      restaurantName: 'Cafe',
      upiId: 'cafe@upi',
    },
    roomNumber: null,
    roundOff: 0,
    status: 'PLACED',
    subtotal: 457.14,
    ...extra,
  }) as PosBill;

test('money is rupees with two decimals and Indian grouping; nothing reads as zero', () => {
  assert.equal(formatMoney(123456.5), '₹1,23,456.50');
  assert.equal(formatMoney(null), '₹0.00');
  assert.equal(formatMoney(undefined), '₹0.00');
});

test('a counter is shown by its restaurant alone, never by its own name', () => {
  assert.equal(
    counterLabel({ counterName: 'Counter 1', restaurant: { restaurantName: 'Cafe' } } as never),
    'Cafe',
  );
});

test('the UPI link carries payee, amount to the paisa and the bill, all encoded', () => {
  assert.equal(
    upiPayLink({ amount: 441, payee: 'Cafe & Co', reference: 'INV/0007', upiId: 'cafe@upi' }),
    'upi://pay?pa=cafe%40upi&pn=Cafe%20%26%20Co&am=441.00&cu=INR&tr=INV%2F0007&tn=Bill%20INV%2F0007',
  );
  assert.equal(
    upiPayLink({ amount: 5.5, payee: 'Cafe', upiId: 'cafe@upi' }),
    'upi://pay?pa=cafe%40upi&pn=Cafe&am=5.50&cu=INR',
  );
});

test('the invoice lists lines at their price before discount, marking undiscounted ones', async () => {
  await printBill(bill());
  const { body, title } = printed();
  assert.equal(title, 'INV/0007');
  assert.match(body, /TAX INVOICE/);
  assert.ok(!body.includes('Counter 1'));
  // Two Cokes: rate 130, price 260 (234 taxable + 26 discount); the name is escaped.
  assert.match(
    body,
    /Coke &lt;can&gt;<\/span> x 2<\/td><td class="code">996331<\/td><td class="num">₹130\.00<\/td><td class="num">₹260\.00/,
  );
  assert.ok(body.includes('<th>HSN/SAC</th>'));
  assert.match(body, /Red Bull<\/span> x 1/);
  // No mark or note about discounts on the slip (the user, 2026-12-24).
  assert.doesNotMatch(body, /eligible for discounts/);
  assert.match(body, /Sandwich<\/span> x 1<small>no onion<\/small>/);
});

test('the totals: discount, taxable value, GST halved into CGST and SGST per rate', async () => {
  await printBill(bill());
  const { body } = printed();
  for (const text of [
    'SUBTOTAL</td><td class="num">₹457.14',
    'Staff discount (10%)</td><td class="num">-₹26.00',
    'Taxable value</td><td class="num">₹431.14',
    'CGST (2.5%)</td><td class="num">₹4.93',
    'SGST (2.5%)</td><td class="num">₹4.93',
    'GST TOTAL (5%)</td><td class="num">₹9.86',
    'GRAND TOTAL</td><td class="num">₹441.00',
  ]) {
    assert.ok(body.includes(text), text);
  }
  // No round off line when there is none, and no 0% GST line.
  assert.ok(!body.includes('Round off'));
  assert.ok(!body.includes('(0%)'));
});

/** The text inside the printed invoice's QR (the mock puts it on the drawing). */
function qrText(body: string): string | null {
  const data = /<svg data-qr="([^"]+)"/.exec(body)?.[1];
  return data ? decodeURIComponent(data) : null;
}

test('the invoice QR is GST’s B2C dynamic QR, written as the previous POS printed it', async () => {
  // Decoded from the user's Vaishali invoice MAXVSH/00600573 (2026-12-04): a UPI link whose note
  // carries the invoice, the payee and the GST split; spaces and commas left as they are.
  const withBank = bill({
    lines: [
      line({ hsnCode: '220210', itemName: 'Coke', quantity: 2, taxableAmount: 234 }),
      ...bill().lines.slice(1),
    ],
    restaurant: {
      ...bill().restaurant,
      accountNumber: '50100123',
      ifscCode: 'HDFC0001234',
      legalName: 'Max Super Speciality Hospital, Vaishali (A Unit Of Crosslay & Co)',
    },
  });

  await printBill(withBank);
  assert.equal(
    qrText(printed().body),
    'upi://pay?pa=cafe@upi&pn=Max Super Speciality Hospital, Vaishali' +
      '&tn=GSTIN of Supplier:07AAACM1234A1Z5,GSTIN of Recipient:,Invoice Number:INV/0007,' +
      'Invoice Date:26/10/2026,Invoice Value:441.00,No. of Items:3,HSN Code:220210,' +
      'Unique Invoice Reference Number:,Supplier UPI ID:cafe@upi,' +
      "Payee's Bank A/C number:50100123,Payee's Account IFSC:HDFC0001234," +
      'SGST2.5%:4.93,CGST2.5%:4.93&am=441.00&cu=INR&mode=01',
  );

  // A name with "&" cannot end the field early.
  await printBill(bill({ restaurant: { ...bill().restaurant, legalName: 'Cafe & Co' } }));
  assert.match(qrText(printed().body) ?? '', /&pn=Cafe %26 Co&tn=/);
});

test('with no UPI ID or bank account yet, the QR is the invoice alone, as the previous POS printed it', async () => {
  // Decoded from the user's Mohali invoice MAXMOH/00130152 (2026-12-04): no upi:// link and no
  // payee fields, so no app offers to pay it.
  await printBill(bill({ restaurant: { ...bill().restaurant, upiId: null } }));
  const text = qrText(printed().body) ?? '';

  assert.ok(text.startsWith('pn=Cafe&tn=GSTIN of Supplier:07AAACM1234A1Z5,GSTIN of Recipient:,'));
  assert.ok(
    text.endsWith(
      'Unique Invoice Reference Number:,SGST2.5%:4.93,CGST2.5%:4.93&am=441.00&cu=INR&mode=01',
    ),
  );
  assert.ok(!text.includes('upi://') && !text.includes('pa=') && !text.includes('UPI ID'));
});

test('the header: India time, issuer, and a UPI QR for the total, with no caption or board box', async () => {
  await printBill(bill());
  const { body } = printed();
  assert.ok(body.includes('<div>Time: 12:00 PM</div>'));
  assert.ok(body.includes('<div>Date: 26 Oct 2026</div>'));
  assert.ok(body.includes('<div>Mode of Payment: UPI (Manual)</div>'));
  assert.ok(body.includes('<div>Place of Supply: Delhi</div>'));
  assert.ok(body.includes('Cafe, Ground floor'));
  assert.ok(body.includes('GSTIN: 07AAACM1234A1Z5'));
  assert.match(qrText(body) ?? '', /^upi:\/\/pay\?pa=cafe@upi&pn=Cafe&tn=.*&am=441\.00&cu=INR/);
  assert.ok(!body.includes('Scan to pay'));
  assert.ok(!body.includes('Watch the board'));
  // Empty facts are left out.
  assert.ok(!body.includes('Room:'));
  assert.ok(!body.includes('Complimentary:'));
});

test('UPI or card taken by hand says (Manual); through a gateway or machine, and cash, it does not', async () => {
  const modeOf = async (extra: Partial<PosBill>) => {
    await printBill(bill(extra));
    return /Mode of Payment: ([^<]+)</.exec(printed().body)?.[1];
  };

  assert.equal(await modeOf({ paymentMode: 'CARD' }), 'Card (Manual)');
  assert.equal(await modeOf({ onlineProvider: 'RAZORPAY' }), 'UPI');
  assert.equal(await modeOf({ onlineProvider: 'PINELABS', paymentMode: 'CARD' }), 'Card');
  assert.equal(await modeOf({ onlineProvider: 'PINELABS' }), 'UPI');
  assert.equal(await modeOf({ paymentMode: 'CASH' }), 'Cash');
});

test('the legal entity names the issuer when the restaurant has no legal name or GST of its own', async () => {
  await printBill(
    bill({
      restaurant: {
        ...bill().restaurant,
        gstNumber: null,
        legalEntity: {
          entityAddress: 'Saket, Delhi',
          entityName: 'Max Foods Ltd',
          gstNumber: '07ENTITY',
        },
      },
    }),
  );
  const { body } = printed();
  assert.ok(body.includes('Max Foods Ltd, Saket, Delhi'));
  assert.ok(body.includes('GSTIN: 07ENTITY'));
});

test('a complimentary (IHC) bill prints as the in-house consumption slip: quantities, no money', async () => {
  // Laid out as the slip the user showed (Max Dwarka, 2026-12-03).
  await printBill(
    bill({
      cashierName: 'Vicky',
      complimentaryReason: 'Symposium lunch',
      employee: { department: 'Human Resources', name: 'Himanshu Chhabra' },
      employeeCode: 'DW00696',
      hospital: {
        address: 'Plot No. 1, Sector 10',
        city: 'Dwarka, Delhi',
        hospitalName: 'Max Super Speciality Hospital',
        id: 'h1',
        state: 'Delhi',
      },
      instructions: 'Symposium',
      isComplimentary: true,
      paymentMode: 'CASH',
    }),
  );
  let { body } = printed();
  assert.match(body, /INHOUSE CONSUMPTION SLIP/);
  assert.ok(body.includes('Max Super Speciality Hospital, Plot No. 1, Sector 10, Dwarka, Delhi'));
  assert.ok(body.includes('Memo No. #INV/0007'));
  assert.ok(body.includes('Order #'));
  assert.ok(body.includes('<div>UID &amp; Name: E100 | Vicky</div>'));
  assert.ok(!body.includes('Counter 1'));
  assert.ok(body.includes('<div>Instruction: Symposium</div>'));
  assert.ok(body.includes('<div>Customer Name: Himanshu Chhabra (Staff)</div>'));
  assert.ok(body.includes('<div>Department: Human Resources</div>'));
  // Items and quantities with their total; no rate, price, GST, payment or QR.
  assert.ok(body.includes('<th>SN</th><th>ITEM</th><th class="num">QTY</th>'));
  assert.ok(body.includes('Coke &lt;can&gt;'));
  assert.match(body, /<td>TOTAL<\/td><td class="num">\d+<\/td>/);
  for (const money of ['RATE', 'GRAND TOTAL', 'GSTIN', 'CGST', '₹', 'Mode of Payment', 'Txn Id']) {
    assert.ok(!body.includes(money), `no ${money} on the slip`);
  }
  assert.ok(!body.includes('data-qr'));
  assert.ok(body.includes('does not require any signature.'));

  // Without an employee ID, the name typed at the till.
  await printBill(bill({ customerName: 'Guest of HR', isComplimentary: true }));
  ({ body } = printed());
  assert.ok(body.includes('<div>Customer Name: Guest of HR</div>'));
  assert.ok(!body.includes('Department:'));

  // A reprint is the same invoice: no "Duplicate" tag (the user's call, 2026-12-03).
  await printBill(bill({ status: 'CANCELLED' }));
  ({ body } = printed());
  assert.ok(body.includes('*** CANCELLED ***'));
  assert.ok(!body.includes('Duplicate'));
  assert.ok(!body.includes('Watch the board'));
});

test('a dine-in table order names its table on the invoice and on the order slip', async () => {
  const atTable = bill({ channel: 'TABLE', tableName: 'Window 2' });

  await printBill(atTable);
  assert.ok(printed().body.includes('<div>Table: Window 2</div>'));
  printKot(atTable);
  assert.ok(printed().body.includes('<p class="service">Table: Window 2</p>'));
});

test('the order slip has the order number, room and bed, lines with notes, and instructions', () => {
  printKot(bill({ bedNumber: '4', instructions: 'Less spicy', roomNumber: '512' }));
  const { body, title } = printed();
  assert.equal(title, 'Order A 12');
  assert.ok(!body.includes('Counter 1'));
  // Laid out as the user's own KOT (2026-12-24): POS, order number, facts, items, instructions.
  assert.ok(body.includes('<p class="pos">POS: Cafe</p>'));
  assert.ok(body.includes('<p class="order-no">Your Order No. is<strong>A 12</strong></p>'));
  assert.ok(body.includes('Room: 512 / Bed 4'));
  assert.ok(body.includes('<p class="kot-line">2 x Coke &lt;can&gt;</p>'));
  assert.ok(body.includes('1 x Sandwich<span class="note">no onion</span>'));
  assert.ok(body.indexOf('Instructions:') > body.indexOf('Sandwich'));
  assert.ok(body.includes('<div>Operator ID: E100</div>'));
  assert.ok(body.includes('Instructions: Less spicy'));
});

const titles = () => vi.mocked(printHtml).mock.calls.map(([title]) => title);

test('a placed order prints by itself: its bill, then its KOT, one at a time with the next order', async () => {
  vi.useFakeTimers();
  try {
    printPlaced(bill(), { printInvoice: true, printKot: true });
    // Pay later too (the user, 2026-12-27): placed is enough, the kitchen cooks it all the same.
    printPlaced(bill({ billNumber: 'INV/0008', orderNumber: 'A 13', paymentMode: 'PAY_LATER' }), {
      printInvoice: true,
      printKot: true,
    });
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(titles(), ['INV/0007']);
    // One at a time: a printer handed two at once can drop one.
    await vi.advanceTimersByTimeAsync(1500);
    assert.deepEqual(titles(), ['INV/0007', 'Order A 12']);
    await vi.advanceTimersByTimeAsync(3000);
    assert.deepEqual(titles(), ['INV/0007', 'Order A 12', 'INV/0008', 'Order A 13']);
    await vi.advanceTimersByTimeAsync(1500);
  } finally {
    vi.useRealTimers();
  }
});

test('only what the till is set to print, and the KOT even when the bill cannot be printed', async () => {
  vi.useFakeTimers();
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    printPlaced(bill(), { printInvoice: false, printKot: false });
    // The till's settings not known yet: nothing rather than a guess.
    printPlaced(bill(), undefined);
    await vi.advanceTimersByTimeAsync(3000);
    assert.deepEqual(titles(), []);

    printPlaced(bill(), { printInvoice: false, printKot: true });
    await vi.advanceTimersByTimeAsync(1500);
    assert.deepEqual(titles(), ['Order A 12']);

    vi.mocked(printHtml).mockClear();
    vi.mocked(printHtml).mockImplementationOnce(() => {
      throw new Error('no printer');
    });
    printPlaced(bill(), { printInvoice: true, printKot: true });
    await vi.advanceTimersByTimeAsync(3000);
    assert.deepEqual(titles(), ['INV/0007', 'Order A 12']);
  } finally {
    logged.mockRestore();
    vi.useRealTimers();
  }
});

test('the first print is the original; every later one is marked DUPLICATE with its number', async () => {
  await printBillCopy(bill());
  assert.deepEqual(api.recordBillPrint.mock.calls.at(-1), [bill().id, 'INVOICE']);
  assert.doesNotMatch(printed().body, /DUPLICATE/);

  api.recordBillPrint.mockResolvedValue({ data: { copy: 3, invoicePrints: 3, kotPrints: 0 } });
  await printBillCopy(bill());
  assert.match(printed().body, /\*\*\* DUPLICATE \*\*\*.*Duplicate print 2/);

  // The KOT counts on its own, and an IHC slip is marked as an invoice is.
  api.recordBillPrint.mockResolvedValue({ data: { copy: 2, invoicePrints: 3, kotPrints: 2 } });
  await printKotCopy(bill());
  assert.deepEqual(api.recordBillPrint.mock.calls.at(-1), [bill().id, 'KOT']);
  assert.match(printed().body, /DUPLICATE.*Duplicate print 1/);
  await printBillCopy(bill({ isComplimentary: true }));
  assert.match(printed().body, /INHOUSE CONSUMPTION SLIP.*DUPLICATE/);
});

test('a print the server could not count is still marked DUPLICATE when the bill was printed before', async () => {
  api.recordBillPrint.mockRejectedValue(new Error('offline'));
  await printBillCopy(bill({ invoicePrints: 1 }));
  assert.match(printed().body, /DUPLICATE/);
  await printKotCopy(bill({ kotPrints: 0 }));
  assert.doesNotMatch(printed().body, /DUPLICATE/);
  // Uncounted copies (the guest's own on their phone, the kitchen printer's) carry no mark.
  printKot(bill());
  assert.doesNotMatch(printed().body, /DUPLICATE/);
});
