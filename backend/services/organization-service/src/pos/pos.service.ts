import { createHmac } from 'node:crypto';
import { getAllowedHospitalIds, hospitalScopeStorage } from '@aahar/auth';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ComplimentaryRequestStatus,
  CounterShiftStatus,
  InventoryLocationType,
  ItemType,
  MenuServeAt,
  OrderChannel,
  OrderSource,
  OrderStatus,
  PaymentMode,
  Prisma,
  QrOrderStatus,
  StockReferenceType,
  StockTransactionType,
  GuestOrderSource,
  type ComplimentaryRequest,
  type StockLedger,
} from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { openField } from '../common/field-crypto';
import { menuItemType } from '../common/item-classification';
import { bestDiscountRule } from '../employee-discounts/employee-discount-rules';
import { batchKey, heldForReturn } from '../erp-grns/held-batches';
import { getOrderBy, getPageMeta, getPagination, toStatusCounts } from '../common/pagination';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { lockRow } from '../common/row-lock';
import { addStock } from '../common/stock-balances';
import { optionalText, toDateOnly, toNumber } from '../common/values';
import { inMenuOrder, menuOrderBy } from '../restaurant-menus/menu-order';
import type {
  OrderPackDto,
  SetOrderPacksDto,
  CancelPosOrderDto,
  CollectPaymentDto,
  CreatePosOrderDto,
  EmployeeLookupQueryDto,
  ListPosOrdersQueryDto,
  PosMenuQueryDto,
  PosOrderLineDto,
  PosSummaryQueryDto,
} from './dto/pos.dto';
import {
  billedAsOf,
  billedHospital,
  billedRestaurant,
  type BilledAs,
  type QuotedPrices,
} from './billed-as';
import { heldStock, type StockHold } from './stock-holds';
import {
  hashOrderKey,
  itemCount,
  kotNumber,
  tillCancelRefusal,
} from '../restaurant-orders/restaurant-orders.service';
import { billModeOf, plutusBaseUrl } from './online-payment-providers';
import {
  billNumber,
  financialYear,
  isOnSale,
  priceBill,
  sellableMenu,
  siteBusinessDate,
  siteToday,
} from './pos-pricing';
import { erpUnit } from '../reports/erp-journal';
import { computerName } from './computer-name';
import {
  billFinality,
  countedSelect,
  countersWithTill,
  type CountedBill,
  isReviewWaiting,
  lockBill,
  recountFrozen,
  shiftStates,
  shiftsOn,
  tally,
  userNames,
} from './shifts';
import {
  confirmStaffDiscount,
  useApproverCode,
  useStaffDiscountOf,
} from './staff-discount-confirm';

type Client = Prisma.TransactionClient | PrismaService;

/** One batch of an item at a counter, as the till sees it. */
export interface CounterBatch {
  batchNumber: string;
  expired: boolean;
  /** YYYY-MM-DD. */
  expiryDate: string | null;
  /** On hold for a return to the vendor: at the counter, not for sale. */
  held: boolean;
  qty: number;
}

/** What a bill takes of one item (and batch, for MRP) from the counter's stock. */
interface StockTake {
  batchNumber: string | null;
  /** YYYY-MM-DD, as the till read it off the batch. */
  expiryDate: string | null;
  /** Sells only from stock the counter holds (see `counts`); otherwise, with none kept, freely. */
  counted: boolean;
  itemId: string;
  name: string;
  quantity: number;
}

/** One batch of an item, however its number was typed. */
const packKey = (pack: { batchNumber: string | null; expiryDate: Date | null; itemId: string }) =>
  `${pack.itemId}|${pack.batchNumber?.toLowerCase() ?? ''}|${pack.expiryDate?.toISOString().slice(0, 10) ?? ''}`;

/**
 * Whether an item sells only from stock the counter holds: every item but a Live (cooked to
 * order) one, at the till (the user, 2026-12-10) and on guests' QR and kiosk orders (2026-12-15).
 */
const counts = (itemType: ItemType | null) => itemType !== ItemType.LIVE;

/**
 * How many of an item a counter can sell, from counterStock's sellable stock: a counted item
 * with none kept has 0; a Live one with none kept, null (sold freely).
 */
const stockOf = (stock: Map<string, number>, itemId: string, itemType: ItemType | null) =>
  stock.get(itemId) ?? (counts(itemType) ? 0 : null);

/**
 * A bill's lines as stock to take: lines of one item and batch add up. At the till an MRP item
 * sells only by the batch scanned off its pack (the user, 2026-12-04), so its line has to name one
 * (`scannedAtTill`). A guest's QR or kiosk order, and a till whose location does not scan to sell
 * (2026-12-28), take the earliest batch on the counter's shelf.
 */
function stockTakes(
  priced: ReadonlyArray<{
    line: Pick<PosOrderLineDto, 'batchNumber' | 'expiryDate'>;
    menu: {
      item: { itemName: string };
      itemId: string;
      itemType: ItemType;
      storeId: string | null;
    };
    quantity: number;
  }>,
  scannedAtTill: boolean,
): Map<string, StockTake> {
  const toTake = new Map<string, StockTake>();

  for (const { line, menu, quantity } of priced) {
    // The menu entry's own type: one item may be MRP here and Readymade elsewhere.
    const type = menuItemType(menu);
    const isMrp = type === ItemType.MRP;
    const batchNumber = isMrp ? (optionalText(line.batchNumber) ?? null) : null;

    if (isMrp && !batchNumber && scannedAtTill) {
      throw new BadRequestException(
        `Scan the pack of ${menu.item.itemName} to sell it: MRP items sell by their batch.`,
      );
    }

    const expiryDate = batchNumber ? (line.expiryDate ?? null) : null;
    const key = `${menu.itemId}|${batchNumber?.toLowerCase() ?? ''}|${expiryDate ?? ''}`;
    toTake.set(key, {
      batchNumber,
      counted: counts(type),
      expiryDate,
      itemId: menu.itemId,
      name: menu.item.itemName,
      quantity: (toTake.get(key)?.quantity ?? 0) + quantity,
    });
  }

  return toTake;
}

/** Why a guest's QR or kiosk order is owed a refund once its bill is cancelled at the till. */
const billCancelled = 'The bill was cancelled.';

/** dd/mm/yyyy, as the till's messages give a date. */
const indiaDate = (date: Date) => {
  const iso = date.toISOString().slice(0, 10);

  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
};

/** As long as AccessResolver keeps a user's access (ACCESS_CACHE_MS). */
const TILL_CACHE_MS = 5_000;
type TillDevice = NonNullable<Awaited<ReturnType<PosService['loadTill']>>>;
type TillCounter = { id: string; posDeviceId: string | null; restaurantId: string };

/** Sets `key`, dropping the oldest entry past 1,000 so the map cannot grow without bound. */
function remember<V>(map: Map<string, V>, key: string, value: V) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 1_000) map.delete(map.keys().next().value as string);
}

/** SAC for restaurant food service, printed for items with no HSN of their own. */
const RESTAURANT_SERVICE_SAC = '996331';

/** A restaurant counts as using its kiosk when a kiosk order came in within this many days. */

const notATill =
  'This computer is not set up as a till. An admin opens the POS on it once and sets it up as its POS device.';

const notTillsCounter =
  'That is not this till’s counter. A till works only at the counters of its POS device’s restaurants.';

const notAssignedToTill =
  'You are not assigned to the location of this till’s restaurant. Ask an admin to give you access to its location.';

/** Whether the signed-in user reaches the location of one of the till's restaurants. */
function mayWorkTill(device: { restaurants: Array<{ restaurant: { hospitalId: string } }> }) {
  const allowed = getAllowedHospitalIds();
  // null: a Super Admin, who reaches every location (undefined: no request, as in a job).
  return (
    allowed == null ||
    device.restaurants.some((entry) => allowed.includes(entry.restaurant.hospitalId))
  );
}

const counterSelect = {
  counterCode: true,
  counterName: true,
  hospital: {
    select: {
      billPrefix: true,
      gstApplicable: true,
      hospitalCode: true,
      hospitalName: true,
      id: true,
      scanToSell: true,
    },
  },
  hospitalId: true,
  id: true,
  restaurant: {
    select: {
      id: true,
      // Whether it takes room orders: the till offers Room only then (quote() refuses the rest).
      inRoomDiningEnabled: true,
      legalName: true,
      restaurantCode: true,
      restaurantName: true,
      upiId: true,
    },
  },
  restaurantId: true,
} satisfies Prisma.CounterSelect;

const orderDetailInclude = {
  counter: { select: { counterCode: true, counterName: true, id: true } },
  // billPrefix and hospitalCode give the KOT number its location code.
  hospital: { select: { ...billedHospital, id: true } },
  lines: {
    include: { restaurantMenu: { select: { isDiscountable: true } } },
    orderBy: { itemName: 'asc' },
  },
  onlinePayment: { select: { provider: true } },
  restaurant: {
    select: {
      ...billedRestaurant,
      accountNumber: true,
      id: true,
      ifscCode: true,
      upiId: true,
    },
  },
} satisfies Prisma.RestaurantOrderInclude;

/** The restaurant's bank account as GST's invoice QR names it: digits only, IFSC in capitals. */
function invoiceBank(restaurant: { accountNumber: string | null; ifscCode: string | null }) {
  return {
    accountNumber: openField(restaurant.accountNumber)?.replace(/\s/g, '') || null,
    ifscCode: restaurant.ifscCode?.trim().toUpperCase() || null,
  };
}

/**
 * Where the invoice's QR pays: the restaurant's UPI ID, else its bank account by NPCI's
 * <account>@<IFSC>.ifsc.npci address, which UPI apps pay straight into.
 */
export function invoicePayee(restaurant: {
  accountNumber: string | null;
  ifscCode: string | null;
  upiId: string | null;
}): string | null {
  const { accountNumber, ifscCode } = invoiceBank(restaurant);

  return (
    restaurant.upiId?.trim() ||
    (accountNumber && ifscCode ? `${accountNumber}@${ifscCode}.ifsc.npci` : null)
  );
}

type OrderDetail = Prisma.RestaurantOrderGetPayload<{ include: typeof orderDetailInclude }>;

const money = (value: Prisma.Decimal | null) => (value === null ? null : toNumber(value));

/** Which menu items a channel sells, by the item's serveAt. */
export function servedOn(channel: OrderChannel): MenuServeAt[] {
  return [MenuServeAt.BOTH, channel === OrderChannel.ROOM ? MenuServeAt.ROOM : MenuServeAt.COUNTER];
}

/** A room order is charged the room price where one is set; a counter order the counter price. */
function channelPrice(
  menu: { price: Prisma.Decimal | null; roomPrice: Prisma.Decimal | null },
  channel: OrderChannel,
): number | null {
  const price = channel === OrderChannel.ROOM ? (menu.roomPrice ?? menu.price) : menu.price;

  return price === null ? null : toNumber(price);
}

function toOrderResponse(
  order: OrderDetail,
  cashier: { employeeCode: string; name: string } | null,
) {
  // As billed, over today's: only a bill from before this was saved has none.
  const billedAs = billedAsOf(order);
  const hospital = { ...order.hospital, ...billedAs?.hospital };

  return {
    billNumber: order.billNumber,
    bedNumber: order.bedNumber,
    businessDate: order.businessDate,
    cancelReason: order.cancelReason,
    cancelledAt: order.cancelledAt,
    cashierCode: cashier?.employeeCode ?? null,
    cashierName: cashier?.name ?? null,
    channel: order.channel,
    // A Pay later bill's payment, once a till collected it; null while due.
    collectedAt: order.collectedAt,
    collectedMode: order.collectedMode,
    collectedReference: order.collectedReference,
    complimentaryReason: order.complimentaryReason,
    counter: order.counter,
    customerMobile: order.customerMobile,
    customerName: order.customerName,
    discountPercent: money(order.discountPercent),
    discountTotal: money(order.discountTotal) ?? 0,
    employeeCode: order.employeeCode,
    grandTotal: money(order.grandTotal),
    gstTotal: money(order.gstTotal),
    hospital,
    id: order.id,
    instructions: order.instructions,
    isComplimentary: order.isComplimentary,
    // Prints so far: after the first, each is a duplicate (the user, 2026-12-27).
    invoicePrints: order.invoicePrints,
    kotNumber: kotNumber({ ...order, hospital }),
    kotPrints: order.kotPrints,
    lines: order.lines.map((line) => ({
      discountAmount: toNumber(line.discountAmount),
      gstAmount: toNumber(line.gstAmount),
      gstPercent: toNumber(line.gstPercent),
      hsnCode: line.hsnCode,
      id: line.id,
      isDiscountable: line.isDiscountable ?? line.restaurantMenu.isDiscountable,
      isGstInclusive: line.isGstInclusive,
      itemId: line.itemId,
      itemName: line.itemName,
      lineTotal: toNumber(line.lineTotal),
      menuId: line.restaurantMenuId,
      menuItemCode: line.menuItemCode,
      note: line.note,
      quantity: line.quantity,
      taxableAmount: toNumber(line.taxableAmount),
      unitPrice: toNumber(line.unitPrice),
    })),
    // The gateway or machine that took the money; null when the cashier took it by hand.
    onlineProvider: order.onlinePayment?.provider ?? null,
    orderNumber: order.orderNumber,
    paymentMode: order.paymentMode,
    paymentReference: order.paymentReference,
    placedAt: order.placedAt,
    // GST's invoice QR names the payee's account and IFSC too: printed on every tax invoice.
    restaurant: {
      ...order.restaurant,
      ...billedAs?.restaurant,
      ...invoiceBank(order.restaurant),
      upiId: invoicePayee(order.restaurant),
    },
    roomNumber: order.roomNumber,
    roundOff: money(order.roundOff),
    status: order.status,
    subtotal: money(order.subtotal),
    tableName: order.tableName,
  };
}

@Injectable()
export class PosService {
  /**
   * Tills by key, and a till's counters, remembered for TILL_CACHE_MS: every POS request checks
   * its till, and those three to five queries were a third of what a till's screens cost. Setting
   * up or revoking a till forgets them here at once; another worker sees it within TILL_CACHE_MS,
   * as it sees a changed permission (ACCESS_CACHE_MS).
   */
  private readonly tills = new Map<string, { at: number; till: Promise<TillDevice | null> }>();
  private readonly tillCounters = new Map<
    string,
    { at: number; counters: Promise<TillCounter[]> }
  >();

