import { describe, expect, it } from 'vitest';
import { OPERATOR_ACCESS, OPERATOR_ROLES, isOperatorRole } from './operator-roles';

describe('roles (the user, 2026-12-23)', () => {
  it('has three operator roles, of which a login holds at most one', () => {
    expect(OPERATOR_ROLES).toEqual(['Delivery Operator', 'Kitchen Operator', 'POS Operator']);
    expect(isOperatorRole('Store Supervisor')).toBe(false);
  });

  it('leaves approving complimentary meals off the ticks: only Super Admins approve', () => {
    expect(OPERATOR_ACCESS).not.toContain('POS_COMPLIMENTARY_APPROVE');
  });
});
