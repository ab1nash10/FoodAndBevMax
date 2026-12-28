'use client';

import { OrderPacksDialog } from '@/components/point-of-sale/pack-dialogs';
import { useAuth } from '@/components/auth-provider';
import { useBreadcrumbLabel } from '@/components/breadcrumbs';
import { useConfirm } from '@/components/confirm-provider';
import { AppPageHeader, EmptyState } from '@/components/design-system';
import { OrderKeyButton } from '@/components/order-key-button';
import { paymentModeLabels } from '@/components/point-of-sale/shared';
import { KioskCounterPicker } from '@/components/organization/kiosk-counter-picker';
import { useToast } from '@/components/toast-provider';
import { Panel, Select, Skeleton } from '@/components/ui';
import { FilterTabs, Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { withBasePath } from '@/lib/base-path';
import { restaurantDetailQuery } from '@/lib/detail-queries';
import { queryKeys } from '@/lib/query-keys';
import { useUrlParam } from '@/lib/use-url-state';
import type {
  OrderSource,
  OrderStatus,
  Restaurant,
  RestaurantOrder,
  StewardMachine,
} from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  Ellipsis,
  ExternalLink,
  KeyRound,
  type LucideIcon,
  MonitorSmartphone,
  Printer,
  RefreshCw,
  Tv,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import { type ReactNode, useEffect, useId, useState } from 'react';

// The kitchen and the TV see a new order within this.
const REFRESH_MS = 5000;

/** What a card's button does next, by where its order stands. */
const nextStep: Partial<Record<OrderStatus, { label: string; status: OrderStatus }>> = {
  // Waiting to be taken (a guest's QR or kiosk order): accepted, it goes to the kitchen.
  PLACED: { label: 'Accept', status: 'PREPARING' },
  PREPARING: { label: 'Ready', status: 'READY' },
  READY: { label: 'Collected', status: 'COLLECTED' },
};

const stages = ['active', 'kitchen', 'delivery'] as const;
const legs = ['pick', 'deliver'] as const;

/** A ready order is to be picked until its steward takes it, then to be delivered. */
function placeOf({ pickedUpAt, status }: RestaurantOrder) {
  if (status === 'PLACED') return { leg: null, stage: 'active' };
  if (status === 'PREPARING') return { leg: null, stage: 'kitchen' };

  return { leg: pickedUpAt ? 'deliver' : 'pick', stage: 'delivery' };
}

const sourceLabels: Record<OrderSource, string> = {
  COUNTER: 'Counter',
  KIOSK: 'Kiosk',
  OTHER: 'App',
  POS: 'POS',
  QR: 'QR',
};

/**
 * A room bill on Pay later, its payment still to be taken: its steward takes a Pine Labs machine
 * to collect it at the bed (where the location has one set up), and it is delivered once paid.
 */
const payLaterDue = (order: RestaurantOrder) =>
  order.channel === 'ROOM' && order.paymentMode === 'PAY_LATER' && !order.collectedAt;

/** Taken by the guest themselves (QR, kiosk, an app): paid online, not at a till. */
const paidOnline = (order: RestaurantOrder) => order.source !== 'COUNTER' && order.source !== 'POS';

/** Still in the kitchen past when its slowest dish should be done. */
const delayed = (order: RestaurantOrder, now: number) =>
  (order.status === 'PLACED' || order.status === 'PREPARING') &&
  Boolean(order.readyBy) &&
  now > new Date(order.readyBy!).getTime();

function minutesSince(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));

  return minutes < 1 ? 'just now' : `${minutes} min`;
}

/** Ticks once a minute so the "x min" ages move without a refetch. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);

    return () => window.clearInterval(timer);
  }, []);

  return now;
}

/** One thing set up from the panel: its name, what it is for, and its buttons. */
function Setting({
  children,
  description,
  icon: Icon,
  title,
}: Readonly<{ children: ReactNode; description: string; icon: LucideIcon; title: string }>) {
  const id = useId();

  return (
    <section
      aria-labelledby={id}
      className="flex gap-3.5 rounded-2xl border border-ds-border bg-ds-surface p-4"
    >
      <span
        aria-hidden="true"
        className="grid size-9 shrink-0 place-items-center rounded-xl bg-ds-primary-soft text-ds-link"
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-ds-text" id={id}>
          {title}
        </h3>
        <p className="mt-0.5 text-xs leading-relaxed text-ds-muted">{description}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>
      </div>
    </section>
  );
}