  /** Pine Labs' Plutus Cloud API ('' when not set up): a counter's card machine takes cards. */
  private readonly plutusUrl: string;

  constructor(
    private readonly auditLog: AuditLogService,
    private readonly prisma: PrismaService,
    private readonly config?: ConfigService,
  ) {
    this.plutusUrl = config ? plutusBaseUrl(config) : '';
  }

  /**
   * The active counters the user may bill at (reads are already limited to their locations),
   * each with its shift: the open one, a handover waiting for the next cashier, a closed day.
   * With `tillKey` (the browser's, '' when it has none), only the counters of the till that
   * browser was set up as. The POS module opens nowhere else. Each shift also says where
   * `actorId`'s own open shift is when it is at none of these counters (on another till): it bars
   * them from opening one here.
   */
  async counters(tillKey?: string, actorId?: string) {
    const till = tillKey === undefined ? undefined : await this.tillByKey(tillKey, actorId);
    if (till === null) {
      throw new NotFoundException(notATill);
    }
    if (till && !mayWorkTill(till)) {
      throw new ForbiddenException(notAssignedToTill);
    }
    const found = await this.prisma.counter.findMany({
      orderBy: [{ restaurant: { restaurantName: 'asc' } }, { counterName: 'asc' }],
      select: { ...counterSelect, posDeviceId: true },
      where: {
        deletedAt: null,
        hospital: { deletedAt: null, isActive: true },
        isActive: true,
        restaurant: { deletedAt: null, isActive: true },
        ...(till
          ? {
              OR: [
                { posDeviceId: till.id },
                { restaurantId: { in: till.restaurants.map((entry) => entry.restaurantId) } },
              ],
            }
          : {}),
      },
    });
    // A till bills at its device's own counters if any name it, else at its restaurants' counters.
    const counters =
      till && found.some((counter) => counter.posDeviceId === till.id)
        ? found.filter((counter) => counter.posDeviceId === till.id)
        : found;
    const counterIds = counters.map((counter) => counter.id);
    const [states, elsewhere] = await Promise.all([
      shiftStates(this.prisma, counterIds, toDateOnly(siteBusinessDate(new Date()))),
      actorId ? this.openShiftsOf(actorId, counterIds) : [],
    ]);

    return counters.map(({ posDeviceId: _posDeviceId, ...counter }) => ({
      ...counter,
      shift: { ...states.get(counter.id), elsewhere: elsewhere[0] ?? null },
    }));
  }

  /**
   * The user's open shifts, oldest first, leaving out those at `exceptCounterIds`, each with
   * whether a till reaches it. More than one only on a till of several restaurants.
   */
  async openShiftsOf(actorId: string, exceptCounterIds: string[] = []) {
    const shifts = await this.prisma.counterShift.findMany({
      orderBy: { openedAt: 'asc' },
      select: {
        counter: {
          select: {
            counterName: true,
            id: true,
            posDeviceId: true,
            restaurant: { select: { restaurantName: true } },
            restaurantId: true,
          },
        },
        id: true,
        openedAt: true,
      },
      where: {
        counterId: { notIn: exceptCounterIds },
        openedBy: actorId,
        status: CounterShiftStatus.OPEN,
      },
    });
    if (shifts.length === 0) return [];
    const withTill = await countersWithTill(
      this.prisma,
      shifts.map((shift) => shift.counter),
    );

    return shifts.map((shift) => ({
      counterName: shift.counter.counterName,
      hasTill: withTill.has(shift.counter.id),
      id: shift.id,
      openedAt: shift.openedAt,
      restaurantName: shift.counter.restaurant.restaurantName,
    }));
  }

  /**
   * The till this browser's key belongs to, its restaurants and their locations (the portal opens
   * the POS only while one of them is the picked location), and whether the user may work it.
   */
  async tillAccess(
    tillKey: string | undefined,
    actorId: string | undefined,
  ): Promise<{
    allowed: boolean;
    hospitalIds: string[];
    /** The device's print switches: the till prints each placed order's bill and KOT. */
    printInvoice: boolean;
    printKot: boolean;
    restaurants: string[];
    till: string | null;
  }> {
    const device = tillKey ? await this.tillByKey(tillKey, actorId) : null;
    if (!device) {
      return {
        allowed: false,
        hospitalIds: [],
        printInvoice: false,
        printKot: false,
        restaurants: [],
        till: null,
      };
    }

    return {
      allowed: mayWorkTill(device),
      hospitalIds: [...new Set(device.restaurants.map((entry) => entry.restaurant.hospitalId))],
      printInvoice: device.isInvoicePrintEnabled,
      printKot: device.isKotPrintEnabled,
      restaurants: device.restaurants.map((entry) => entry.restaurant.restaurantName),
      till: device.name,
    };
  }

  /**
   * Makes the calling browser a till: the user types this computer's name, and it must be the one
   * an admin listed for them on a POS device (a browser cannot read it, so this is where the
   * wrong computer is caught). The key is one per device and computer, returned to every user
   * listed with that computer, and kept only hashed on their row.
   */
  async enrollTill(typedName: string, context: ActorContext) {
    const wanted = computerName(typedName);
    // Read under the user's own locations: a device elsewhere is not found.
    const devices = context.actorId
      ? await this.prisma.posDevice.findMany({
          select: {
            id: true,
            tillKeyVersion: true,
            users: {
              select: { hostName: true, id: true, tillKeyHash: true },
              where: { userId: context.actorId },
            },
          },
          where: { deletedAt: null, isActive: true, users: { some: { userId: context.actorId } } },
        })
      : [];
    const listed = devices.find(
      (device) => wanted && computerName(device.users[0]?.hostName) === wanted,
    );
    // Not listed with it: a device at their locations whose default hostname it is opens for
    // them too (the user, 2026-12-16), unless an admin listed them on it with another computer.
    // They are added to it with that name, so admins see them on it. One device at most: no
    // computer is on two (see assertComputersFree).
    const named =
      listed || !wanted || !context.actorId
        ? undefined
        : (
            await this.prisma.posDevice.findMany({
              select: { hostName: true, id: true, tillKeyVersion: true },
              where: {
                deletedAt: null,
                hostName: { mode: 'insensitive', startsWith: wanted },
                isActive: true,
                users: { none: { userId: context.actorId } },
              },
            })
          ).find((device) => computerName(device.hostName) === wanted);
    // Never name the expected computer: whoever typed a wrong name learns nothing from it.
    const device = listed ?? named;
    if (!device) {
      throw new BadRequestException(
        'No POS device at your locations opens on this computer’s name for you. Check the name (Windows: Settings → System → About → Device name), or ask an admin to set it as the hostname of the POS device under POS & Payment Machines.',
      );
    }
    const row =
      listed?.users[0] ??
      (await this.prisma.posDeviceUser.create({
        data: {
          createdBy: context.actorId,
          hostName: named!.hostName!,
          posDeviceId: named!.id,
          userId: context.actorId!,
        },
        select: { hostName: true, id: true, tillKeyHash: true },
      }));

    // ponytail: one key per device, computer and revoke (not per browser), so users sharing a
    // computer share it and none is pushed out. Revoking stops them all for good: the device's
    // key version goes up, so setting it up again makes a new key. A new computer name or
    // JWT_ACCESS_SECRET re-keys them too. Per-browser keys need a keys table. Version 0 keeps the
    // key tills were given before versions, so none has to be set up again.
    const version = device.tillKeyVersion ? `:v${device.tillKeyVersion}` : '';
    const tillKey = `till_${createHmac('sha256', process.env.JWT_ACCESS_SECRET ?? '')
      .update(`pos-till:${device.id}:${wanted}${version}`)
      .digest('base64url')}`;
    const tillKeyHash = hashOrderKey(tillKey);

    await this.prisma.$transaction(async (tx) => {
      if (row.tillKeyHash !== tillKeyHash) {
        // Only at the version the key was made with: a revoke in between wins.
        const { count } = await tx.posDeviceUser.updateMany({
          data: { tillKeyHash, updatedBy: context.actorId },
          where: { id: row.id, posDevice: { tillKeyVersion: device.tillKeyVersion } },
        });
        if (!count) {
          throw new ConflictException('This till was just revoked. Set it up again.');
        }
      }
      await this.auditLog.record(
        {
          action: 'POS_TILL_SET_UP',
          actorId: context.actorId,
          entityId: device.id,
          entityName: 'pos_devices',
          ipAddress: context.ipAddress,
        },
        tx,
      );
    });

    this.forgetTills();

    return { tillKey };
  }

  /** Revoke browser access immediately; the browser can be enrolled again by an admin. */
  async revokeTill(posDeviceId: string, context: ActorContext) {
    const device = await this.prisma.posDevice.findFirst({
      select: { id: true, name: true },
      where: { deletedAt: null, id: posDeviceId },
    });

    if (!device) throw new NotFoundException('POS device not found');

    const revoked = await this.prisma.$transaction(async (tx) => {
      // Every key made so far is retired, not only the ones now on record (see enrollTill).
      await tx.posDevice.update({
        data: { tillKeyVersion: { increment: 1 }, updatedBy: context.actorId },
        where: { id: device.id },
      });
      const { count } = await tx.posDeviceUser.updateMany({
        data: { tillKeyHash: null, updatedBy: context.actorId },
        where: { posDeviceId: device.id, tillKeyHash: { not: null } },
      });
      if (!count) return false;
      await this.auditLog.record(
        {
          action: 'POS_TILL_REVOKED',
          actorId: context.actorId,
          entityId: device.id,
          entityName: 'pos_devices',
          ipAddress: context.ipAddress,
          summary: `Revoked browser till access for ${device.name}`,
        },
        tx,
      );
      return true;
    });

    this.forgetTills();

    return { revoked };
  }

  /**
   * The active POS device whose till key this is, with its restaurants; null for none. Looked up
   * across every location: the counters read after it stay limited to the user's.
   */
  private forgetTills() {
    this.tills.clear();
    this.tillCounters.clear();
  }

  /** The till of this key, for a user listed with its computer; null for anyone else. */
  private async tillByKey(
    tillKey: string,
    actorId: string | undefined,
  ): Promise<TillDevice | null> {
    const till = await this.tillOfKey(tillKey);
    return till && till.users.some((user) => user.userId === actorId) ? till : null;
  }

  private tillOfKey(tillKey: string): Promise<TillDevice | null> {
    if (!tillKey) return Promise.resolve(null);

    const hash = hashOrderKey(tillKey);
    const now = Date.now();
    const hit = this.tills.get(hash);
    if (hit && now - hit.at < TILL_CACHE_MS) return hit.till;

    const till = this.loadTill(hash);
    remember(this.tills, hash, { at: now, till });
    till.catch(() => this.tills.delete(hash));

    return till;
  }

  /** The counters a till bills at: its device's named counters if any, else its restaurants'. */
  private tillCountersOf(till: TillDevice): Promise<TillCounter[]> {
    const now = Date.now();
    const hit = this.tillCounters.get(till.id);
    if (hit && now - hit.at < TILL_CACHE_MS) return hit.counters;

    const counters = hospitalScopeStorage.run({ allowedHospitalIds: null }, async () => {
      const found = await this.prisma.counter.findMany({
        select: { id: true, posDeviceId: true, restaurantId: true },
        where: {
          deletedAt: null,
          OR: [
            { posDeviceId: till.id },
            { restaurantId: { in: till.restaurants.map((entry) => entry.restaurantId) } },
          ],
        },
      });

      return found.some((counter) => counter.posDeviceId === till.id)
        ? found.filter((counter) => counter.posDeviceId === till.id)
        : found;
    });
    remember(this.tillCounters, till.id, { at: now, counters });
    counters.catch(() => this.tillCounters.delete(till.id));

    return counters;
  }

  /**
   * The live device a till key belongs to. Deleted restaurants (or ones at a deleted location)
   * are not its; a device left with none, or at a deleted location, is no till, so the computer
   * says "not set up as a till" and an admin sets it up again. Before, such a till stayed
   * invisible in every list yet told its cashier they were "not assigned" to a deleted place.
   */
  async loadTill(hash: string) {
    const device = await hospitalScopeStorage.run(
      { allowedHospitalIds: null },
      async () =>
        await this.prisma.posDevice.findFirst({
          select: {
            id: true,
            isInvoicePrintEnabled: true,
            isKotPrintEnabled: true,
            name: true,
            // The users listed with this key's computer who typed its name there.
            users: { select: { userId: true }, where: { tillKeyHash: hash } },
            restaurants: {
              select: {
                restaurant: { select: { hospitalId: true, restaurantName: true } },
                restaurantId: true,
              },
              where: {
                deletedAt: null,
                isActive: true,
                restaurant: { deletedAt: null, hospital: { deletedAt: null } },
              },
            },
          },
          where: {
            deletedAt: null,
            hospital: { deletedAt: null },
            isActive: true,
            users: { some: { tillKeyHash: hash } },
          },
        }),
    );

    return device?.restaurants.length ? device : null;
  }

