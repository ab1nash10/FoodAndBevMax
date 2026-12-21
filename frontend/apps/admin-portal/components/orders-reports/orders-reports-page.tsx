'use client';

import type { AmendableBill, OrderReportRow, PaymentMode, RefundOwed } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CircleCheck, CircleX, Loader2, Plus, Printer, Undo2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useAuth } from '@/components/auth-provider';
import { useConfirm } from '@/components/confirm-provider';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable, type DataColumn } from '@/components/data-table';
import { AppPageHeader, ListPager } from '@/components/design-system';
import { ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { QueryState } from '@/components/location-empty-states';
import { providerLabels } from '@/components/point-of-sale/online-payment-dialog';
import { formatMoney, printBill, todayInIndia } from '@/components/point-of-sale/shared';
import { useToast } from '@/components/toast-provider';
import { Field, Input, Label, Panel, Select } from '@/components/ui';
import { FilterSearch, Modal, SavedViewTabs } from '@/components/ui-controls';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import {
  setUrlParams,
  useOnScopeChange,
  useUrlNumberParam,
  useUrlParam,
  useUrlSearchParam,
} from '@/lib/use-url-state';
import { cn } from '@/lib/utils';
import {
  formatStepTime,
  historyOf,
  minutesLabel,
  orderTypeQuery,
  paymentLabel,
  paymentModeNames,
  type OrderType,
} from './shared';

type Tab = 'amendments' | 'complimentary' | 'orders';

const tabs: Array<{ label: string; value: Tab }> = [
  { label: 'Orders & reports', value: 'orders' },
  { label: 'Complimentary orders', value: 'complimentary' },
  { label: 'Order amendments', value: 'amendments' },
];

const orderedAt = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'Asia/Kolkata',
});

/** Orders & reports: every counter bill, the complimentary ones, and amendments to bills. */
export function OrdersReportsPageClient() {
  const [tab, setTab] = useUrlParam<Tab>('tab', 'orders', [
    'amendments',
    'complimentary',
    'orders',
  ]);

  return (
    <section className="space-y-4">
      <AppPageHeader
        description="Every bill raised at the counters: its steps, money and payment, the complimentary ones, and amendments made to bills."
        title="Orders & reports"
      />
      <RefundsOwed />
      <Panel className="overflow-hidden">
        <SavedViewTabs
          label="Orders and reports views"
          onChange={(next) => {
            setUrlParams({ page: null, q: null });
            setTab(next);
          }}
          value={tab}
          views={tabs}
        />
        {tab === 'amendments' ? (
          <AmendmentsTab />
        ) : (
          <OrdersTab complimentary={tab === 'complimentary'} key={tab} />
        )}
      </Panel>
    </section>
  );
}

const paidAt = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
});

/**
 * Online payments owed back to the guest, worked out by the server: no bill took the money (a QR
 * or kiosk order that could not be placed, a till payment given up) or its bill was cancelled
 * since. Refund sends a PayU or Razorpay payment back through its gateway; a Pine Labs one is
 * given back in cash (the user, 2026-12-10), anything else by hand, then marked. Shown only while
 * there are any.
 */
