import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import {
  canOpenPath,
  getPermittedPages,
  erpGrnHref,
  findPage,
  findSubRoute,
  getStartPageOptions,
  homeHref,
  navigationGroups,
} from './navigation';
import nextConfig from '../next.config';
import { OPERATIONAL_ROLES } from '../../../../prisma/seed-roles';

const holding =
  (...codes: string[]) =>
  (permission: string | string[]) =>
    (Array.isArray(permission) ? permission : [permission]).some((code) => codes.includes(code));

test('lands each role on the screen its permissions point to', () => {
  expect(homeHref(holding('POS_ORDER_CREATE', 'POS_ORDER_VIEW'))).toBe('/pos/billing');
  expect(homeHref(holding('STOCK_VIEW', 'STORE_VIEW'))).toBe('/inventory/today');
  // Anyone the dashboard has data for keeps the dashboard.
  expect(homeHref(holding('POS_ORDER_CREATE', 'GRN_VIEW'))).toBe('/dashboard');
  expect(homeHref(holding('STOCK_VIEW', 'TRANSFER_VIEW'))).toBe('/dashboard');
  expect(homeHref(holding('USER_VIEW'))).toBe('/dashboard');
  // A steward (Delivery Operator) opens on the room orders given to them.
  const steward = holding('role:Delivery Operator', 'ORDER_DELIVER', 'RESTAURANT_VIEW');
  expect(homeHref(steward)).toBe('/deliveries');
  expect(canOpenPath('/deliveries', steward)).toBe(true);
  expect(canOpenPath('/deliveries', holding('ORDER_VIEW', 'ORDER_UPDATE'))).toBe(false);
});

test('a kitchen operator’s POS menu is the old app’s: no POS till (2026-12-17)', () => {
  // The Kitchen Operator role's POS codes in prisma/seed-roles.ts.
  const kitchen = holding(
    'COUNTER_STOCK_RECEIVE',
    'COUNTER_STOCK_VIEW',
    'ORDER_VIEW',
    'POS_MENU_UPDATE',
    'POS_ORDER_HISTORY',
    'POS_ORDER_VIEW',
  );
  const pos = navigationGroups.find((group) => group.label === 'POS')!;

  expect(
    pos.items.filter((page) => kitchen(page.permissions ?? [])).map((page) => page.label),
  ).toEqual([
    'Home',
    'Orders',
    'Bill history',
    'Complimentary',
    'Counter menu',
    'Counter stock',
    'Receive inventory',
  ]);
  // A cashier still has the till, now called POS (the user, 2026-12-27).
  const cashier = holding('POS_ORDER_CREATE', 'POS_ORDER_VIEW');
  expect(
    pos.items.filter((page) => cashier(page.permissions ?? [])).map((page) => page.label),
  ).toContain('POS');
});

test('My deliveries is a steward’s own screen; room deliveries sit beside the POS orders', () => {
  // Admins hold every permission, ORDER_DELIVER included: still not a steward's phone screen.
  const admin = holding('ORDER_DELIVER', 'ORDER_VIEW', 'ORDER_STEWARD_ASSIGN');
  const steward = holding('role:Delivery Operator', 'ORDER_DELIVER');

  expect(canOpenPath('/deliveries', admin)).toBe(false);
  expect(canOpenPath('/pos/orders', admin)).toBe(true);
  expect(canOpenPath('/deliveries', steward)).toBe(true);
  expect(canOpenPath('/pos/orders', steward)).toBe(false);
  // No longer a Kitchen screen of its own: its old link sends on to the orders.
  expect(canOpenPath('/kitchen/deliveries', admin)).toBe(false);
});

test('stock work is split by kind of location: Store, Kitchen, Restaurant (the user, 2026-12-21)', () => {
  const group = (label: string) =>
    navigationGroups.find((entry) => entry.label === label)?.items.map((page) => page.href);

  expect(navigationGroups.map((entry) => entry.label)).not.toContain('Inventory');
  expect(group('Store')).toEqual([
    '/inventory/today',
    '/inventory/erp-grns',
    // Which F&B item each EAM code on a GRN stands for (2026-12-22).
    '/inventory/eam-item-codes',
    '/inventory/store-stock',
    '/inventory/stock-levels',
    // The ledger is under Organization as the Inventory ledger (2026-12-27).
    '/inventory/transfers',
    '/inventory/returns',
  ]);
  // Ready-made stock as in the old app (2026-12-17): the kitchen adds it and distributes it.
  expect(group('Kitchen')).toEqual(['/inventory/stock', '/inventory/distribute']);
  expect(group('Restaurant')).toEqual([
    '/inventory/restaurant-stock',
    '/inventory/returns/new',
    '/inventory/counter-stock',
    '/inventory/counter-shifts',
  ]);
  // The old kitchen screens (tablet, production, kitchen stock) stay gone.
  expect(
    navigationGroups
      .flatMap((entry) => entry.items)
      .filter((page) => page.href.startsWith('/kitchen')),
  ).toEqual([]);
  // A steward's screen is no inventory screen: it sits with the POS, beside the room orders.
  expect(group('POS')).toContain('/deliveries');
});