  /**
   * Refuses a POS request that does not come from a till, or that touches a counter which is not
   * the till's (directly, or through its bill, shift, payment or menu item). Returns the till's
   * counters, so lists can be narrowed to them. Read across locations, like the till itself: this
   * only decides whether the thing is the till's; the route's own reads stay the user's.
   */
  async requireTill(
    tillKey: string | undefined,
    target: {
      billId?: string;
      counterId?: string;
      menuId?: string;
      paymentId?: string;
      shiftId?: string;
    },
    actorId?: string,
  ): Promise<{ counterIds: string[]; posDeviceId: string }> {
    const till = tillKey ? await this.tillByKey(tillKey, actorId) : null;
    if (!till) throw new ForbiddenException(notATill);

    let counters = await this.tillCountersOf(till);
    if (target.counterId && !counters.some((counter) => counter.id === target.counterId)) {
      // Perhaps a counter added since they were read (kept TILL_CACHE_MS): read them once more.
      this.tillCounters.delete(till.id);
      counters = await this.tillCountersOf(till);
    }

    return await hospitalScopeStorage.run({ allowedHospitalIds: null }, async () => {
      const counterIds = counters.map((counter) => counter.id);
      const lookup = (id: string) => ({ select: { counterId: true }, where: { id } });

      // Named but empty: a route that acts on something must say what.
      const fields = ['billId', 'counterId', 'menuId', 'paymentId', 'shiftId'] as const;
      if (fields.some((field) => field in target && !target[field])) {
        throw new ForbiddenException(notTillsCounter);
      }

      // The counter it acts on: named, or that of its bill, shift or payment. What does not exist
      // at all is let through, for the route to answer its own 404 as it always did; what exists
      // but is another till's (or another location's) is refused.
      const record = target.billId
        ? await this.prisma.restaurantOrder.findFirst(lookup(target.billId))
        : target.shiftId
          ? await this.prisma.counterShift.findFirst(lookup(target.shiftId))
          : target.paymentId
            ? await this.prisma.onlinePayment.findFirst(lookup(target.paymentId))
            : null;
      const counterId = target.counterId ?? record?.counterId;
      if (counterId && !counterIds.includes(counterId)) {
        const exists =
          record ??
          (await this.prisma.counter.findFirst({ select: { id: true }, where: { id: counterId } }));
        if (exists) throw new ForbiddenException(notTillsCounter);
      }
      if (target.menuId) {
        const menu = await this.prisma.restaurantMenu.findFirst({
          select: { restaurantId: true },
          where: { id: target.menuId },
        });
        if (menu && !counters.some((counter) => counter.restaurantId === menu.restaurantId)) {
          throw new ForbiddenException(notTillsCounter);
        }
      }

      return { counterIds, posDeviceId: till.id };
    });
  }

  /**
   * The beds (and rooms) of the counter's location, as Rooms & tables holds them: a room order
   * at the till goes to one of these, as a bed QR's order does. A restaurant's tables are not.
   */
  async beds(counterId: string) {
    const counter = await this.findCounter(counterId);

    // ponytail: every bed at once (about 600 at the largest location), searched on the till.
    return this.prisma.room.findMany({
      orderBy: [{ roomName: 'asc' }, { bedId: 'asc' }],
      select: { bedId: true, id: true, roomName: true },
      take: 5000,
      where: {
        deletedAt: null,
        hospitalId: counter.hospitalId,
        isActive: true,
        restaurantId: null,
      },
    });
  }

  async findCounter(id: string, client: Client = this.prisma) {
    const counter = await client.counter.findFirst({
      select: counterSelect,
      where: {
        deletedAt: null,
        hospital: { deletedAt: null, isActive: true },
        id,
        isActive: true,
        restaurant: { deletedAt: null, isActive: true },
      },
    });

    if (!counter) {
      throw new NotFoundException('Counter not found, or it is switched off.');
    }

    return counter;
  }

  /**
   * The counter restaurant's menu for a channel: price for that channel, GST, food type,
   * category, whether it is on sale now, and the counter's stock (null when the counter does not
   * keep stock of it, e.g. tea made to order).
   *
   * `withInactive` (the guests' QR menu) also lists deactivated entries, never on sale, unless
   * the same item is on the menu in an active one.
   */
  async menu(query: PosMenuQueryDto, { withInactive = false } = {}) {
    const counter = await this.findCounter(query.counterId);
    const now = new Date();
    // In the restaurant's own order (Menu order screen); the QR page lists this menu too.
    const rows = await inMenuOrder(
      this.prisma,
      counter.restaurantId,
      await this.prisma.restaurantMenu.findMany({
        include: {
          category: { select: { categoryName: true, id: true, sortOrder: true } },
          item: {
            select: {
              isActive: true,
              itemCode: true,
              itemName: true,
              type: true,
            },
          },
        },
        orderBy: menuOrderBy,
        where: {
          deletedAt: null,
          ...sellableMenu,
          ...(withInactive ? { item: { deletedAt: null } } : { isActive: true }),
          restaurantId: counter.restaurantId,
          serveAt: { in: servedOn(query.channel) },
        },
      }),
    );
    const isActive = (menu: (typeof rows)[number]) => menu.isActive && menu.item.isActive;
    const activeItems = new Set(rows.filter(isActive).map((menu) => menu.itemId));
    const menus = rows.filter((menu) => isActive(menu) || !activeItems.has(menu.itemId));
    const itemIds = menus.map((menu) => menu.itemId);
    const { batches, held, stock } = await this.counterStock(
      counter.id,
      itemIds,
      this.prisma,
      await heldForReturn(this.prisma, counter.hospitalId, itemIds),
      await heldStock(this.prisma, counter.id, now),
    );
    const handoverWaiting = await isReviewWaiting(this.prisma, counter.id);

    return {
      counter,
      // The last day-end handover waits for its review: only MRP items sell until it is approved.
      handoverWaiting,
      items: menus.map((menu) => ({
        // Stock on hold for a return to the vendor: at the counter, not for sale.
        ...(held.get(menu.itemId) ? { held: held.get(menu.itemId) } : {}),
        // MRP items sell by the batch scanned off the pack (2026-12-04): the counter's batches.
        ...(menuItemType(menu) === ItemType.MRP ? { batches: batches.get(menu.itemId) ?? [] } : {}),
        itemType: menuItemType(menu),
        availableTimes: menu.availableTimes,
        category: menu.category,
        daysOfWeek: menu.daysOfWeek,
        foodType: menu.item.type,
        gstPercent: counter.hospital.gstApplicable ? toNumber(menu.gstPercent) : 0,
        id: menu.id,
        isAvailable: menu.isAvailable,
        isDiscountable: menu.isDiscountable,
        isGstInclusive: menu.isGstInclusive,
        isOnSale:
          isActive(menu) &&
          isOnSale(menu, now) &&
          !(handoverWaiting && menuItemType(menu) !== ItemType.MRP),
        itemCode: menu.item.itemCode,
        itemId: menu.itemId,
        itemName: menu.item.itemName,
        menuItemCode: menu.menuItemCode,
        preparationTimeMinutes: menu.preparationTimeMinutes,
        price: channelPrice(menu, query.channel),
        stock: stockOf(stock, menu.itemId, menuItemType(menu)),
      })),
    };
  }

  /**
   * What a counter has left to sell of each item, as the till's menu counts it: 0 for none, null
   * when it keeps no stock of it. The kiosk leaves the 0s off, so no guest pays for what the bill
   * would refuse, and stops a guest adding more than the rest (the user, 2026-12-09). Kitchen items
   * count as 0 while the counter's handover waits for its review.
   */
  async stockLeft(
    counter: { hospitalId: string; id: string },
    items: ReadonlyArray<{ itemId: string; itemType: ItemType | null }>,
  ): Promise<Map<string, number | null>> {
    const itemIds = [...new Set(items.map((item) => item.itemId))];
    const { stock } = await this.counterStock(
      counter.id,
      itemIds,
      this.prisma,
      await heldForReturn(this.prisma, counter.hospitalId, itemIds),
      await heldStock(this.prisma, counter.id, new Date()),
    );
    const handoverWaiting = await isReviewWaiting(this.prisma, counter.id);

    return new Map(
      items.map((item) => [
        item.itemId,
        handoverWaiting && item.itemType !== ItemType.MRP
          ? 0
          : stockOf(stock, item.itemId, item.itemType),
      ]),
    );
  }

  /**
   * Sellable (unexpired) stock per item at a counter; items it keeps no stock of are absent.
   * Batches `onHold` are left out of it and counted in `held` instead, and what open payments
   * hold (`forPayments`, by item) comes off it. `batches` lists every
   * batch the counter holds, earliest expiry first: the till matches a scanned pack against them
   * and shows the expired ones to send back to the store.
   */
  private async counterStock(
    counterId: string,
    itemIds: string[],
    client: Client,
    onHold = new Set<string>(),
    forPayments = new Map<string, number>(),
  ) {
    const today = siteToday();
    const rows = await client.stockBalance.findMany({
      orderBy: [{ expiryDate: { nulls: 'last', sort: 'asc' } }, { batchNumber: 'asc' }],
      select: { availableQty: true, batchNumber: true, expiryDate: true, itemId: true },
      where: {
        deletedAt: null,
        itemId: { in: itemIds },
        locationId: counterId,
        locationType: InventoryLocationType.COUNTER,
      },
    });
    const stock = new Map<string, number>();
    const held = new Map<string, number>();
    const batches = new Map<string, Map<string, CounterBatch>>();

    for (const row of rows) {
      const expired = Boolean(row.expiryDate && row.expiryDate < today);
      const qty = expired ? 0 : toNumber(row.availableQty);
      const onHoldHere = onHold.has(batchKey(row.itemId, row.batchNumber));
      stock.set(row.itemId, (stock.get(row.itemId) ?? 0) + (onHoldHere ? 0 : qty));
      if (onHoldHere && qty > 0) held.set(row.itemId, (held.get(row.itemId) ?? 0) + qty);

      if (row.batchNumber && toNumber(row.availableQty) > 0) {
        const expiryDate = row.expiryDate ? row.expiryDate.toISOString().slice(0, 10) : null;
        const ofItem = batches.get(row.itemId) ?? new Map<string, CounterBatch>();
        const key = `${row.batchNumber}|${expiryDate ?? ''}`;
        const batch = ofItem.get(key) ?? {
          batchNumber: row.batchNumber,
          expired,
          expiryDate,
          held: onHoldHere,
          qty: 0,
        };
        batch.qty += toNumber(row.availableQty);
        ofItem.set(key, batch);
        batches.set(row.itemId, ofItem);
      }
    }

    for (const [itemId, qty] of forPayments) {
      const onShelf = stock.get(itemId);
      if (onShelf !== undefined) stock.set(itemId, Math.max(0, onShelf - qty));
    }

    return {
      batches: new Map([...batches].map(([itemId, ofItem]) => [itemId, [...ofItem.values()]])),
      held,
      stock,
    };
  }

  async setAvailability(menuId: string, isAvailable: boolean, context: ActorContext) {
    return this.prisma.$transaction(async (tx) => {
      const menu = await tx.restaurantMenu.findFirst({
        select: { hospitalId: true, id: true, isAvailable: true },
        where: { deletedAt: null, id: menuId },
      });

      if (!menu) {
        throw new NotFoundException('Menu item not found.');
      }

      const updated = await tx.restaurantMenu.update({
        data: { isAvailable, updatedBy: context.actorId },
        select: { id: true, isAvailable: true },
        where: { id: menuId },
      });

      await this.auditLog.record(
        {
          action: 'UPDATE',
          actorId: context.actorId,
          entityId: menuId,
          entityName: 'restaurant_menus',
          hospitalId: menu.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { isAvailable },
          oldValue: { isAvailable: menu.isAvailable },
        },
        tx,
      );

      return updated;
    });
  }