function RefundsOwed() {
  const { scopedHospitalId } = useLocationContext();
  const { hasPermission } = useAuth();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.orderReports('refunds', scopedHospitalId ?? 'all');
  const query = useQuery({
    queryFn: async () => (await organizationApi.listRefunds(scopedHospitalId)).data.items,
    queryKey,
  });
  // Refunds are approved like IHC meals (the user, 2026-12-21): an approver refunds at once;
  // anyone else's Refund or Mark refunded asks, and waits on this list for an approver.
  const mayApprove = hasPermission('REFUND_APPROVE');
  const mayAct = mayApprove || hasPermission('ORDER_AMEND');
  const [rejecting, setRejecting] = useState<RefundOwed | null>(null);
  const asked = () => showToast({ title: 'Sent for approval.', variant: 'success' });
  const refunded = useMutation({
    mutationFn: async (id: string) => (await organizationApi.markPaymentRefunded(id)).data,
    onError: (error) =>
      showToast({ description: getApiErrorMessage(error), title: 'Not marked', variant: 'error' }),
    // Also when another admin marked it first (409): the list shows what is still owed.
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    onSuccess: (done) =>
      done.requested ? asked() : showToast({ title: 'Marked refunded.', variant: 'success' }),
  });
  const sent = useMutation({
    mutationFn: async (item: RefundOwed) => (await organizationApi.refundPayment(item.id)).data,
    onError: (error) =>
      showToast({
        description: getApiErrorMessage(error),
        title: 'Not refunded',
        variant: 'error',
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    onSuccess: (done, item) =>
      done.requested
        ? asked()
        : showToast({ title: `Refunded through ${providerLabel(item)}.`, variant: 'success' }),
  });
  const approved = useMutation({
    mutationFn: (item: RefundOwed) => organizationApi.approveRefund(item.id),
    onError: (error) =>
      showToast({
        description: getApiErrorMessage(error),
        title: 'Not refunded',
        variant: 'error',
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    onSuccess: (_, item) =>
      showToast({
        title: item.approval?.send ? 'Refund approved and sent.' : 'Refund approved and marked.',
        variant: 'success',
      }),
  });
  const busy = refunded.isPending || sent.isPending || approved.isPending;
  const items = query.data ?? [];

  if (items.length === 0) return null;

  /** The gateway sends it, or it was given back by hand: what Refund / Mark refunded would do. */
  const whatHappens = (item: RefundOwed, send: boolean) =>
    send
      ? `${providerLabel(item)} sends ${formatMoney(item.amount)} back to how the guest paid (payment ${item.paymentReference ?? ''}). It leaves this list.`
      : item.provider === 'PINELABS'
        ? `Only once ${formatMoney(item.amount)} is given back to the guest in cash. It leaves this list.`
        : 'Only once the gateway has refunded it, using its payment reference. It leaves this list.';

  const ask = (item: RefundOwed, send: boolean) =>
    void confirm({
      confirmLabel: 'Send for approval',
      description: `An approver approves it first. Then: ${whatHappens(item, send)}`,
      title: `Send ${formatMoney(item.amount)} refund for approval?`,
    }).then((ok) => {
      if (!ok) return;
      if (send) sent.mutate(item);
      else refunded.mutate(item.id);
    });

  const actions = (item: RefundOwed) => {
    if (item.approval) {
      return mayApprove ? (
        <div className="flex gap-2 whitespace-nowrap">
          <Button
            disabled={busy}
            onClick={() =>
              void confirm({
                confirmLabel: item.approval?.send
                  ? 'Approve and refund'
                  : 'Approve and mark refunded',
                description: whatHappens(item, Boolean(item.approval?.send)),
                title: `Approve ${formatMoney(item.amount)} refund?`,
              }).then((ok) => {
                if (ok) approved.mutate(item);
              })
            }
            size="sm"
            type="button"
          >
            <CircleCheck className="h-3.5 w-3.5" />
            Approve refund
          </Button>
          <Button
            disabled={busy}
            onClick={() => setRejecting(item)}
            size="sm"
            type="button"
            variant="outline"
          >
            <CircleX className="h-3.5 w-3.5" />
            Reject
          </Button>
        </div>
      ) : null;
    }

    return (
      <div className="flex gap-2 whitespace-nowrap">
        {sendsRefunds(item) ? (
          <Button
            disabled={busy}
            onClick={() =>
              mayApprove
                ? void confirm({
                    confirmLabel: 'Refund',
                    description: whatHappens(item, true),
                    title: `Refund ${formatMoney(item.amount)} to the guest?`,
                  }).then((ok) => {
                    if (ok) sent.mutate(item);
                  })
                : ask(item, true)
            }
            size="sm"
            type="button"
          >
            <Undo2 className="h-3.5 w-3.5" />
            {mayApprove ? 'Refund' : 'Ask to refund'}
          </Button>
        ) : null}
        <Button
          disabled={busy}
          onClick={() =>
            mayApprove
              ? void confirm({
                  confirmLabel: 'Mark refunded',
                  description: whatHappens(item, false),
                  title: `Mark ${formatMoney(item.amount)} refunded?`,
                }).then((ok) => {
                  if (ok) refunded.mutate(item.id);
                })
              : ask(item, false)
          }
          size="sm"
          type="button"
          variant="outline"
        >
          <CircleCheck className="h-3.5 w-3.5" />
          {mayApprove ? 'Mark refunded' : 'Ask to mark refunded'}
        </Button>
      </div>
    );
  };

  return (
    <Panel className="overflow-hidden border-ds-status-bad-fg/30">
      <div className="border-b border-ds-divider bg-ds-status-bad-bg px-4 py-3 text-ds-status-bad-fg">
        <h2 className="text-sm font-bold">
          Owed back: {items.length} online {items.length === 1 ? 'payment' : 'payments'} to refund
        </h2>
        <p className="text-xs">
          The guest paid online, but no bill took the money or its bill was cancelled. Refund sends
          a PayU or Razorpay payment back to the guest. Give a Pine Labs payment back in cash, then
          mark it refunded. A refund waits for an approver unless you approve refunds yourself.
        </p>
      </div>
      <DataTable
        className="min-w-200"
        columns={[
          {
            cell: (item) => paidAt.format(new Date(item.paidAt ?? item.createdAt)),
            cellClassName: 'whitespace-nowrap',
            header: 'Paid at',
            key: 'paidAt',
            sortValue: (item) => item.paidAt ?? item.createdAt,
          },
          {
            cell: (item) => item.restaurantName,
            header: 'Restaurant',
            key: 'restaurant',
            sortValue: (item) => item.restaurantName,
          },
          { cell: (item) => item.billNumber ?? '–', header: 'Bill', key: 'bill' },
          { cell: (item) => item.roomNumber ?? '–', header: 'Room', key: 'room' },
          {
            align: 'end',
            cell: (item) => formatMoney(item.amount),
            cellClassName: 'font-semibold',
            header: 'Amount',
            key: 'amount',
            sortValue: (item) => item.amount,
          },
          {
            cell: (item) => `${providerLabel(item)} · ${item.paymentReference ?? '–'}`,
            cellClassName: 'font-mono text-[12px]',
            header: 'Payment reference',
            key: 'reference',
          },
          {
            cell: (item) => (
              <>
                {item.reason ?? '–'}
                {item.approval ? (
                  <span className="mt-1 block text-xs font-semibold text-ds-status-pending-fg">
                    Waiting for approval · asked by {item.approval.by ?? 'someone'}
                  </span>
                ) : item.rejected ? (
                  <span className="mt-1 block text-xs font-semibold text-ds-status-bad-fg">
                    Rejected by {item.rejected.by ?? 'an approver'}: {item.rejected.reason}
                  </span>
                ) : null}
              </>
            ),
            header: 'Why it is owed',
            key: 'reason',
          },
          ...(mayAct
            ? [
                {
                  cell: (item: (typeof items)[number]) => actions(item),
                  header: 'Actions',
                  key: 'actions',
                },
              ]
            : []),
        ]}
        rowKey={(item) => item.id}
        rows={items}
      />
      {rejecting ? (
        <RejectRefund
          item={rejecting}
          onClose={() => setRejecting(null)}
          onDone={() => {
            setRejecting(null);
            void queryClient.invalidateQueries({ queryKey });
          }}
        />
      ) : null}
    </Panel>
  );
}

/** Why an approver turns a refund down: it stays owed, and may be asked for again. */
function RejectRefund({
  item,
  onClose,
  onDone,
}: Readonly<{ item: RefundOwed; onClose: () => void; onDone: () => void }>) {
  const { showToast } = useToast();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const reject = useMutation({
    mutationFn: () => organizationApi.rejectRefund(item.id, reason.trim()),
    onError: (error) =>
      showToast({
        description: getApiErrorMessage(error),
        title: 'Not rejected',
        variant: 'error',
      }),
    onSuccess: () => {
      showToast({ title: 'Refund rejected: it stays owed.', variant: 'success' });
      onDone();
    },
  });

  return (
    <Modal
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} type="button" variant="outline">
            Back
          </Button>
          <Button
            className="bg-ds-status-bad-fg hover:bg-ds-status-bad-fg/90"
            disabled={reject.isPending}
            onClick={() => {
              setTried(true);
              if (reason.trim()) reject.mutate();
            }}
            type="button"
          >
            {reject.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Reject refund
          </Button>
        </div>
      }
      onClose={onClose}
      open
      title={`Reject ${formatMoney(item.amount)} refund?`}
    >
      <div className="space-y-2">
        <p className="text-[13px] text-ds-text-2">
          Asked by {item.approval?.by ?? 'someone'}. It stays on this list as owed, and can be asked
          for again.
        </p>
        <Label htmlFor="refund-reject-reason">
          Why it is rejected <span className="text-ds-status-bad-fg">*</span>
        </Label>
        <textarea
          aria-invalid={tried && !reason.trim()}
          className="mt-1 min-h-20 w-full rounded-control border border-ds-input bg-ds-surface px-3 py-2 text-sm text-ds-text outline-hidden focus:ring-2 focus:ring-ds-primary"
          id="refund-reject-reason"
          maxLength={200}
          onChange={(event) => setReason(event.target.value)}
          value={reason}
        />
        {tried && !reason.trim() ? (
          <p className="text-sm font-semibold text-ds-status-bad-fg" role="alert">
            Say why it is rejected.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

const providerLabel = (item: RefundOwed) => providerLabels[item.provider] ?? item.provider;

/** PayU and Razorpay refund from here; a Pine Labs payment is given back in cash, by hand. */
const sendsRefunds = (item: RefundOwed) =>
  (item.provider === 'PAYU' || item.provider === 'RAZORPAY') && Boolean(item.paymentReference);

function YesNo({ label, yes }: Readonly<{ label: string; yes: boolean }>) {
  return yes ? (
    <CircleCheck aria-label={`${label}: yes`} className="h-4 w-4 text-ds-status-ok-fg" role="img" />
  ) : (
    <CircleX aria-label={`${label}: no`} className="h-4 w-4 text-ds-status-bad-fg" role="img" />
  );
}

/** Label/value lines, as the History and Order Time Taken cells stack them. */
function Lines({ lines }: Readonly<{ lines: Array<[string, string]> }>) {
  return (
    <ul className="divide-y divide-ds-divider text-[12px]">
      {lines.map(([label, value]) => (
        <li className="whitespace-nowrap py-0.5" key={label}>
          {label} : <span className="font-semibold text-ds-text">{value}</span>
        </li>
      ))}
    </ul>
  );
}

interface Column {
  className?: string;
  header: string;
  cell: (row: OrderReportRow) => ReactNode;
}

const money = (value: number | null) => (value === null ? '–' : formatMoney(value));

const columns: Column[] = [
  {
    // Ticked once the bill is done: handed over and not cancelled. It only shows the status.
    cell: (row) => (
      <input
        aria-label={row.delivered && !row.cancelled ? 'Completed' : 'Not completed'}
        checked={row.delivered && !row.cancelled}
        className="h-4 w-4 accent-ds-primary"
        readOnly
        tabIndex={-1}
        type="checkbox"
      />
    ),
    className: 'w-10',
    header: '',
  },
  {
    cell: (row) => <span className="font-semibold">{row.billNumber}</span>,
    header: 'Bill/Invoice No',
  },
  { cell: (row) => row.orderNumber, header: 'Order number' },
  {
    cell: (row) => <span className="font-semibold">{row.finalStatus}</span>,
    header: 'Final status',
  },
  {
    cell: (row) => (
      <span className="whitespace-nowrap">{orderedAt.format(new Date(row.placedAt))}</span>
    ),
    header: 'Ordered at',
  },
  {
    cell: (row) => (
      <span className="block min-w-48 text-[12px]">
        {row.items.map((item) => `${item.quantity} x ${item.name}`).join(', ') || '–'}
      </span>
    ),
    header: 'Order',
  },
  { cell: (row) => <YesNo label="POS order" yes={row.posOrder} />, header: 'POS Order' },
  {
    cell: (row) => <span className="whitespace-nowrap">{row.posDevice?.code ?? '–'}</span>,
    header: 'POS Code',
  },
  { cell: (row) => <YesNo label="In room" yes={row.inRoom} />, header: 'In room' },
  {
    cell: (row) =>
      row.roomNumber ? `${row.roomNumber}${row.bedNumber ? ` / Bed ${row.bedNumber}` : ''}` : '',
    header: 'Room',
  },
  // A dine-in table's QR order: served at this table.
  { cell: (row) => row.tableName ?? '', header: 'Table' },
  { cell: (row) => <YesNo label="Paid online" yes={row.online} />, header: 'Online' },
  { cell: (row) => <Lines lines={historyOf(row)} />, header: 'History' },
  {
    cell: (row) => (
      <Lines
        lines={[
          ['Order Taken', minutesLabel(row.orderMinutes)],
          ['Kitchen Taken', minutesLabel(row.kitchenMinutes)],
          ['Delivery Taken', minutesLabel(row.deliveryMinutes)],
          ['Total Order Time', minutesLabel(row.totalMinutes)],
        ]}
      />
    ),
    header: 'Order time taken',
  },
  { cell: (row) => money(row.subtotal), className: 'text-right', header: 'Subtotal' },
  { cell: (row) => money(row.discountTotal), className: 'text-right', header: 'Discount' },
  { cell: (row) => money(row.gstTotal), className: 'text-right', header: 'GST Amount' },
  { cell: (row) => money(row.roundOff), className: 'text-right', header: 'Round-off' },
  {
    cell: (row) => <span className="font-semibold">{money(row.grandTotal)}</span>,
    className: 'text-right',
    header: 'Total',
  },
  { cell: (row) => <YesNo label="Paid" yes={row.paid} />, header: 'Paid' },
  { cell: (row) => <YesNo label="Accepted" yes={row.accepted} />, header: 'Accepted' },
  { cell: (row) => <YesNo label="Ready" yes={row.ready} />, header: 'Ready' },
  { cell: (row) => <YesNo label="Delivered" yes={row.delivered} />, header: 'Delivered' },
  {
    cell: (row) => (
      <span className="flex items-center gap-1.5 whitespace-nowrap">
        <YesNo label="Steward assigned" yes={row.stewardAssigned} />
        {row.stewardName ? <span className="text-[12px]">{row.stewardName}</span> : null}
      </span>
    ),
    header: 'Steward assigned',
  },
  { cell: (row) => <YesNo label="IHC" yes={row.ihc} />, header: 'IHC' },
  { cell: (row) => <YesNo label="Discounted" yes={row.discounted} />, header: 'Discounted' },
  // ponytail: no one rejects an order yet, so this stays "no" until rejecting is built.
  { cell: () => <YesNo label="Rejected" yes={false} />, header: 'Rejected' },
  { cell: (row) => <YesNo label="Cancelled" yes={row.cancelled} />, header: 'Cancelled' },
  {
    cell: (row) => <span className="block min-w-32 text-[12px]">{row.cancelReason ?? ''}</span>,
    header: 'Cancelled remarks',
  },
  {
    // Owed back and not yet given: on the refund list above, so not a plain "no".
    cell: (row) =>
      row.refundDue ? (
        <span className="whitespace-nowrap text-[12px] font-semibold text-ds-status-bad-fg">
          Refund due
        </span>
      ) : (
        <YesNo label="Refunded" yes={row.refunded} />
      ),
    header: 'Refunded',
  },
  {
    cell: (row) => <span className="whitespace-nowrap">{row.restaurant.restaurantName}</span>,
    header: 'Restaurant',
  },
  { cell: (row) => <YesNo label="Sent on ERP" yes={row.erpSent} />, header: 'Sent on ERP' },
  { cell: (row) => <YesNo label="Room consent" yes={row.inRoom} />, header: 'Room consent' },
  {
    cell: (row) => <span className="whitespace-nowrap">{paymentLabel(row)}</span>,
    header: 'Mode of Payment',
  },
  {
    cell: (row) => <span className="whitespace-nowrap">{row.paymentReference ?? ''}</span>,
    header: 'Transaction ID',
  },
];

// The table's own columns: headers stay on one line; the first one is read out only.
const reportColumns: Array<DataColumn<OrderReportRow>> = columns.map((column) => ({
  ...column,
  cellClassName: 'text-[13px]',
  className: cn('whitespace-nowrap', column.className),
  header: column.header || 'Completed',
  hideHeader: !column.header,
  key: column.header || 'completed',
}));

function OrdersTab({ complimentary }: Readonly<{ complimentary: boolean }>) {
  const { isLoadingLocations, scopedHospitalId } = useLocationContext();
  const { showToast } = useToast();
  const today = todayInIndia();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useUrlNumberParam('size', 50);
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [from, setFrom] = useUrlParam('from', today);
  const [to, setTo] = useUrlParam('to');
  const [restaurantId, setRestaurantId] = useUrlParam('restaurant');
  const [posDeviceId, setPosDeviceId] = useUrlParam('device');
  const [operatorId, setOperatorId] = useUrlParam('operator');
  const [orderType, setOrderType] = useUrlParam<OrderType>('type', '', [
    'discounted',
    'non-discounted',
  ]);
  const [printing, setPrinting] = useState<string | null>(null);

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => {
    setRestaurantId('');
    setPosDeviceId('');
    setOperatorId('');
    setPage(1);
  });

  const query = {
    discounted: complimentary ? undefined : orderTypeQuery(orderType),
    from: from || undefined,
    hospitalId: scopedHospitalId,
    isComplimentary: complimentary || undefined,
    limit,
    operatorId: operatorId || undefined,
    page,
    posDeviceId: posDeviceId || undefined,
    restaurantId: restaurantId || undefined,
    search,
    to: to || undefined,
  };
  const ordersQuery = useQuery({
    queryFn: async () => (await organizationApi.listOrderReports(query)).data,
    queryKey: queryKeys.orderReports(query),
  });
  const restaurantsQuery = useQuery({
    queryFn: async () =>
      (
        await organizationApi.listRestaurants({
          hospitalId: scopedHospitalId,
          limit: 100,
          sortBy: 'restaurantName',
          sortOrder: 'asc',
        })
      ).data.items,
    queryKey: queryKeys.orderReports('restaurants', scopedHospitalId ?? 'all'),
  });
  const devicesQuery = useQuery({
    queryFn: async () =>
      (await organizationApi.listPosDevices({ hospitalId: scopedHospitalId, limit: 100 })).data
        .items,
    queryKey: queryKeys.orderReports('devices', scopedHospitalId ?? 'all'),
  });
  const operatorsQuery = useQuery({
    queryFn: async () =>
      (await organizationApi.listOrderReportOperators(scopedHospitalId)).data.items,
    queryKey: queryKeys.orderReports('operators', scopedHospitalId ?? 'all'),
  });

  const rows = ordersQuery.data?.items ?? [];
  const meta = ordersQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  const hasFilters = Boolean(
    searchInput || from !== today || to || restaurantId || posDeviceId || operatorId || orderType,
  );
  const filter = (set: (value: string) => void) => (value: string) => {
    set(value);
    setPage(1);
  };

  async function printInvoice(row: OrderReportRow) {
    setPrinting(row.id);
    try {
      await printBill((await organizationApi.getOrderReportBill(row.id)).data);
    } catch (error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Invoice not printed',
        variant: 'error',
      });
    } finally {
      setPrinting(null);
    }
  }

  return (
    <>
      <ListToolbar>
        <FilterSearch
          label="Search bills"
          onChange={filter(setSearch)}
          placeholder="Bill or order no., mobile, employee ID, room or transaction ID"
          value={searchInput}
        />
        <RefreshButton onClick={() => void ordersQuery.refetch()} />
        <ClearFiltersButton
          active={hasFilters}
          onClear={() =>
            setUrlParams({
              device: null,
              from: null,
              operator: null,
              page: null,
              q: null,
              restaurant: null,
              to: null,
              type: null,
            })
          }
        />
      </ListToolbar>
      <div className="grid gap-3 border-b border-ds-divider px-3 py-3 sm:grid-cols-3 xl:grid-cols-6">
        <Field label="From" name="orders-from">
          <Input
            id="orders-from"
            max={to || today}
            onChange={(event) => filter(setFrom)(event.target.value)}
            type="date"
            value={from}
          />
        </Field>
        <Field label="To" name="orders-to">
          <Input
            id="orders-to"
            max={today}
            min={from || undefined}
            onChange={(event) => filter(setTo)(event.target.value)}
            type="date"
            value={to}
          />
        </Field>
        <Field label="Restaurant" name="orders-restaurant">
          <Select
            id="orders-restaurant"
            onChange={(event) => filter(setRestaurantId)(event.target.value)}
            value={restaurantId}
          >
            <option value="">All</option>
            {(restaurantsQuery.data ?? []).map((restaurant) => (
              <option key={restaurant.id} value={restaurant.id}>
                {restaurant.restaurantName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="POS Device" name="orders-device">
          <Select
            id="orders-device"
            onChange={(event) => filter(setPosDeviceId)(event.target.value)}
            value={posDeviceId}
          >
            <option value="">All</option>
            {(devicesQuery.data ?? []).map((device) => (
              <option key={device.id} value={device.id}>
                {device.name} ({device.code})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="POS Operator" name="orders-operator">
          <Select
            id="orders-operator"
            onChange={(event) => filter(setOperatorId)(event.target.value)}
            value={operatorId}
          >
            <option value="">All</option>
            {(operatorsQuery.data ?? []).map((operator) => (
              <option key={operator.id} value={operator.id}>
                {operator.name}
              </option>
            ))}
          </Select>
        </Field>
        {complimentary ? null : (
          <Field label="Order type" name="orders-type">
            <Select
              id="orders-type"
              onChange={(event) =>
                filter(setOrderType as (value: string) => void)(event.target.value)
              }
              value={orderType}
            >
              <option value="">Both</option>
              <option value="discounted">Discounted</option>
              <option value="non-discounted">Non-discounted</option>
            </Select>
          </Field>
        )}
      </div>
      <DataTable
        className="min-w-max"
        columns={[
          ...reportColumns,
          {
            // Stays in view at the right edge while the wide report scrolls under it.
            cell: (row) => (
              <Button
                disabled={printing === row.id}
                onClick={() => void printInvoice(row)}
                size="sm"
                type="button"
                variant="outline"
              >
                {printing === row.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Printer className="h-3.5 w-3.5" />
                )}
                Invoice
              </Button>
            ),
            className: 'sticky right-0 bg-ds-surface',
            header: 'Actions',
            key: 'actions',
          },
        ]}
        placeholder={(colSpan) => (
          <QueryState
            colSpan={colSpan}
            error={ordersQuery.error}
            hint="Bills arrive as the counters bill, or nothing matches the filters."
            isError={ordersQuery.isError}
            isLoading={ordersQuery.isLoading}
            label={complimentary ? 'complimentary orders' : 'orders'}
          />
        )}
        rowKey={(row) => row.id}
        rows={rows}
      />
      <ListPager
        limit={meta.limit}
        noun="order"
        onLimitChange={(next) => {
          setLimit(next);
          setPage(1);
        }}
        onPageChange={setPage}
        page={meta.page}
        total={meta.total}
        totalPages={meta.totalPages}
      />
    </>
  );
}

const amendedOn = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
});

function AmendmentsTab() {
  const { hasPermission } = useAuth();
  const { scopedHospitalId } = useLocationContext();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useUrlNumberParam('size', 10);
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [isOpen, setIsOpen] = useState(false);
  const query = { hospitalId: scopedHospitalId, limit, page, search };
  const amendmentsQuery = useQuery({
    queryFn: async () => (await organizationApi.listOrderAmendments(query)).data,
    queryKey: queryKeys.orderAmendments(query),
  });
  const rows = amendmentsQuery.data?.items ?? [];
  const meta = amendmentsQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };

  return (
    <>
      <ListToolbar>
        <FilterSearch
          label="Search amendments"
          onChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          placeholder="Bill or order no., or remarks"
          value={searchInput}
        />
        <RefreshButton onClick={() => void amendmentsQuery.refetch()} />
        {hasPermission('ORDER_AMEND') ? (
          <Button onClick={() => setIsOpen(true)} type="button">
            <Plus className="h-4 w-4" />
            New amendment
          </Button>
        ) : null}
      </ListToolbar>
      <DataTable
        className="min-w-200 table-fixed"
        columns={[
          {
            cell: (row) => row.orderNumber,
            cellClassName: 'font-semibold',
            className: 'w-28',
            header: 'Order ID',
            key: 'order',
          },
          {
            cell: (row) => row.billNumber,
            cellClassName: 'font-semibold',
            className: 'w-44',
            header: 'Invoice number',
            key: 'bill',
          },
          {
            cell: (row) => (row.type === 'CANCEL' ? 'Cancelled' : 'Payment mode'),
            className: 'w-32',
            header: 'Type',
            key: 'type',
          },
          {
            cell: (row) => (
              <>
                <p className="font-semibold text-ds-text">{row.remarks}</p>
                {row.type === 'CANCEL' ? null : (
                  <p className="text-[12px] text-ds-muted">
                    {row.fromPaymentMode ? paymentModeNames[row.fromPaymentMode] : '–'} →{' '}
                    {row.toPaymentMode ? paymentModeNames[row.toPaymentMode] : '–'}
                    {row.toPaymentReference ? ` · ${row.toPaymentReference}` : ''}
                  </p>
                )}
              </>
            ),
            header: 'Remarks',
            key: 'remarks',
          },
          {
            cell: (row) => row.amendedByName ?? '–',
            className: 'w-44',
            header: 'Amended by',
            key: 'by',
          },
          {
            cell: (row) => amendedOn.format(new Date(row.amendedAt)),
            cellClassName: 'whitespace-nowrap',
            className: 'w-44',
            header: 'Amended on',
            key: 'on',
          },
        ]}
        placeholder={(colSpan) => (
          <QueryState
            colSpan={colSpan}
            error={amendmentsQuery.error}
            hint="Change a bill's payment mode, or cancel it, with New amendment, within 48 hours of billing."
            isError={amendmentsQuery.isError}
            isLoading={amendmentsQuery.isLoading}
            label="amendments"
          />
        )}
        rowKey={(row) => row.id}
        rows={rows}
      />
      <ListPager
        limit={meta.limit}
        noun="amendment"
        onLimitChange={(next) => {
          setLimit(next);
          setPage(1);
        }}
        onPageChange={setPage}
        page={meta.page}
        total={meta.total}
        totalPages={meta.totalPages}
      />
      {isOpen ? <NewAmendmentPanel onClose={() => setIsOpen(false)} /> : null}
    </>
  );
}

const paymentModes: PaymentMode[] = ['CASH', 'UPI', 'CARD', 'OTHER'];

/**
 * Find a bill of the last 48 hours by order or bill number, then change its payment mode (paid by
 * hand only) or cancel it (paid by hand or online: the user, 2026-12-12).
 */
function NewAmendmentPanel({ onClose }: Readonly<{ onClose: () => void }>) {
  const { scopedHospitalId } = useLocationContext();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [number, setNumber] = useState('');
  const [searched, setSearched] = useState('');
  const [chosen, setChosen] = useState<AmendableBill | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('UPI');
  const [paymentReference, setPaymentReference] = useState('');
  const [remarks, setRemarks] = useState('');
  const [error, setError] = useState('');

  const findQuery = useQuery({
    enabled: Boolean(searched),
    queryFn: async () =>
      (await organizationApi.findAmendableBills(searched, scopedHospitalId)).data.items,
    queryKey: queryKeys.orderAmendments('find', searched, scopedHospitalId ?? 'all'),
  });
  const amend = useMutation({
    mutationFn: (bill: AmendableBill) =>
      organizationApi.amendBill(bill.id, {
        paymentMode,
        paymentReference: paymentMode === 'CASH' ? undefined : paymentReference.trim(),
        remarks: remarks.trim(),
      }),
    onSuccess: async (_, bill) => {
      showToast({
        description: `${bill.billNumber} is now paid by ${paymentModeNames[paymentMode]}.`,
        title: 'Bill amended',
        variant: 'success',
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.orderAmendments() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.orderReports() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.posBills() }),
      ]);
      onClose();
    },
    onError: (failure) => setError(getApiErrorMessage(failure)),
  });
  const cancel = useMutation({
    mutationFn: (bill: AmendableBill) =>
      organizationApi.cancelOrderReportBill(bill.id, remarks.trim()),
    onSuccess: async (_, bill) => {
      showToast({
        description: bill.online
          ? `${bill.billNumber} is cancelled. Refund its payment under Refunds.`
          : `${bill.billNumber} is cancelled.`,
        title: 'Bill cancelled',
        variant: 'success',
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.orderAmendments() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.orderReports() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.posBills() }),
      ]);
      onClose();
    },
    onError: (failure) => setError(getApiErrorMessage(failure)),
  });

  function choose(bill: AmendableBill, toCancel = false) {
    setChosen(bill);
    setCancelling(toCancel);
    setError('');
    setPaymentMode(bill.paymentMode === 'CASH' ? 'UPI' : 'CASH');
    setPaymentReference('');
  }

  function save() {
    if (!chosen) return;
    const needsReference = paymentMode === 'UPI' || paymentMode === 'CARD';

    if (needsReference && !paymentReference.trim()) {
      setError('Enter the transaction ID for a UPI or card payment.');
      return;
    }
    if (!remarks.trim()) {
      setError('Enter remarks: why the bill is amended.');
      return;
    }
    setError('');
    amend.mutate(chosen);
  }

  function confirmCancel() {
    if (!chosen) return;
    if (!remarks.trim()) {
      setError('Enter a reason: why the bill is cancelled.');
      return;
    }
    setError('');
    cancel.mutate(chosen);
  }

  const results = findQuery.data ?? [];

  return (
    <Modal
      footer={
        chosen ? (
          <div className="flex justify-end gap-2">
            <Button onClick={() => setChosen(null)} type="button" variant="outline">
              Back
            </Button>
            {cancelling ? (
              <Button
                className="bg-ds-status-bad-fg hover:bg-ds-status-bad-fg/90"
                disabled={cancel.isPending}
                onClick={confirmCancel}
                type="button"
              >
                {cancel.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Ban className="h-4 w-4" />
                )}
                Cancel bill
              </Button>
            ) : (
              <Button disabled={amend.isPending} onClick={save} type="button">
                {amend.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Save amendment
              </Button>
            )}
          </div>
        ) : undefined
      }
      onClose={onClose}
      open
      side
      title="New amendment"
    >
      {chosen && cancelling ? (
        <div className="space-y-4">
          <BillFacts bill={chosen} />
          {chosen.online ? (
            <p className="text-[13px] text-ds-text-2">
              Paid online: once cancelled, its money shows under Refunds to send back.
            </p>
          ) : null}
          <div>
            <Label htmlFor="cancel-reason">
              Reason <span className="text-ds-status-bad-fg">*</span>
            </Label>
            <textarea
              className="mt-1 min-h-20 w-full rounded-control border border-ds-input bg-ds-surface px-3 py-2 text-sm text-ds-text outline-hidden focus:ring-2 focus:ring-ds-primary"
              id="cancel-reason"
              maxLength={200}
              onChange={(event) => setRemarks(event.target.value)}
              placeholder="e.g. Billed twice by mistake"
              value={remarks}
            />
          </div>
          {error ? (
            <p className="text-sm font-semibold text-ds-status-bad-fg" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : chosen ? (
        <div className="space-y-4">
          <BillFacts bill={chosen} />
          <Field label="New payment mode" name="amend-mode" required>
            <Select
              id="amend-mode"
              onChange={(event) => setPaymentMode(event.target.value as PaymentMode)}
              value={paymentMode}
            >
              {paymentModes.map((mode) => (
                <option key={mode} value={mode}>
                  {paymentModeNames[mode]}
                </option>
              ))}
            </Select>
          </Field>
          {paymentMode === 'CASH' ? null : (
            <Field
              label="Transaction ID"
              name="amend-reference"
              required={paymentMode === 'UPI' || paymentMode === 'CARD'}
            >
              <Input
                id="amend-reference"
                maxLength={100}
                onChange={(event) => setPaymentReference(event.target.value)}
                value={paymentReference}
              />
            </Field>
          )}
          <div>
            <Label htmlFor="amend-remarks">
              Remarks <span className="text-ds-status-bad-fg">*</span>
            </Label>
            <textarea
              className="mt-1 min-h-20 w-full rounded-control border border-ds-input bg-ds-surface px-3 py-2 text-sm text-ds-text outline-hidden focus:ring-2 focus:ring-ds-primary"
              id="amend-remarks"
              maxLength={500}
              onChange={(event) => setRemarks(event.target.value)}
              placeholder="e.g. Cash to UPI: the guest paid by UPI"
              value={remarks}
            />
          </div>
          {error ? (
            <p className="text-sm font-semibold text-ds-status-bad-fg" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setSearched(number.trim());
          }}
        >
          <Field label="Order Number / Bill Number" name="amend-number">
            <Input
              autoFocus
              id="amend-number"
              maxLength={60}
              onChange={(event) => setNumber(event.target.value)}
              value={number}
            />
          </Field>
          <Button disabled={!number.trim() || findQuery.isFetching} type="submit">
            {findQuery.isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Find Order
          </Button>
          {searched && findQuery.isSuccess && results.length === 0 ? (
            <p className="text-sm text-ds-text-3" role="status">
              No bill of the last 48 hours has order or bill number “{searched}”.
            </p>
          ) : null}
          {findQuery.isError ? (
            <p className="text-sm font-semibold text-ds-status-bad-fg" role="alert">
              {getApiErrorMessage(findQuery.error)}
            </p>
          ) : null}
          {results.length > 0 ? (
            <ul className="space-y-2" aria-label="Bills found">
              {results.map((bill) => (
                <li className="rounded-card border border-ds-border p-3" key={bill.id}>
                  <BillFacts bill={bill} />
                  {bill.cancelRefusal ? (
                    <p className="mt-2 text-[12.5px] font-semibold text-ds-status-bad-fg">
                      {bill.cancelRefusal}
                    </p>
                  ) : (
                    <>
                      {/* Paid online, complimentary or Pay later: its mode stays, it can be cancelled. */}
                      {bill.refusal ? (
                        <p className="mt-2 text-[12.5px] text-ds-text-2">{bill.refusal}</p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap gap-2">
                        {bill.refusal ? null : (
                          <Button
                            onClick={() => choose(bill)}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            Change payment
                          </Button>
                        )}
                        <Button
                          className="text-ds-status-bad-fg"
                          onClick={() => choose(bill, true)}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <Ban className="h-4 w-4" />
                          Cancel bill
                        </Button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </form>
      )}
    </Modal>
  );
}

function BillFacts({ bill }: Readonly<{ bill: AmendableBill }>) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
      <dt className="text-ds-muted">Bill</dt>
      <dd className="font-semibold text-ds-text">
        {bill.billNumber} · Order {bill.orderNumber}
      </dd>
      <dt className="text-ds-muted">Billed</dt>
      <dd>{formatStepTime(bill.placedAt)}</dd>
      <dt className="text-ds-muted">Restaurant</dt>
      <dd>{bill.restaurant.restaurantName}</dd>
      <dt className="text-ds-muted">Total</dt>
      <dd className="font-semibold">
        {bill.grandTotal === null ? '–' : formatMoney(bill.grandTotal)}
      </dd>
      <dt className="text-ds-muted">Payment</dt>
      <dd>
        {paymentLabel(bill)}
        {bill.paymentReference ? ` · ${bill.paymentReference}` : ''}
      </dd>
    </dl>
  );
}
