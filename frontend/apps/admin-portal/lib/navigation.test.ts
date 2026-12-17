import { expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import {
  canOpenPath,
  erpGrnHref,
  findPage,
  findSubRoute,
  getStartPageOptions,
  homeHref,
  navigationGroups,
} from './navigation';
import nextConfig from '../next.config';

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

test('ready-made stock is Inventory stock, Distribute stock and Counter shifts; no Kitchen screens (the user, 2026-12-17)', () => {
  const group = (label: string) =>
    navigationGroups.find((entry) => entry.label === label)?.items.map((page) => page.href);

  expect(navigationGroups.map((entry) => entry.label)).not.toContain('Kitchen');
  expect(group('Inventory')).toEqual(
    expect.arrayContaining([
      '/inventory/stock',
      '/inventory/distribute',
      '/inventory/counter-stock',
      '/inventory/counter-shifts',
    ]),
  );
  expect(
    navigationGroups
      .flatMap((entry) => entry.items)
      .filter((page) => page.href.startsWith('/kitchen')),
  ).toEqual([]);
  // A steward's screen is no inventory screen: it sits with the POS, beside the room orders.
  expect(group('POS')).toContain('/deliveries');
});

test('Reconciliation is for whoever gives shift reasons, Approvals for the Supervisor', () => {
  const admin = holding('SHIFT_RECONCILE', 'POS_ORDER_VIEW', 'TRANSFER_VIEW');
  const supervisor = holding('SHIFT_APPROVE', 'COUNTER_VIEW', 'RESTAURANT_VIEW');

  expect(canOpenPath('/pos/reconciliation', admin)).toBe(true);
  expect(canOpenPath('/pos/approvals', admin)).toBe(false);
  expect(canOpenPath('/pos/approvals', supervisor)).toBe(true);
  expect(canOpenPath('/pos/reconciliation', supervisor)).toBe(false);
  // The Supervisor's work is the approvals queue: that is where they land.
  expect(homeHref(supervisor)).toBe('/pos/approvals');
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
    '/masters/kitchen-items': '/masters/item-mapping?tab=kitchen',
    '/masters/store-items': '/masters/item-mapping?tab=store',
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

test('Access has an Admins screen and an Operators screen, both for whoever may view users', () => {
  expect(findPage('/users')?.label).toBe('Admins');
  expect(findPage('/operators')?.label).toBe('Operators');
  expect(canOpenPath('/operators', holding('USER_VIEW'))).toBe(true);
  expect(canOpenPath('/operators', holding('ITEM_VIEW'))).toBe(false);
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