/**
 * The restaurant's screens, set up once and then left alone: the TV board and the kiosk (one
 * secret between them), the kitchen printer (its own, the user 2026-12-04) and the order key. In a
 * side panel so the page itself is the orders (the user, 2026-12-05: the header was cluttered);
 * nothing here is asked for until it opens.
 */
function ScreensPanel({
  onClose,
  restaurant,
  restaurantId,
}: Readonly<{ onClose: () => void; restaurant?: Restaurant; restaurantId: string }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const confirm = useConfirm();
  const boardQuery = useQuery({
    queryFn: async () =>
      (await organizationApi.getRestaurantBoardLink(restaurantId)).data.boardToken,
    queryKey: queryKeys.restaurantBoardLink(restaurantId),
    staleTime: Infinity,
  });
  const printerQuery = useQuery({
    queryFn: async () =>
      (await organizationApi.getRestaurantKitchenPrinterLink(restaurantId)).data.token,
    queryKey: queryKeys.restaurantKitchenPrinterLink(restaurantId),
    staleTime: Infinity,
  });
  const notReplaced = (error: unknown) =>
    showToast({
      description: getApiErrorMessage(error),
      title: 'Link not replaced',
      variant: 'error',
    });
  const newBoard = useMutation({
    mutationFn: async () =>
      (await organizationApi.getRestaurantBoardLink(restaurantId, true)).data.boardToken,
    onError: notReplaced,
    onSuccess(token) {
      queryClient.setQueryData(queryKeys.restaurantBoardLink(restaurantId), token);
      showToast({ description: 'The old TV link no longer works.', title: 'New TV link ready' });
    },
  });
  const newPrinter = useMutation({
    mutationFn: async () =>
      (await organizationApi.getRestaurantKitchenPrinterLink(restaurantId, true)).data.token,
    onError: notReplaced,
    onSuccess(token) {
      queryClient.setQueryData(queryKeys.restaurantKitchenPrinterLink(restaurantId), token);
      showToast({
        description: 'The old kitchen printer link no longer prints.',
        title: 'New kitchen printer link ready',
      });
    },
  });
  const link = (path: string, token: string | undefined) =>
    token
      ? `${window.location.origin}${withBasePath(`/${path}/${restaurantId}?token=${token}`)}`
      : null;
  const boardUrl = link('board', boardQuery.data);
  // The self-service kiosk opens with the same secret as the TV board.
  const kioskUrl = link('kiosk', boardQuery.data);
  const printerUrl = link('kitchen-printer', printerQuery.data);

  // Open, Copy link and (for a link of its own) New link: the same three in every section.
  const buttons = (
    url: string | null,
    copied: { description: string; title: string },
    renew?: { description: string; pending: boolean; run: () => void; title: string },
  ) => (
    <>
      <Button
        disabled={!url}
        onClick={() => url && window.open(url, '_blank', 'noopener')}
        size="sm"
        type="button"
      >
        Open
        <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
      </Button>
      <Button
        disabled={!url}
        onClick={() => {
          if (url) void navigator.clipboard.writeText(url).then(() => showToast(copied));
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        <Copy aria-hidden="true" className="h-4 w-4" />
        Copy link
      </Button>
      {renew ? (
        <Button
          disabled={!url || renew.pending}
          onClick={() =>
            void confirm({
              confirmLabel: 'Make new link',
              description: renew.description,
              title: renew.title,
              tone: 'danger',
            }).then((confirmed) => {
              if (confirmed) renew.run();
            })
          }
          size="sm"
          title="Make a new link and turn the current one off"
          type="button"
          variant="ghost"
        >
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          New link
        </Button>
      ) : null}
    </>
  );

  return (
    <Modal
      description="Set up once on each device: open its link there, or copy it across."
      onClose={onClose}
      open
      side
      title="Screens & links"
    >
      <div className="space-y-3">
        <Setting
          description="Order numbers being made and ready to collect, on the TV by the counter."
          icon={Tv}
          title="TV board"
        >
          {buttons(
            boardUrl,
            { description: 'Open it in the TV’s browser.', title: 'TV link copied' },
            {
              description: 'TV boards and kiosks using the current link will stop working.',
              pending: newBoard.isPending,
              run: () => newBoard.mutate(),
              title: 'Make a new TV and kiosk link?',
            },
          )}
        </Setting>
        <Setting
          description="Guests order and pay here. It shares the TV board’s link."
          icon={MonitorSmartphone}
          title="Kiosk"
        >
          {buttons(kioskUrl, {
            description: 'Open it full screen in the kiosk’s browser.',
            title: 'Kiosk link copied',
          })}
          {/* The kiosk takes paid orders only once a counter is picked, and while its shift is open. */}
          {restaurant ? (
            <KioskCounterPicker
              className="mt-2 basis-full"
              key={restaurant.id}
              restaurant={restaurant}
            />
          ) : null}
        </Setting>
        <Setting
          description="Prints each new order’s ticket, from Chrome on the computer the kitchen printer is set up on."
          icon={Printer}
          title="Kitchen printer"
        >
          {buttons(
            printerUrl,
            {
              description: 'Open it in Chrome on the computer the kitchen printer is set up on.',
              title: 'Kitchen printer link copied',
            },
            {
              description: 'The kitchen printer using the current link will stop printing.',
              pending: newPrinter.isPending,
              run: () => newPrinter.mutate(),
              title: 'Make a new kitchen printer link?',
            },
          )}
        </Setting>
        <Setting
          description="Lets other apps (QR ordering, outside kiosks) send orders here. Shown once; a new key turns the old one off."
          icon={KeyRound}
          title="Order key"
        >
          <OrderKeyButton
            issue={async () =>
              (await organizationApi.issueRestaurantOrderKey(restaurantId)).data.apiKey
            }
            label="Order key"
            name={restaurant?.restaurantName ?? 'this restaurant'}
            usage="lets this restaurant's kiosks, QR ordering and other apps send orders here"
          />
        </Setting>
      </div>
    </Modal>
  );
}

type Steward = { employeeCode: string; id: string; name: string };

/** What Cancel order & refund did, said the same from the board and beside the till. */
export function refundToast(
  orderNumber: string,
  done: 'cancelled' | 'rejected',
  { reason, refunded }: { reason?: string; refunded: boolean },
) {
  if (refunded) {
    return { title: `Order ${orderNumber} ${done} and refunded`, variant: 'success' as const };
  }

  return {
    description: reason ? `${reason} It is waiting on Refunds owed.` : undefined,
    title: `Order ${orderNumber} ${done}, not refunded`,
    variant: 'error' as const,
  };
}

function OrderCard({
  canUpdate,
  isPending,
  machines,
  now,
  onMove,
  onCancelRefund,
  onDelay,
  onDeliverNow,
  onPickUp,
  onSteward,
  order,
  next,
  stewards,
}: Readonly<{
  canUpdate: boolean;
  isPending: boolean;
  /** The location's Pine Labs machines a steward may carry (none set up: the till collects). */
  machines: StewardMachine[];
  /** Set when the user may give orders to stewards; machineId for a Pay later bill still due. */
  onSteward?: (stewardId: string | null, machineId?: string) => void;
  stewards: Steward[];
  next?: { label: string; status: OrderStatus };
  now: number;
  onMove: (status: OrderStatus) => void;
  onPickUp: () => void;
  onCancelRefund: () => void;
  onDelay: (minutes: 5 | 10 | 15) => void;
  /** From the kitchen straight to handed over: Ready, then Delivered. */
  onDeliverNow: () => void;
  order: RestaurantOrder;
}>) {
  const confirm = useConfirm();
  // Someone answers for every room delivery: Delivered waits for a steward.
  const needsSteward = order.channel === 'ROOM' && next?.status === 'COLLECTED' && !order.stewardId;
  const [assigning, setAssigning] = useState(false);
  const [more, setMore] = useState(false);
  const [scanning, setScanning] = useState(false);
  const inKitchen = order.status === 'PREPARING';
  // Paid online by the guest: cancelling it sends the money back.
  const appOrder = order.source === 'QR' || order.source === 'KIOSK';
  const cancelLabel =
    appOrder && order.paymentMode !== 'PAY_LATER' ? 'Cancel order & refund' : 'Cancel order';
  const cannotDeliver =
    (order.channel === 'ROOM' && !order.stewardId) ||
    (payLaterDue(order) && Boolean(order.stewardMachineId));
  const cancelOrder = () => {
    setMore(false);
    void confirm({
      confirmLabel: cancelLabel,
      description: appOrder ? 'The guest’s payment is sent back to them.' : undefined,
      title: `Cancel order ${order.orderNumber}?`,
      tone: 'danger',
    }).then((confirmed) => {
      if (!confirmed) return;
      if (appOrder) onCancelRefund();
      else onMove('CANCELLED');
    });
  };
  // Ready, and still on the kitchen's pass: its steward picks it up before delivering it.
  const toPickUp = order.channel === 'ROOM' && order.status === 'READY' && !order.pickedUpAt;
  // A Pay later bill still due goes with the Pine Labs machine its steward collects it on.
  const takesMachine = payLaterDue(order) && machines.length > 0;
  const [picked, setPicked] = useState<string | null>(null);
  const machineId =
    picked ?? order.stewardMachineId ?? (machines.length === 1 ? machines[0]!.id : '');
  // Given with a machine, it is delivered once paid (on the machine, or at the till).
  const unpaid =
    !toPickUp &&
    next?.status === 'COLLECTED' &&
    payLaterDue(order) &&
    Boolean(order.stewardMachineId);

  const pickers = onSteward ? (
    <div className="mt-2 space-y-1.5">
      {takesMachine ? (
        <label className="flex items-center gap-2 text-xs font-semibold text-ds-text-3">
          Machine
          <Select
            aria-label={`Pine Labs machine for order ${order.orderNumber}`}
            className="h-8 min-w-0 flex-1 text-xs"
            disabled={isPending}
            onChange={(event) => {
              const id = event.target.value;

              setPicked(id);
              // Given already: the steward took another machine, saved at once.
              if (order.stewardId && id) onSteward(order.stewardId, id);
            }}
            value={machineId}
          >
            <option value="">Choose…</option>
            {machines.map((machine) => (
              <option key={machine.id} value={machine.id}>
                {machine.name}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      <label className="flex items-center gap-2 text-xs font-semibold text-ds-text-3">
        Steward
        <Select
          aria-label={`Steward for order ${order.orderNumber}`}
          className="h-8 min-w-0 flex-1 text-xs"
          disabled={isPending || (takesMachine && !machineId)}
          onChange={(event) => {
            const stewardId = event.target.value || null;

            if (takesMachine && stewardId) onSteward(stewardId, machineId);
            else onSteward(stewardId);
            setAssigning(false);
          }}
          value={order.stewardId ?? ''}
        >
          <option value="">None</option>
          {stewards.map((steward) => (
            <option key={steward.id} value={steward.id}>
              {steward.name} ({steward.employeeCode})
            </option>
          ))}
        </Select>
      </label>
      {takesMachine && !machineId ? (
        <p className="text-xs text-ds-text-3">
          Pick the Pine Labs machine first: the steward collects the bill on it.
        </p>
      ) : null}
    </div>
  ) : null;

  return (
    <li className="rounded-tile border border-ds-border bg-ds-surface p-3.5 shadow-sm">
      <Modal onClose={() => setAssigning(false)} open={assigning} title="Assign steward">
        {pickers}
      </Modal>
      <Modal onClose={() => setMore(false)} open={more} title={`Order ${order.orderNumber}`}>
        <div className="grid gap-2">
          {order.channel === 'ROOM' && onSteward ? (
            <Button
              onClick={() => {
                setMore(false);
                setAssigning(true);
              }}
              type="button"
              variant="outline"
            >
              {order.stewardId ? 'Change steward' : 'Assign steward'}
            </Button>
          ) : null}
          {([5, 10, 15] as const).map((minutes) => (
            <Button
              key={minutes}
              onClick={() => {
                setMore(false);
                onDelay(minutes);
              }}
              type="button"
              variant="outline"
            >
              Delay {minutes} min
            </Button>
          ))}
          {order.source === 'COUNTER' ? (
            // A till bill is cancelled from its bill, with a reason; its money is given back there.
            <Button asChild variant="outline">
              <Link href="/pos/history">Cancel from Bill history</Link>
            </Button>
          ) : (
            <Button onClick={cancelOrder} type="button" variant="outline">
              <span className="text-ds-status-bad-fg">{cancelLabel}</span>
            </Button>
          )}
          <Button
            disabled={cannotDeliver}
            onClick={() => {
              setMore(false);
              onDeliverNow();
            }}
            title={cannotDeliver ? 'Needs a steward, and any Pay later bill collected' : undefined}
            type="button"
          >
            Ready & delivered
          </Button>
          <Button onClick={() => setMore(false)} type="button" variant="ghost">
            Cancel
          </Button>
        </div>
      </Modal>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-2xl font-bold tabular-nums text-ds-text">{order.orderNumber}</span>
        <span className="flex items-center gap-2 text-xs text-ds-muted">
          <span className="rounded bg-ds-subtle px-1.5 py-0.5 font-medium">
            {order.channel === 'ROOM'
              ? 'Room'
              : order.channel === 'TABLE'
                ? 'Table'
                : order.source === 'COUNTER'
                  ? 'POS Order'
                  : sourceLabels[order.source]}
          </span>
          {minutesSince(order.placedAt, now)}
        </span>
      </div>
      {order.tableName ? (
        <p className="mt-1 text-sm font-semibold text-ds-link">Table {order.tableName}</p>
      ) : order.roomNumber ? (
        <p className="mt-1 text-sm font-semibold text-ds-link">
          Room {order.roomNumber}
          {order.bedNumber ? ` · Bed ${order.bedNumber}` : ''}
        </p>
      ) : null}
      {order.billNumber ? (
        <p className="font-mono text-[11px] text-ds-muted">{order.billNumber}</p>
      ) : null}
      {/* The old app's tags (the user, 2026-12-21): paid or not, how, and late. */}
      {order.paymentMode || delayed(order, now) ? (
        <p className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] font-semibold">
          {order.paymentMode ? (
            <>
              {order.paymentMode === 'PAY_LATER' && !order.collectedAt ? (
                <span className="rounded bg-ds-status-bad-bg px-1.5 py-0.5 text-ds-status-bad-fg">
                  Not paid
                </span>
              ) : (
                <span className="rounded bg-ds-status-ok-bg px-1.5 py-0.5 text-ds-status-ok-fg">
                  Paid
                </span>
              )}
              <span className="rounded bg-ds-subtle px-1.5 py-0.5 text-ds-text">
                {paymentModeLabels[order.paymentMode]}
                {paidOnline(order) ? ' (online)' : order.paymentMode === 'UPI' ? ' (manual)' : ''}
              </span>
            </>
          ) : null}
          {delayed(order, now) ? (
            <span className="rounded bg-ds-status-pending-bg px-1.5 py-0.5 text-ds-status-pending-fg">
              Delayed
            </span>
          ) : null}
        </p>
      ) : null}
      {order.grandTotal != null ? (
        <p className="mt-2 text-sm font-bold tabular-nums text-ds-text">
          ₹{order.grandTotal.toFixed(2)}
        </p>
      ) : null}
      {order.items.length ? (
        <ul className="mt-2 space-y-0.5 text-sm text-ds-text">
          {order.items.map((item, index) => (
            <li key={`${item.name}-${index}`}>
              <span className="font-semibold tabular-nums">{item.quantity} ×</span> {item.name}
              {item.note ? <span className="block text-xs text-ds-muted">{item.note}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {order.instructions ? (
        <p className="mt-2 rounded bg-ds-status-pending-bg px-2 py-1 text-xs text-ds-status-pending-fg">
          {order.instructions}
        </p>
      ) : null}
      {/* A steward gave it back from the bed: someone decides who takes it now, or cancels it. */}
      {order.undeliveredReason && !order.stewardId ? (
        <p className="mt-2 rounded bg-ds-status-bad-bg px-2 py-1 text-xs font-semibold text-ds-status-bad-fg">
          Couldn’t deliver: {order.undeliveredReason}. Give it to a steward again or cancel it.
        </p>
      ) : null}
      {/* Stewards take orders to rooms; a counter order needs none. Picked on the card while in
          the kitchen, or from the button once ready. */}
      {order.channel === 'ROOM' && order.stewardName ? (
        <p className="mt-2 text-xs text-ds-text-3">
          Steward: <span className="font-semibold text-ds-text">{order.stewardName}</span>
        </p>
      ) : null}
      {scanning ? (
        <OrderPacksDialog
          onClose={() => setScanning(false)}
          orderId={order.id}
          orderNumber={order.orderNumber}
        />
      ) : null}
      {canUpdate ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {order.hasPacks ? (
            <Button onClick={() => setScanning(true)} size="sm" type="button" variant="outline">
              Scan packs
            </Button>
          ) : null}
          {order.status === 'READY' && order.channel === 'ROOM' && onSteward ? (
            <Button
              disabled={isPending}
              onClick={() => setAssigning(true)}
              size="sm"
              type="button"
              variant={order.stewardId ? 'outline' : undefined}
            >
              {order.stewardId ? 'Change steward' : 'Assign steward'}
            </Button>
          ) : null}
          {toPickUp ? (
            !order.stewardId ? null : (
              <Button disabled={isPending} onClick={onPickUp} size="sm" type="button">
                Picked up
              </Button>
            )
          ) : next ? (
            <Button
              disabled={isPending || needsSteward || unpaid}
              onClick={() => onMove(next.status)}
              size="sm"
              title={needsSteward ? 'Choose a steward first' : unpaid ? 'Not paid yet' : undefined}
              type="button"
            >
              {next.status === 'COLLECTED' && order.channel === 'ROOM'
                ? 'Delivered'
                : next.status === 'COLLECTED' && order.channel === 'TABLE'
                  ? 'Served'
                  : next.label}
            </Button>
          ) : null}
          {needsSteward ? (
            <p className="basis-full text-xs text-ds-text-3">
              Choose a steward first: they take it to the room.
            </p>
          ) : unpaid ? (
            <p className="basis-full text-xs text-ds-text-3">
              Not paid yet: the steward collects it on their Pine Labs machine, or the till collects
              it.
            </p>
          ) : null}
          {inKitchen ? (
            <>
              <Button
                disabled={isPending || cannotDeliver}
                onClick={onDeliverNow}
                size="sm"
                title={
                  cannotDeliver ? 'Needs a steward, and any Pay later bill collected' : undefined
                }
                type="button"
                variant="outline"
              >
                Delivered
              </Button>
              <Button
                aria-label={`More for order ${order.orderNumber}`}
                disabled={isPending}
                onClick={() => setMore(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                <Ellipsis aria-hidden="true" className="h-4 w-4" />
              </Button>
            </>
          ) : null}
          {order.status === 'READY' ? (
            <Button
              disabled={isPending}
              onClick={() => onMove('PREPARING')}
              size="sm"
              title="Back to preparing"
              type="button"
              variant="ghost"
            >
              <Undo2 aria-hidden="true" className="h-4 w-4" />
              Not prepared
            </Button>
          ) : null}
          {/* Ready too (the user, 2026-12-21): its payment then waits on Refunds owed. */}
          {inKitchen || order.source === 'COUNTER' ? null : (
            // A counter bill is cancelled from Bill history, with a reason and a restock.
            <Button
              disabled={isPending}
              onClick={cancelOrder}
              size="sm"
              type="button"
              variant="ghost"
            >
              {cancelLabel === 'Cancel order' ? 'Cancel' : cancelLabel}
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}

/**
 * A restaurant's live orders, as the kitchen works them: New -> Preparing -> Ready for pickup ->
 * Collected. Ready and preparing order numbers also show on the restaurant's TV board.
 */
export function useRestaurantOrders(restaurantId: string | undefined) {
  return useQuery({
    enabled: Boolean(restaurantId),
    queryFn: async () => (await organizationApi.listRestaurantOrders(restaurantId!)).data,
    queryKey: queryKeys.restaurantOrders(restaurantId),
    refetchInterval: REFRESH_MS,
  });
}

/**
 * Active, In kitchen and Delivery (to be picked, to be delivered), each card moving its order on
 * a tap (the user, 2026-12-23: as on their old order board).
 */
export function OrderBoard({
  frame,
  orders,
  restaurantId,
}: Readonly<{
  /**
   * The till's Orders screen, laid out as the old app's: a blue panel with full-width
   * tabs and filters, over the cards. `state` stands in for the cards (loading, failed).
   */
  frame?: { filters: ReactNode; state?: ReactNode };
  orders: RestaurantOrder[];
  restaurantId: string;
}>) {
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const now = useNow();
  const canUpdate = hasPermission('ORDER_UPDATE');
  const canAssign = hasPermission('ORDER_STEWARD_ASSIGN');
  const [stage, setStage] = useUrlParam<(typeof stages)[number]>('stage', 'active', stages);
  const [leg, setLeg] = useUrlParam<(typeof legs)[number]>('delivery', 'pick', legs);
  const stewardsQuery = useQuery({
    enabled: canAssign,
    queryFn: async () => (await organizationApi.listOrderStewards(restaurantId)).data,
    queryKey: queryKeys.restaurantOrders('stewards', restaurantId),
    staleTime: 60_000,
  });
  // Asked only while a Pay later room bill waits to be collected.
  const machinesQuery = useQuery({
    enabled: canAssign && orders.some(payLaterDue),
    queryFn: async () => (await organizationApi.listStewardMachines(restaurantId)).data,
    queryKey: queryKeys.restaurantOrders('steward-machines', restaurantId),
    staleTime: 60_000,
  });
  const stewardMutation = useMutation({
    mutationFn: ({
      id,
      machineId,
      stewardId,
    }: {
      id: string;
      machineId?: string;
      stewardId: string | null;
    }) =>
      machineId
        ? organizationApi.setOrderSteward(id, stewardId, machineId)
        : organizationApi.setOrderSteward(id, stewardId),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Steward not saved',
        variant: 'error',
      });
    },
    onSettled() {
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurantOrders(restaurantId) });
    },
  });
  const moveMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: OrderStatus }) =>
      organizationApi.setRestaurantOrderStatus(id, status),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Order not updated',
        variant: 'error',
      });
    },
    onSettled() {
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurantOrders(restaurantId) });
    },
  });

  const pickUpMutation = useMutation({
    mutationFn: (id: string) => organizationApi.pickUpRestaurantOrder(id),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Order not updated',
        variant: 'error',
      });
    },
    onSettled() {
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurantOrders(restaurantId) });
    },
  });
  const changed = () =>
    void queryClient.invalidateQueries({ queryKey: queryKeys.restaurantOrders(restaurantId) });
  const failed = (error: unknown) =>
    showToast({
      description: getApiErrorMessage(error),
      title: 'Order not updated',
      variant: 'error',
    });
  const delayMutation = useMutation({
    mutationFn: ({ id, minutes }: { id: string; minutes: 5 | 10 | 15 }) =>
      organizationApi.delayRestaurantOrder(id, minutes),
    onError: failed,
    onSettled: changed,
  });
  const deliverMutation = useMutation({
    mutationFn: async (id: string) => {
      await organizationApi.setRestaurantOrderStatus(id, 'READY');
      await organizationApi.setRestaurantOrderStatus(id, 'COLLECTED');
    },
    onError: failed,
    onSettled: changed,
  });
  const refundMutation = useMutation({
    mutationFn: async (order: RestaurantOrder) =>
      (await organizationApi.cancelAndRefundOrder(order.id)).data,
    onError: failed,
    onSettled: changed,
    onSuccess: (done, order) => showToast(refundToast(order.orderNumber, 'cancelled', done)),
  });
  const countIn = (which: (typeof stages)[number], step?: (typeof legs)[number]) =>
    orders.filter((order) => {
      const place = placeOf(order);

      return place.stage === which && (!step || place.leg === step);
    }).length;
  const shown = orders.filter((order) => {
    const place = placeOf(order);

    return place.stage === stage && (stage !== 'delivery' || place.leg === leg);
  });

  const tabs = (
    <>
      <FilterTabs
        label="Order stage"
        segmented={Boolean(frame)}
        onChange={setStage}
        options={[
          { count: countIn('active'), label: 'Active', value: 'active' },
          { count: countIn('kitchen'), label: 'In kitchen', value: 'kitchen' },
          { count: countIn('delivery'), label: 'Delivery', value: 'delivery' },
        ]}
        value={stage}
      />
      {stage === 'delivery' ? (
        <FilterTabs
          label="Delivery step"
          segmented={Boolean(frame)}
          onChange={setLeg}
          options={[
            { count: countIn('delivery', 'pick'), label: 'To be picked', value: 'pick' },
            { count: countIn('delivery', 'deliver'), label: 'To be delivered', value: 'deliver' },
          ]}
          value={leg}
        />
      ) : null}
    </>
  );

  return (
    <div className="space-y-3">
      {frame ? (
        <div className="space-y-3 rounded-card border border-ds-border bg-ds-surface p-3 shadow-card">
          {tabs}
          {frame.filters}
        </div>
      ) : (
        tabs
      )}
      {frame?.state ? (
        frame.state
      ) : shown.length === 0 ? (
        <Panel className="p-8 text-center text-sm text-ds-muted">
          {frame ? 'No orders found' : 'No orders here.'}
        </Panel>
      ) : (
        <ul className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((order) => (
            <OrderCard
              canUpdate={canUpdate}
              isPending={
                (pickUpMutation.isPending && pickUpMutation.variables === order.id) ||
                (deliverMutation.isPending && deliverMutation.variables === order.id) ||
                (refundMutation.isPending && refundMutation.variables?.id === order.id) ||
                (moveMutation.isPending && moveMutation.variables?.id === order.id) ||
                (stewardMutation.isPending && stewardMutation.variables?.id === order.id)
              }
              key={order.id}
              machines={machinesQuery.data ?? []}
              next={nextStep[order.status]}
              now={now}
              onMove={(status) => moveMutation.mutate({ id: order.id, status })}
              onPickUp={() => pickUpMutation.mutate(order.id)}
              onCancelRefund={() => refundMutation.mutate(order)}
              onDelay={(minutes) => delayMutation.mutate({ id: order.id, minutes })}
              onDeliverNow={() => deliverMutation.mutate(order.id)}
              onSteward={
                canAssign
                  ? (stewardId, machineId) =>
                      stewardMutation.mutate({ id: order.id, machineId, stewardId })
                  : undefined
              }
              order={order}
              stewards={stewardsQuery.data ?? []}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

export function RestaurantOrdersPageClient({ restaurantId }: Readonly<{ restaurantId: string }>) {
  const { hasPermission } = useAuth();
  const restaurantQuery = useQuery(restaurantDetailQuery(restaurantId));
  const ordersQuery = useRestaurantOrders(restaurantId);
  const orders = ordersQuery.data ?? [];
  const restaurantName = restaurantQuery.data?.restaurantName;
  // Names the record crumb: Restaurants > <name> > Orders.
  useBreadcrumbLabel(restaurantId, restaurantName);
  const [screensOpen, setScreensOpen] = useState(false);

  return (
    <div className="space-y-5">
      <AppPageHeader
        action={
          <>
            {/* Which restaurant this is: nothing else on the page says it. */}
            <span className="mr-auto min-w-0 truncate text-lg font-semibold text-ds-text">
              {restaurantName ?? 'Restaurant'}
            </span>
            {hasPermission('RESTAURANT_UPDATE') ? (
              <Button onClick={() => setScreensOpen(true)} type="button" variant="outline">
                <MonitorSmartphone aria-hidden="true" className="h-4 w-4" />
                Screens & links
              </Button>
            ) : null}
          </>
        }
        description="Every order for this restaurant (till, kiosk, QR or another app), as the kitchen works it."
        title="Orders"
      />
      {screensOpen ? (
        <ScreensPanel
          onClose={() => setScreensOpen(false)}
          restaurant={restaurantQuery.data}
          restaurantId={restaurantId}
        />
      ) : null}

      {ordersQuery.isLoading ? (
        <Panel className="p-4">
          <Skeleton className="h-40 w-full" />
        </Panel>
      ) : ordersQuery.isError ? (
        <Panel className="p-4 text-sm text-ds-muted">{getApiErrorMessage(ordersQuery.error)}</Panel>
      ) : orders.length === 0 ? (
        <Panel>
          <EmptyState
            description="Orders appear here as soon as they are placed. A POS sends them with its key (POS & payment machines); kiosks, QR ordering and other apps with this restaurant's Order key."
            title={`No open orders${restaurantName ? ` at ${restaurantName}` : ''}`}
          />
        </Panel>
      ) : (
        <OrderBoard orders={orders} restaurantId={restaurantId} />
      )}
    </div>
  );
}
