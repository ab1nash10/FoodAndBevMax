import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectStep, rupees } from './collect.ts';

const payment = (status: 'CANCELLED' | 'EXPIRED' | 'PAID' | 'PENDING') => ({
  amount: 150,
  paymentMode: 'CARD' as const,
  status,
});

test('Collect sends it, waits while it is on the machine, and ends once it is on the bill', () => {
  // Not asked yet, or nothing sent.
  assert.equal(collectStep(null), 'send');
  assert.equal(collectStep({ collected: false, payment: null }), 'send');
  assert.equal(collectStep({ collected: false, payment: payment('PENDING') }), 'waiting');
  // Left the machine unpaid (let go, or the machine gave up): send it again.
  assert.equal(collectStep({ collected: false, payment: payment('CANCELLED') }), 'retry');
  assert.equal(collectStep({ collected: false, payment: payment('EXPIRED') }), 'retry');
  // Paid and collected onto the bill (or by the till): Delivered is open.
  assert.equal(collectStep({ collected: true, payment: payment('PAID') }), 'paid');
  assert.equal(collectStep({ collected: true, payment: null }), 'paid');
});

test('amounts read as rupees and paise', () => {
  assert.equal(rupees(150), '₹150.00');
  assert.equal(rupees(58.5), '₹58.50');
});