test('Day summary, Reconciliation and Approvals are gone (the user, 2026-12-27)', () => {
  const everything = () => true;

  for (const path of ['/pos/day', '/pos/reconciliation', '/pos/approvals']) {
    expect(canOpenPath(path, everything)).toBe(false);
  }
  // A Super Admin without the dashboard's data lands on the dashboard, not an approvals queue.
  expect(homeHref(holding('SHIFT_APPROVE', 'COUNTER_VIEW', 'RESTAURANT_VIEW'))).toBe('/dashboard');
});

test('a saved start page wins only while the user may still open it', () => {
  const cashier = holding('POS_ORDER_CREATE', 'POS_ORDER_VIEW', 'POS_ORDER_HISTORY');

  expect(homeHref(cashier, '/pos/history')).toBe('/pos/history');
  expect(homeHref(cashier, '/dashboard')).toBe('/dashboard');
  expect(homeHref(cashier, '/inventory/erp-grns')).toBe('/pos/billing');
  expect(homeHref(cashier, null)).toBe('/pos/billing');
});

test('the installed POS app opens Billing for anyone who may bill, whatever their start page', () => {
  const posApp = true;

  expect(homeHref(holding('POS_ORDER_CREATE', 'GRN_VIEW'), '/dashboard', posApp)).toBe(
    '/pos/billing',
  );
  // Someone who may not bill gets their usual screen rather than a page that refuses them.
  expect(homeHref(holding('USER_VIEW'), null, posApp)).toBe('/dashboard');
});

test('a user with no permissions can open no screen but the dashboard, typed URLs included', () => {
  const root = join(__dirname, '..', 'app', '(dashboard)');
  const routes = (readdirSync(root, { recursive: true }) as string[])
    .filter((file) => file.endsWith(`${sep}page.tsx`))
    .map((file) => `/${file.split(sep).slice(0, -1).join('/')}`.replace(/\[[^\]]+\]/g, 'x1'));

  expect(routes.length).toBeGreaterThan(50);
  expect(routes.filter((route) => canOpenPath(route, () => false))).toEqual(['/dashboard']);
});

// As pages, they were refused by the shell's path check before they could forward, Super Admin
// included (2026-12-04 deploy rehearsal); the server forwards them before any page loads.
test('moved screens forward from their old addresses to a screen that opens', async () => {
  const rules = (await nextConfig.redirects?.()) ?? [];
  const forwards = Object.fromEntries(rules.map((rule) => [rule.source, rule.destination]));

  for (const [from, to] of Object.entries({
    '/masters/companies': '/masters/hospitals',
    '/masters/companies/new': '/masters/hospitals/new',
    '/kitchen/deliveries': '/pos/orders?view=room',
    '/kitchen/productions': '/inventory/stock',
    '/kitchen/productions/new': '/inventory/stock',
    '/kitchen/stock': '/inventory/stock',
    '/kitchen/tablet': '/inventory/stock',
    '/masters/counters': '/masters/pos',
    '/masters/counters/new': '/masters/pos',
    '/masters/item-mapping': '/masters/restaurant-menus',
    '/masters/kitchen-items': '/masters/restaurant-menus',
    '/masters/store-items': '/masters/restaurant-menus',
    '/reports/audit': '/logs/activity',
  })) {
    expect(forwards[from], from).toBe(to);
    expect(
      canOpenPath(to, () => true),
      to,
    ).toBe(true);
  }
});

