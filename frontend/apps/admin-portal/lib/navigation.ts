import {
  ArrowRightLeft,
  ArrowUpDown,
  BadgeCheck,
  BadgePercent,
  BedDouble,
  BookOpenText,
  Boxes,
  Building2,
  ChefHat,
  ClipboardList,
  FileInput,
  FileWarning,
  CreditCard,
  FileSpreadsheet,
  Gauge,
  Gift,
  History,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  ListChecks,
  ListOrdered,
  MapPin,
  NotebookText,
  Package,
  PackageCheck,
  PackageOpen,
  PackageMinus,
  PackagePlus,
  Receipt,
  Scale,
  ScrollText,
  Send,
  ShieldCheck,
  Store,
  Sun,
  Truck,
  Tags,
  UserCog,
  QrCode,
  Utensils,
  UtensilsCrossed,
  UsersRound,
  Wallet,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';

/**
 * The portal's one list of routes. The sidebar, breadcrumbs, command palette and start-page
 * options are all derived from it, so a page is added (or renamed, or re-permissioned) here
 * and nowhere else. Kept free of React and `@/` imports: the login page and the node tests
 * import it too.
 */

export type NavBadge = 'grns' | 'productions' | 'transfers';

export type NavGroupLabel =
  | 'Access'
  | 'Item & menu'
  | 'Kitchen'
  | 'Logs'
  | 'Organization'
  | 'Dashboard'
  | 'POS'
  | 'Reports'
  | 'Restaurant'
  | 'Store';

export interface NavPage {
  /** Hidden pages highlight this sidebar entry instead (same screen under another URL). */
  activeAs?: string;
  /** Shows the count of work waiting in this queue. */
  badge?: NavBadge;
  /** Reachable by URL and breadcrumb, but not listed in the sidebar. */
  hidden?: boolean;
  href: string;
  icon: LucideIcon;
  label: string;
  permissions?: string[];
  /**
   * How one record of this list is addressed: `id` lists open it from `?id=<uuid>`; `q`
   * lists have no detail view, so a record links to the list itself.
   */
  record?: 'id' | 'q';
}

export interface NavGroup {
  icon: LucideIcon;
  items: NavPage[];
  label: NavGroupLabel;
  /**
   * The sidebar section the module sits in (a label when expanded, a divider on the rail).
   * Overview has none: the Dashboard stands above the sections.
   */
  section?: NavSection;
}

export type NavSection = 'Admin' | 'Operations' | 'Setup';

export interface SubRoute {
  label: string;
  /** The page it sits under; also where its record crumb links. */
  parent: string;
  /** Path with `[id]` standing for one record's id. */
  pattern: string;
  permissions?: string[];
}

export const navigationGroups: NavGroup[] = [
  {
    icon: LayoutGrid,
    items: [{ href: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' }],
    label: 'Dashboard',
  },
  {
    icon: Building2,
    items: [
      {
        href: '/masters/locations',
        icon: MapPin,
        label: 'Locations',
        permissions: ['HOSPITAL_VIEW'],
      },
      {
        href: '/masters/entities',
        icon: Landmark,
        label: 'Entities',
        permissions: ['HOSPITAL_VIEW'],
      },
      {
        activeAs: '/masters/locations',
        hidden: true,
        href: '/masters/hospitals',
        icon: Building2,
        label: 'Hospitals',
        permissions: ['HOSPITAL_VIEW'],
        record: 'q',
      },
      { href: '/masters/stores', icon: Store, label: 'Stores', permissions: ['STORE_VIEW'] },
      {
        href: '/masters/kitchens',
        icon: ChefHat,
        label: 'Kitchens',
        permissions: ['KITCHEN_VIEW'],
      },
      {
        href: '/masters/restaurants',
        icon: Utensils,
        label: 'Restaurants',
        permissions: ['RESTAURANT_VIEW'],
        record: 'q',
      },
      {
        href: '/masters/rooms',
        icon: BedDouble,
        label: 'Rooms & tables',
        permissions: ['ROOM_VIEW'],
      },
      {
        href: '/masters/multi-restaurant-qr',
        icon: QrCode,
        label: 'Multi-restaurant QR',
        permissions: ['RESTAURANT_VIEW'],
      },
      {
        href: '/masters/employees',
        icon: UsersRound,
        label: 'Employees',
        permissions: ['EMPLOYEE_VIEW'],
      },
      {
        href: '/masters/employee-discounts',
        icon: BadgePercent,
        label: 'Employee discounts',
        permissions: ['EMPLOYEE_DISCOUNT_VIEW'],
      },
      {
        href: '/masters/pos',
        icon: CreditCard,
        label: 'POS & payment machines',
        permissions: ['POS_DEVICE_VIEW', 'PAYMENT_MACHINE_VIEW'],
      },
      {
        href: '/masters/orders',
        icon: Receipt,
        label: 'Orders & reports',
        permissions: ['ORDER_REPORT_VIEW'],
      },
    ],
    label: 'Organization',
    section: 'Setup',
  },
  {
    icon: NotebookText,
    items: [
      {
        href: '/masters/item-categories',
        icon: Tags,
        label: 'Item categories',
        permissions: ['ITEM_CATEGORY_VIEW'],
      },
      {
        href: '/masters/items',
        icon: PackageOpen,
        label: 'Items',
        permissions: ['ITEM_VIEW'],
        record: 'id',
      },
      {
        href: '/masters/restaurant-menus',
        icon: Utensils,
        label: 'Restaurant menus',
        permissions: ['RESTAURANT_MENU_VIEW'],
      },
      // The order guests see each restaurant's categories and items in (2026-12-09).
      {
        href: '/masters/menu-order',
        icon: ArrowUpDown,
        label: 'Menu order',
        permissions: ['RESTAURANT_MENU_VIEW'],
      },
    ],
    label: 'Item & menu',
    section: 'Setup',
  },
  {
    icon: Receipt,
    items: [
      // The module's tile screen (the user, 2026-12-23, as on the old app).
      {
        href: '/pos',
        icon: LayoutGrid,
        label: 'Home',
        permissions: [
          'POS_ORDER_CREATE',
          'ORDER_VIEW',
          'POS_ORDER_HISTORY',
          'POS_ORDER_VIEW',
          'COUNTER_STOCK_VIEW',
          'COUNTER_STOCK_RECEIVE',
        ],
      },
      {
        href: '/pos/billing',
        icon: Receipt,
        label: 'Billing',
        permissions: ['POS_ORDER_CREATE'],
      },
      {
        href: '/pos/orders',
        icon: ListOrdered,
        label: 'Orders',
        permissions: ['ORDER_VIEW'],
      },
      {
        href: '/pos/history',
        icon: History,
        label: 'Bill history',
        // Order history, ticked per operator (2026-12-07).
        permissions: ['POS_ORDER_HISTORY'],
        record: 'id',
      },
      {
        href: '/pos/complimentary',
        icon: Gift,
        label: 'Complimentary',
        // Its past bills (order history), and the meals waiting for approval.
        permissions: ['POS_ORDER_HISTORY', 'POS_COMPLIMENTARY_ADD', 'POS_COMPLIMENTARY_APPROVE'],
        record: 'id',
      },
      {
        href: '/pos/day',
        icon: Wallet,
        label: 'Day summary',
        // A cashier's takings: kitchen operators view the till's screens but bill nothing.
        permissions: ['POS_ORDER_CREATE'],
      },
      // Back-office screens, not the till's (lib/pos-paths.ts): each closed shift's money check,
      // the Kitchen Supervisor's reasons, and a Super Admin's approval (2026-11-26).
      {
        href: '/pos/reconciliation',
        icon: Scale,
        label: 'Reconciliation',
        permissions: ['SHIFT_RECONCILE'],
      },
      {
        href: '/pos/approvals',
        icon: BadgeCheck,
        label: 'Approvals',
        permissions: ['SHIFT_APPROVE'],
      },
      {
        href: '/pos/menu',
        icon: BookOpenText,
        label: 'Counter menu',
        permissions: ['POS_ORDER_VIEW'],
      },
      {
        href: '/pos/stock',
        icon: Boxes,
        label: 'Counter stock',
        permissions: ['COUNTER_STOCK_VIEW'],
      },
      {
        href: '/pos/receive',
        icon: PackageCheck,
        label: 'Receive inventory',
        permissions: ['COUNTER_STOCK_RECEIVE'],
      },
      {
        // A steward's own room orders, marked delivered at the bed: the Delivery Operator role's
        // phone screen. By role, not permission: admins hold ORDER_DELIVER too (they hold all).
        href: '/deliveries',
        icon: BedDouble,
        label: 'My deliveries',
        permissions: ['role:Delivery Operator'],
      },
    ],
    label: 'POS',
    section: 'Operations',
  },
  // Stock work, one module per kind of location (2026-12-21, was one 13-page Inventory module):
  // Store, Kitchen and Restaurant. The pages keep their /inventory/ addresses.
  {
    icon: Warehouse,
    items: [
      {
        href: '/inventory/today',
        icon: Sun,
        label: 'Store today',
        permissions: ['STOCK_VIEW'],
      },
      {
        badge: 'grns',
        href: '/inventory/erp-grns',
        icon: FileInput,
        label: 'ERP GRNs',
        permissions: ['GRN_VIEW'],
      },
      // Which F&B item each EAM item code on a GRN stands for (2026-12-22).
      {
        href: '/inventory/eam-item-codes',
        icon: Link2,
        label: 'EAM item codes',
        permissions: ['GRN_VIEW'],
      },
      {
        href: '/inventory/store-stock',
        icon: Boxes,
        label: 'Store stock',
        permissions: ['STOCK_VIEW'],
      },
      {
        href: '/inventory/stock-levels',
        icon: Gauge,
        label: 'Stock levels',
        permissions: ['STOCK_VIEW'],
      },
      {
        href: '/inventory/stock-ledgers',
        icon: ListChecks,
        label: 'Stock ledgers',
        permissions: ['STOCK_VIEW'],
      },
      {
        badge: 'transfers',
        href: '/inventory/transfers',
        icon: ArrowRightLeft,
        label: 'Transfers',
        permissions: [
          'TRANSFER_VIEW',
          'KITCHEN_TRANSFER_VIEW',
          'RESTAURANT_TRANSFER_SEND',
          'RESTAURANT_TRANSFER_RECEIVE',
        ],
        record: 'id',
      },
      {
        // The store counts a return in, which the API allows to those who post GRNs.
        href: '/inventory/returns',
        icon: PackagePlus,
        label: 'Count returns',
        permissions: ['GRN_POST'],
      },
    ],
    label: 'Store',
    section: 'Operations',
  },
  {
    // Ready-made stock, as in the user's old app (2026-12-17): the kitchen adds stock into the
    // pool and distributes it to a counter's operator.
    icon: ChefHat,
    items: [
      {
        href: '/inventory/stock',
        icon: Package,
        label: 'Inventory stock',
        permissions: ['KITCHEN_STOCK_VIEW'],
      },
      {
        href: '/inventory/distribute',
        icon: Truck,
        label: 'Distribute stock',
        permissions: ['KITCHEN_TRANSFER_CREATE', 'KITCHEN_TRANSFER_VIEW'],
      },
    ],
    label: 'Kitchen',
    section: 'Operations',
  },
  {
    icon: UtensilsCrossed,
    items: [
      {
        href: '/inventory/restaurant-stock',
        icon: Utensils,
        label: 'Restaurant stock',
        permissions: ['RESTAURANT_STOCK_VIEW'],
      },
      {
        // A restaurant sends MRP stock back; the transfer API lets either permission send it.
        href: '/inventory/returns/new',
        icon: PackageMinus,
        label: 'Return to store',
        permissions: ['RESTAURANT_TRANSFER_SEND', 'TRANSFER_CREATE'],
      },
      {
        // Every counter's stock at the location (the till's POS → Counter stock shows one).
        href: '/inventory/counter-stock',
        icon: Store,
        label: 'Counter stock',
        permissions: ['COUNTER_STOCK_VIEW'],
      },
      {
        // The old app's Counter shifts: shift numbers, login sessions and handover sheets.
        href: '/inventory/counter-shifts',
        icon: ClipboardList,
        label: 'Counter shifts',
        permissions: ['STOCK_VIEW', 'SHIFT_RECONCILE', 'SHIFT_APPROVE'],
      },
    ],
    label: 'Restaurant',
    section: 'Operations',
  },
  {
    icon: FileSpreadsheet,
    items: [
      {
        href: '/reports',
        icon: FileSpreadsheet,
        label: 'Reports',
        permissions: [
          'REPORT_SALES',
          'REPORT_SALES_ADMIN',
          'REPORT_APC',
          'REPORT_ITEM_SALES',
          'REPORT_ITEM_SUMMARY',
          'REPORT_TAX',
          'REPORT_CANCELLED',
          'REPORT_IHC',
          'REPORT_UNPAID',
          'REPORT_ERP',
        ],
      },
    ],
    label: 'Reports',
    section: 'Operations',
  },
  {
    icon: ScrollText,
    items: [
      { href: '/logs/erp', icon: Send, label: 'ERP posting', permissions: ['REPORT_ERP'] },
      // The Inventory page under its log name; the sidebar highlights the Inventory entry.
      {
        href: '/logs/erp-grns',
        icon: FileInput,
        label: 'ERP GRN log',
        permissions: ['GRN_VIEW'],
      },
      // GRNs the ERP sent that AAHAR refused, with why.
      {
        href: '/logs/erp-grn-errors',
        icon: FileWarning,
        label: 'ERP GRN errors',
        permissions: ['GRN_VIEW'],
      },
      {
        href: '/logs/activity',
        icon: History,
        label: 'Activity logs',
        permissions: ['AUDIT_LOG_VIEW'],
      },
    ],
    label: 'Logs',
    section: 'Operations',
  },
  {
    icon: ShieldCheck,
    items: [
      { href: '/users', icon: UserCog, label: 'Users', permissions: ['USER_VIEW'] },
      {
        activeAs: '/users',
        hidden: true,
        href: '/roles',
        icon: KeyRound,
        label: 'Roles',
        permissions: ['ROLE_VIEW'],
      },
      {
        activeAs: '/users',
        hidden: true,
        href: '/permissions',
        icon: ShieldCheck,
        label: 'Permissions',
        permissions: ['PERMISSION_VIEW'],
      },
    ],
    label: 'Access',
    section: 'Admin',
  },
];

export const subRoutes: SubRoute[] = [
  {
    label: 'New transfer',
    parent: '/inventory/transfers',
    pattern: '/inventory/transfers/new',
    permissions: ['TRANSFER_CREATE', 'RESTAURANT_TRANSFER_SEND'],
  },
  {
    label: 'Acknowledge',
    parent: '/inventory/transfers',
    pattern: '/inventory/transfers/[id]/acknowledge',
    // The page reads the transfer like the list does; acknowledging needs TRANSFER_ACKNOWLEDGE
    // (or RESTAURANT_TRANSFER_RECEIVE for another restaurant's leftovers, GRN_POST for the store
    // counting a restaurant's return in).
    permissions: [
      'TRANSFER_VIEW',
      'KITCHEN_TRANSFER_VIEW',
      'RESTAURANT_TRANSFER_RECEIVE',
      'GRN_POST',
    ],
  },
  {
    label: 'New location',
    parent: '/masters/locations',
    pattern: '/masters/locations/new',
    permissions: ['HOSPITAL_CREATE'],
  },
  {
    label: 'New hospital',
    parent: '/masters/hospitals',
    pattern: '/masters/hospitals/new',
    permissions: ['HOSPITAL_CREATE'],
  },
  {
    label: 'Locations',
    parent: '/masters/hospitals',
    pattern: '/masters/hospitals/[id]/locations',
    permissions: ['HOSPITAL_VIEW'],
  },
  {
    label: 'Edit location',
    parent: '/masters/locations',
    pattern: '/masters/locations/[id]/edit',
    permissions: ['HOSPITAL_UPDATE'],
  },
  {
    label: 'New store',
    parent: '/masters/stores',
    pattern: '/masters/stores/new',
    permissions: ['STORE_CREATE'],
  },
  {
    label: 'New kitchen',
    parent: '/masters/kitchens',
    pattern: '/masters/kitchens/new',
    permissions: ['KITCHEN_CREATE'],
  },
  {
    label: 'New restaurant',
    parent: '/masters/restaurants',
    pattern: '/masters/restaurants/new',
    permissions: ['RESTAURANT_CREATE'],
  },
  {
    label: 'Edit',
    parent: '/masters/restaurants',
    pattern: '/masters/restaurants/[id]/edit',
    permissions: ['RESTAURANT_UPDATE'],
  },
  {
    label: 'Orders',
    parent: '/masters/restaurants',
    pattern: '/masters/restaurants/[id]/orders',
    permissions: ['ORDER_VIEW'],
  },
  {
    label: 'New employee',
    parent: '/masters/employees',
    pattern: '/masters/employees/new',
    permissions: ['EMPLOYEE_CREATE'],
  },
  {
    label: 'New category',
    parent: '/masters/item-categories',
    pattern: '/masters/item-categories/new',
    permissions: ['ITEM_CATEGORY_CREATE'],
  },
  {
    label: 'New item',
    parent: '/masters/items',
    pattern: '/masters/items/new',
    permissions: ['ITEM_CREATE'],
  },
];

export interface Crumb {
  current?: boolean;
  /** A group crumb opens a menu of the group's pages instead of linking anywhere. */
  group?: NavGroupLabel;
  /** Set when the crumb is a link. */
  href?: string;
  label: string;
  /** The record's name is still loading; show a placeholder, never its id. */
  loading?: boolean;
}

type HasPermission = (permission: string | string[]) => boolean;
type SearchParamsLike = { get(name: string): string | null };

const allPages = navigationGroups.flatMap((group) =>
  group.items.map((item) => ({ ...item, group: group.label })),
);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const noParams: SearchParamsLike = { get: () => null };

// ponytail: the seeded desk roles by name; a custom role beside POS Operator is held to the till too.
const deskRoles = ['Super Admin', 'Store Supervisor', 'Kitchen Supervisor', 'Auditor'].map(
  (name) => `role:${name}`,
);

/**
 * Whether the user may open a page. A login that only operates a till sees the POS screens and no
 * other module (the user, 2026-12-24), though the till needs permissions other modules share.
 */
export function canOpen(
  { href, permissions }: { href: string; permissions?: string[] },
  hasPermission: HasPermission,
): boolean {
  const tillOnly = hasPermission('role:POS Operator') && !hasPermission(deskRoles);

  if (tillOnly && href !== '/pos' && !href.startsWith('/pos/')) {
    return false;
  }

  return !permissions || permissions.length === 0 || hasPermission(permissions);
}

export function findPage(href: string) {
  return allPages.find((page) => page.href === href);
}

export function findSubRoute(pattern: string): SubRoute | undefined {
  return subRoutes.find((route) => route.pattern === pattern);
}

/** Sidebar pages the user may open, in sidebar order, with their group. */
export function getPermittedPages(hasPermission: HasPermission) {
  return allPages.filter((page) => !page.hidden && canOpen(page, hasPermission));
}

/**
 * Pages a user may choose as their start page: the sidebar's own entries, filtered by the same
 * permissions the sidebar uses, so a start page is always one the user can actually open.
 */
export function getStartPageOptions(
  hasPermission: HasPermission,
): Array<{ group: string; href: string; label: string }> {
  return getPermittedPages(hasPermission).map((page) => ({
    group: page.group,
    href: page.href,
    label: page.label,
  }));
}

// The dashboard is built from transfers, ERP GRNs and productions (hooks/use-dashboard-stats.ts);
// a role that sees none of them gets a near-empty dashboard.
const dashboardDataPermissions = [
  'TRANSFER_VIEW',
  'KITCHEN_TRANSFER_VIEW',
  'GRN_VIEW',
  'KITCHEN_PRODUCTION_VIEW',
];

/**
 * Where the portal opens for this user: their saved start page if they may still open it,
 * else the screen their permissions point to - Billing for counter staff, My deliveries for
 * stewards and Store today for
 * store staff when the dashboard would be empty for them, otherwise the dashboard. The installed
 * POS app (app/pos-app.webmanifest) always opens Billing for anyone who may bill.
 */
export function homeHref(
  hasPermission: HasPermission,
  startPage?: string | null,
  posApp = false,
): string {
  if (posApp && canOpenPath('/pos/billing', hasPermission)) {
    return '/pos/billing';
  }

  if (startPage && getStartPageOptions(hasPermission).some((page) => page.href === startPage)) {
    return startPage;
  }

  if (!hasPermission(dashboardDataPermissions)) {
    const workScreen = ['/pos/billing', '/inventory/today', '/deliveries', '/pos/approvals'].find(
      (href) => canOpenPath(href, hasPermission),
    );

    if (workScreen) {
      return workScreen;
    }
  }

  return '/dashboard';
}

/**
 * Whether the user may open this in-app path. A path that is neither a page nor a sub-route is
 * refused, so a new screen stays closed until it is given its permissions here.
 */
export function canOpenPath(href: string, hasPermission: HasPermission): boolean {
  const path = href.split('?')[0]?.replace(/\/+$/, '') || '/';
  const page = findPage(path);

  if (page) {
    return canOpen(page, hasPermission);
  }

  const route = subRoutes.find((candidate) => matchPattern(candidate.pattern, path));

  return route
    ? canOpen({ href: route.pattern, permissions: route.permissions }, hasPermission)
    : false;
}

/**
 * Where a record lives: `?id=` on a page with a detail view, else the list searched for its
 * Otherwise the list itself: a link never types into the list's search box.
 */
export function recordHref(pageHref: string, record: { id?: string; name?: string }): string {
  if (findPage(pageHref)?.record === 'id' && record.id) {
    return `${pageHref}?id=${encodeURIComponent(record.id)}`;
  }

  return pageHref;
}

/** One GRN the ERP sent, open on the ERP GRNs page. */
export function erpGrnHref(grnNumber: string): string {
  return `/inventory/erp-grns?grn=${encodeURIComponent(grnNumber)}`;
}

const locationPages: Record<string, string> = {
  KITCHEN: '/masters/kitchens',
  RESTAURANT: '/masters/restaurants',
  STORE: '/masters/stores',
};

/** A store, kitchen or restaurant's list (its full list, nothing typed in); null for counters. */
export function locationHref(type: string, _search?: string | null): string | null {
  return locationPages[type] ?? null;
}

function isUnder(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The sidebar entry to highlight for a path: the deepest page it sits under. */
export function getActiveNavHref(pathname: string): string | null {
  let best: (typeof allPages)[number] | undefined;

  for (const page of allPages) {
    if (isUnder(pathname, page.href) && (!best || page.href.length > best.href.length)) {
      best = page;
    }
  }

  return best ? (best.activeAs ?? best.href) : null;
}

function matchPattern(pattern: string, pathname: string): { id?: string } | null {
  const want = pattern.split('/');
  const have = pathname.split('/');

  if (want.length !== have.length) {
    return null;
  }

  let id: string | undefined;

  for (let index = 0; index < want.length; index += 1) {
    const part = want[index];
    const value = have[index] ?? '';

    if (part === '[id]') {
      if (!value) {
        return null;
      }

      id = value;
    } else if (part !== value) {
      return null;
    }
  }

  return { id };
}

function pageCrumb(page: (typeof allPages)[number], hasPermission: HasPermission): Crumb {
  return canOpen(page, hasPermission)
    ? { href: page.href, label: page.label }
    : { label: page.label };
}

function recordCrumb(
  id: string,
  page: (typeof allPages)[number],
  labels: Record<string, string | undefined>,
  hasPermission: HasPermission,
  current: boolean,
): Crumb {
  const label = labels[id];

  if (current) {
    return label ? { current: true, label } : { current: true, label: '', loading: true };
  }

  if (!label) {
    return { label: '', loading: true };
  }

  if (!canOpen(page, hasPermission)) {
    return { label };
  }

  return {
    href: page.record === 'q' ? page.href : `${page.href}?id=${encodeURIComponent(id)}`,
    label,
  };
}

function humanize(segment: string): string {
  return segment
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function knownTrail(
  pathname: string,
  params: SearchParamsLike,
  hasPermission: HasPermission,
  labels: Record<string, string | undefined>,
): Crumb[] | null {
  const page = findPage(pathname);

  if (page) {
    const group: Crumb = { group: page.group, label: page.group };
    const id = page.record === 'id' ? params.get('id') : null;

    return id
      ? [group, pageCrumb(page, hasPermission), recordCrumb(id, page, labels, hasPermission, true)]
      : [group, { current: true, label: page.label }];
  }

  for (const route of subRoutes) {
    const match = matchPattern(route.pattern, pathname);
    const parent = match ? findPage(route.parent) : undefined;

    if (match && parent) {
      return [
        { group: parent.group, label: parent.group },
        pageCrumb(parent, hasPermission),
        ...(match.id ? [recordCrumb(match.id, parent, labels, hasPermission, false)] : []),
        { current: true, label: route.label },
      ];
    }
  }

  return null;
}

/**
 * Breadcrumbs for a path: [group] › [page] › [record or sub-page]. The group opens a menu,
 * pages the user may open are links, the last crumb is the current page, and records show
 * the label their page supplied (or a loading placeholder), never their id. An unknown path
 * falls back to its nearest known parent.
 */
export function getBreadcrumbTrail(
  pathname: string,
  searchParams: SearchParamsLike | null,
  hasPermission: HasPermission,
  labels: Record<string, string | undefined> = {},
): Crumb[] {
  const path = pathname.replace(/\/+$/, '') || '/';
  const params = searchParams ?? noParams;
  const trail = knownTrail(path, params, hasPermission, labels);

  if (trail) {
    return trail;
  }

  const segments = path.split('/').filter(Boolean);
  const dashboard = findPage('/dashboard');

  if (segments.length === 0) {
    return [
      { group: 'Dashboard', label: 'Dashboard' },
      { current: true, label: dashboard?.label ?? 'Dashboard' },
    ];
  }

  const last = segments.at(-1);
  const current: Crumb = {
    current: true,
    label: last && !uuidPattern.test(last) ? humanize(last) : 'Details',
  };

  for (let length = segments.length - 1; length > 0; length -= 1) {
    const parentPath = `/${segments.slice(0, length).join('/')}`;
    const parentTrail = knownTrail(parentPath, noParams, hasPermission, labels);

    if (parentTrail) {
      const parentCrumb = parentTrail.at(-1);
      const linked =
        parentCrumb && canOpenPath(parentPath, hasPermission)
          ? { href: parentPath, label: parentCrumb.label }
          : { label: parentCrumb?.label ?? '' };

      return [...parentTrail.slice(0, -1), linked, current];
    }
  }

  return [
    { group: 'Dashboard', label: 'Dashboard' },
    dashboard ? pageCrumb(dashboard, hasPermission) : { href: '/dashboard', label: 'Dashboard' },
    current,
  ];
}
