import { InventoryLocationType } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { receiversAt } from './transfers.service';

describe('who stock at a counter can be named to', () => {
  const where = (selfId?: string) =>
    JSON.stringify(receiversAt('h1', InventoryLocationType.COUNTER, selfId));

  it('includes the person distributing, if they may receive counter stock there', () => {
    expect(where('me')).toContain('"id":"me"');
    expect(where('me')).toContain('COUNTER_STOCK_RECEIVE');
    expect(where('me')).toContain('POS Operator');
  });

  it('is the POS operators alone when nobody is distributing', () => {
    expect(where()).not.toContain('COUNTER_STOCK_RECEIVE');
  });
});