// IfCanOpen hides a link the shell would refuse, so a link to a moved address just vanished:
// Transfers' "Create a counter" did, for everyone (2026-12-04).
test('no screen links to a moved address', async () => {
  const moved = ((await nextConfig.redirects?.()) ?? [])
    .map((rule) => rule.source)
    .filter((source) => source !== '/');
  const root = join(__dirname, '..');
  const offenders = ['app', 'components', 'lib'].flatMap((dir) =>
    (readdirSync(join(root, dir), { recursive: true }) as string[])
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .flatMap((file) => {
        const text = readFileSync(join(root, dir, file), 'utf8');
        return moved
          .filter((path) => new RegExp(`['"\`]${path}['"\`?]`).test(text))
          .map((path) => `${dir}/${file}: ${path}`);
      }),
  );

  expect(moved.length).toBeGreaterThan(5);
  expect(offenders).toEqual([]);
});

test('Time Slots is no longer a screen: no tab, no new-slot page, nothing to open', () => {
  const everything = () => true;

  expect(findPage('/masters/time-slots')).toBeUndefined();
  expect(findSubRoute('/masters/time-slots/new')).toBeUndefined();
  expect(canOpenPath('/masters/time-slots', everything)).toBe(false);
});

test('Deliveries (GRN) is no longer a screen: ERP GRNs carry its badge and open one GRN', () => {
  const everything = () => true;

  expect(findPage('/inventory/grns')).toBeUndefined();
  expect(findSubRoute('/inventory/grns/new')).toBeUndefined();
  expect(canOpenPath('/inventory/grns', everything)).toBe(false);
  expect(findPage('/inventory/erp-grns')?.badge).toBe('grns');
  expect(erpGrnHref('GRN/26 01')).toBe('/inventory/erp-grns?grn=GRN%2F26%2001');
});

test('an edit form opens only for someone who may save it', () => {
  expect(canOpenPath('/masters/locations/h1/edit', holding('HOSPITAL_VIEW'))).toBe(false);
  expect(
    canOpenPath('/masters/locations/h1/edit', holding('HOSPITAL_VIEW', 'HOSPITAL_UPDATE')),
  ).toBe(true);
  expect(canOpenPath('/masters/restaurants/r1/edit', holding('RESTAURANT_VIEW'))).toBe(false);
});

test('everyone is on one Users screen, for whoever may view users', () => {
  expect(findPage('/users')?.label).toBe('Users');
  expect(findPage('/operators')).toBeUndefined();
  expect(canOpenPath('/users', holding('USER_VIEW'))).toBe(true);
  expect(canOpenPath('/users', holding('ITEM_VIEW'))).toBe(false);
});

// The user's role list (2026-12-23): Admin is gone, its work split by area.
describe('the seeded roles', () => {
  const role = (name: string) => OPERATIONAL_ROLES.find((entry) => entry.name === name)!;
  const pagesOf = (name: string) =>
    navigationGroups.flatMap((group) =>
      group.items
        .filter(
          (page) =>
            !page.hidden &&
            page.permissions?.some((code) => role(name).permissionCodes.includes(code)),
        )
        .map((page) => page.label),
    );

  test('are the agreed ones beside Super Admin', () => {
    expect(
      Object.fromEntries(OPERATIONAL_ROLES.map((entry) => [entry.name, entry.locationScope])),
    ).toEqual({
      Auditor: 'MULTI',
      'Delivery Operator': 'SINGLE',
      'Kitchen Operator': 'SINGLE',
      'Kitchen Supervisor': 'MULTI',
      'POS Operator': 'SINGLE',
      'Store Supervisor': 'MULTI',
    });
  });

  test('leave approvals, users and set-up to Super Admins', () => {
    const superAdminOnly =
      /^(POS_COMPLIMENTARY_APPROVE|REFUND_APPROVE|SHIFT_APPROVE|ERP_POSTING_SEND|(USER|ROLE|HOSPITAL|EMPLOYEE|EMPLOYEE_DISCOUNT|ROOM)_.*|(POS_DEVICE|PAYMENT_MACHINE|RESTAURANT|ITEM)_(CREATE|UPDATE))$/;
    for (const { name, permissionCodes } of OPERATIONAL_ROLES) {
      expect([name, permissionCodes.filter((code) => superAdminOnly.test(code))]).toEqual([
        name,
        [],
      ]);
    }
  });

  test('an Auditor runs reports and nothing else', () => {
    expect(role('Auditor').permissionCodes).toHaveLength(10);
    expect(pagesOf('Auditor')).toEqual(['Reports', 'ERP posting']);
  });

  test('a Store Supervisor has the store’s screens, a Kitchen Supervisor the kitchen’s and bills', () => {
    const store = pagesOf('Store Supervisor');
    const kitchen = pagesOf('Kitchen Supervisor');

    expect(store).toEqual(
      expect.arrayContaining([
        'Stores',
        'ERP GRNs',
        'Store stock',
        'Stock distribute',
        'Count returns',
      ]),
    );
    expect(store).not.toContain('Orders & reports');
    expect(kitchen).toEqual(
      expect.arrayContaining([
        'Restaurant menus',
        'Orders & reports',
        'Orders',
        'Inventory stock',
        'Distribute stock',
        'Counter shifts',
      ]),
    );
    for (const label of ['POS', 'Reconciliation', 'ERP GRNs', 'Users', 'Locations']) {
      expect(kitchen).not.toContain(label);
    }
  });
});

