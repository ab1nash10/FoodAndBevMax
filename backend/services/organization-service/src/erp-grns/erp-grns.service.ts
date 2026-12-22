import { randomUUID } from 'node:crypto';
import { getAllowedHospitalIds } from '@aahar/auth';
import { logger } from '@aahar/logging';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  GrnEntryStatus,
  InventoryLocationType,
  ItemType,
  LocationScope,
  Prisma,
  RecordStatus,
  StockReferenceType,
  StockTransactionType,
  UserStatus,
} from '@prisma/client';
import { AuditLogService } from '../common/audit/audit-log.service';
import { readScan, type ScanRead } from '../common/gs1';
import { Mailer } from '../common/mailer';
import { getPageMeta, getPagination } from '../common/pagination';
import { worksAt } from '../common/permission-holders';
import type { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { PrismaService } from '../common/prisma/prisma.service';
import type { ActorContext } from '../common/request-context';
import { StoreArrivals, type StoreArrival } from '../common/store-arrivals';
import { toDateOnly, toNumber } from '../common/values';
import { GrnsRepository } from '../grns/grns.repository';
import { isExpiredForAcceptance, sum } from '../grns/grns.helpers';
import { siteBusinessDate } from '../pos/pos-pricing';
import {
  CLOSE_REASONS,
  type CloseReason,
  type ErpGrnRowDto,
  type ErpStockQueryDto,
  type FillGrnRowDto,
  KEY_GRN_FIELDS,
  OPTIONAL_GRN_FIELDS,
  type OptionalGrnField,
  type ListGrnEntriesQueryDto,
  type ListGrnRefusalsQueryDto,
} from './dto/erp-grn.dto';
import { batchScanKey } from './batch-scans';
import { remainingOf, round } from './held-batches';
import { applyCodes, itemNamed, readCodes, type CodeItem, type CodePlan } from './item-codes';

type Tx = Prisma.TransactionClient;

const entryInclude = {
  hospital: { select: { hospitalName: true } },
  store: { select: { storeName: true } },
  verifier: { select: { employeeCode: true, name: true } },
} satisfies Prisma.GrnEntryInclude;

type Entry = Prisma.GrnEntryGetPayload<{ include: typeof entryInclude }>;

/** A return the Main Store could not cover in full, as the ERP's reply lists it. */
const toShortfall = (row: Entry) => ({
  batch: row.batchNumber,
  owed: remainingOf(row),
  part_item_code: row.erpItemCode ?? row.itemCode,
  requested: toNumber(row.sentQty),
  returned: toNumber(row.acceptedQty ?? 0),
});

/** Same codes whatever case the ERP sends them in; AAHAR keeps codes in capitals. */
const code = (value: string) => value.trim().toUpperCase();

/** Where a GRN from the ERP lands: the ERP names only the location. */
const MAIN_STORE = 'Main Store';
const MAX_ROWS = 2000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The GRN's one status, worked out from its rows: PENDING while any still has something to move,
 * else CLOSED once a store admin wrote any of them off, else VERIFIED.
 */
function grnStatus(rows: Entry[]): GrnEntryStatus {
  if (rows.some((row) => remainingOf(row) > 0)) {
    return GrnEntryStatus.PENDING;
  }

  return rows.some((row) => row.closedAt) ? GrnEntryStatus.CLOSED : GrnEntryStatus.VERIFIED;
}

/** A text field the ERP sent, or undefined if it left it out or blank. */
const filled = (value?: string | null) => value?.trim() || undefined;

/** The ERP's own "no batch", and a row's batch when it left it out. */
const NO_BATCH = '*';
const batchOf = (row: { batch?: string }) => filled(row.batch) ?? NO_BATCH;

/** What the store may fill in on a received row: the ERP field and its column. */
const FILLABLE = [
  ['UOM', 'uom'],
  ['HSN No', 'hsnCode'],
  ['Unit Rate', 'unitRate'],
  ['MRP', 'mrp'],
  ['Tax Rate', 'taxRate'],
  ['Discount/Extra Charges', 'discount'],
  ['Total Value', 'totalValue'],
  ['issued_by', 'issuedBy'],
  ['purchase_order', 'purchaseOrder'],
  ['requisition', 'requisitionNumber'],
  ['supplier', 'vendorCode'],
  ['batch', 'batchNumber'],
  ['expiry_date', 'expiryDate'],
] as const satisfies ReadonlyArray<readonly [keyof FillGrnRowDto, keyof Entry]>;

/** The audit log wants an id; the settings are one row with none of its own. */
const SETTINGS_ENTITY_ID = '00000000-0000-0000-0000-000000000001';

/** The ERP's time; without a zone ("2026-10-26 15:50:00") it is India time. */
export function indiaTime(value: string): Date {
  const text = value.trim().replace(' ', 'T');

  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) return new Date(text);

  return new Date(`${text.length === 10 ? `${text}T00:00:00` : text}+05:30`);
}

/** The role whose holders hear about a return the Main Store could not cover. */
const F_AND_B_ADMIN = 'F&B Admin';

/** How often every waiting reverse runs again, in case its batch's arrival signal was lost. */
const CATCH_UP_EVERY_MS = 5 * 60_000;

/**
 * GRNs from the ERP. The store person checks the goods in the ERP, so a GRN moves AAHAR's stock
 * the moment it arrives: goods in (flag 0) go into the location's Main Store; a reverse (flag 1)
 * takes what the store holds of the batch, and the rest is owed: the GRN waits, PENDING, the ERP
 * is told the shortfall and the location's F&B Admins are emailed. A waiting reverse runs again
 * whenever its batch reaches the store, when the store runs it, or when its automatic rerun is
 * resumed; a store admin can close it with a reason. A GRN AAHAR cannot take is refused and kept
 * for the store team (ERP GRN errors).
 */
@Injectable()
export class ErpGrnsService implements OnApplicationBootstrap, OnModuleDestroy, OnModuleInit {
  private catchingUp = false;
  private catchUpTimer?: NodeJS.Timeout;

  constructor(
    private readonly arrivals: StoreArrivals,
    private readonly auditLog: AuditLogService,
    private readonly grns: GrnsRepository,
    private readonly prisma: PrismaService,
    private readonly mailer: Mailer,
  ) {}

  /** Stock reaching a store from anywhere (a restaurant return, Deliveries) runs waiting reverses. */
  onModuleInit() {
    this.arrivals.listen((arrivals) => this.runWaitingFor(arrivals));
  }

