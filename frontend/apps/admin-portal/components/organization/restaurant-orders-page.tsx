'use client';

import { useAuth } from '@/components/auth-provider';
import { useBreadcrumbLabel } from '@/components/breadcrumbs';
import { useConfirm } from '@/components/confirm-provider';
import { AppPageHeader, EmptyState } from '@/components/design-system';
import { OrderKeyButton } from '@/components/order-key-button';
import { paymentModeLabels } from '@/components/point-of-sale/shared';
import { KioskCounterPicker } from '@/components/organization/kiosk-counter-picker';
import { useToast } from '@/components/toast-provider';
import { Panel, Select, Skeleton } from '@/components/ui';
import { Modal } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { withBasePath } from '@/lib/base-path';
import { restaurantDetailQuery } from '@/lib/detail-queries';
import { queryKeys } from '@/lib/query-keys';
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
  ExternalLink,
  KeyRound,
  type LucideIcon,
  MonitorSmartphone,
  Printer,
  RefreshCw,
  Tv,
  Undo2,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';

// The kitchen and the TV see a new order within this.
const REFRESH_MS = 5000;

const columns: Array<{
  next?: { label: string; status: OrderStatus };
  status: OrderStatus;
  title: string;
}> = [
  { next: { label: 'Send to kitchen', status: 'PREPARING' }, status: 'PLACED', title: 'Active' },
  { next: { label: 'Ready', status: 'READY' }, status: 'PREPARING', title: 'In kitchen' },
  {
    next: { label: 'Collected', status: 'COLLECTED' },
    status: 'READY',
    title: 'Ready / delivery',
  },
];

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

function OrderCard({
  canUpdate,
  isPending,
  machines,
  now,
  onMove,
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
  order: RestaurantOrder;
}>) {
  const confirm = useConfirm();
  // Someone answers for every room delivery: Delivered waits for a steward.
  const needsSteward = order.channel === 'ROOM' && next?.status === 'COLLECTED' && !order.stewardId;
  // A Pay later bill still due goes with the Pine Labs machine its steward collects it on.
  const takesMachine = payLaterDue(order) && machines.length > 0;
  const [picked, setPicked] = useState<string | null>(null);
  const machineId =
    picked ?? order.stewardMachineId ?? (machines.length === 1 ? machines[0]!.id : '');
  // Given with a machine, it is delivered once paid (on the machine, or at the till).
  const unpaid =
    next?.status === 'COLLECTED' && payLaterDue(order) && Boolean(order.stewardMachineId);

  return (
    <li className="rounded-md border border-ds-border bg-ds-surface p-3 shadow-sm">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-2xl font-bold tabular-nums text-ds-text">{order.orderNumber}</span>
        <span className="flex items-center gap-2 text-xs text-ds-muted">
          <span className="rounded bg-ds-subtle px-1.5 py-0.5 font-medium">
            {order.channel === 'ROOM'
              ? 'Room'
              : order.channel === 'TABLE'
                ? 'Table'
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
                {paidOnline(order) ? ' (online)' : ''}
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
      {/* Stewards take orders to rooms; a counter order is picked up and needs none. Given to one
          from In kitchen on (the user, 2026-12-05), not while it waits in Active; Ready keeps the
          picker for an order a steward brought back. */}
      {order.channel !== 'ROOM' || order.status === 'PLACED' ? null : onSteward ? (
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
      ) : order.stewardName ? (
        <p className="mt-2 text-xs text-ds-text-3">
          Steward: <span className="font-semibold text-ds-text">{order.stewardName}</span>
        </p>
      ) : null}
      {canUpdate ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {next ? (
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
              Not ready
            </Button>
          ) : null}
          {/* Ready too (the user, 2026-12-21): its payment then waits on Refunds owed. */}
          {order.source === 'COUNTER' ? null : (
            // A counter bill is cancelled from Bill history, with a reason and a restock.
            <Button
              disabled={isPending}
              onClick={() =>
                void confirm({
                  confirmLabel: 'Cancel order',
                  title: `Cancel order ${order.orderNumber}?`,
                  tone: 'danger',
                }).then((confirmed) => {
                  if (confirmed) onMove('CANCELLED');
                })
              }
              size="sm"
              type="button"
              variant="ghost"
            >
              Cancel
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

/** The New / Preparing / Ready columns, each card moving its order on a tap. */
export function OrderBoard({
  orders,
  restaurantId,
}: Readonly<{ orders: RestaurantOrder[]; restaurantId: string }>) {
  const { hasPermission } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const now = useNow();
  const canUpdate = hasPermission('ORDER_UPDATE');
  const canAssign = hasPermission('ORDER_STEWARD_ASSIGN');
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

  return (
    <div className="grid gap-4 md:grid-cols-3">
      {columns.map((column) => {
        const inColumn = orders.filter((order) => order.status === column.status);

        return (
          <Panel className="flex min-h-48 flex-col p-0" key={column.status}>
            <h2 className="flex items-center justify-between border-b border-ds-border px-4 py-2.5 text-sm font-semibold text-ds-text">
              {column.title}
              <span className="rounded-full bg-ds-subtle px-2 py-0.5 text-xs tabular-nums text-ds-muted">
                {inColumn.length}
              </span>
            </h2>
            <ul className="flex-1 space-y-3 p-3">
              {inColumn.map((order) => (
                <OrderCard
                  canUpdate={canUpdate}
                  isPending={
                    (moveMutation.isPending && moveMutation.variables?.id === order.id) ||
                    (stewardMutation.isPending && stewardMutation.variables?.id === order.id)
                  }
                  key={order.id}
                  machines={machinesQuery.data ?? []}
                  next={column.next}
                  now={now}
                  onMove={(status) => moveMutation.mutate({ id: order.id, status })}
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
          </Panel>
        );
      })}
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
          hasPermission('RESTAURANT_UPDATE') ? (
            <Button onClick={() => setScreensOpen(true)} type="button" variant="outline">
              <MonitorSmartphone aria-hidden="true" className="h-4 w-4" />
              Screens & links
            </Button>
          ) : null
        }
        description="Every order for this restaurant (till, kiosk, QR or another app), as the kitchen works it."
        eyebrow={restaurantName ?? 'Restaurant'}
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