test('a restaurant returns stock to the store, and the store team counts it in', () => {
  expect(findPage('/inventory/returns/new')?.label).toBe('Return to store');
  expect(canOpenPath('/inventory/returns/new', holding('RESTAURANT_TRANSFER_SEND'))).toBe(true);
  expect(canOpenPath('/inventory/returns/new', holding('TRANSFER_CREATE'))).toBe(true);
  expect(canOpenPath('/inventory/returns/new', holding('RESTAURANT_STOCK_VIEW'))).toBe(false);
  expect(findPage('/inventory/returns')?.label).toBe('Count returns');
  expect(canOpenPath('/inventory/returns', holding('GRN_POST'))).toBe(true);
  expect(canOpenPath('/inventory/returns', holding('TRANSFER_VIEW'))).toBe(false);
  // Counting one in opens the acknowledge page, with GRN_POST alone.
  expect(canOpenPath('/inventory/transfers/t1/acknowledge', holding('GRN_POST'))).toBe(true);
});

test('Logs lists the ERP GRN log (the ERP GRNs page) for whoever may view GRNs', () => {
  const logs = navigationGroups.find((group) => group.label === 'Logs');

  expect(logs?.items.map((item) => item.label)).toEqual([
    'ERP posting',
    'ERP GRN log',
    'ERP GRN errors',
    'Activity logs',
  ]);
  // The same screen as Inventory's ERP GRNs, at an address of its own so its crumbs say Logs.
  expect(logs?.items[1]).toMatchObject({ href: '/logs/erp-grns', permissions: ['GRN_VIEW'] });
  expect(canOpenPath('/logs/erp-grns', holding('GRN_VIEW'))).toBe(true);
  // GRNs AAHAR refused, for the same people.
  expect(logs?.items[2]).toMatchObject({
    href: '/logs/erp-grn-errors',
    permissions: ['GRN_VIEW'],
  });
  expect(canOpenPath('/logs/erp-grn-errors', holding('GRN_VIEW'))).toBe(true);
  expect(canOpenPath('/logs/erp-grn-errors', holding('TRANSFER_VIEW'))).toBe(false);
  expect(
    getStartPageOptions(() => true).filter((page) => page.href.endsWith('/erp-grns')),
  ).toHaveLength(2);
});

test('a POS Operator sees the POS screens and no other module (the user, 2026-12-24)', () => {
  const role = OPERATIONAL_ROLES.find((candidate) => candidate.name === 'POS Operator')!;
  const operator = holding('role:POS Operator', ...role.permissionCodes);

  expect(getPermittedPages(operator).filter((page) => !page.href.startsWith('/pos'))).toEqual([]);
  expect(canOpenPath('/pos/billing', operator)).toBe(true);
  expect(canOpenPath('/pos/receive', operator)).toBe(true);
  expect(canOpenPath('/dashboard', operator)).toBe(false);
  expect(canOpenPath('/masters/items', operator)).toBe(false);
  expect(canOpenPath('/inventory/returns/new', operator)).toBe(false);
  expect(homeHref(operator, '/dashboard')).toBe('/pos/billing');
  // A supervisor who also bills keeps their own modules.
  const both = holding('role:POS Operator', 'role:Store Supervisor', 'STOCK_VIEW', 'ITEM_VIEW');
  expect(canOpenPath('/masters/items', both)).toBe(true);
});

test('the stock ledger is the Inventory ledger, under Organization (the user, 2026-12-27)', () => {
  const labels = (group: string) =>
    navigationGroups.find((entry) => entry.label === group)!.items.map((page) => page.label);

  expect(labels('Organization')).toContain('Inventory ledger');
  expect(labels('Store')).not.toContain('Stock ledgers');
  expect(labels('Store')).toContain('Stock distribute');
  expect(findPage('/inventory/stock-ledgers')?.label).toBe('Inventory ledger');
});