  /**
   * The arrival signal is in memory and sent after the commit, so a restart in between loses it
   * and the reverse waits (its batch on hold at the counters) until the batch comes again. So
   * every waiting reverse also runs at start and then every few minutes, on every pod: each runs
   * under its GRN's lock, so pods never run one twice at once.
   */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') {
      return;
    }

    void this.catchUp();
    this.catchUpTimer = setInterval(() => void this.catchUp(), CATCH_UP_EVERY_MS);
    this.catchUpTimer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.catchUpTimer);
  }

  /** Runs every waiting reverse; a run still going when the next is due makes that one skip. */
  async catchUp() {
    if (this.catchingUp) {
      return;
    }

    this.catchingUp = true;

    try {
      await this.runWaiting({});
    } catch (error) {
      logger.error({ err: error }, 'erp_grn_catch_up_failed');
    } finally {
      this.catchingUp = false;
    }
  }

  /**
   * Checks every row, saves the request's rows and moves their stock, all or nothing. The same
   * grn_No again adds its rows to that GRN, each moving stock by its own flag (so a resent
   * request moves stock again). A field the ERP leaves out that AAHAR knows (the item's name and
   * HSN code) is filled in from the Item master; the other optional ones default (goods in,
   * batch "*", no expiry, dated when it came) or stay blank. A refused GRN is kept, with why, for
   * the store team, unless they are the ones sending it (`keepRefusal` false).
   */
  async receive(
    rows: ErpGrnRowDto[],
    ipAddress?: string,
    { actorId, keepRefusal = true }: { actorId?: string; keepRefusal?: boolean } = {},
  ) {
    if (rows.length === 0) {
      throw new BadRequestException('Send the GRN as a JSON array with at least one row');
    }

    if (rows.length > MAX_ROWS) {
      throw new BadRequestException(`A GRN can have at most ${MAX_ROWS} rows`);
    }

    const grnNumber = rows[0]!.grn_No?.trim() ?? '';
    const location = rows[0]!.location?.trim() ?? '';
    let hospitalId: string | undefined;

    try {
      // The four stock cannot move without, and what a Super Admin made required: named per row.
      const needed = [...KEY_GRN_FIELDS, ...(await this.requiredFields())];
      const missing = rows.flatMap((row, index) =>
        needed
          .filter((field) => (row[field] ?? '').toString().trim() === '')
          .map((field) => `Row ${index + 1} has no ${field}`),
      );

      if (missing.length > 0) {
        throw unprocessable(grnNumber, missing);
      }

      if (rows.some((row) => row.grn_No!.trim() !== grnNumber)) {
        throw unprocessable(grnNumber, [
          'Every row must have the same grn_No: send one GRN at a time',
        ]);
      }

      const problems: string[] = [];

      if (rows.some((row) => row.location!.trim().toLowerCase() !== location.toLowerCase())) {
        problems.push('Every row of a GRN must have the same location');
      }

      const { hospital, items, plan, store } = await this.resolveCodes(location, rows, problems, {
        make: true,
      });
      hospitalId = hospital?.id;
      // A portal user (fixing a refused GRN) receives only into their own locations; the ERP's
      // own call has no user and no limit.
      const allowed = getAllowedHospitalIds();

      if (hospital && allowed && !allowed.includes(hospital.id)) {
        problems.push(`Location ${location} is not one of yours`);
      }

      if (problems.length > 0 || !hospital || !store) {
        throw unprocessable(grnNumber, problems);
      }

      // Goods in that have already expired cannot go into stock: refused in the reply.
      const expired = rows
        .filter(
          (row) =>
            (row.flag ?? 0) === 0 &&
            row.expiry_date &&
            isExpiredForAcceptance(toDateOnly(row.expiry_date)),
        )
        .map(
          (row) =>
            `Batch ${batchOf(row)} of item ${code(row.part_item_code!)} has expired and cannot be received`,
        );
      if (expired.length > 0) {
        throw unprocessable(grnNumber, [...new Set(expired)]);
      }

      // AAHAR's number for this request, kept on each of its rows and given back to the ERP.
      const transactionNumber = randomUUID();
      const now = new Date();
      // Each row's item, once new EAM codes have theirs (made in the transaction below).
      const rowsOf = () =>
        rows.map((row) => {
          const item = items.get(code(row.part_item_code!))!;

          return {
            batchNumber: batchOf(row),
            discount: row['Discount/Extra Charges'] ?? null,
            erpItemCode: code(row.part_item_code!),
            expiryDate: row.expiry_date ? toDateOnly(row.expiry_date) : null,
            flag: row.flag ?? 0,
            grnNumber,
            hospitalCode: hospital.hospitalCode,
            hospitalId: hospital.id,
            hsnCode: filled(row['HSN No']) ?? item.hsnCode,
            issuedBy: filled(row.issued_by),
            itemCode: item.itemCode,
            itemId: item.id,
            itemName: filled(row.item_name) ?? item.itemName,
            mrp: row.MRP ?? null,
            purchaseOrder: filled(row.purchase_order),
            requisitionNumber: filled(row.requisition),
            sentQty: row.transaction_qty!,
            storeCode: store.storeCode,
            storeId: store.id,
            taxRate: filled(row['Tax Rate']),
            totalValue: row['Total Value'] ?? null,
            transactionDate: row.date ? indiaTime(row.date) : now,
            transactionNumber,
            unitRate: row['Unit Rate'] ?? null,
            uom: filled(row.UOM),
            vendorCode: filled(row.supplier),
          };
        });
      let data: ReturnType<typeof rowsOf> = [];

      await this.prisma.$transaction(async (tx) => {
        // Requests of one GRN number go one after the other, and each adds its rows.
        await lockGrn(tx, grnNumber);
        const made = await applyCodes(tx, plan, {
          actorId,
          auditLog: this.auditLog,
          grnNumber,
          storeId: store.id,
        });
        for (const [erpCode, item] of made) items.set(erpCode, item);
        data = rowsOf();
        const earlier = await tx.grnEntry.findFirst({
          orderBy: { createdAt: 'asc' },
          select: { rerunActive: true },
          where: { grnNumber },
        });

        // New rows take the GRN's automatic-rerun setting: a GRN the store paused stays paused.
        const rerunActive = earlier?.rerunActive ?? true;
        const [first] = await tx.grnEntry.createManyAndReturn({
          data: data.map((row) => ({ ...row, rerunActive })),
          select: { id: true },
        });
        await this.settle(tx, grnNumber, actorId, { transactionNumber });

        await this.auditLog.record(
          {
            action: 'ERP_GRN_RECEIVE',
            actorId,
            entityId: first!.id,
            entityName: 'grn_entries',
            hospitalId: hospital.id,
            ipAddress,
            newValue: rows,
          },
          tx,
        );
      });

      // Goods in may be what an earlier reverse is waiting for.
      await this.arrivals.arrived(
        data
          .filter((row) => row.flag === 0)
          .map((row) => ({ batchNumber: row.batchNumber, itemId: row.itemId, storeId: store.id })),
      );

      // Returns the store could not cover in full: owed until the batch comes back.
      const owed = await this.owedBy(transactionNumber);

      if (owed.length > 0) {
        await this.alertOwed(owed);
      }

      return { shortfalls: owed.map(toShortfall), transactionNumber };
    } catch (error) {
      if (error instanceof UnprocessableEntityException && keepRefusal) {
        await this.keepRefusal(grnNumber, location, hospitalId, rows, error);
      }

      throw error;
    }
  }

  /** Keeps a refused GRN for ERP GRN errors. Best effort: the ERP gets its answer either way. */
  private async keepRefusal(
    grnNumber: string,
    location: string,
    hospitalId: string | undefined,
    rows: ErpGrnRowDto[],
    refusal: UnprocessableEntityException,
  ) {
    try {
      await this.prisma.erpGrnRefusal.create({
        data: {
          errors: (refusal.getResponse() as { errors: string[] }).errors,
          grnNumber,
          hospitalId,
          location,
          rows: JSON.parse(JSON.stringify(rows)) as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      logger.error({ err: error, grnNumber }, 'erp_grn_refusal_not_kept');
    }
  }

  /** A request's returns (flag 1) the Main Store could not cover in full: still owed. */
  private async owedBy(transactionNumber: string) {
    const rows = await this.prisma.grnEntry.findMany({
      include: entryInclude,
      orderBy: rowOrder,
      where: { flag: 1, status: GrnEntryStatus.PENDING, transactionNumber },
    });

    return rows.filter((row) => remainingOf(row) > 0);
  }

  /**
   * Emails the location's F&B Admins (the role by that name, at this location or over all of
   * them) when a return could not be covered in full: each batch, how much is still owed to the
   * vendor, and which restaurant or counter holds it. Best effort: the GRN is saved either way.
   */
  private async alertOwed(rows: Entry[]) {
    const { grnNumber, hospital, hospitalId, transactionNumber } = rows[0]!;

    try {
      const admin = { equals: F_AND_B_ADMIN, mode: 'insensitive' as const };
      const [holders, people] = await Promise.all([
        this.holdersOf(hospitalId, rows),
        this.prisma.user.findMany({
          select: { email: true },
          where: {
            AND: [
              {
                OR: [
                  worksAt(hospitalId),
                  {
                    roles: {
                      some: {
                        deletedAt: null,
                        role: { locationScope: LocationScope.ALL, name: admin },
                      },
                    },
                  },
                ],
              },
            ],
            deletedAt: null,
            email: { not: null },
            roles: {
              some: {
                deletedAt: null,
                role: { deletedAt: null, name: admin, status: RecordStatus.ACTIVE },
              },
            },
            status: UserStatus.ACTIVE,
          },
        }),
      ]);
      const { html, subject } = owedReturnEmail({
        batches: rows.map((row) => ({
          batch: row.batchNumber,
          holders: holders(row),
          itemCode: row.itemCode,
          itemName: row.itemName,
          owed: remainingOf(row),
        })),
        grnNumber,
        locationName: hospital.hospitalName,
        transactionNumber,
      });

      await this.mailer.send(
        people.flatMap((person) => person.email ?? []),
        subject,
        html,
      );
    } catch (error) {
      logger.error({ err: error, grnNumber }, 'erp_grn_owed_alert_failed');
    }
  }

  /** Which restaurants and counters of the location hold these batches, and how much each. */
  private async holdersOf(
    hospitalId: string,
    batches: Array<{ batchNumber: string; itemId: string }>,
  ) {
    const held = await this.prisma.stockBalance.findMany({
      select: {
        availableQty: true,
        batchNumber: true,
        itemId: true,
        locationId: true,
        locationType: true,
      },
      where: {
        availableQty: { gt: 0 },
        deletedAt: null,
        hospitalId,
        itemType: ItemType.MRP,
        locationType: { in: [InventoryLocationType.RESTAURANT, InventoryLocationType.COUNTER] },
        OR: batches.map(({ batchNumber, itemId }) => ({ batchNumber, itemId })),
      },
    });
    const idsOf = (type: InventoryLocationType) => [
      ...new Set(held.filter((b) => b.locationType === type).map((b) => b.locationId)),
    ];
    const [restaurants, counters] = await Promise.all([
      this.prisma.restaurant.findMany({
        select: { id: true, restaurantName: true },
        where: { id: { in: idsOf(InventoryLocationType.RESTAURANT) } },
      }),
      this.prisma.counter.findMany({
        select: { counterName: true, id: true },
        where: { id: { in: idsOf(InventoryLocationType.COUNTER) } },
      }),
    ]);
    const names = new Map([
      ...restaurants.map((r) => [r.id, r.restaurantName] as const),
      ...counters.map((c) => [c.id, c.counterName] as const),
    ]);

    return ({ batchNumber, itemId }: { batchNumber: string; itemId: string }) => {
      const byPlace = new Map<string, number>();
      for (const b of held) {
        if (b.itemId === itemId && b.batchNumber === batchNumber) {
          byPlace.set(
            b.locationId,
            round((byPlace.get(b.locationId) ?? 0) + toNumber(b.availableQty)),
          );
        }
      }

      return [...byPlace].map(([id, qty]) => ({
        name: names.get(id) ?? 'A restaurant no longer in AAHAR',
        qty,
      }));
    };
  }

  /**
   * For the ERP before a return: how much of a batch the location's Main Store holds (what a
   * return can take now), and which restaurants and counters hold the rest.
   */
  async stock(query: ErpStockQueryDto) {
    const problems: string[] = [];
    const location = query.location.trim();
    const { hospital, items, store } = await this.resolveCodes(
      location,
      [{ part_item_code: query.part_item_code }],
      problems,
      { make: false },
    );

    if (problems.length > 0 || !hospital || !store) {
      throw new UnprocessableEntityException({ errors: problems, message: 'Stock cannot be read' });
    }

    const item = items.get(code(query.part_item_code))!;
    const batchNumber = query.batch.trim();
    const [inStore, holders] = await Promise.all([
      this.prisma.stockBalance.aggregate({
        _sum: { availableQty: true },
        where: {
          batchNumber,
          deletedAt: null,
          itemId: item.id,
          itemType: ItemType.MRP,
          locationId: store.id,
          locationType: InventoryLocationType.STORE,
        },
      }),
      this.holdersOf(hospital.id, [{ batchNumber, itemId: item.id }]),
    ]);

    return {
      batch: batchNumber,
      held_elsewhere: holders({ batchNumber, itemId: item.id }),
      item_name: item.itemName,
      location: hospital.hospitalCode,
      location_name: hospital.hospitalName,
      main_store_qty: round(toNumber(inStore._sum.availableQty ?? 0)),
      part_item_code: code(query.part_item_code),
    };
  }

  /**
   * Moves what each row still has to move: goods in go into the store, a reverse takes what the
   * store holds of its batch (exact expiry first). A reverse the store paused waits, unless the
   * store runs it (`force`) or it came in with this request (`transactionNumber`): a request's
   * own rows always move on arrival. Each row that finishes is stamped once, and the GRN's status
   * is worked out again from its rows (grnStatus). Runs inside the caller's transaction, under the
   * GRN's lock.
   */
  private async settle(
    tx: Tx,
    grnNumber: string,
    actorId?: string,
    { force = false, transactionNumber }: { force?: boolean; transactionNumber?: string } = {},
  ) {
    const rows = await this.findGrn(tx, grnNumber);
    const now = new Date();

    // Goods in first, so a reverse in the same GRN can take what it brought.
    for (const row of [...rows].sort((a, b) => a.flag - b.flag)) {
      const remaining = remainingOf(row);

      // An expired batch from before goods were posted on arrival waits for a store admin.
      if (remaining === 0 || (row.flag === 0 && isExpiredForAcceptance(row.expiryDate))) {
        continue;
      }

      const paused = row.flag === 1 && !row.rerunActive && !force;

      if (paused && row.transactionNumber !== transactionNumber) {
        continue;
      }

      const moved =
        row.flag === 0
          ? await this.putIn(tx, row, remaining, now, actorId)
          : await this.takeOut(tx, row, remaining, now, actorId);

      if (moved > 0) {
        await tx.grnEntry.update({
          data: {
            acceptedQty: round(toNumber(row.acceptedQty ?? 0) + moved),
            rejectedQty: row.rejectedQty ?? 0,
          },
          where: { id: row.id },
        });
      }
    }

    const after = await this.findGrn(tx, grnNumber);
    // A row that finished now is stamped now, by whoever moved it. Earlier stamps stay, a close's
    // too, so a GRN closed by hand stays closed by them whatever its number brings later.
    const finished = after.filter((row) => !row.verifiedAt && remainingOf(row) === 0);

    if (finished.length > 0) {
      await tx.grnEntry.updateMany({
        data: { verifiedAt: now, verifiedBy: actorId ?? null },
        where: { id: { in: finished.map((row) => row.id) } },
      });
    }

    // One status for the whole GRN, from its rows: a later request that leaves something owed
    // makes it wait again (the user, 2026-11-21).
    await tx.grnEntry.updateMany({ data: { status: grnStatus(after) }, where: { grnNumber } });
  }

  private async putIn(
    tx: Tx,
    row: Entry,
    quantity: number,
    now: Date,
    actorId?: string,
    transactionType?: StockTransactionType,
  ) {
    const balance = await this.grns.upsertStockBalance(
      {
        actorId,
        batchNumber: row.batchNumber,
        expiryDate: row.expiryDate,
        hospitalId: row.hospitalId,
        itemId: row.itemId,
        locationId: row.storeId,
        quantity,
      },
      tx,
    );

    await this.ledger(
      tx,
      row,
      { balanceAfter: toNumber(balance.availableQty), expiryDate: row.expiryDate, qtyIn: quantity },
      now,
      actorId,
      transactionType,
    );

    return quantity;
  }

  /** Takes up to `wanted` of the row's batch from the store; returns how much it took. */
  private async takeOut(tx: Tx, row: Entry, wanted: number, now: Date, actorId?: string) {
    // A reverse is of the batch, whatever expiry the ERP sends with it; the exact expiry first.
    const balances = (
      await tx.stockBalance.findMany({
        orderBy: { availableQty: 'desc' },
        where: {
          availableQty: { gt: 0 },
          batchNumber: row.batchNumber,
          deletedAt: null,
          hospitalId: row.hospitalId,
          itemId: row.itemId,
          itemType: ItemType.MRP,
          locationId: row.storeId,
          locationType: InventoryLocationType.STORE,
        },
      })
    ).sort(
      (a, b) =>
        Number(sameDay(b.expiryDate, row.expiryDate)) -
        Number(sameDay(a.expiryDate, row.expiryDate)),
    );
    let taken = 0;

    for (const balance of balances) {
      const quantity = Math.min(round(wanted - taken), toNumber(balance.availableQty));

      if (quantity <= 0) {
        break;
      }

      // Only if it is still there: a sale or transfer taking it meanwhile wins, and the rest
      // waits for the next run.
      const { count } = await tx.stockBalance.updateMany({
        data: { availableQty: { decrement: quantity }, lastUpdatedOn: now, updatedBy: actorId },
        where: { availableQty: { gte: quantity }, id: balance.id },
      });

      if (count === 1) {
        taken = round(taken + quantity);
        // Read after the update: a sale may have taken some since `balances` was read.
        const after = await tx.stockBalance.findUniqueOrThrow({
          select: { availableQty: true },
          where: { id: balance.id },
        });
        await this.ledger(
          tx,
          row,
          {
            balanceAfter: toNumber(after.availableQty),
            expiryDate: balance.expiryDate ?? row.expiryDate,
            qtyOut: quantity,
          },
          now,
          actorId,
        );
      }
    }

    return taken;
  }

  private async ledger(
    tx: Tx,
    row: Entry,
    movement: { balanceAfter: number; expiryDate: Date | null; qtyIn?: number; qtyOut?: number },
    now: Date,
    actorId?: string,
    transactionType: StockTransactionType = movement.qtyOut
      ? StockTransactionType.GRN_RETURN_OUT
      : StockTransactionType.GRN_IN,
  ) {
    await tx.stockLedger.create({
      data: {
        ...movement,
        batchNumber: row.batchNumber,
        businessDate: toDateOnly(siteBusinessDate(now)),
        createdBy: actorId,
        hospitalId: row.hospitalId,
        itemId: row.itemId,
        itemType: ItemType.MRP,
        locationId: row.storeId,
        locationType: InventoryLocationType.STORE,
        referenceId: row.id,
        referenceType: StockReferenceType.GRN_ENTRY,
        remarks: `ERP GRN ${row.grnNumber}`,
        transactionDateTime: now,
        transactionType,
        updatedBy: actorId,
      },
    });
  }

  /**
   * Runs every waiting reverse (automatic rerun on) that needs one of these batches, oldest
   * first, each in its own transaction. Called after stock reaches a Main Store; a failure is
   * logged and left for the next run, as the stock that came in is already saved.
   */
  async runWaitingFor(batches: StoreArrival[]) {
    if (batches.length === 0) {
      return;
    }

    await this.runWaiting({
      OR: batches.map(({ batchNumber, itemId, storeId }) => ({ batchNumber, itemId, storeId })),
    });
  }

  /** Runs the waiting reverses (automatic rerun on) with rows matching `where`, oldest first. */
  private async runWaiting(where: Prisma.GrnEntryWhereInput) {
    const waiting = await this.prisma.grnEntry.groupBy({
      _min: { createdAt: true },
      by: ['grnNumber'],
      orderBy: { _min: { createdAt: 'asc' } },
      where: { ...where, flag: 1, rerunActive: true, status: GrnEntryStatus.PENDING },
    });

    for (const { grnNumber } of waiting) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await lockGrn(tx, grnNumber);
          const [first] = await this.findGrn(tx, grnNumber);

          if (first!.status === GrnEntryStatus.PENDING && first!.rerunActive) {
            await this.settle(tx, grnNumber);
          }
        });
      } catch (error) {
        logger.error({ err: error, grnNumber }, 'erp_grn_rerun_failed');
      }
    }
  }

  /** The store runs a waiting reverse now, whether its automatic rerun is on or paused. */
  async run(grnNumber: string, context: ActorContext) {
    return this.whileWaiting(grnNumber, async (tx) => {
      await this.settle(tx, grnNumber, context.actorId, { force: true });
      await this.audit(tx, grnNumber, 'ERP_GRN_RUN', context);
    });
  }

  /** Pauses or resumes a waiting reverse's automatic rerun; resuming runs it at once. */
  async setRerun(grnNumber: string, active: boolean, context: ActorContext) {
    return this.whileWaiting(grnNumber, async (tx) => {
      await tx.grnEntry.updateMany({ data: { rerunActive: active }, where: { grnNumber } });

      if (active) {
        await this.settle(tx, grnNumber, context.actorId, { force: true });
      }

      await this.audit(tx, grnNumber, active ? 'ERP_GRN_RERUN_ON' : 'ERP_GRN_RERUN_OFF', context);
    });
  }

  /**
   * Closes a waiting reverse that can never finish (the stock was sold, wasted, or never there):
   * the rest is written off with one of the reasons, and a note (needed for Other).
   */
  async close(
    grnNumber: string,
    reason: CloseReason | undefined,
    note: string | undefined,
    context: ActorContext,
  ) {
    const said = note?.trim();

    if (!reason) {
      throw new BadRequestException('Give a reason for closing it');
    }

    if (reason === 'OTHER' && !said) {
      throw new BadRequestException('Say what happened in the note');
    }

    const why = said ? `${CLOSE_REASONS[reason]}: ${said}` : CLOSE_REASONS[reason];

    return this.whileWaiting(grnNumber, async (tx, rows) => {
      const now = new Date();

      // Only what is still owed is written off, and stamped as closed by them; rows already done
      // keep their own stamp.
      for (const row of rows) {
        const remaining = remainingOf(row);

        await tx.grnEntry.update({
          data: {
            acceptedQty: row.acceptedQty ?? 0,
            rejectedQty: round(toNumber(row.rejectedQty ?? 0) + remaining),
            ...(remaining > 0
              ? {
                  closedAt: now,
                  rejectionReason: why,
                  verifiedAt: now,
                  verifiedBy: context.actorId ?? null,
                }
              : {}),
          },
          where: { id: row.id },
        });
      }

      const status = grnStatus(await this.findGrn(tx, grnNumber));
      await tx.grnEntry.updateMany({ data: { status }, where: { grnNumber } });
      await this.audit(tx, grnNumber, 'ERP_GRN_CLOSE', context, { reason: why });
    });
  }

  /**
   * The storeman scanned a pack of the goods-in (2026-12-04): its batch, and its expiry when the
   * barcode carries one, must be on the GRN as the ERP sent it. That batch is ticked off and may
   * leave the store. A batch on two items of the GRN answers with the items to pick from.
   */
  async scanBatch(
    grnNumber: string,
    code: string,
    itemId: string | undefined,
    context: ActorContext,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await lockGrn(tx, grnNumber);
      const goodsIn = (await this.findGrn(tx, grnNumber)).filter((row) => row.flag === 0);

      if (goodsIn.length === 0) {
        throw new BadRequestException(`GRN ${grnNumber} brings nothing in, so there is no scan`);
      }

      const read = readScan(
        code,
        goodsIn.map((row) => row.batchNumber),
      );

      if (!read.batch) {
        throw new BadRequestException(
          read.scanned
            ? `Batch ${read.scanned} is not on GRN ${grnNumber}. Ask the ERP team to correct the GRN, or scan the right pack.`
            : `No batch on GRN ${grnNumber} matches “${code.trim()}”. Scan the pack’s GS1 barcode, or type its batch number.`,
        );
      }

      const ofBatch = goodsIn.filter(
        (row) => row.batchNumber.toLowerCase() === read.batch!.toLowerCase(),
      );
      const dated = ofBatch.filter((row) => sameExpiry(row.expiryDate, read));

      if (dated.length === 0) {
        throw new BadRequestException(
          `Batch ${read.batch} expires on ${indiaDate(ofBatch[0]!.expiryDate!.toISOString())} on GRN ${grnNumber}, but the pack says ${packExpiry(read)}. Ask the ERP team to correct the GRN.`,
        );
      }

      const names = new Map(
        (
          await tx.item.findMany({
            select: { id: true, itemName: true },
            where: { id: { in: [...new Set(dated.map((row) => row.itemId))] } },
          })
        ).map((item) => [item.id, item.itemName]),
      );
      const picked = itemId ? dated.filter((row) => row.itemId === itemId) : dated;
      const itemIds = [...new Set(picked.map((row) => row.itemId))];

      if (itemIds.length === 0) {
        throw new BadRequestException(`Batch ${read.batch} on GRN ${grnNumber} is not that item`);
      }

      if (itemIds.length > 1) {
        return {
          choices: itemIds
            .map((id) => ({ itemId: id, itemName: names.get(id) ?? '' }))
            .sort((a, b) => a.itemName.localeCompare(b.itemName)),
          grn: toGrnResponse(await this.findGrn(tx, grnNumber)),
        };
      }

      const fresh = picked.filter((row) => !row.scannedAt);

      if (fresh.length > 0) {
        await tx.grnEntry.updateMany({
          data: { scannedAt: new Date(), scannedBy: context.actorId ?? null },
          where: { id: { in: fresh.map((row) => row.id) } },
        });
        await this.audit(tx, grnNumber, 'ERP_GRN_SCAN', context, {
          batch: picked[0]!.batchNumber,
          itemCode: picked[0]!.itemCode,
        });
      }

      return {
        grn: toGrnResponse(await this.findGrn(tx, grnNumber)),
        scanned: {
          already: fresh.length === 0,
          batch: picked[0]!.batchNumber,
          item_name: names.get(itemIds[0]!) ?? picked[0]!.itemName,
        },
      };
    });
  }

  /** Does `act` on a GRN that is still waiting, under its lock; answers with the GRN after. */
  private async whileWaiting(grnNumber: string, act: (tx: Tx, rows: Entry[]) => Promise<void>) {
    return this.prisma.$transaction(async (tx) => {
      await lockGrn(tx, grnNumber);
      const rows = await this.findGrn(tx, grnNumber);

      if (rows[0]!.status !== GrnEntryStatus.PENDING) {
        throw new ConflictException(`GRN ${grnNumber} has nothing waiting`);
      }

      await act(tx, rows);

      return toGrnResponse(await this.findGrn(tx, grnNumber));
    });
  }

  private async audit(
    tx: Tx,
    grnNumber: string,
    action: string,
    context: ActorContext,
    extra: Record<string, unknown> = {},
  ) {
    const after = toGrnResponse(await this.findGrn(tx, grnNumber));

    await this.auditLog.record(
      {
        action,
        actorId: context.actorId,
        entityId: (after.rows[0] as { row_id: string }).row_id,
        entityName: 'grn_entries',
        hospitalId: after.hospital_id,
        ipAddress: context.ipAddress,
        newValue: { ...extra, status: after.status, totals: after.totals },
      },
      tx,
    );
  }

  /** A page of GRNs, newest first; for the ERP (`verifiedSince`), oldest done first. */
  async list(query: ListGrnEntriesQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.GrnEntryWhereInput = {
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.storeId ? { storeId: query.storeId } : {}),
      ...(query.status ? { status: query.status } : {}),
      // The GRN number, or the transaction number AAHAR gave the request (as the log shows it).
      ...(query.search
        ? {
            OR: [
              { grnNumber: { contains: query.search.trim(), mode: 'insensitive' } },
              { transactionNumber: { startsWith: query.search.trim().toLowerCase() } },
            ],
          }
        : {}),
      // Done since then. A GRN waiting again keeps its done rows' stamps, but is not done.
      ...(query.verifiedSince
        ? {
            status: query.status ?? { not: GrnEntryStatus.PENDING },
            verifiedAt: { gte: new Date(query.verifiedSince) },
          }
        : {}),
      createdAt: receivedBetween(query.receivedFrom, query.receivedTo),
    };
    const latest = query.verifiedSince
      ? { _max: { verifiedAt: 'asc' as const } }
      : { _max: { createdAt: query.sortOrder ?? ('desc' as const) } };

    const [groups, all] = await Promise.all([
      limit > 0
        ? this.prisma.grnEntry.groupBy({
            by: ['grnNumber'],
            orderBy: [latest, { grnNumber: 'asc' }],
            skip: (page - 1) * limit,
            take: limit,
            where,
          })
        : [],
      this.prisma.grnEntry.groupBy({ by: ['grnNumber'], where }),
    ]);
    const numbers = groups.map((group) => group.grnNumber);
    const rows = numbers.length
      ? await this.prisma.grnEntry.findMany({
          include: entryInclude,
          orderBy: rowOrder,
          where: { grnNumber: { in: numbers } },
        })
      : [];

    return {
      items: numbers.map((grnNumber) =>
        toGrnResponse(rows.filter((row) => row.grnNumber === grnNumber)),
      ),
      meta: getPageMeta(page, limit, all.length),
    };
  }

  /** GRNs AAHAR refused (ERP GRN errors), newest first. `search` matches the GRN number. */
  /** Each EAM item code and the AAHAR item behind it, newest first; searched by either code or the name. */
  async listItemCodes(query: PaginationQueryDto) {
    const { limit, page } = getPagination(query);
    const search = query.search?.trim();
    const like = { contains: search, mode: 'insensitive' as const };
    const where: Prisma.ErpItemCodeWhereInput = search
      ? {
          OR: [{ erpCode: like }, { item: { itemCode: like } }, { item: { itemName: like } }],
        }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.erpItemCode.findMany({
        include: { item: { select: { isActive: true, itemCode: true, itemName: true } } },
        orderBy: [{ createdAt: 'desc' }, { erpCode: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.prisma.erpItemCode.count({ where }),
    ]);

    return {
      items: rows.map((row) => ({
        createdAt: row.createdAt,
        erpCode: row.erpCode,
        grnNumber: row.grnNumber,
        itemCode: row.item.itemCode,
        itemCreated: row.itemCreated,
        itemId: row.itemId,
        itemIsActive: row.item.isActive,
        itemName: row.item.itemName,
      })),
      meta: getPageMeta(page, limit, total),
    };
  }

  async listRefusals(query: ListGrnRefusalsQueryDto) {
    const { limit, page } = getPagination(query);
    const where: Prisma.ErpGrnRefusalWhereInput = {
      ...(query.hospitalId ? { hospitalId: query.hospitalId } : {}),
      ...(query.search
        ? { grnNumber: { contains: query.search.trim(), mode: 'insensitive' } }
        : {}),
      createdAt: receivedBetween(query.receivedFrom, query.receivedTo),
    };
    const [refusals, total] = await Promise.all([
      this.prisma.erpGrnRefusal.findMany({
        include: { hospital: { select: { hospitalName: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        where,
      }),
      this.prisma.erpGrnRefusal.count({ where }),
    ]);
    const fixers = new Map(
      (
        await this.prisma.user.findMany({
          select: { id: true, name: true },
          where: { id: { in: refusals.flatMap((refusal) => refusal.fixedBy ?? []) } },
        })
      ).map((user) => [user.id, user.name]),
    );

    return {
      items: refusals.map((refusal) => ({
        errors: refusal.errors,
        // Fixed and received from ERP GRN errors: when, by whom, and the request it became.
        fixed_at: refusal.transactionNumber ? refusal.fixedAt : null,
        fixed_by:
          refusal.transactionNumber && refusal.fixedBy
            ? (fixers.get(refusal.fixedBy) ?? null)
            : null,
        transaction_number: refusal.transactionNumber,
        grn_No: refusal.grnNumber,
        hospital_id: refusal.hospitalId,
        id: refusal.id,
        location: refusal.location,
        location_name: refusal.hospital?.hospitalName ?? null,
        received_at: refusal.createdAt,
        rows: refusal.rows,
      })),
      meta: getPageMeta(page, limit, total),
    };
  }

  /** One GRN, by its grn_No or by the transaction number AAHAR gave the request. */
  async get(grnNumberOrTransaction: string) {
    const byTransaction = UUID.test(grnNumberOrTransaction)
      ? await this.prisma.grnEntry.findFirst({
          select: { grnNumber: true },
          where: { transactionNumber: grnNumberOrTransaction.toLowerCase() },
        })
      : null;

    return toGrnResponse(
      await this.findGrn(this.prisma, byTransaction?.grnNumber ?? grnNumberOrTransaction),
    );
  }

  /** The optional fields a Super Admin made required, in the ERP sample's order. */
  async requiredFields(): Promise<OptionalGrnField[]> {
    const setting = await this.prisma.erpGrnSetting.findUnique({ where: { id: 1 } });
    const chosen = new Set(setting?.requiredFields ?? []);

    return OPTIONAL_GRN_FIELDS.filter((field) => chosen.has(field));
  }

  async saveRequiredFields(requiredFields: OptionalGrnField[], context: ActorContext) {
    const before = await this.requiredFields();

    await this.prisma.$transaction(async (tx) => {
      await tx.erpGrnSetting.upsert({
        create: { id: 1, requiredFields, updatedBy: context.actorId },
        update: { requiredFields, updatedBy: context.actorId },
        where: { id: 1 },
      });
      await this.auditLog.record(
        {
          action: 'ERP_GRN_SETTINGS',
          actorId: context.actorId,
          entityId: SETTINGS_ENTITY_ID,
          entityName: 'erp_grn_settings',
          ipAddress: context.ipAddress,
          newValue: { requiredFields },
          oldValue: { requiredFields: before },
        },
        tx,
      );
    });

    return { requiredFields: await this.requiredFields() };
  }

  /**
   * Fills in what the ERP left blank on a received row (the user, 2026-12-09); what it sent
   * stays as sent. Batch and expiry only on goods in the storeman has not scanned yet: what the
   * row brought in moves from the old batch to the new one, so it must all still be there.
   */
  async fillRow(grnNumber: string, rowId: string, body: FillGrnRowDto, context: ActorContext) {
    const result = await this.prisma.$transaction(async (tx) => {
      await lockGrn(tx, grnNumber);
      const row = (await this.findGrn(tx, grnNumber)).find((each) => each.id === rowId);

      if (!row) {
        throw new NotFoundException(`GRN ${grnNumber} has no such row`);
      }

      const given = FILLABLE.filter(([field]) => body[field] !== undefined);

      if (given.length === 0) {
        throw new BadRequestException('Fill in at least one field');
      }

      const blank = (field: keyof FillGrnRowDto, column: keyof Entry) =>
        field === 'batch' ? row.batchNumber === NO_BATCH : row[column] === null;
      const sent = given.filter(([field, column]) => !blank(field, column));

      if (sent.length > 0) {
        throw new ConflictException(
          `The ERP sent ${sent.map(([field]) => field).join(', ')}: it stays as sent`,
        );
      }

      const rekey = body.batch !== undefined || body.expiry_date !== undefined;

      if (rekey && (row.flag !== 0 || row.scannedAt)) {
        throw new ConflictException(
          'Batch and expiry can be filled in only on goods in not yet scanned in',
        );
      }

      const expiryDate = body.expiry_date ? toDateOnly(body.expiry_date) : row.expiryDate;

      if (body.expiry_date && isExpiredForAcceptance(expiryDate)) {
        throw new BadRequestException(
          `${indiaDate(body.expiry_date.slice(0, 10))} has passed: an expired batch cannot be received`,
        );
      }

      const now = new Date();
      const moved = toNumber(row.acceptedQty ?? 0);

      if (rekey && moved > 0) {
        await this.takeWhole(tx, row, moved, now, context.actorId);
      }

      const updated = await tx.grnEntry.update({
        data: Object.fromEntries(
          given.map(([field, column]) => {
            const value = body[field]!;

            return [
              column,
              field === 'expiry_date'
                ? expiryDate
                : typeof value === 'string'
                  ? value.trim()
                  : value,
            ];
          }),
        ),
        include: entryInclude,
        where: { id: row.id },
      });

      if (rekey && moved > 0) {
        await this.putIn(
          tx,
          updated,
          moved,
          now,
          context.actorId,
          StockTransactionType.GRN_BATCH_FIX_IN,
        );
      }

      await this.audit(tx, grnNumber, 'ERP_GRN_FILL', context, {
        filled: Object.fromEntries(given.map(([field]) => [field, body[field]])),
        rowId,
      });

      return {
        batch: { batchNumber: updated.batchNumber, itemId: row.itemId, storeId: row.storeId },
        grn: toGrnResponse(await this.findGrn(tx, grnNumber)),
      };
    });

    // The real batch may be what a waiting reverse is waiting for.
    if (body.batch !== undefined) {
      await this.arrivals.arrived([result.batch]);
    }

    return result.grn;
  }

  /** Takes all `quantity` of the row's batch out of the Main Store, or refuses. */
  private async takeWhole(tx: Tx, row: Entry, quantity: number, now: Date, actorId?: string) {
    const balance = await tx.stockBalance.findFirst({
      select: { id: true },
      where: {
        batchNumber: row.batchNumber,
        businessDate: null,
        deletedAt: null,
        expiryDate: row.expiryDate,
        hospitalId: row.hospitalId,
        itemId: row.itemId,
        itemType: ItemType.MRP,
        locationId: row.storeId,
        locationType: InventoryLocationType.STORE,
      },
    });
    const { count } = balance
      ? await tx.stockBalance.updateMany({
          data: { availableQty: { decrement: quantity }, lastUpdatedOn: now, updatedBy: actorId },
          where: { availableQty: { gte: quantity }, id: balance.id },
        })
      : { count: 0 };

    if (count === 0) {
      throw new ConflictException(
        `Not all ${quantity} of batch ${row.batchNumber} is still in the Main Store, so its batch and expiry cannot change`,
      );
    }

    const after = await tx.stockBalance.findUniqueOrThrow({
      select: { availableQty: true },
      where: { id: balance!.id },
    });
    await this.ledger(
      tx,
      row,
      {
        balanceAfter: toNumber(after.availableQty),
        expiryDate: row.expiryDate,
        qtyOut: quantity,
      },
      now,
      actorId,
      StockTransactionType.GRN_BATCH_FIX_OUT,
    );
  }

  /**
   * Receives a refused GRN the store team fixed on ERP GRN errors: the same checks as the ERP's
   * own call, into their own locations only. Claimed first, so two people fixing it at once
   * receive it once; a refusal again leaves it unfixed, with nothing new on the list.
   */
  async receiveRefusal(id: string, rows: ErpGrnRowDto[], context: ActorContext) {
    if (!(await this.prisma.erpGrnRefusal.findFirst({ select: { id: true }, where: { id } }))) {
      throw new NotFoundException('GRN error not found');
    }

    const { count } = await this.prisma.erpGrnRefusal.updateMany({
      data: { fixedAt: new Date(), fixedBy: context.actorId },
      where: { fixedAt: null, id },
    });

    if (count === 0) {
      throw new ConflictException('This GRN has already been fixed and received');
    }

    try {
      const result = await this.receive(rows, context.ipAddress, {
        actorId: context.actorId,
        keepRefusal: false,
      });
      await this.prisma.erpGrnRefusal.update({
        data: { transactionNumber: result.transactionNumber },
        where: { id },
      });

      return result;
    } catch (error) {
      await this.prisma.erpGrnRefusal.update({
        data: { fixedAt: null, fixedBy: null },
        where: { id },
      });
      throw error;
    }
  }

  /** Every batch of the GRN; a portal user only finds their own hospitals' GRNs. */
  private async findGrn(client: Tx | PrismaService, grnNumber: string): Promise<Entry[]> {
    const rows = await client.grnEntry.findMany({
      include: entryInclude,
      orderBy: rowOrder,
      where: { grnNumber },
    });

    if (rows.length === 0) {
      throw new NotFoundException(`GRN ${grnNumber} not found`);
    }

    return rows;
  }

  /**
   * The location (by code or name), its Main Store and the item behind each EAM code; each one
   * not found is a problem. With `make` (a GRN coming in) a code never seen is no problem: the
   * plan says which items to make, which codes to map and what to set up in the Main Store
   * (applyCodes does it, in the GRN's transaction). Without it (the ERP's stock check) nothing
   * changes and only mapped codes are known.
   */
  private async resolveCodes(
    location: string,
    rows: Array<Pick<ErpGrnRowDto, 'HSN No' | 'flag' | 'item_name' | 'part_item_code'>>,
    problems: string[],
    { make }: { make: boolean },
  ) {
    const named = { equals: location, mode: 'insensitive' as const };
    const matches = await this.prisma.hospital.findMany({
      select: { hospitalCode: true, hospitalName: true, id: true },
      take: 5,
      where: {
        OR: [{ hospitalCode: named }, { hospitalName: named }, { displayName: named }],
        deletedAt: null,
        isActive: true,
      },
    });
    // A code is unique; a name may not be, and then only the code will do.
    const hospital =
      matches.find((match) => match.hospitalCode.toLowerCase() === location.toLowerCase()) ??
      (matches.length === 1 ? matches[0] : undefined);
    const store = hospital
      ? await this.prisma.store.findFirst({
          orderBy: { createdAt: 'asc' },
          select: { id: true, storeCode: true },
          where: {
            deletedAt: null,
            hospitalId: hospital.id,
            isActive: true,
            storeName: { equals: MAIN_STORE, mode: 'insensitive' },
          },
        })
      : null;

    if (!hospital) {
      problems.push(
        matches.length > 1
          ? `Location ${location} matches more than one location: send its code`
          : `Location ${location} is not in AAHAR`,
      );
    } else if (!store) {
      problems.push(`Location ${hospital.hospitalCode} has no active ${MAIN_STORE}`);
    }

    const codes = [...new Set(rows.map((row) => code(row.part_item_code!)))];
    const { known, off, unknown } = await readCodes(this.prisma, codes);
    const items = new Map<string, CodeItem>(known);
    const plan: CodePlan = { link: new Map(), make: new Map(), stock: new Set() };

    for (const { erpCode, itemCode } of off) {
      problems.push(`Item code ${erpCode} is AAHAR's ${itemCode}, which is switched off`);
    }

    for (const [erpCode, item] of known) {
      if (make && !item.mapped) plan.link.set(erpCode, item);
    }

    for (const erpCode of unknown) {
      if (!make) {
        problems.push(`Item code ${erpCode} is not in AAHAR`);
        continue;
      }

      // Its name: from a goods-in row first.
      const sent = rows
        .filter((row) => code(row.part_item_code!) === erpCode)
        .sort((a, b) => (a.flag ?? 0) - (b.flag ?? 0));
      const name = sent.map((row) => filled(row.item_name)).find(Boolean);

      if (!name) {
        problems.push(
          `Item code ${erpCode} is new to AAHAR: send its item_name so the item can be made`,
        );
        continue;
      }

      const same = await itemNamed(this.prisma, name);

      if (same) {
        items.set(erpCode, same);
        plan.link.set(erpCode, same);
      } else {
        plan.make.set(erpCode, {
          hsnCode: sent.map((row) => filled(row['HSN No'])).find(Boolean) ?? null,
          name,
        });
      }
    }

    // Stock comes into the Main Store: an item not set up there yet is, unless it is a kitchen's
    // or the store switched it off.
    const found = [...items.entries()];
    const inStore = store
      ? new Map(
          (
            await this.prisma.storeItem.findMany({
              select: { isActive: true, itemId: true },
              where: {
                deletedAt: null,
                itemId: { in: found.map(([, item]) => item.id) },
                storeId: store.id,
              },
            })
          ).map((row) => [row.itemId, row.isActive]),
        )
      : undefined;

    for (const [erpCode, item] of inStore ? found : []) {
      const active = inStore!.get(item.id);

      if (item.itemType && item.itemType !== ItemType.MRP) {
        problems.push(
          `Item code ${erpCode} is AAHAR's ${item.itemCode}, a kitchen item: it cannot come in to a store`,
        );
      } else if (active === false || (active === undefined && !make)) {
        problems.push(
          `Item code ${erpCode} is not set up as a stock item of store ${store!.storeCode}`,
        );
      } else if (active === undefined) {
        plan.stock.add(item.id);
      }
    }

    return { hospital, items, plan, store };
  }
}

/** A GRN's rows by item and batch, then in the order their requests came (goods in first). */
const rowOrder: Prisma.GrnEntryOrderByWithRelationInput[] = [
  { itemCode: 'asc' },
  { batchNumber: 'asc' },
  { createdAt: 'asc' },
  { flag: 'asc' },
];

/** Received on whole India days: from the start of the first to the end of the last. */
function receivedBetween(from?: string, to?: string): Prisma.DateTimeFilter | undefined {
  if (!from && !to) {
    return undefined;
  }

  return {
    ...(from ? { gte: indiaTime(from.slice(0, 10)) } : {}),
    ...(to ? { lt: new Date(indiaTime(to.slice(0, 10)).getTime() + 86_400_000) } : {}),
  };
}

/** Serialises everything done to one GRN number, even before it has any rows to lock. */
async function lockGrn(tx: Tx, grnNumber: string) {
  await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${`erp-grn:${grnNumber}`}))) AS locked`;
}

function unprocessable(grnNumber: string, errors: string[]) {
  return new UnprocessableEntityException({ errors, message: `GRN ${grnNumber} cannot be saved` });
}

const amount = (value: Prisma.Decimal | null) => (value === null ? null : toNumber(value));

/** Two expiries are the same day, or both none. */
const sameDay = (a: Date | null, b: Date | null) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** dd/mm/yyyy from YYYY-MM-DD. */
const indiaDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** The pack's expiry as printed: a whole month when the barcode gave no day. */
const packExpiry = (read: ScanRead) =>
  read.expiryMonthOnly
    ? `${read.expiry!.slice(5, 7)}/${read.expiry!.slice(0, 4)}`
    : indiaDate(read.expiry!);

/** A batch's expiry agrees with the pack's (any day of the month for a month-only pack). */
function sameExpiry(expiryDate: Date | null, read: ScanRead) {
  // A batch the GRN gives no expiry for takes the pack's word.
  if (!expiryDate || !read.expiry) return true;
  const iso = expiryDate.toISOString().slice(0, 10);

  return read.expiryMonthOnly ? iso.slice(0, 7) === read.expiry.slice(0, 7) : iso === read.expiry;
}

/** One row as the ERP sent it, in its own field names, with what moved and what still waits. */
function toRow(row: Entry) {
  return {
    'Discount/Extra Charges': amount(row.discount),
    'HSN No': row.hsnCode,
    MRP: amount(row.mrp),
    'Tax Rate': row.taxRate,
    'Total Value': amount(row.totalValue),
    UOM: row.uom,
    'Unit Rate': amount(row.unitRate),
    accepted_qty: toNumber(row.acceptedQty ?? 0),
    batch: row.batchNumber,
    date: row.transactionDate,
    expiry_date: row.expiryDate?.toISOString().slice(0, 10) ?? null,
    flag: row.flag,
    grn_No: row.grnNumber,
    issued_by: row.issuedBy,
    item_name: row.itemName,
    location: row.hospitalCode,
    part_item_code: row.erpItemCode ?? row.itemCode,
    pending_qty: row.status === GrnEntryStatus.PENDING ? remainingOf(row) : 0,
    purchase_order: row.purchaseOrder,
    rejected_qty: toNumber(row.rejectedQty ?? 0),
    rejection_reason: row.rejectionReason,
    requisition: row.requisitionNumber,
    row_id: row.id,
    // Goods in: when the storeman scanned the batch in; null while it waits.
    scanned_at: row.flag === 0 ? row.scannedAt : null,
    supplier: row.vendorCode,
    transaction_number: row.transactionNumber,
    transaction_qty: toNumber(row.sentQty),
  };
}

/**
 * One GRN as the ERP and the portal see it: where it landed, its status (PENDING while a reverse
 * waits, VERIFIED when everything moved, CLOSED when a store admin closed it), then every row.
 */
function toGrnResponse(rows: Entry[]) {
  const first = rows[0]!;
  // The GRN's number and time are its first request's; each row keeps its own request's number.
  const earliest = rows.reduce((a, b) => (b.createdAt < a.createdAt ? b : a));
  const mapped = rows.map(toRow);
  const total = (pick: (row: ReturnType<typeof toRow>) => number) => sum(mapped.map(pick));
  const latest = (picked: Entry[]) =>
    picked.length ? picked.reduce((a, b) => (b.verifiedAt! > a.verifiedAt! ? b : a)) : undefined;
  // When it was last done (its latest row's stamp, which the ERP's verifiedSince reads), and by
  // whom: the store admin who closed it when CLOSED, else whoever finished it. Nothing while it
  // waits.
  const done =
    first.status === GrnEntryStatus.PENDING ? undefined : latest(rows.filter((r) => r.verifiedAt));
  const doneBy =
    first.status === GrnEntryStatus.CLOSED ? latest(rows.filter((r) => r.closedAt)) : done;

  return {
    grn_No: first.grnNumber,
    hospital_id: first.hospitalId,
    location: first.hospitalCode,
    location_name: first.hospital.hospitalName,
    received_at: earliest.createdAt,
    rerun_active: first.rerunActive,
    rows: mapped,
    status: first.status,
    store_code: first.storeCode,
    store_id: first.storeId,
    store_name: first.store.storeName,
    // Goods-in batches still waiting for the storeman's scan: they cannot leave the store.
    to_scan: new Set(
      rows.filter((row) => row.flag === 0 && !row.scannedAt).map((row) => batchScanKey(row)),
    ).size,
    transaction_number: earliest.transactionNumber,
    totals: {
      accepted_qty: total((row) => row.accepted_qty),
      pending_qty: total((row) => row.pending_qty),
      rejected_qty: total((row) => row.rejected_qty),
      transaction_qty: total((row) => row.transaction_qty),
    },
    verified_at: done?.verifiedAt ?? null,
    verified_by: doneBy?.verifier ?? null,
  };
}

/** A batch a return still owes the vendor, and where the location holds it. */
export interface OwedBatch {
  batch: string;
  holders: Array<{ name: string; qty: number }>;
  itemCode: string;
  itemName: string | null;
  owed: number;
}

const HTML_ESCAPES: Record<string, string> = {
  '"': '&quot;',
  '&': '&amp;',
  "'": '&#39;',
  '<': '&lt;',
  '>': '&gt;',
};
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);

/** The email the location's F&B Admins get when a return could not be covered in full. */
export function owedReturnEmail(input: {
  batches: OwedBatch[];
  grnNumber: string;
  locationName: string;
  transactionNumber: string;
}) {
  const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
  const owed = number.format(round(sum(input.batches.map((b) => b.owed))));
  const cell =
    'padding:6px 10px;border-bottom:1px solid #e4e7ec;text-align:left;vertical-align:top';
  const rows = input.batches
    .map((b) => {
      const item = b.itemName
        ? `${escapeHtml(b.itemName)} (${escapeHtml(b.itemCode)})`
        : escapeHtml(b.itemCode);
      const holders = b.holders.length
        ? b.holders.map((h) => `${escapeHtml(h.name)}: ${number.format(h.qty)}`).join('<br>')
        : 'Not found in any restaurant or counter';

      return `<tr><td style="${cell}">${item}</td><td style="${cell}">${escapeHtml(b.batch)}</td><td style="${cell}">${number.format(b.owed)}</td><td style="${cell}">${holders}</td></tr>`;
    })
    .join('');

  return {
    html: `<div style="font-family:Segoe UI,Arial,sans-serif;color:#101828;max-width:640px">
<p style="font-size:15px">The ERP sent a GRN reverse (return to vendor) for <b>${escapeHtml(input.locationName)}</b>. The Main Store did not hold all of it: what it held went back, and the rest is still owed to the vendor.</p>
<p style="font-size:14px">GRN <b>${escapeHtml(input.grnNumber)}</b> · Transaction ${escapeHtml(input.transactionNumber)}</p>
<table style="border-collapse:collapse;font-size:14px;margin:12px 0">
<thead><tr><th style="${cell}">Item</th><th style="${cell}">Batch</th><th style="${cell}">Owed</th><th style="${cell}">Held at</th></tr></thead>
<tbody>${rows}</tbody></table>
<p style="font-size:14px;margin-bottom:4px">To settle it:</p>
<ul style="font-size:14px;margin-top:0;padding-left:20px">
<li>If a restaurant or counter has the batch, it sends it back to the Main Store on Inventory → Return to store. Once the store counts it in, AAHAR takes what is owed by itself.</li>
<li>If the ERP returned more than the vendor got, ask the ERP team to send a goods in (flag 0) of the difference for the batch. AAHAR settles it by itself.</li>
<li>If it was sold, used or wasted, close the GRN with a reason on Inventory → ERP GRNs.</li>
</ul>
<p style="font-size:14px">Until then the batch cannot be sold at the location's counters.</p>
<p style="font-size:13px;color:#667085">Max Healthcare · F&amp;B</p>
</div>`,
    subject: `GRN reverse ${input.grnNumber} at ${input.locationName}: ${owed} still owed to the vendor`,
  };
}