  /**
   * Bills an order at a counter. Prices come from the menu, never the till; the counter's stock
   * is taken earliest expiry first; the bill number is the counter's next, so two tills never
   * share one. Sending the same clientOrderId again returns the bill already made.
   */
  /** Bills at a counter; `tillId` is the till (POS device) it was billed at. */
  async createOrder(dto: CreatePosOrderDto, context: ActorContext, tillId?: string) {
    this.assertMayBill(dto, context, true);

    const counter = await this.findCounter(dto.counterId);
    const clientOrderId = dto.clientOrderId.trim();
    const existing = await this.findByClientId(counter.id, clientOrderId);

    if (existing) {
      return this.detail(existing.id);
    }

    try {
      const id = await this.prisma.$transaction((tx) =>
        this.billOrder(tx, counter, clientOrderId, dto, context, tillId),
      );

      return await this.detail(id);
    } catch (error) {
      // A double tap that raced past the check above: the first one's bill is the answer.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.findByClientId(counter.id, clientOrderId);

        if (raced) {
          return this.detail(raced.id);
        }
      }

      throw error;
    }
  }

  /**
   * Operator access, as the previous system's operator master set it per person, and the rules
   * every bill keeps. `billing` false: a complimentary meal sent for approval, not billed now.
   */
  private assertMayBill(dto: CreatePosOrderDto, context: ActorContext, billing: boolean): void {
    // A table order is served at its table: one without it would be lost on the floor.
    if (dto.channel === OrderChannel.TABLE && !optionalText(dto.tableName)) {
      throw new BadRequestException('A table order needs its table.');
    }

    // Each kind of order is ticked per operator on their Operators record (2026-12-07).
    const access = (
      {
        [OrderChannel.COUNTER]: ['POS_COUNTER_ORDER', 'counter'],
        [OrderChannel.ROOM]: ['POS_ROOM_ORDER', 'room'],
        [OrderChannel.TABLE]: ['POS_TABLE_ORDER', 'table'],
      } as const
    )[dto.channel];

    if (access && !context.permissions?.includes(access[0])) {
      throw new ForbiddenException(`You do not have access to bill ${access[1]} orders.`);
    }

    // Pay later (the user, 2026-11-26): a room order billed now, its payment collected later.
    if (
      dto.paymentMode === PaymentMode.PAY_LATER &&
      (dto.channel !== OrderChannel.ROOM || dto.onlinePaymentId)
    ) {
      throw new BadRequestException('Pay later is for room orders only.');
    }
    // And a till's room order is nothing else (the user, 2026-12-29): whoever delivers it takes
    // the payment. A guest's own phone order (no one signed in) is already paid online.
    if (
      context.actorId &&
      dto.channel === OrderChannel.ROOM &&
      !dto.isComplimentary &&
      dto.paymentMode !== PaymentMode.PAY_LATER
    ) {
      throw new BadRequestException('Room orders are Pay later: the payment is taken at delivery.');
    }

    if (
      billing &&
      dto.isComplimentary &&
      !context.permissions?.includes('POS_COMPLIMENTARY_APPROVE') &&
      // Or one who may add it brings the approver's code (checked as it bills).
      !(context.permissions?.includes('POS_COMPLIMENTARY_ADD') && dto.approverToken)
    ) {
      throw new ForbiddenException('You cannot approve a complimentary meal.');
    }

    // Free means no payment: one taken anyway would be money no report or shift check expects.
    if (dto.isComplimentary && dto.onlinePaymentId) {
      throw new BadRequestException('A complimentary meal is free: it takes no payment.');
    }
  }

  /**
   * A complimentary meal from someone who may add one but not approve it (the user, 2026-12-07).
   * Checked and priced like a bill now, so an approval does not fail on what was wrong from the
   * start; billed, and so sent to the kitchen, only when an approver approves it. Sending the
   * same clientOrderId again returns the request already made.
   */
  async requestComplimentary(dto: CreatePosOrderDto, context: ActorContext, tillId?: string) {
    if (!dto.isComplimentary) {
      throw new BadRequestException('Only a complimentary meal is sent for approval.');
    }

    this.assertMayBill(dto, context, false);

    const reason = optionalText(dto.complimentaryReason);

    if (!reason || !context.actorId) {
      throw new BadRequestException('Say why the meal is complimentary.');
    }

    const counter = await this.findCounter(dto.counterId);
    const clientOrderId = dto.clientOrderId.trim();
    const sent = () =>
      this.prisma.complimentaryRequest.findUnique({
        where: { counterId_clientOrderId: { clientOrderId, counterId: counter.id } },
      });
    const existing = await sent();

    if (existing) {
      return this.complimentaryView(existing);
    }

    if (
      dto.approverId &&
      !(await this.complimentaryApprovers(counter.id)).some((user) => user.id === dto.approverId)
    ) {
      throw new BadRequestException('Pick an approver from the list.');
    }

    const { priced } = await this.quote(this.prisma, counter, dto, new Date());

    try {
      const created = await this.prisma.complimentaryRequest.create({
        data: {
          clientOrderId,
          counterId: counter.id,
          hospitalId: counter.hospitalId,
          items: priced.map(({ menu, quantity }) => ({ name: menu.item.itemName, quantity })),
          order: { ...dto, clientOrderId } as unknown as Prisma.InputJsonValue,
          reason,
          requestedBy: context.actorId,
          tillId: tillId ?? null,
        },
      });

      await this.auditLog.record({
        action: 'CREATE',
        actorId: context.actorId,
        entityId: created.id,
        entityName: 'complimentary_requests',
        hospitalId: counter.hospitalId,
        ipAddress: context.ipAddress,
        newValue: { items: created.items, reason },
      });

      return await this.complimentaryView(created);
    } catch (error) {
      const raced =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
          ? await sent()
          : null;

      if (raced) {
        return this.complimentaryView(raced);
      }

      throw error;
    }
  }

  /**
   * The till's Select approver (the old app, 2026-12-23): active users at the counter's location,
   * who hold POS_COMPLIMENTARY_APPROVE by role or by a tick of their
   * own, and have not had it taken away by one.
   */
  async complimentaryApprovers(counterId: string) {
    const { hospitalId } = await this.findCounter(counterId);
    const permission = { code: 'POS_COMPLIMENTARY_APPROVE', deletedAt: null };

    return this.prisma.user.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
      where: {
        AND: [
          {
            OR: [{ hospitalId }, { assignedHospitals: { some: { deletedAt: null, hospitalId } } }],
          },
          {
            OR: [
              {
                roles: {
                  some: {
                    deletedAt: null,
                    role: {
                      deletedAt: null,
                      permissions: { some: { deletedAt: null, permission } },
                    },
                  },
                },
              },
              { permissionOverrides: { some: { deletedAt: null, granted: true, permission } } },
            ],
          },
        ],
        deletedAt: null,
        permissionOverrides: { none: { deletedAt: null, granted: false, permission } },
        status: 'ACTIVE',
      },
    });
  }

  /**
   * The complimentary meals waiting for approval, and those decided in the last day (so the
   * sender sees what became of theirs), newest first. An approver sees everyone's at their
   * locations; anyone else only their own.
   */
  async listComplimentaryRequests(hospitalId: string | undefined, context: ActorContext) {
    const mayApprove = context.permissions?.includes('POS_COMPLIMENTARY_APPROVE');
    const rows = await this.prisma.complimentaryRequest.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      where: {
        OR: [
          { status: ComplimentaryRequestStatus.PENDING },
          { decidedAt: { gte: new Date(Date.now() - 86_400_000) } },
        ],
        ...(hospitalId ? { hospitalId } : {}),
        ...(mayApprove ? {} : { requestedBy: context.actorId ?? '' }),
      },
    });

    return this.complimentaryViews(rows);
  }

  /** Bills a waiting complimentary meal: the sender's bill, at their counter, in its open shift. */
  async approveComplimentary(id: string, context: ActorContext) {
    const request = await this.pendingComplimentary(id);
    const counter = await this.findCounter(request.counterId);
    const dto = request.order as unknown as CreatePosOrderDto;
    const orderId = await this.prisma.$transaction(async (tx) => {
      await this.decideComplimentary(tx, id, context, {
        status: ComplimentaryRequestStatus.APPROVED,
      });
      // As billed by the sender at their till: the approver only approves it.
      const billId = await this.billOrder(
        tx,
        counter,
        request.clientOrderId,
        { ...dto, approverId: context.actorId, isComplimentary: true, onlinePaymentId: undefined },
        { ...context, actorId: request.requestedBy },
        request.tillId ?? undefined,
      );

      await tx.complimentaryRequest.update({ data: { orderId: billId }, where: { id } });
      await this.auditLog.record(
        {
          action: 'APPROVE',
          actorId: context.actorId,
          entityId: id,
          entityName: 'complimentary_requests',
          hospitalId: request.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { orderId: billId },
        },
        tx,
      );

      return billId;
    });

    return this.detail(orderId);
  }

  async rejectComplimentary(id: string, reason: string, context: ActorContext) {
    const request = await this.pendingComplimentary(id);
    const rejectReason = reason.trim();

    await this.prisma.$transaction(async (tx) => {
      await this.decideComplimentary(tx, id, context, {
        rejectReason,
        status: ComplimentaryRequestStatus.REJECTED,
      });
      await this.auditLog.record(
        {
          action: 'REJECT',
          actorId: context.actorId,
          entityId: id,
          entityName: 'complimentary_requests',
          hospitalId: request.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { rejectReason },
        },
        tx,
      );
    });

    const [rejected] = await this.complimentaryViews([
      await this.prisma.complimentaryRequest.findUniqueOrThrow({ where: { id } }),
    ]);

    return rejected;
  }

  /** Read through the location scope: another location's request is not found. */
  private async pendingComplimentary(id: string) {
    const request = await this.prisma.complimentaryRequest.findFirst({ where: { id } });

    if (!request) {
      throw new NotFoundException('Complimentary meal not found.');
    }

    if (request.status !== ComplimentaryRequestStatus.PENDING) {
      throw new ConflictException('This complimentary meal has already been approved or rejected.');
    }

    return request;
  }

  /** Claims the decision: of two approvers deciding at once, only the first gets it. */
  private async decideComplimentary(
    tx: Prisma.TransactionClient,
    id: string,
    context: ActorContext,
    data: { rejectReason?: string; status: ComplimentaryRequestStatus },
  ) {
    const { count } = await tx.complimentaryRequest.updateMany({
      data: { ...data, decidedAt: new Date(), decidedBy: context.actorId },
      where: { id, status: ComplimentaryRequestStatus.PENDING },
    });

    if (count === 0) {
      throw new ConflictException('This complimentary meal has already been approved or rejected.');
    }
  }

  private async complimentaryView(row: ComplimentaryRequest) {
    const [view] = await this.complimentaryViews([row]);

    return view;
  }

  private async complimentaryViews(rows: ComplimentaryRequest[]) {
    const [names, counters] = await Promise.all([
      userNames(
        this.prisma,
        rows.flatMap((row) => [
          row.requestedBy,
          row.decidedBy,
          (row.order as { approverId?: string } | null)?.approverId ?? null,
        ]),
      ),
      this.prisma.counter.findMany({
        select: { id: true, restaurant: { select: { restaurantName: true } } },
        where: { id: { in: [...new Set(rows.map((row) => row.counterId))] } },
      }),
    ]);
    const restaurantOf = new Map(
      counters.map((counter) => [counter.id, counter.restaurant.restaurantName]),
    );

    return rows.map((row) => {
      const order = row.order as unknown as Partial<CreatePosOrderDto>;

      return {
        approver: order.approverId ? (names.get(order.approverId) ?? null) : null,
        channel: order.channel ?? OrderChannel.COUNTER,
        complimentaryFor: order.complimentaryFor ?? null,
        customerName: order.customerName ?? null,
        employeeCode: order.employeeCode ?? null,
        createdAt: row.createdAt,
        decidedAt: row.decidedAt,
        decidedBy: row.decidedBy ? (names.get(row.decidedBy) ?? null) : null,
        id: row.id,
        items: row.items as Array<{ name: string; quantity: number }>,
        orderId: row.orderId,
        reason: row.reason,
        rejectReason: row.rejectReason,
        requestedBy: names.get(row.requestedBy) ?? '',
        restaurantName: restaurantOf.get(row.counterId) ?? '',
        roomNumber: order.roomNumber ?? null,
        status: row.status,
      };
    });
  }

  private findByClientId(counterId: string, clientOrderId: string) {
    return this.prisma.restaurantOrder.findUnique({
      select: { id: true },
      where: { senderId_externalOrderId: { externalOrderId: clientOrderId, senderId: counterId } },
    });
  }

  /**
   * Prices a bill from the counter's menu: the channel's price, GST, the employee's discount on
   * discountable items, refusing what is not sold here or not on sale now. Billing and online
   * payments both use it, so a UPI payment is asked for exactly what the bill will come to.
   */
  private async quote(
    client: Client,
    counter: Awaited<ReturnType<PosService['findCounter']>>,
    dto: Pick<
      CreatePosOrderDto,
      'channel' | 'employeeCode' | 'isComplimentary' | 'lines' | 'onlinePaymentId'
    >,
    now: Date,
  ) {
    // Rooms are served only where In-room dining is on (the user, 2026-11-26): checked here, so
    // neither a bill nor an online payment for one (quoteBill) gets past it.
    if (dto.channel === OrderChannel.ROOM && !counter.restaurant.inRoomDiningEnabled) {
      throw new BadRequestException(
        `${counter.restaurant.restaurantName} does not take room orders: turn on In-room dining for it first.`,
      );
    }

    const menuIds = [...new Set(dto.lines.map((line) => line.menuId))];
    const menus = await client.restaurantMenu.findMany({
      include: {
        category: { select: { categoryName: true } },
        item: { select: { hsnCode: true, itemName: true } },
      },
      where: {
        deletedAt: null,
        id: { in: menuIds },
        isActive: true,
        ...sellableMenu,
        restaurantId: counter.restaurantId,
      },
    });
    const menuById = new Map(menus.map((menu) => [menu.id, menu]));
    // A price changed since the payment was started is not this bill's: it comes to what was paid.
    const payment = dto.onlinePaymentId
      ? await client.onlinePayment.findFirst({
          select: { quotedPrices: true },
          where: { counterId: counter.id, id: dto.onlinePaymentId },
        })
      : null;
    const quoted = (payment?.quotedPrices ?? null) as QuotedPrices | null;
    const quotedLines = new Map(
      quoted?.channel === dto.channel ? quoted.lines.map((line) => [line.menuId, line]) : [],
    );
    const served = servedOn(dto.channel);
    // A guest who has already paid still gets their order.
    const kitchenBlocked =
      !dto.onlinePaymentId &&
      menus.some((menu) => menuItemType(menu) !== ItemType.MRP) &&
      (await isReviewWaiting(client, counter.id));
    const isComplimentary = dto.isComplimentary === true;
    const employeeCode = optionalText(dto.employeeCode);
    // Checked on every bill; a complimentary meal is free anyway, so it takes no discount.
    const staff = employeeCode
      ? await this.employeeDiscount(counter, employeeCode, client, now)
      : undefined;
    const staffDiscount = staff && !isComplimentary ? staff.discountPercent : 0;

    const priced = dto.lines.map((line) => {
      const menu = menuById.get(line.menuId);

      if (!menu) {
        throw new BadRequestException('An item on this bill is not on this counter’s menu.');
      }

      const price = quotedLines.get(menu.id) ?? {
        gstPercent: counter.hospital.gstApplicable ? toNumber(menu.gstPercent) : 0,
        isDiscountable: menu.isDiscountable,
        isGstInclusive: menu.isGstInclusive,
        unitPrice: channelPrice(menu, dto.channel),
      };
      const { gstPercent, isDiscountable, isGstInclusive, unitPrice } = price;

      if (!served.includes(menu.serveAt) || unitPrice === null) {
        throw new BadRequestException(
          `${menu.item.itemName} is not sold for ${dto.channel === OrderChannel.ROOM ? 'rooms' : 'the counter'}.`,
        );
      }

      if (!isOnSale(menu, now)) {
        throw new BadRequestException(`${menu.item.itemName} is not available right now.`);
      }

      if (kitchenBlocked && menuItemType(menu) !== ItemType.MRP) {
        throw new BadRequestException(
          `${menu.item.itemName} is not available right now: the last shift’s handover is waiting for its review.`,
        );
      }

      return {
        discountPercent: isDiscountable ? staffDiscount : 0,
        gstPercent,
        isDiscountable,
        isGstInclusive,
        line,
        menu,
        quantity: line.quantity,
        unitPrice,
      };
    });
    const totals = priceBill(priced);

    return { employeeCode, isComplimentary, priced, staff, staffDiscount, totals };
  }

  /**
   * What a bill comes to now, for an online payment taken before it is made. The counter's stock
   * is checked by the rules the bill takes it by, so no one pays for what it cannot sell (a
   * `guest` is told in their own words), less what open payments hold. `held` is what the
   * payment then holds itself: the stock-kept items it sells; `prices`, kept on it, are its bill's.
   */
  async quoteBill(
    counter: Awaited<ReturnType<PosService['findCounter']>>,
    dto: Pick<CreatePosOrderDto, 'channel' | 'employeeCode' | 'lines'>,
    { client = this.prisma, guest = false }: { client?: Client; guest?: boolean } = {},
  ): Promise<{ held: StockHold[]; prices: QuotedPrices; totals: ReturnType<typeof priceBill> }> {
    const now = new Date();
    const { priced, totals } = await this.quote(client, counter, dto, now);
    const today = toDateOnly(siteBusinessDate(now));
    const dayClosed = await client.counterDayClose.findFirst({
      select: { id: true },
      where: { businessDate: today, counterId: counter.id },
    });
    // As the bill dates it: after the counter's day close, the next business day.
    const businessDate = dayClosed ? new Date(today.getTime() + 86_400_000) : today;
    const toTake = stockTakes(priced, false);
    const onHold = await heldForReturn(client, counter.hospitalId, [
      ...new Set([...toTake.values()].map((entry) => entry.itemId)),
    ]);
    // Open payments' holds, and this bill's own lines as they are checked: two lines of one item
    // (two batches at the till) need both their quantities.
    const forPayments = await heldStock(client, counter.id, now);
    const held = new Map<string, number>();

    for (const entry of toTake.values()) {
      const kept = await this.sellableStock(
        client,
        counter,
        entry,
        businessDate,
        onHold,
        forPayments,
        guest,
      );
      if (!kept) continue;
      forPayments.set(entry.itemId, (forPayments.get(entry.itemId) ?? 0) + entry.quantity);
      held.set(entry.itemId, (held.get(entry.itemId) ?? 0) + entry.quantity);
    }

    return {
      held: [...held].map(([itemId, quantity]) => ({ itemId, quantity })),
      prices: {
        channel: dto.channel,
        lines: priced.map(({ gstPercent, isDiscountable, isGstInclusive, menu, unitPrice }) => ({
          gstPercent,
          isDiscountable,
          isGstInclusive,
          menuId: menu.id,
          unitPrice,
        })),
      },
      totals,
    };
  }

  /**
   * Bills at a counter queue on its open shift's lock (createOrder). A payment setting stock aside
   * takes it too, so a bill and a payment never both count on the same last pack.
   */
  async lockCounterStock(tx: Prisma.TransactionClient, counterId: string) {
    const shift = await tx.counterShift.findFirst({
      select: { id: true },
      where: { counterId, status: CounterShiftStatus.OPEN },
    });
    if (shift) await lockRow(tx, 'counter_shifts', shift.id);
  }

  /**
   * The paid online payment a bill is made with: this counter's, unused, for its total. A guest's
   * QR or kiosk payment goes only on that order's own bill (`qr-<id>`, made by QrOrdersService):
   * otherwise a cashier knowing its id could book a cash sale of the same total as that UPI, keep
   * the cash, and leave the guest's order (or the refund owed for it) unbilled.
   */
  private async paidOnline(
    tx: Prisma.TransactionClient,
    counterId: string,
    id: string,
    grandTotal: number,
    clientOrderId: string,
  ) {
    const payment = await tx.onlinePayment.findFirst({
      include: { qrOrder: { select: { id: true } } },
      where: { counterId, id },
    });

    if (!payment) {
      throw new NotFoundException('This payment was not found at this counter.');
    }

    if (payment.qrOrder && clientOrderId !== `qr-${payment.qrOrder.id}`) {
      throw new ConflictException('This payment is for a guest’s QR order and pays only that.');
    }

    if (payment.status !== 'PAID') {
      throw new BadRequestException('This payment has not been received yet.');
    }

    if (payment.orderId) {
      throw new ConflictException('This payment is already on another bill.');
    }

    if (payment.refundedAt) {
      throw new ConflictException(
        'This payment was refunded to the guest, so no bill can take it. Take the payment again.',
      );
    }

    if (Math.abs(toNumber(payment.amount) - grandTotal) > 0.005) {
      throw new ConflictException(
        `₹${toNumber(payment.amount).toFixed(2)} was paid, but the bill now comes to ₹${grandTotal.toFixed(2)}. Put the bill back as it was, or take the difference another way.`,
      );
    }

    return payment;
  }

  /**
   * UPI or card taken away from the till's card machine (the till's "Other") is recorded only with
   * its transaction ID (the user, 2026-12-24). The server cannot check the ID itself: the shift's
   * reconciliation is what shows a wrong one.
   */
  private requireTransactionId(mode: PaymentMode | undefined, reference: string | undefined) {
    if ((mode === PaymentMode.UPI || mode === PaymentMode.CARD) && !optionalText(reference)) {
      throw new BadRequestException('Enter the transaction ID.');
    }
  }

  /** What a bill keeps of its restaurant, location, cashier and employee as it is made. */
  private async billedAs(
    client: Client,
    counter: { hospitalId: string; restaurantId: string },
    staff: { department: string | null; employeeName: string } | undefined,
    cashierId: string | undefined,
  ): Promise<BilledAs> {
    const { hospital, ...restaurant } = await client.restaurant.findUniqueOrThrow({
      select: { ...billedRestaurant, hospital: { select: billedHospital } },
      where: { id: counter.restaurantId },
    });
    const cashier = cashierId
      ? await client.user.findUnique({
          select: { employeeCode: true, name: true },
          where: { id: cashierId },
        })
      : null;

    return {
      cashier,
      employee: staff ? { department: staff.department ?? null, name: staff.employeeName } : null,
      hospital,
      restaurant,
    };
  }

  private async billOrder(
    tx: Prisma.TransactionClient,
    counter: Awaited<ReturnType<PosService['findCounter']>>,
    clientOrderId: string,
    dto: CreatePosOrderDto,
    context: ActorContext,
    tillId?: string,
  ): Promise<string> {
    const now = new Date();
    const today = toDateOnly(siteBusinessDate(now));
    const [openShift, dayClosed] = await Promise.all([
      tx.counterShift.findFirst({
        select: { id: true },
        where: { counterId: counter.id, status: CounterShiftStatus.OPEN },
      }),
      tx.counterDayClose.findFirst({
        select: { id: true },
        where: { businessDate: today, counterId: counter.id },
      }),
    ]);

    if (!openShift) {
      throw new BadRequestException('Open a shift at this counter before billing.');
    }

    // Ending a shift takes this lock to count it, so a bill cannot slip in as it closes.
    await lockRow(tx, 'counter_shifts', openShift.id);
    const shift = await tx.counterShift.findUniqueOrThrow({
      select: { id: true, status: true },
      where: { id: openShift.id },
    });

    if (shift.status !== CounterShiftStatus.OPEN) {
      throw new ConflictException('This shift has just ended. Open a new one and bill again.');
    }

    // Once the counter's day is closed, later bills belong to the next business day.
    const businessDate = dayClosed ? new Date(today.getTime() + 86_400_000) : today;
    const { employeeCode, isComplimentary, priced, staff, staffDiscount, totals } =
      await this.quote(tx, counter, dto, now);
    const online = dto.onlinePaymentId
      ? await this.paidOnline(tx, counter.id, dto.onlinePaymentId, totals.grandTotal, clientOrderId)
      : null;

    // A person at a till proves the staff discount with the employee's code; QR and kiosk orders
    // are billed with no actor, their guest's mobile having proved it. A payment started with the
    // discount was proved then: its bill uses that code up, however long the guest took to pay
    // (or the till to send the bill), so a paid guest is never refused for an expired code.
    if (staffDiscount > 0 && totals.discountTotal > 0 && context.actorId && employeeCode) {
      const proved =
        online?.staffDiscountOtpId &&
        (await useStaffDiscountOf(tx, online.staffDiscountOtpId, {
          employeeCode,
          restaurantId: counter.restaurantId,
        }));

      if (!proved) {
        await confirmStaffDiscount(
          tx,
          { employeeCode, restaurantId: counter.restaurantId, token: dto.employeeToken },
          true,
        );
      }
    }

    if (!online && !isComplimentary && totals.grandTotal > 0) {
      this.requireTransactionId(dto.paymentMode, dto.paymentReference);
    }

    const billedAs = await this.billedAs(tx, counter, staff, context.actorId);

    // Taking the location's next invoice number locks its row until the bill commits, so bills
    // at the location queue here: no two share a number, and the count below is exact. An
    // in-house consumption (complimentary) slip takes the next of its own series, IHC + prefix
    // (the user, 2026-12-03), so the tax invoices run unbroken. Both count from 1 each financial
    // year (the user, 2026-12-04), by the day the bill is issued: the first bill from 1 April
    // zeroes them. Their year only moves forward, so a server clock a moment behind takes the new
    // year's next number instead of reissuing one of the old year's.
    const where = { id: counter.hospitalId };
    const year = financialYear(today);
    await tx.hospital.updateMany({
      data: { billSequence: 0, ihcSequence: 0, sequenceYear: year },
      where: { ...where, OR: [{ sequenceYear: null }, { sequenceYear: { lt: year } }] },
    });
    const counts = await tx.hospital.update({
      data: isComplimentary
        ? { ihcSequence: { increment: 1 } }
        : { billSequence: { increment: 1 } },
      select: { billSequence: true, ihcSequence: true, sequenceYear: true },
      where,
    });
    const taken = isComplimentary ? counts.ihcSequence : counts.billSequence;
    // IHC (complimentary) and paid bills each count their own order numbers from #0001 a day,
    // as their bill numbers do (the user, 2026-12-27).
    const ordersToday = await tx.restaurantOrder.count({
      // By the counter that billed it: a QR order may move to another as it is accepted
      // (creditAccepter), and its number must not be given again.
      where: { businessDate, isComplimentary, senderId: counter.id, source: OrderSource.COUNTER },
    });
    // The short location code (the prefix without MAX, as the ERP unit), the financial year and
    // six digits (the user, 2026-12-04), within GST's 16 characters.
    const head = `${isComplimentary ? 'IHC' : ''}${erpUnit(counter.hospital)}`;

    // By the approver whose code the bill brings, used up with the bill so a failed bill leaves
    // it for the retry. Without one, only an approver may bill (a waiting request they approve).
    const approvedBy = !isComplimentary
      ? null
      : !dto.approverToken && context.permissions?.includes('POS_COMPLIMENTARY_APPROVE')
        ? (dto.approverId ?? context.actorId ?? null)
        : await useApproverCode(tx, {
            approverId: dto.approverId,
            restaurantId: counter.restaurantId,
            token: dto.approverToken,
          });

    const order = await tx.restaurantOrder.create({
      data: {
        bedNumber: optionalText(dto.bedNumber),
        billedAs: billedAs as unknown as Prisma.InputJsonObject,
        billNumber: billNumber(head, counts.sequenceYear ?? year, taken),
        businessDate,
        channel: dto.channel,
        complimentaryApprovedBy: approvedBy,
        complimentaryFor: isComplimentary ? (dto.complimentaryFor ?? null) : null,
        complimentaryReason: isComplimentary ? optionalText(dto.complimentaryReason) : null,
        counterId: counter.id,
        createdBy: context.actorId,
        posDeviceId: tillId ?? null,
        customerMobile: optionalText(dto.customerMobile) ?? online?.customerMobile ?? null,
        customerName: optionalText(dto.customerName) ?? online?.customerName ?? null,
        discountPercent: totals.discountTotal ? staffDiscount : null,
        discountTotal: totals.discountTotal,
        employeeCode,
        externalOrderId: clientOrderId,
        grandTotal: totals.grandTotal,
        gstTotal: totals.gstTotal,
        hospitalId: counter.hospitalId,
        instructions: optionalText(dto.instructions),
        isComplimentary,
        // The kitchen screen and the pickup board read this list.
        items: priced.map(({ line, menu }) => ({
          name: menu.item.itemName,
          quantity: line.quantity,
          ...(optionalText(line.note) ? { note: optionalText(line.note) } : {}),
        })),
        lines: {
          create: priced.map((entry, index) => {
            const { gstPercent, isDiscountable, isGstInclusive, line, menu, unitPrice } = entry;

            return {
              categoryName: menu.category?.categoryName ?? '',
              discountAmount: totals.lines[index]!.discountAmount,
              gstAmount: totals.lines[index]!.gstAmount,
              gstPercent,
              hsnCode: menu.item.hsnCode?.trim() || RESTAURANT_SERVICE_SAC,
              isDiscountable,
              isGstInclusive,
              itemId: menu.itemId,
              itemName: menu.item.itemName,
              lineTotal: totals.lines[index]!.lineTotal,
              menuItemCode: menu.menuItemCode,
              note: optionalText(line.note),
              quantity: line.quantity,
              restaurantMenuId: menu.id,
              taxableAmount: totals.lines[index]!.taxableAmount,
              unitPrice,
            };
          }),
        },
        orderNumber: String(ordersToday + 1).padStart(4, '0'),
        // Online payments are UPI, except a card taken on the counter's Pine Labs machine.
        paymentMode: online ? billModeOf(online) : isComplimentary ? null : dto.paymentMode,
        paymentReference: online
          ? online.paidReference
          : isComplimentary || dto.paymentMode === PaymentMode.PAY_LATER
            ? null
            : optionalText(dto.paymentReference),
        restaurantId: counter.restaurantId,
        roomNumber: optionalText(dto.roomNumber),
        roundOff: totals.roundOff,
        tableName: dto.channel === OrderChannel.TABLE ? optionalText(dto.tableName) : null,
        senderId: counter.id,
        shiftId: shift.id,
        source: OrderSource.COUNTER,
        // Billed at the till it goes straight to the kitchen (the user, 2026-12-24); a guest's QR
        // or kiosk order (no one signed in) waits for the POS operator to accept it.
        ...(context.actorId === undefined
          ? { status: OrderStatus.PLACED }
          : { acceptedAt: new Date(), status: OrderStatus.PREPARING }),
        subtotal: totals.subtotal,
      },
      select: { billNumber: true, id: true },
    });

    // A guest's own QR or kiosk order (no one signed in) cannot scan its packs.
    const toTake = stockTakes(priced, context.actorId !== undefined && counter.hospital.scanToSell);
    const onHold = await heldForReturn(tx, counter.hospitalId, [
      ...new Set([...toTake.values()].map((entry) => entry.itemId)),
    ]);
    // What open payments hold is not for this bill; the stock its own payment held is.
    const forPayments = await heldStock(tx, counter.id, now, dto.onlinePaymentId);

    for (const entry of toTake.values()) {
      await this.takeCounterStock(tx, counter, entry, order.id, businessDate, now, context, {
        forPayments,
        onHold,
      });
    }

    // The payment goes on this bill only, and only once: a second bill with it, or an admin
    // marking it refunded meanwhile, rolls this one back here.
    if (online) {
      const { count } = await tx.onlinePayment.updateMany({
        data: { orderId: order.id },
        where: { id: online.id, orderId: null, refundedAt: null },
      });

      if (count === 0) {
        throw new ConflictException(
          'This payment was just taken by another bill or refunded. Check the bill list.',
        );
      }
    }

    await this.auditLog.record(
      {
        action: 'CREATE',
        actorId: context.actorId,
        entityId: order.id,
        entityName: 'restaurant_orders',
        hospitalId: counter.hospitalId,
        ipAddress: context.ipAddress,
        newValue: { billNumber: order.billNumber, grandTotal: totals.grandTotal, isComplimentary },
      },
      tx,
    );

    return order.id;
  }

  /**
   * What the counter can sell of an entry now, by the rules every bill and every online payment
   * follow: earliest expiry first, skipping expired batches and batches on hold for a return to
   * the vendor. A line naming a batch (every MRP line billed at the till) is that batch only. A
   * counted item sells only from stock the counter holds; any other the counter keeps no stock
   * of (no balance rows at all) sells freely: null. What open payments hold (`forPayments`, by
   * item, whichever batch they take) is not for sale. Short of the quantity, refused; a `guest`
   * is told in their own words.
   */
  private async sellableStock(
    client: Client,
    counter: { id: string },
    entry: StockTake,
    businessDate: Date,
    onHold: Set<string>,
    forPayments: Map<string, number>,
    guest: boolean,
  ) {
    const { batchNumber, itemId } = entry;
    // Every batch of the item: a payment's hold is of the item, not of one batch.
    const all = await client.stockBalance.findMany({
      orderBy: [
        { expiryDate: { nulls: 'last', sort: 'asc' } },
        { businessDate: { nulls: 'last', sort: 'asc' } },
        { createdAt: 'asc' },
      ],
      where: {
        deletedAt: null,
        itemId,
        locationId: counter.id,
        locationType: InventoryLocationType.COUNTER,
      },
    });
    const balances = batchNumber
      ? all.filter(
          (balance) =>
            balance.batchNumber?.toLowerCase() === batchNumber.toLowerCase() &&
            (!entry.expiryDate ||
              balance.expiryDate?.getTime() === new Date(entry.expiryDate).getTime()),
        )
      : all;

    if (balances.length === 0 && batchNumber) {
      throw new BadRequestException(
        `Batch ${batchNumber} of ${entry.name} is not at this counter: sell only what is on its shelf.`,
      );
    }

    if (balances.length === 0 && !entry.counted) {
      return null;
    }

    const fresh = (balance: (typeof all)[number]) =>
      (!balance.expiryDate || balance.expiryDate >= businessDate) &&
      toNumber(balance.availableQty) > 0;
    const unexpired = balances.filter(fresh);
    const isHeld = (balance: { batchNumber: string | null }) =>
      onHold.has(batchKey(itemId, balance.batchNumber));
    const qtyOf = (list: typeof balances) =>
      list.reduce((sum, balance) => sum + toNumber(balance.availableQty), 0);
    const sellable = unexpired.filter((balance) => !isHeld(balance));
    // The item's own sellable stock, less what open payments hold of it.
    const ofItem = batchNumber
      ? qtyOf(all.filter((balance) => fresh(balance) && !isHeld(balance)))
      : qtyOf(sellable);
    const setAside = Math.min(forPayments.get(itemId) ?? 0, ofItem);
    const onHand = Math.min(qtyOf(sellable), ofItem - setAside);

    // A guest's QR or kiosk order, before it is paid: the counter's reasons are not theirs.
    if (guest && onHand < entry.quantity) {
      throw new BadRequestException(
        onHand === 0
          ? `${entry.name} is sold out right now. Please take it off your order.`
          : `Only ${onHand} ${entry.name} left right now. Please change your order.`,
      );
    }

    if (setAside > 0 && ofItem - setAside < entry.quantity) {
      const label = batchNumber ? `${entry.name} batch ${batchNumber}` : entry.name;

      throw new BadRequestException(
        `Only ${onHand} of ${label} can be sold at this counter: ${setAside} more ${setAside === 1 ? 'is' : 'are'} set aside for an online payment in progress. Take the rest off the bill.`,
      );
    }

    if (batchNumber && onHand < entry.quantity) {
      const label = `${entry.name} batch ${batchNumber}`;
      const expired = balances.find(
        (balance) =>
          balance.expiryDate &&
          balance.expiryDate < businessDate &&
          toNumber(balance.availableQty) > 0,
      );

      if (onHand === 0 && expired?.expiryDate) {
        throw new BadRequestException(
          `${label} expired on ${indiaDate(expired.expiryDate)}: do not sell it; return it to the store.`,
        );
      }

      if (onHand === 0 && unexpired.some(isHeld)) {
        throw new BadRequestException(
          `${label} is on hold for a return to the vendor: do not sell it.`,
        );
      }

      throw new BadRequestException(
        `Only ${onHand} of ${label} left at this counter; take the rest off the bill.`,
      );
    }

    if (onHand < entry.quantity) {
      const held = qtyOf(unexpired.filter(isHeld));

      throw new BadRequestException(
        held > 0
          ? `Only ${onHand} of ${entry.name} can be sold at this counter: ${held} more ${held === 1 ? 'is' : 'are'} on hold for a return to the vendor. Take the rest off the bill.`
          : `Only ${onHand} of ${entry.name} left at this counter; receive more stock or take it off the bill.`,
      );
    }

    return sellable;
  }

  /**
   * Takes `quantity` of an item from the counter's stock, earliest expiry first, by the rules of
   * sellableStock.
   */
  private async takeCounterStock(
    tx: Prisma.TransactionClient,
    counter: { hospitalId: string; id: string },
    entry: StockTake,
    orderId: string,
    businessDate: Date,
    now: Date,
    context: ActorContext,
    { forPayments, onHold }: { forPayments: Map<string, number>; onHold: Set<string> },
  ) {
    const { itemId } = entry;
    const sellable = await this.sellableStock(
      tx,
      counter,
      entry,
      businessDate,
      onHold,
      forPayments,
      false,
    );

    if (!sellable) {
      return;
    }

    let remaining = entry.quantity;

    for (const balance of sellable) {
      if (remaining <= 0) {
        break;
      }

      const take = Math.min(remaining, toNumber(balance.availableQty));
      const result = await tx.stockBalance.updateMany({
        data: {
          availableQty: { decrement: take },
          lastUpdatedOn: now,
          updatedBy: context.actorId,
        },
        where: { availableQty: { gte: take }, deletedAt: null, id: balance.id },
      });

      if (result.count !== 1) {
        throw new ConflictException(
          `${entry.name} was just sold at another till. Check the stock and bill again.`,
        );
      }

      // Read after the update: another till may have sold some since `balances` was read.
      const after = await tx.stockBalance.findUniqueOrThrow({
        select: { availableQty: true },
        where: { id: balance.id },
      });

      await tx.stockLedger.create({
        data: {
          balanceAfter: toNumber(after.availableQty),
          batchNumber: balance.batchNumber,
          businessDate,
          createdBy: context.actorId,
          expiryDate: balance.expiryDate,
          hospitalId: counter.hospitalId,
          itemId,
          itemType: balance.itemType,
          locationId: counter.id,
          locationType: InventoryLocationType.COUNTER,
          qtyIn: 0,
          qtyOut: take,
          referenceId: orderId,
          referenceType: StockReferenceType.ORDER,
          stockBalanceId: balance.id,
          transactionDateTime: now,
          transactionType: StockTransactionType.SALE_OUT,
          updatedBy: context.actorId,
        },
      });
      remaining -= take;
    }
  }

  /**
   * Who an Employee ID belongs to and the staff discount they get at this counter: their
   * best live Employee Discount rule at its restaurant, when the employee is eligible (0
   * otherwise). An ID that matches no active employee is refused.
   *
   * Staff get their discount at every Max location, not only their own, so the lookup reads past
   * the cashier's location limit; it returns only the name, type and eligibility.
   */
  async employeeDiscount(
    counter: { restaurantId: string },
    employeeCode: string,
    client: Client = this.prisma,
    now: Date = new Date(),
  ) {
    const employee = await hospitalScopeStorage.run(
      { allowedHospitalIds: null },
      async () =>
        await client.employee.findFirst({
          select: {
            department: true,
            eligibleForDiscount: true,
            employeeCode: true,
            employeeName: true,
            employmentType: true,
          },
          where: {
            deletedAt: null,
            employeeCode: { equals: employeeCode, mode: 'insensitive' },
            isActive: true,
          },
        }),
    );

    if (!employee) {
      throw new BadRequestException(`No active employee with ID ${employeeCode}.`);
    }

    // The restaurant's live Employee Discount rules are all that decides (nothing to switch on);
    // the best one on now applies (India time).
    const rules = employee.eligibleForDiscount
      ? await client.employeeDiscount.findMany({
          select: {
            daysOfWeek: true,
            discountPercent: true,
            employmentType: true,
            endTime: true,
            id: true,
            name: true,
            startTime: true,
          },
          where: { archivedAt: null, restaurantId: counter.restaurantId },
        })
      : [];
    const rule = bestDiscountRule(
      rules.map((entry) => ({ ...entry, discountPercent: toNumber(entry.discountPercent) })),
      employee.employmentType,
      now,
    );

    return {
      ...employee,
      discountName: rule?.name ?? null,
      discountPercent: rule?.discountPercent ?? 0,
    };
  }

  /** For the till: only what it shows the cashier (who, their type, the discount here). */
  async lookupEmployee(query: EmployeeLookupQueryDto) {
    const {
      department,
      discountName,
      discountPercent,
      employeeCode,
      employeeName,
      employmentType,
    } = await this.employeeDiscount(await this.findCounter(query.counterId), query.code.trim());

    return {
      department,
      discountName,
      discountPercent,
      employeeCode,
      employeeName,
      employmentType,
    };
  }

  /**
   * Takes a Pay later bill's payment at a till (the user, 2026-11-26): in cash, by a typed mode
   * where the counter takes none online, or with a gateway or card-machine payment made for it
   * (for its total). Once, at a counter of the bill's location, into that counter's open shift,
   * whose money counts it. The bill stays Pay later: the shift it was billed in took no money.
   */
  async collect(id: string, dto: CollectPaymentDto, context: ActorContext) {
    await this.prisma.$transaction(async (tx) => {
      const counter = await this.findCounter(dto.counterId, tx);
      const bill = await tx.restaurantOrder.findFirst({
        select: {
          collectedAt: true,
          grandTotal: true,
          hospitalId: true,
          paymentMode: true,
          status: true,
        },
        where: { id, source: OrderSource.COUNTER },
      });

      if (!bill) throw new NotFoundException('Bill not found.');
      if (bill.paymentMode !== PaymentMode.PAY_LATER) {
        throw new ConflictException('This bill was paid when it was made: nothing to collect.');
      }
      if (bill.status === OrderStatus.CANCELLED) {
        throw new ConflictException('This bill is cancelled: nothing to collect.');
      }
      if (bill.collectedAt)
        throw new ConflictException('This bill’s payment is already collected.');
      if (bill.hospitalId !== counter.hospitalId) {
        throw new ConflictException('Collect it at a till of the bill’s own location.');
      }
      if (!dto.onlinePaymentId && (!dto.paymentMode || dto.paymentMode === PaymentMode.PAY_LATER)) {
        throw new BadRequestException('Choose how the guest paid: cash, UPI, card or other.');
      }

      const openShift = await tx.counterShift.findFirst({
        select: { id: true },
        where: { counterId: counter.id, status: CounterShiftStatus.OPEN },
      });

      if (!openShift) {
        throw new BadRequestException('Open a shift at this counter before collecting a payment.');
      }
      // As a bill: ending the shift takes this lock to count it.
      await lockRow(tx, 'counter_shifts', openShift.id);

      const amount = toNumber(bill.grandTotal ?? 0);
      const online = dto.onlinePaymentId
        ? await this.paidOnline(tx, counter.id, dto.onlinePaymentId, amount, `collect-${id}`)
        : null;

      if (!online) this.requireTransactionId(dto.paymentMode, dto.paymentReference);

      const mode = online ? billModeOf(online) : dto.paymentMode!;
      const { count } = await tx.restaurantOrder.updateMany({
        data: {
          collectedAt: new Date(),
          collectedBy: context.actorId ?? null,
          collectedMode: mode,
          collectedReference: online
            ? online.paidReference
            : mode === PaymentMode.CASH
              ? null
              : (optionalText(dto.paymentReference) ?? null),
          collectedShiftId: openShift.id,
        },
        where: { collectedAt: null, id, status: { not: OrderStatus.CANCELLED } },
      });

      if (count === 0) {
        throw new ConflictException('Someone just collected or cancelled this bill. Refresh it.');
      }
      if (online) {
        // The payment is this bill's now: no other bill can be made with it. A bill made with it
        // meanwhile got there first, and nothing is collected.
        const linked = await tx.onlinePayment.updateMany({
          data: { orderId: id },
          where: { id: online.id, orderId: null, refundedAt: null },
        });

        if (linked.count === 0) {
          throw new ConflictException('This payment is already on another bill.');
        }
      }

      await this.auditLog.record(
        {
          action: 'PAYMENT_COLLECT',
          actorId: context.actorId,
          entityId: id,
          entityName: 'restaurant_orders',
          hospitalId: bill.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { amount, collectedMode: mode, collectedShiftId: openShift.id },
          summary: `Pay later payment of ${amount} collected by ${mode.toLowerCase()}`,
        },
        tx,
      );
    });

    return this.detail(id);
  }

  /**
   * Counts one print of a bill's invoice (or IHC slip) or KOT, and says which copy it is: the first
   * is the original, every later one prints marked DUPLICATE (the user, 2026-12-27).
   */
  async recordPrint(id: string, kind: 'INVOICE' | 'KOT', context: ActorContext) {
    // Read under the user's own locations first: a bill elsewhere is not found.
    const order = await this.prisma.restaurantOrder.findFirst({
      select: { billNumber: true, id: true },
      where: { id, source: OrderSource.COUNTER },
    });

    if (!order) throw new NotFoundException('Bill not found.');

    const field = kind === 'INVOICE' ? 'invoicePrints' : 'kotPrints';
    const saved = await this.prisma.restaurantOrder.update({
      data: { [field]: { increment: 1 } },
      select: { invoicePrints: true, kotPrints: true },
      where: { id },
    });
    const copy = saved[field];

    if (copy > 1) {
      await this.auditLog.record({
        action: 'BILL_DUPLICATE_PRINTED',
        actorId: context.actorId,
        entityId: id,
        entityName: 'restaurant_orders',
        ipAddress: context.ipAddress,
        newValue: { copy, kind },
      });
    }

    return { copy, invoicePrints: saved.invoicePrints, kotPrints: saved.kotPrints };
  }

  async detail(id: string) {
    const order = await this.prisma.restaurantOrder.findFirst({
      include: orderDetailInclude,
      where: { id, source: OrderSource.COUNTER },
    });

    if (!order) {
      throw new NotFoundException('Bill not found.');
    }

    const billedAs = billedAsOf(order);
    if (billedAs) {
      return { ...toOrderResponse(order, billedAs.cashier), employee: billedAs.employee };
    }

    // A bill made while this was being rolled out: today's names.
    const [cashier, employee] = await Promise.all([
      order.createdBy
        ? this.prisma.user.findUnique({
            select: { employeeCode: true, name: true },
            where: { id: order.createdBy },
          })
        : null,
      // Who ate it and their department: the IHC slip's customer. Any location's employee, as
      // when the bill was priced (employeeDiscount).
      order.employeeCode
        ? hospitalScopeStorage.run({ allowedHospitalIds: null }, () =>
            this.prisma.employee.findFirst({
              select: { department: true, employeeName: true },
              where: { employeeCode: { equals: order.employeeCode!, mode: 'insensitive' } },
            }),
          )
        : null,
    ]);

    return {
      ...toOrderResponse(order, cashier),
      employee: employee
        ? { department: employee.department ?? null, name: employee.employeeName }
        : null,
    };
  }

  /** Bills; from a till (`tillCounterIds`), only those of its own counters. */
  async list(query: ListPosOrdersQueryDto, tillCounterIds?: string[]) {
    const { limit, page } = getPagination(query);
    const search = query.search?.trim();
    const where: Prisma.RestaurantOrderWhereInput = {
      ...(tillCounterIds ? { AND: [{ counterId: { in: tillCounterIds } }] } : {}),
      source: OrderSource.COUNTER,
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.restaurantId ? { restaurantId: query.restaurantId } : {}),
      ...(query.counterId ? { counterId: query.counterId } : {}),
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.paymentMode ? { paymentMode: query.paymentMode } : {}),
      ...(query.paymentDue
        ? {
            collectedAt: null,
            paymentMode: PaymentMode.PAY_LATER,
            status: { not: OrderStatus.CANCELLED },
          }
        : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.isComplimentary !== undefined ? { isComplimentary: query.isComplimentary } : {}),
      ...(query.from || query.to
        ? {
            businessDate: {
              ...(query.from ? { gte: toDateOnly(query.from) } : {}),
              ...(query.to ? { lte: toDateOnly(query.to) } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { billNumber: { contains: search, mode: 'insensitive' } },
              { customerMobile: { contains: search } },
              { customerName: { contains: search, mode: 'insensitive' } },
              { employeeCode: { contains: search, mode: 'insensitive' } },
              { orderNumber: { contains: search, mode: 'insensitive' } },
              { roomNumber: { contains: search, mode: 'insensitive' } },
              { tableName: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    // The tabs (all, cancelled, complimentary) at once: the other filters (the Complimentary
    // screen keeps its own), whichever status tab is open.
    const untabbed = { ...where, status: undefined };
    const [orders, total, byStatus, complimentaryCount] = await Promise.all([
      this.prisma.restaurantOrder.findMany({
        orderBy: getOrderBy(query, 'placedAt'),
        select: {
          _count: { select: { lines: true } },
          billedAs: true,
          billNumber: true,
          businessDate: true,
          cancelReason: true,
          channel: true,
          complimentaryReason: true,
          counter: { select: { counterCode: true, counterName: true, id: true } },
          customerMobile: true,
          customerName: true,
          employeeCode: true,
          grandTotal: true,
          discountPercent: true,
          discountTotal: true,
          gstTotal: true,
          id: true,
          instructions: true,
          isComplimentary: true,
          items: true,
          orderNumber: true,
          paymentMode: true,
          paymentReference: true,
          // A Pay later bill: due until a till collects it.
          collectedAt: true,
          collectedMode: true,
          placedAt: true,
          restaurant: { select: { id: true, restaurantName: true } },
          roomNumber: true,
          status: true,
          subtotal: true,
          tableName: true,
        },
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.prisma.restaurantOrder.count({ where }),
      query.statusCounts
        ? this.prisma.restaurantOrder.groupBy({
            _count: { _all: true },
            by: ['status'],
            where: untabbed,
          })
        : undefined,
      query.statusCounts
        ? this.prisma.restaurantOrder.count({ where: { ...untabbed, isComplimentary: true } })
        : undefined,
    ]);

    return {
      items: orders.map(
        ({
          _count,
          billedAs,
          discountPercent,
          discountTotal,
          grandTotal,
          gstTotal,
          items,
          subtotal,
          ...order
        }) => ({
          ...order,
          discountPercent: money(discountPercent),
          discountTotal: money(discountTotal) ?? 0,
          grandTotal: money(grandTotal),
          gstTotal: money(gstTotal),
          // [{ name, quantity, note? }], as the kitchen sees them.
          items,
          itemCount: itemCount(items),
          lineCount: _count.lines,
          restaurant: {
            ...order.restaurant,
            restaurantName:
              billedAsOf({ billedAs })?.restaurant.restaurantName ??
              order.restaurant.restaurantName,
          },
          subtotal: money(subtotal),
        }),
      ),
      meta: {
        ...getPageMeta(page, limit, total),
        ...(byStatus ? { complimentaryCount, statusCounts: toStatusCounts(byStatus) } : {}),
      },
    };
  }

  /**
   * Per item at a counter for a business day: stock received, stock sold (less cancelled bills)
   * and what is sellable now. Every item on the restaurant's menu is listed, zeros included, so
   * the cashier sees at a glance what has not come in.
   */
  async stockSummary(query: PosSummaryQueryDto) {
    const counter = await this.findCounter(query.counterId);
    const date = query.date ?? siteBusinessDate(new Date());
    const [menus, movements] = await Promise.all([
      this.prisma.restaurantMenu.findMany({
        select: { item: { select: { id: true, itemCode: true, itemName: true } } },
        where: { deletedAt: null, isActive: true, restaurantId: counter.restaurantId },
      }),
      this.prisma.stockLedger.groupBy({
        _sum: { qtyIn: true, qtyOut: true },
        by: ['itemId', 'transactionType'],
        where: {
          businessDate: toDateOnly(date),
          deletedAt: null,
          locationId: counter.id,
          locationType: InventoryLocationType.COUNTER,
        },
      }),
    ]);
    const stocked = await this.prisma.stockBalance.findMany({
      distinct: ['itemId'],
      select: { item: { select: { id: true, itemCode: true, itemName: true } } },
      where: {
        deletedAt: null,
        locationId: counter.id,
        locationType: InventoryLocationType.COUNTER,
      },
    });
    const items = new Map([...menus, ...stocked].map(({ item }) => [item.id, item] as const));
    const { stock: available } = await this.counterStock(
      counter.id,
      [...items.keys()],
      this.prisma,
    );
    const moved = (itemId: string, type: StockTransactionType, field: 'qtyIn' | 'qtyOut') =>
      toNumber(
        movements.find((row) => row.itemId === itemId && row.transactionType === type)?._sum[
          field
        ] ?? 0,
      );

    return {
      counter,
      date,
      items: [...items.values()]
        .map((item) => ({
          available: available.get(item.id) ?? 0,
          consumed:
            moved(item.id, StockTransactionType.SALE_OUT, 'qtyOut') -
            moved(item.id, StockTransactionType.SALE_CANCEL_IN, 'qtyIn'),
          isTracked: available.has(item.id),
          itemCode: item.itemCode,
          itemId: item.id,
          itemName: item.itemName,
          received: moved(item.id, StockTransactionType.COUNTER_RECEIVE_IN, 'qtyIn'),
        }))
        .sort((a, b) => a.itemName.localeCompare(b.itemName)),
    };
  }

  /**
   * A counter's takings for a business day (by payment mode, complimentary and cancelled), its
   * shifts that day, and who closed the day, once closed.
   */
  async summary(query: PosSummaryQueryDto) {
    const counter = await this.findCounter(query.counterId);
    const date = query.date?.slice(0, 10) ?? siteBusinessDate(new Date());
    const [orders, shifts, dayClose] = await Promise.all([
      this.prisma.restaurantOrder.findMany({
        select: { grandTotal: true, isComplimentary: true, paymentMode: true, status: true },
        where: {
          businessDate: toDateOnly(date),
          counterId: counter.id,
          source: OrderSource.COUNTER,
        },
      }),
      shiftsOn(this.prisma, counter.id, date),
      this.prisma.counterDayClose.findFirst({
        select: { closedAt: true, closedBy: true },
        where: { businessDate: toDateOnly(date), counterId: counter.id },
      }),
    ]);
    const names = await userNames(this.prisma, [dayClose?.closedBy ?? null]);

    return {
      ...tally(orders),
      counter,
      date,
      dayClose: dayClose
        ? {
            closedAt: dayClose.closedAt,
            closedByName: dayClose.closedBy ? (names.get(dayClose.closedBy) ?? null) : null,
          }
        : null,
      shifts,
    };
  }

  /**
   * Cancels a bill and puts what it took back into the counter's stock. A bill the kitchen has
   * already handed over can still be cancelled (a refund), but only once. While its shift is
   * open the cashier may fix a mistake; once the shift has ended (its cash counted), only someone
   * who may close the counter's day (POS_DAY_CLOSE, a manager or admin) may cancel it.
   */
  async cancel(id: string, dto: CancelPosOrderDto, context: ActorContext) {
    await this.prisma.$transaction(async (tx) => {
      const found = await tx.restaurantOrder.findFirst({
        select: countedSelect,
        where: { id, source: OrderSource.COUNTER },
      });

      if (!found) {
        throw new NotFoundException('Bill not found.');
      }

      // Taken before the checks below, so a day close, a shift's end or its approval racing this
      // cancel lands first, and is seen, or after it.
      const order = await lockBill(tx, found);
      const final = await billFinality(tx, order);

      // A closed day's takings are final, as are a day sent to the ERP and an approved shift's
      // money (the shift it was billed in, and the one a Pay later payment was collected in).
      if (final.dayClosed) {
        throw new ConflictException(
          'This bill’s day is closed at its counter, so it can no longer be cancelled.',
        );
      }

      if (final.erpSent) {
        throw new ConflictException(
          'This bill’s day has been sent to the ERP, so it can no longer be cancelled.',
        );
      }

      if (final.shiftApproved) {
        throw new ConflictException(
          'This bill’s shift is approved, so it can no longer be cancelled.',
        );
      }

      // A bill from before shifts has none: counted, as an ended shift's.
      const shift = order.shiftId
        ? await tx.counterShift.findUnique({
            select: { status: true },
            where: { id: order.shiftId },
          })
        : null;

      if (
        shift?.status !== CounterShiftStatus.OPEN &&
        !context.permissions?.includes('POS_DAY_CLOSE')
      ) {
        throw new ForbiddenException(
          'This bill’s shift has ended and its cash is counted. Ask a manager who closes the day to cancel it.',
        );
      }

      const refused = tillCancelRefusal(order.status);

      if (refused) {
        throw new ConflictException(refused);
      }

      await this.cancelLocked(tx, order, dto.reason.trim(), context);
    });

    return this.detail(id);
  }

  /**
   * What an order still has out of the counter's stock, by the row it was sold from: what was put
   * back since (packs swapped for another batch) is taken off its batch.
   */
  private async soldFrom(client: Client, orderId: string) {
    const rows = await client.stockLedger.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      where: {
        deletedAt: null,
        referenceId: orderId,
        referenceType: StockReferenceType.ORDER,
        transactionType: {
          in: [StockTransactionType.SALE_OUT, StockTransactionType.SALE_CANCEL_IN],
        },
      },
    });
    const back = new Map<string, number>();

    for (const row of rows) {
      const key = packKey(row);
      back.set(key, (back.get(key) ?? 0) + toNumber(row.qtyIn));
    }

    return rows.flatMap((entry) => {
      const key = packKey(entry);
      const returned = Math.min(back.get(key) ?? 0, toNumber(entry.qtyOut));
      const left = toNumber(entry.qtyOut) - returned;
      back.set(key, (back.get(key) ?? 0) - returned);
      return left > 0 ? [{ entry, left }] : [];
    });
  }

  /**
   * A guest's QR order is the sale of the operator who accepts it (the user, 2026-12-29): the bill
   * takes their name and moves to their open shift at the restaurant, with the stock it sold, so
   * their handover sheet shows it. An item their counter is short of stays off the shelf it came
   * from, as does everything once that shift has ended (its stock is counted and handed over).
   * With no shift of their own open there, only the name. Runs in the accept's own transaction,
   * before it touches the bill: the locks go counters, shifts, bill, as everywhere.
   */
  async creditAccepter(tx: Prisma.TransactionClient, id: string, context: ActorContext) {
    const { actorId } = context;
    // Someone who only cooks (a Kitchen Operator) makes no sales.
    if (!actorId || !context.permissions?.includes('POS_ORDER_CREATE')) return;

    const found = await tx.restaurantOrder.findFirst({
      select: { ...countedSelect, billedAs: true },
      where: {
        createdBy: null,
        id,
        qrOrder: { is: { source: GuestOrderSource.QR } },
        source: OrderSource.COUNTER,
        status: OrderStatus.PLACED,
      },
    });
    if (!found?.counterId) return;

    const mine = await tx.counterShift.findFirst({
      orderBy: { openedAt: 'desc' },
      select: { counterId: true, id: true },
      where: {
        counter: { restaurantId: found.restaurantId },
        openedBy: actorId,
        status: CounterShiftStatus.OPEN,
      },
    });

    // Both sides in one order, so two operators accepting each other's never wait on each other.
    for (const counterId of [...new Set([found.counterId, mine?.counterId])].sort()) {
      if (counterId) await lockRow(tx, 'counters', counterId);
    }
    for (const shiftId of [...new Set([found.shiftId, mine?.id])].sort()) {
      if (shiftId) await lockRow(tx, 'counter_shifts', shiftId);
    }
    const order = await lockBill(tx, found);
    // Accepted or cancelled meanwhile: the accept itself says so.
    if (order.status !== OrderStatus.PLACED) return;

    const final = await billFinality(tx, order);
    const open = await tx.counterShift.findMany({
      select: { id: true },
      where: {
        id: { in: [order.shiftId, mine?.id].filter((shift): shift is string => Boolean(shift)) },
        status: CounterShiftStatus.OPEN,
      },
    });
    const isOpen = (shiftId: string | null) => open.some((shift) => shift.id === shiftId);
    const to =
      mine &&
      mine.id !== order.shiftId &&
      isOpen(mine.id) &&
      !final.dayClosed &&
      !final.erpSent &&
      !final.shiftApproved
        ? mine
        : null;

    if (to && to.counterId !== order.counterId && isOpen(order.shiftId)) {
      await this.moveSoldStock(tx, order, to.counterId, context);
    }

    const cashier = await tx.user.findUnique({
      select: { employeeCode: true, name: true },
      where: { id: actorId },
    });
    const billedAs = billedAsOf(found);
    await tx.restaurantOrder.update({
      data: {
        ...(billedAs ? { billedAs: { ...billedAs, cashier } } : {}),
        ...(to ? { counterId: to.counterId, shiftId: to.id } : {}),
        createdBy: actorId,
      },
      where: { id },
    });

    if (!to) return;
    // The shift (and day) it left, if ended, and the one it joined, count it afresh.
    await recountFrozen(tx, order);
    await recountFrozen(tx, { ...order, counterId: to.counterId, shiftId: to.id });
    await this.auditLog.record(
      {
        action: 'ORDER_SALE_MOVED',
        actorId,
        entityId: id,
        entityName: 'restaurant_orders',
        hospitalId: order.hospitalId,
        ipAddress: context.ipAddress,
        newValue: { counterId: to.counterId, shiftId: to.id },
        oldValue: { counterId: order.counterId, shiftId: order.shiftId },
      },
      tx,
    );
  }

  /** What a bill sold comes off `counterId`'s shelf instead: each item it has enough of. */
  private async moveSoldStock(
    tx: Prisma.TransactionClient,
    order: CountedBill,
    counterId: string,
    context: ActorContext,
  ) {
    const now = new Date();
    const businessDate = toDateOnly(siteBusinessDate(now));
    const counter = { hospitalId: order.hospitalId, id: counterId };
    const sold = await this.soldFrom(tx, order.id);
    const itemIds = [...new Set(sold.map(({ entry }) => entry.itemId))];
    const forPayments = await heldStock(tx, counterId, now);
    const onHold = await heldForReturn(tx, order.hospitalId, itemIds);
    // Yesterday's leftovers there wait for their review: not to be sold from.
    const reviewing = await isReviewWaiting(tx, counterId);

    for (const itemId of itemIds) {
      const rows = sold.filter(({ entry }) => entry.itemId === itemId);
      if (reviewing && rows.some(({ entry }) => entry.itemType !== ItemType.MRP)) continue;

      const take: StockTake = {
        batchNumber: null,
        counted: true,
        expiryDate: null,
        itemId,
        name: '',
        quantity: rows.reduce((sum, { left }) => sum + left, 0),
      };
      try {
        // Asked first: it refuses, having changed nothing, when the counter is short.
        await this.sellableStock(tx, counter, take, businessDate, onHold, forPayments, false);
      } catch (error) {
        if (error instanceof BadRequestException) continue;
        throw error;
      }
      await this.takeCounterStock(tx, counter, take, order.id, businessDate, now, context, {
        forPayments,
        onHold,
      });
      for (const { entry, left } of rows) {
        await this.putBack(tx, order.id, entry, left, 'Accepted at another till', now, context);
      }
    }
  }

  /** Puts `qty` of what a sale took back on the counter, on its own batch, and records it. */
  private async putBack(
    tx: Prisma.TransactionClient,
    orderId: string,
    entry: StockLedger,
    qty: number,
    remarks: string,
    now: Date,
    context: ActorContext,
  ) {
    // Back on the row the sale took it from. A sale from before sales kept their row
    // (2026-11-23) finds it again by batch and expiry, oldest business day first, as sales
    // take stock.
    const balanceId =
      entry.stockBalanceId ??
      (
        await tx.stockBalance.findFirst({
          orderBy: { businessDate: { nulls: 'last', sort: 'asc' } },
          select: { id: true },
          where: {
            batchNumber: entry.batchNumber,
            deletedAt: null,
            expiryDate: entry.expiryDate,
            itemId: entry.itemId,
            locationId: entry.locationId,
            locationType: entry.locationType,
          },
        })
      )?.id;
    const restored = balanceId
      ? await tx.stockBalance.update({
          data: {
            availableQty: { increment: qty },
            lastUpdatedOn: now,
            updatedBy: context.actorId,
          },
          where: { id: balanceId },
        })
      : await addStock(
          tx,
          {
            batchNumber: entry.batchNumber,
            businessDate: null,
            expiryDate: entry.expiryDate,
            hospitalId: entry.hospitalId,
            itemId: entry.itemId,
            itemType: entry.itemType,
            locationId: entry.locationId,
            locationType: entry.locationType,
          },
          qty,
          context.actorId,
        );

    await tx.stockLedger.create({
      data: {
        balanceAfter: toNumber(restored.availableQty),
        batchNumber: entry.batchNumber,
        businessDate: toDateOnly(siteBusinessDate(now)),
        createdBy: context.actorId,
        expiryDate: entry.expiryDate,
        hospitalId: entry.hospitalId,
        itemId: entry.itemId,
        itemType: entry.itemType,
        locationId: entry.locationId,
        locationType: entry.locationType,
        qtyIn: qty,
        qtyOut: 0,
        referenceId: orderId,
        referenceType: StockReferenceType.ORDER,
        remarks,
        stockBalanceId: restored.id,
        transactionDateTime: now,
        transactionType: StockTransactionType.SALE_CANCEL_IN,
        updatedBy: context.actorId,
      },
    });
  }

  /** A guest's bill (QR or kiosk) and how many of each MRP item it sold. */
  private async guestPacks(client: Client, id: string) {
    const bill = await client.restaurantOrder.findFirst({
      select: {
        ...countedSelect,
        lines: {
          select: {
            itemId: true,
            itemName: true,
            quantity: true,
            restaurantMenu: {
              select: { itemType: true, storeId: true },
            },
          },
        },
      },
      where: { id, qrOrder: { isNot: null }, source: OrderSource.COUNTER },
    });

    if (!bill?.counterId) throw new NotFoundException('Order not found.');

    const items = new Map<string, { itemId: string; itemName: string; quantity: number }>();
    for (const line of bill.lines) {
      if (menuItemType(line.restaurantMenu) !== ItemType.MRP) continue;
      const found = items.get(line.itemId);
      if (found) found.quantity += line.quantity;
      else {
        items.set(line.itemId, {
          itemId: line.itemId,
          itemName: line.itemName,
          quantity: line.quantity,
        });
      }
    }

    return { bill, counterId: bill.counterId, items };
  }

  /**
   * The packs of a guest's order, for staff to scan as they hand them over: nobody scanned them
   * when it was ordered, so the bill took the earliest batch. Each item with the batches it may be
   * (the counter's, and those the bill took).
   */
  async orderPacks(id: string) {
    const { bill, counterId, items } = await this.guestPacks(this.prisma, id);
    const itemIds = [...items.keys()];
    const [{ batches }, sold] = await Promise.all([
      this.counterStock(
        counterId,
        itemIds,
        this.prisma,
        await heldForReturn(this.prisma, bill.hospitalId, itemIds),
      ),
      this.soldFrom(this.prisma, id),
    ]);

    return [...items.values()].map((item) => {
      const list = (batches.get(item.itemId) ?? []).map((batch) => ({ ...batch }));

      for (const { entry, left } of sold) {
        if (entry.itemId !== item.itemId || !entry.batchNumber) continue;
        const expiryDate = entry.expiryDate?.toISOString().slice(0, 10) ?? null;
        const batch = list.find(
          (row) => row.batchNumber === entry.batchNumber && row.expiryDate === expiryDate,
        );
        if (batch) batch.qty += left;
        else {
          list.push({
            batchNumber: entry.batchNumber,
            expired: false,
            expiryDate,
            held: false,
            qty: left,
          });
        }
      }

      return { ...item, batches: list };
    });
  }

  /**
   * The packs actually handed over for a guest's order: the batches the bill took and they did not
   * get go back, the ones they got come off. The bill, its money and each item's count stay.
   */
  async setOrderPacks(id: string, dto: SetOrderPacksDto, context: ActorContext) {
    await this.prisma.$transaction(async (tx) => {
      const { bill, counterId, items } = await this.guestPacks(tx, id);
      const order = await lockBill(tx, bill);

      if (order.status === OrderStatus.CANCELLED) {
        throw new ConflictException('This order is cancelled: its packs are back in stock.');
      }

      const given = new Map<string, { expiryDate: string | null; pack: OrderPackDto }>();
      const perItem = new Map<string, number>();
      for (const pack of dto.packs) {
        const expiryDate = pack.expiryDate ?? null;
        const key = packKey({
          batchNumber: pack.batchNumber,
          expiryDate: expiryDate ? new Date(expiryDate) : null,
          itemId: pack.itemId,
        });
        const quantity = (given.get(key)?.pack.quantity ?? 0) + pack.quantity;
        given.set(key, { expiryDate, pack: { ...pack, quantity } });
        perItem.set(pack.itemId, (perItem.get(pack.itemId) ?? 0) + pack.quantity);
      }
      for (const item of items.values()) {
        if (perItem.get(item.itemId) !== item.quantity) {
          throw new BadRequestException(
            `Scan all ${item.quantity} of ${item.itemName} on this order, no more and no less.`,
          );
        }
      }
      if (perItem.size !== items.size) {
        throw new BadRequestException('A pack scanned is not on this order.');
      }

      const now = new Date();
      // What is still to come off once the packs already on the bill are counted.
      const toTake = new Map([...given].map(([key, { pack }]) => [key, pack.quantity]));

      for (const { entry, left } of await this.soldFrom(tx, id)) {
        if (!items.has(entry.itemId)) continue;
        const key = packKey(entry);
        const kept = Math.min(left, toTake.get(key) ?? 0);
        toTake.set(key, (toTake.get(key) ?? 0) - kept);
        if (left > kept) {
          await this.putBack(tx, id, entry, left - kept, 'Another batch was given', now, context);
        }
      }

      const itemIds = [...items.keys()];
      const rules = {
        forPayments: await heldStock(tx, counterId, now),
        onHold: await heldForReturn(tx, bill.hospitalId, itemIds),
      };
      for (const [key, { expiryDate, pack }] of given) {
        const quantity = toTake.get(key) ?? 0;
        if (quantity <= 0) continue;
        await this.takeCounterStock(
          tx,
          { hospitalId: bill.hospitalId, id: counterId },
          {
            batchNumber: pack.batchNumber,
            counted: true,
            expiryDate,
            itemId: pack.itemId,
            name: items.get(pack.itemId)!.itemName,
            quantity,
          },
          id,
          toDateOnly(siteBusinessDate(now)),
          now,
          context,
          rules,
        );
      }

      await this.auditLog.record(
        {
          action: 'ORDER_PACKS',
          actorId: context.actorId,
          entityId: id,
          entityName: 'restaurant_orders',
          hospitalId: bill.hospitalId,
          ipAddress: context.ipAddress,
          newValue: { packs: [...given.values()].map(({ pack }) => ({ ...pack })) },
        },
        tx,
      );
    });

    return this.orderPacks(id);
  }

  /**
   * A guest cancels their own paid order's bill: only while the kitchen has not accepted it, and
   * false once it has. Its stock goes back by batch, as any cancel's does.
   */
  async cancelByGuest(id: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.restaurantOrder.findUnique({ select: countedSelect, where: { id } });
      if (!found) return false;

      const order = await lockBill(tx, found);
      const final = await billFinality(tx, order);
      // The kitchen's accept takes no lock here, so the bill's own row (locked above) decides.
      if (
        order.status !== OrderStatus.PLACED ||
        final.dayClosed ||
        final.erpSent ||
        final.shiftApproved
      ) {
        return false;
      }

      await this.cancelLocked(tx, order, 'Cancelled by the guest', {});
      return true;
    });
  }

  /**
   * The cancel itself, once a caller has checked who may and when, under lockBill: the stock back
   * on the counter, the bill cancelled, a guest's QR order told, the frozen figures counted again.
   * The till's (cancel above) and Order amendments' (order-reports cancel).
   */
  async cancelLocked(
    tx: Prisma.TransactionClient,
    order: CountedBill,
    reason: string,
    context: ActorContext,
  ) {
    const { id } = order;
    const now = new Date();

    for (const { entry, left } of await this.soldFrom(tx, id)) {
      await this.putBack(tx, id, entry, left, reason, now, context);
    }

    await tx.restaurantOrder.update({
      data: {
        cancelReason: reason,
        cancelledAt: now,
        status: OrderStatus.CANCELLED,
        // Nothing left to take to the guest: off its steward, and off "couldn't deliver".
        stewardAssignedAt: null,
        stewardId: null,
        stewardMachineId: null,
        undeliveredAt: null,
        undeliveredBy: null,
        undeliveredReason: null,
        updatedBy: context.actorId,
      },
      where: { id },
    });
    // Paid online, its payment is owed back to the guest now (worked out from the payment and
    // this bill: Orders & reports, Refunds). A guest's QR or kiosk order says so on their page.
    await tx.qrOrder.updateMany({
      data: { failureReason: billCancelled, status: QrOrderStatus.PAID_NOT_BILLED },
      where: { billedOrderId: id, status: QrOrderStatus.BILLED },
    });
    // Its ended shift's figures, and its closed day's, count it as cancelled now.
    await recountFrozen(tx, order);
    await this.auditLog.record(
      {
        action: 'CANCEL',
        actorId: context.actorId,
        entityId: id,
        entityName: 'restaurant_orders',
        hospitalId: order.hospitalId,
        ipAddress: context.ipAddress,
        newValue: { reason, status: OrderStatus.CANCELLED },
        oldValue: { status: order.status },
      },
      tx,
    );
  }
}
