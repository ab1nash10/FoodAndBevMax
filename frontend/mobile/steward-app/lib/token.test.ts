import assert from 'node:assert/strict';
import { test } from 'node:test';
import { userOf } from './token.ts';

const token = (claims: object) =>
  `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;

test('only a Delivery Operator gets deliveries: an admin holding every permission does not', () => {
  assert.deepEqual(
    userOf(token({ name: 'Asha', permissions: ['ORDER_DELIVER'], roles: ['Delivery Operator'] })),
    { name: 'Asha', steward: true },
  );
  // Orders are only ever given to Delivery Operators, so an admin's list would stay empty.
  assert.deepEqual(
    userOf(token({ name: 'Ravi', permissions: ['ORDER_DELIVER', 'ORDER_VIEW'], roles: ['Admin'] })),
    { name: 'Ravi', steward: false },
  );
  // The role without the permission to see them is no use either.
  assert.deepEqual(userOf(token({ name: 'Mira', permissions: [], roles: ['Delivery Operator'] })), {
    name: 'Mira',
    steward: false,
  });
});

test('reads a name in any script, and nothing from a token it cannot read', () => {
  assert.deepEqual(
    userOf(token({ name: 'अनिल', permissions: ['ORDER_DELIVER'], roles: ['Delivery Operator'] })),
    { name: 'अनिल', steward: true },
  );
  assert.equal(userOf('not-a-token'), null);
});
