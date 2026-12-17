import { describe, expect, it } from 'vitest';
import { distributionMemoHtml, shiftHandoverHtml } from './inventory-prints';

// What the sheet reads as: tags dropped, entities back to characters.
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('inventory printouts', () => {
  it('the distribution memo names the reference, counter, shift, operator and items', () => {
    const memo = text(
      distributionMemoHtml({
        createdByName: 'Vaibhav Singh',
        items: [{ itemName: 'Samosa <hot>', quantity: 5 }],
        receiverName: 'Shankar Saw',
        restaurantName: 'Test 1',
        shift: {
          name: 'Morning',
          openedAt: '2026-12-08T12:30:00.000Z',
          openedByName: 'Shankar Saw',
        },
        transferDate: '2026-12-08T12:37:00.000Z',
        transferNumber: 'TRF0070',
      }),
    );

    expect(memo).toContain('INVENTORY DISTRIBUTION MEMO');
    expect(memo).toContain('Distribution reference number TRF0070');
    expect(memo).toContain('Distributed for (counter/restaurant) Test 1');
    expect(memo).toContain('Shift Morning · Shankar Saw · opened 08 Dec 2026, 06:00 pm');
    expect(memo).toContain('Distributed to (operator) Shankar Saw');
    expect(memo).toContain('Distributed by Vaibhav Singh');
    expect(memo).toContain('Distributed at 08 Dec 2026, 06:07 pm');
    // Names are escaped, never markup.
    expect(memo).toContain('Samosa <hot> 5');
  });

  it('a memo for a counter with no shift open says so', () => {
    expect(
      text(
        distributionMemoHtml({
          createdByName: null,
          items: [],
          receiverName: null,
          restaurantName: 'Test 1',
          shift: null,
          transferDate: '2026-12-08T12:37:00.000Z',
          transferNumber: 'TRF0071',
        }),
      ),
    ).toContain('Shift Not open yet');
  });

  it('the shift handover reads as the old app sheet (SHIFT-261026-0465.pdf)', () => {
    const report = text(
      shiftHandoverHtml({
        closedAt: '2026-10-26T07:44:00.000Z',
        counterId: 'c-1',
        id: 's-1',
        openedAt: '2026-10-26T07:42:00.000Z',
        operatorId: 'u-1',
        operatorName: 'Vaibhav Singh',
        restaurantName: 'Test 1',
        reviewedAt: '2026-10-26T07:44:00.000Z',
        reviewedByName: 'Vaibhav Singh',
        rows: [
          {
            closing: 49,
            itemId: 'i-1',
            itemName: 'Samosa',
            onlineSale: 0,
            posSale: 1,
            received: 50,
            returned: 40,
            totalSale: 1,
            wastage: 9,
          },
        ],
        sessions: [],
        shiftNumber: 'SHIFT-261026-0465',
      }),
    );

    expect(report).toContain(
      'SHIFT HANDOVER Test 1 #SHIFT-261026-0465 26/10/2026 Vaibhav Singh Item Name Received POS Sale Online Sale Total Sale Closing Wastage Return Samosa 50 1 0 1 49 9 40',
    );
    expect(report).toContain('Reviewed At Mon, 26 Oct 2026, 01:14 pm');
    expect(report).toContain('Reviewed By Vaibhav Singh');
  });
});
