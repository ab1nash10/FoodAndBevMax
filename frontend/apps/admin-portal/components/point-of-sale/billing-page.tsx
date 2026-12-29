'use client';

import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote,
  Clock,
  CheckCircle2,
  ChevronDown,
  CreditCard,
  History,
  ListOrdered,
  Loader2,
  Maximize,
  Minus,
  Plus,
  Printer,
  QrCode,
  Search,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  EmploymentType,
  FoodType,
  OnlinePayment,
  OnlinePaymentInput,
  PaymentMode,
  PosBill,
  PosBillInput,
  PosChannel,
  PosCounterBatch,
  PosMenuItem,
} from '@aahar/api-client';
import { AppPageHeader, FoodTypeMarker } from '@/components/design-system';
import { useAuth } from '@/components/auth-provider';
import { useConfirm } from '@/components/confirm-provider';
import { useToast } from '@/components/toast-provider';
import { Input, Label, Panel, Skeleton } from '@/components/ui';
import { Modal, Toggle } from '@/components/ui-controls';
import { ClearSearchButton } from '@/components/clear-search-button';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { findPacks, indiaDate, isRepeatScan, sameBatch } from '@/lib/pack-scan';
import { stockLimitText } from '@/lib/kiosk';
import { canOpenPath } from '@/lib/navigation';
import { newClientId as newClientOrderId } from '@/lib/client-id';
import { changeHeldPayments, readHeldPayments, type HeldPayment } from '@/lib/pos-held-payments';
import { isMine, isNetworkError } from '@/lib/pos-offline-queue';
import { previewBill } from '@/lib/pos-pricing';
import { invalidatePosBillQueries } from '@/lib/query-invalidation';
import { queryKeys } from '@/lib/query-keys';
import { useDebouncedValue } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';
import {
  BillTotals,
  CounterPicker,
  NoCounter,
  formatMoney,
  paymentModeLabels,
  printBillCopy,
  printKotCopy,
  printPlaced,
  ManualPayment,
  noCardMachine,
  type ManualMode,
  tillBarButton,
  usePosCounter,
  usePosTill,
} from './shared';
import { roomLabel } from '@/lib/room-label';
import { BedPicker } from './bed-picker';
import { PackChoiceDialog, ReturnPackDialog } from './pack-dialogs';
import { QrOrdersRail } from './qr-orders-rail';
import { OnlinePaymentDialog, providerLabels } from './online-payment-dialog';
import { onlineProvider } from './payment-collection';
import { ShiftStartPanel } from './shift-controls';
import { PosClosed } from './pos-gate';
import { UnsentBillsButton, UnsentBillsDialog, useUnsentBills } from './unsent-bills';

/** An MRP batch as a bill line names it. */
type BatchRef = Pick<PosCounterBatch, 'batchNumber' | 'expiryDate'>;

/** A pack scanned: its item, and its batch where the location sells by batch. */
interface ScannedPack {
  batch: PosCounterBatch;
  item: PosMenuItem;
}

interface CartLine {
  /** MRP items: the batch scanned off the pack, which the line sells from. */
  batch?: BatchRef;
  item: PosMenuItem;
  note: string;
  quantity: number;
}

/** The counter's batch a line names, as the menu has it now. */
const batchOf = (item: PosMenuItem, ref: BatchRef) =>
  item.batches?.find((batch) => sameBatch(batch, ref));
/** Why one more pack of this batch cannot be sold (the server's own words), or null. */
function batchProblem(item: PosMenuItem, batch: PosCounterBatch, inCart: number): string | null {
  const label = `${item.itemName} batch ${batch.batchNumber}`;
  if (batch.expired) {
    return `${label} expired on ${indiaDate(batch.expiryDate ?? '')}: do not sell it; return it to the store.`;
  }
  if (batch.held) return `${label} is on hold for a return to the vendor: do not sell it.`;
  if (batch.qty - inCart <= 0) return `Only ${batch.qty} of ${label} left at this counter.`;
  return null;
}

const paymentIcons: Record<PaymentMode, LucideIcon> = {
  CARD: CreditCard,
  CASH: Banknote,
  OTHER: Wallet,
  PAY_LATER: Clock,
  UPI: QrCode,
};
const paymentModes: PaymentMode[] = ['CASH', 'UPI', 'CARD', 'OTHER'];
// A room order may also be paid later, collected from Bill history (the user, 2026-11-26).
const roomPaymentModes: PaymentMode[] = [...paymentModes, 'PAY_LATER'];
const allFoodTypes: FoodType[] = ['VEG', 'NON_VEG', 'EGGETARIAN'];
const foodTypeLabels: Record<FoodType, string> = {
  EGGETARIAN: 'Egg',
  NON_VEG: 'Non-veg',
  VEG: 'Veg',
};
const employmentTypeLabels: Record<EmploymentType, string> = {
  ON_ROLL: 'On roll',
  OUTSOURCED: 'Outsourced',
};
const mobilePattern = /^[6-9]\d{9}$/;

/** Reasons that are the counter's stock: + stays tappable and says so (the user, 2026-12-09). */
const isStockReason = (reason: string | null) =>
  reason === 'Out of stock' || reason === 'On hold for return';

/** Why an item cannot be added right now, or null when it can. */
function unavailableReason(item: PosMenuItem, inCart: number): string | null {
  if (item.price === null) return 'No price';
  if (!item.isAvailable) return 'Sold out';
  if (!item.isOnSale) return 'Not now';
  if (item.stock !== null && item.stock - inCart <= 0) {
    return item.held ? 'On hold for return' : 'Out of stock';
  }
  return null;
}

// The most one bill line takes (the server refuses more).
const MAX_QUANTITY = 999;

/** Tapping an item's count: type how many instead of pressing + over and over. */
function QuantityDialog({
  inCart,
  item,
  limit,
  onClose,
  onSet,
}: {
  inCart: number;
  item: PosMenuItem;
  /** The most the bill may hold (an MRP item: what its scanned batch has), and why. */
  limit?: { max: number; text: string };
  onClose: () => void;
  onSet: (quantity: number) => void;
}) {
  const [draft, setDraft] = useState(String(inCart));
  const wanted = Number(draft);
  const reason = wanted > inCart ? unavailableReason(item, wanted - 1) : null;
  const error =
    draft.trim() === '' || !Number.isInteger(wanted) || wanted < 0
      ? 'Type a whole number.'
      : wanted > MAX_QUANTITY
        ? `At most ${MAX_QUANTITY} at a time.`
        : limit && wanted > limit.max
          ? limit.text
          : reason === 'Out of stock'
            ? stockLimitText(item.itemName, item.stock ?? 0)
            : reason === 'On hold for return'
              ? `Only ${item.stock} left; ${item.held} more on hold for a return to the vendor.`
              : reason;

  return (
    <Modal
      description={wanted === 0 ? '0 takes it off the bill.' : undefined}
      onClose={onClose}
      open
      title={`How many ${item.itemName}?`}
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!error) onSet(wanted);
        }}
      >
        <Input
          aria-invalid={Boolean(error)}
          aria-label="Quantity"
          autoFocus
          className="h-14 text-center font-mono text-2xl font-bold tabular-nums"
          inputMode="numeric"
          max={MAX_QUANTITY}
          min={0}
          onChange={(event) => setDraft(event.target.value)}
          onFocus={(event) => event.target.select()}
          step={1}
          type="number"
          value={draft}
        />
        {error ? (
          <p className="text-sm text-ds-status-bad-fg" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} type="button" variant="outline">
            Cancel
          </Button>
          <Button disabled={Boolean(error)} type="submit">
            Set quantity
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// The menu's "All items" tile; '' is the uncategorised items' own category (Other).
const ALL_ITEMS = '*';
// The notes and coins a guest hands over, tapped to add up what was received.
const cashNotes = [1, 2, 5, 10, 20, 50, 100, 200, 500];

/** The server refuses another approver code this soon after the last (APPROVER_LIMITS). */
const RESEND_MS = 30_000;
const secondsLeft = (sentAt: number) =>
  Math.max(0, Math.ceil((sentAt + RESEND_MS - Date.now()) / 1000));

/** Counts down until the approver's code may be sent again. Its own component: only it ticks. */
function SendAgainButton({
  disabled,
  onClick,
  sentAt = 0,
}: Readonly<{ disabled: boolean; onClick: () => void; sentAt?: number }>) {
  const [wait, setWait] = useState(() => secondsLeft(sentAt));

  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = window.setInterval(() => setWait(secondsLeft(sentAt)), 1000);
    return () => window.clearInterval(timer);
  }, [sentAt, wait]);

  return (
    <Button
      className="tabular-nums"
      disabled={disabled || wait > 0}
      onClick={onClick}
      size="sm"
      type="button"
      variant="outline"
    >
      {wait > 0 ? `Send again in ${wait}s` : 'Send again'}
    </Button>
  );
}

/**
 * The till: pick items from the counter's menu, take the customer's details and how they paid,
 * and complete the bill. Prices, GST and stock are checked again by the server; a retry of the
 * same bill (a double tap, a dropped connection) returns the bill already made.
 */
export function BillingPageClient() {
  const { counter, counters, query: countersQuery, setCounterId } = usePosCounter();
  // Counters whose shift was open on this screen: once ended (logging out, say) it must not open
  // itself again behind the person leaving.
  const seenOpen = useRef(new Set<string>());
  useEffect(() => {
    if (counter?.shift.open) seenOpen.current.add(counter.id);
  }, [counter]);
  // Its print switches: what this till prints by itself once a bill is paid.
  const till = usePosTill();
  const { currentUser, hasPermission } = useAuth();
  // Operator access, ticked per person on their Operators record (2026-12-07): the kinds of
  // order they bill, complimentary meals (added for an approver, or approved and billed at once)
  // and what they may print. Rooms also need the restaurant to deliver to them.
  const canBillRooms =
    hasPermission('POS_ROOM_ORDER') && Boolean(counter?.restaurant.inRoomDiningEnabled);
  const channels = [
    ...(hasPermission('POS_COUNTER_ORDER') ? (['COUNTER'] as const) : []),
    ...(canBillRooms ? (['ROOM'] as const) : []),
  ];
  const canApproveComplimentary = hasPermission('POS_COMPLIMENTARY_APPROVE');
  const canAddComplimentary = canApproveComplimentary || hasPermission('POS_COMPLIMENTARY_ADD');
  const canPrintBill = hasPermission('POS_PRINT_BILL');
  const canPrintKot = hasPermission('POS_PRINT_KOT');
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [chosenChannel, setChannel] = useState<PosChannel>('COUNTER');
  // Only a kind this operator bills here, whatever was chosen before.
  const channel: PosChannel =
    channels.find((value) => value === chosenChannel) ?? channels[0] ?? 'COUNTER';
  const [search, setSearch] = useState('');
  // null or ALL_ITEMS: every item; a category's id: its items.
  const [categoryId, setCategoryId] = useState<string | null>(null);
  // The Customer details fold: open by default and again on each new bill (the user, 2026-12-28).
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [foodTypes, setFoodTypes] = useState<ReadonlySet<FoodType>>(() => new Set(allFoodTypes));
  const [cart, setCart] = useState<CartLine[]>([]);
  const cartRef = useRef(cart);

  useEffect(() => {
    cartRef.current = cart;
  }, [cart]);
  // A room order's bed (Rooms & tables), kept as the room number, as a bed QR's order is.
  const [roomNumber, setRoomNumber] = useState('');
  const [bedNumber, setBedNumber] = useState('');
  // A new one starts the bed search again after each bill.
  const [bedSearch, setBedSearch] = useState(0);
  const [instructions, setInstructions] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [employeeCode, setEmployeeCode] = useState('');
  const [staffProof, setStaffProof] = useState<{
    employeeCode: string;
    otpId: string;
    sentTo: string;
    token?: string;
  } | null>(null);
  const [staffCode, setStaffCode] = useState('');
  const [isComplimentary, setIsComplimentary] = useState(false);
  // As the old app (2026-12-23): for staff (by Employee ID) or a customer, approved at the till
  // by a code sent to the approver picked.
  const [complimentaryFor, setComplimentaryFor] = useState<'CUSTOMER' | 'STAFF'>('STAFF');
  const [approverId, setApproverId] = useState('');
  const [approverProof, setApproverProof] = useState<{
    approverId: string;
    otpId: string;
    sentAt: number;
    sentTo: string;
    token?: string;
  } | null>(null);
  const [approverCode, setApproverCode] = useState('');
  const [chosenPaymentMode, setPaymentMode] = useState<PaymentMode>('CASH');
  // Pay later is a room order's only: back on the counter, cash.
  const paymentMode =
    chosenPaymentMode === 'PAY_LATER' && channel !== 'ROOM' ? 'CASH' : chosenPaymentMode;
  const [paymentReference, setPaymentReference] = useState('');
  // Cash the guest handed over, for the change due; never sent with the bill.
  const [cashReceived, setCashReceived] = useState(0);
  // UPI is taken on the restaurant's own QR (OWN) or online, through the provider picked here.
  // "Other": which of the two it was, and its transaction ID (in paymentReference).
  const [otherVia, setOtherVia] = useState<ManualMode | null>(null);
  // UPI or Card was just tapped: the amount goes to the machine as soon as the bill is ready.
  const [sendNow, setSendNow] = useState(false);
  // The bill waiting for its online payment; it is made once the provider confirms.
  const [onlinePayment, setOnlinePayment] = useState<{
    payload: PosBillInput;
    request: OnlinePaymentInput;
    summary: string;
    total: number;
  } | null>(null);
  // Guests' paid online payments until a bill takes them, kept on this device per counter so a
  // reload or a sign-out cannot lead to charging the guest twice (lib/pos-held-payments).
  const counterId = counter?.id;
  const [held, setHeld] = useState<HeldPayment[]>([]);
  const refreshHeld = useCallback(
    () => setHeld(counterId ? readHeldPayments(counterId) : []),
    [counterId],
  );
  useEffect(refreshHeld, [refreshHeld]);
  const changeHeld = (change: (list: HeldPayment[]) => HeldPayment[]) => {
    if (counterId) setHeld(changeHeldPayments(counterId, change));
  };
  const release = (paymentId: string | undefined) => {
    if (paymentId) changeHeld((list) => list.filter((entry) => entry.payment.id !== paymentId));
  };
  // This cashier's: the next Complete bills it instead of starting a new payment. Another
  // cashier's waits for them, as a bill lands in the shift of whoever sends it.
  const paidOnline =
    held.find((entry) => !entry.abandonedAt && isMine(entry, currentUser?.id))?.payment ?? null;
  const heldForOthers = held.filter(
    (entry) => !entry.abandonedAt && !isMine(entry, currentUser?.id),
  );
  // Given up by the cashier: each must be refunded by hand.
  const toRefund = held.filter((entry) => entry.abandonedAt);
  const confirm = useConfirm();
  const [clientOrderId, setClientOrderId] = useState(newClientOrderId);
  const [completed, setCompleted] = useState<PosBill | null>(null);
  const [submitted, setSubmitted] = useState(false);
  // The cart line whose kitchen-note box was opened ("Add note"); lines with a note keep theirs.
  const [noteOpenFor, setNoteOpenFor] = useState<number | null>(null);
  const [quantityFor, setQuantityFor] = useState<PosMenuItem | null>(null);
  // Scanned packs being handed back before payment: how many are still to be scanned.
  const [returning, setReturning] = useState<{ count: number; item: PosMenuItem } | null>(null);
  const [isWritingOff, setWritingOff] = useState(false);
  // A scan that could be several packs: which one is asked.
  const [choosing, setChoosing] = useState<ScannedPack[] | null>(null);
  // An emptied bill (completed, cleared, cancelled) forgets it, so the next bill's first line
  // never opens a note box and takes the focus from search.
  if (cart.length === 0 && noteOpenFor !== null) setNoteOpenFor(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchMessage, setSearchMessage] = useState('');
  // The line "+", "-" and Delete act on: the item added last.
  const [lastAddedId, setLastAddedId] = useState('');
  const printOrder = (saved: PosBill) =>
    printPlaced(
      saved,
      till.data && {
        printInvoice: till.data.printInvoice && canPrintBill,
        printKot: till.data.printKot && canPrintKot,
      },
    );
  const unsent = useUnsentBills(counter?.id, printOrder);

  // Ready for the next item (typed or scanned) when the page opens and after each bill. Not on a
  // touch screen, where it would cover the menu with the keyboard.
  useEffect(() => {
    if (!completed && window.matchMedia('(pointer: fine)').matches) searchRef.current?.focus();
  }, [completed, counter?.id]);

  const menuQuery = useQuery({
    enabled: Boolean(counter),
    queryFn: async () => (await organizationApi.getPosMenu(counter!.id, channel)).data,
    queryKey: queryKeys.posMenu(counter?.id, channel),
    refetchInterval: 60_000,
  });
  const menu = menuQuery.data?.items ?? [];

  // The cart follows the menu it was picked from: switching Counter / Room re-prices it at that
  // channel's prices, and a refresh carries new prices, availability and stock.
  useEffect(() => {
    const items = menuQuery.data?.items;
    if (!items) return;
    const byId = new Map(items.map((item) => [item.id, item]));
    const lines = cartRef.current;
    const kept = lines.flatMap((line) => {
      const item = byId.get(line.item.id);
      return item && item.price !== null ? [{ ...line, item }] : [];
    });

    setCart(kept);

    if (kept.length < lines.length) {
      showToast({
        description: 'They are not sold here for this order type.',
        title: `${lines.length - kept.length} item(s) taken off the bill`,
        variant: 'info',
      });
    }
  }, [menuQuery.data, showToast]);

  const quantityInCart = (menuId: string) =>
    cart.filter((line) => line.item.id === menuId).reduce((sum, line) => sum + line.quantity, 0);
  const batchInCart = (menuId: string, ref: BatchRef) =>
    cart
      .filter((line) => line.item.id === menuId && line.batch && sameBatch(line.batch, ref))
      .reduce((sum, line) => sum + line.quantity, 0);
  /** An MRP item sells by scanning its pack, unless its location adds them by hand (2026-12-28). */
  const needsScan = (item: PosMenuItem) =>
    item.itemType === 'MRP' && counter?.hospital.scanToSell !== false;
  /** The batch of an MRP item's last line: + adds another pack of it. */
  const lastBatchOf = (item: PosMenuItem) => {
    const ref = [...cart].reverse().find((line) => line.item.id === item.id && line.batch)?.batch;
    return ref ? batchOf(item, ref) : undefined;
  };

  const categories = useMemo(() => {
    const counts = new Map<string, { count: number; id: string; name: string; order: number }>();

    for (const item of menu) {
      const id = item.category?.id ?? '';
      const entry = counts.get(id) ?? {
        count: 0,
        id,
        name: item.category?.categoryName ?? 'Other',
        // Uncategorised items (Other) come last.
        order: item.category?.sortOrder ?? Number.POSITIVE_INFINITY,
      };
      entry.count += 1;
      counts.set(id, entry);
    }

    // In the order set on Item categories, so the till matches the kiosk and the menus.
    return [...counts.values()].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  }, [menu]);

  const term = search.trim().toLowerCase();
  // A search looks through the whole menu; otherwise the picked category (all at first).
  const shown = menu.filter(
    (item) =>
      (term ||
        categoryId === null ||
        categoryId === ALL_ITEMS ||
        (item.category?.id ?? '') === categoryId) &&
      foodTypes.has(item.foodType) &&
      (!term ||
        item.itemName.toLowerCase().includes(term) ||
        item.itemCode.toLowerCase().includes(term) ||
        item.menuItemCode.toLowerCase().includes(term)),
  );

  // The Employee ID's owner and their staff discount here, looked up once typing pauses.
  const employeeLookup = useDebouncedValue(employeeCode.trim(), 400);
  const employeeQuery = useQuery({
    enabled: Boolean(counter && employeeLookup),
    queryFn: async () =>
      (await organizationApi.lookupPosEmployee(counter!.id, employeeLookup)).data,
    queryKey: queryKeys.posEmployee(counter?.id, employeeLookup),
    retry: false,
  });
  const employee = employeeLookup && employeeLookup === employeeCode.trim() ? employeeQuery : null;
  const offeredDiscount = !isComplimentary ? (employee?.data?.discountPercent ?? 0) : 0;
  // A typed ID proves nothing: the discount comes off once the employee reads out the code sent
  // to their mobile. Typing another ID drops the confirmation.
  const proof = staffProof?.employeeCode === employeeCode.trim() ? staffProof : null;
  const staffDiscount = proof?.token ? offeredDiscount : 0;
  const sendStaffCode = useMutation({
    mutationFn: async (code: string) =>
      (await organizationApi.sendStaffDiscountOtp(counter!.id, code)).data,
    onSuccess: ({ otpId, sentTo }, code) => {
      setStaffCode('');
      confirmStaffCode.reset();
      setStaffProof({ employeeCode: code, otpId, sentTo });
    },
  });
  const confirmStaffCode = useMutation({
    mutationFn: async ({ code, otpId }: { code: string; otpId: string }) =>
      (await organizationApi.verifyStaffDiscountOtp(counter!.id, otpId, code)).data,
    onSuccess: ({ employeeToken }, { otpId }) =>
      setStaffProof((current) =>
        current?.otpId === otpId ? { ...current, token: employeeToken } : current,
      ),
  });

  // Every complimentary meal at the till names its approver, whoever bills it (the old app; the
  // user, 2026-12-24). Picking one sends them the code.
  const needsApprover = isComplimentary;
  const approversQuery = useQuery({
    enabled: Boolean(counter && needsApprover),
    queryFn: async () => (await organizationApi.listComplimentaryApprovers(counter!.id)).data,
    queryKey: ['pos-complimentary-approvers', counter?.id],
  });
  // Picking another approver drops the code sent to the one before.
  const approval = approverProof?.approverId === approverId ? approverProof : null;
  const sendApproverCode = useMutation({
    mutationFn: async (id: string) => (await organizationApi.sendApproverOtp(counter!.id, id)).data,
    onSuccess: ({ otpId, sentTo }, id) => {
      setApproverCode('');
      confirmApproverCode.reset();
      setApproverProof({ approverId: id, otpId, sentAt: Date.now(), sentTo });
    },
  });
  const confirmApproverCode = useMutation({
    mutationFn: async ({ code, otpId }: { code: string; otpId: string }) =>
      (await organizationApi.verifyApproverOtp(counter!.id, otpId, code)).data,
    onSuccess: ({ approverToken }, { otpId }) =>
      setApproverProof((current) =>
        current?.otpId === otpId ? { ...current, token: approverToken } : current,
      ),
  });
  const forStaff = isComplimentary && complimentaryFor === 'STAFF';
  // The bill's reason says whom it fed; the old app asked no more.
  const complimentaryWho = forStaff
    ? employee?.data
      ? `Staff: ${employee.data.employeeName} (${employee.data.employeeCode})${employee.data.department ? `, ${employee.data.department}` : ''}`
      : ''
    : customerName.trim() && `Customer: ${customerName.trim()}`;

  const totals = previewBill(
    cart.map((line) => ({
      discountPercent: line.item.isDiscountable ? staffDiscount : 0,
      gstPercent: line.item.gstPercent,
      isGstInclusive: line.item.isGstInclusive,
      quantity: line.quantity,
      unitPrice: line.item.price ?? 0,
    })),
  );
  const itemCount = cart.reduce((sum, line) => sum + line.quantity, 0);
  const byMachine = paymentMode === 'CARD' || paymentMode === 'UPI';
  // Asked for only once Card or UPI is picked, so opening the till costs no extra request.
  const cardMachineQuery = useQuery({
    enabled: byMachine && Boolean(counter),
    queryFn: async () => (await organizationApi.getCardMachine(counter!.id)).data,
    queryKey: ['pos-card-machine', counter?.id],
    staleTime: 5 * 60_000,
  });
  const cardMachine = cardMachineQuery.data ?? null;
  const onlineVia = onlineProvider({
    cardMachine: Boolean(cardMachine),
    isComplimentary,
    paymentMode,
  });
  const problems = [
    cart.length === 0 && 'Add at least one item.',
    channel === 'ROOM' && !roomNumber.trim() && 'Choose the bed.',
    customerMobile && !mobilePattern.test(customerMobile) && 'Customer mobile must be 10 digits.',
    employeeCode.trim() &&
      employee?.isError &&
      'The Employee ID matches no employee here. Correct it or clear it.',
    offeredDiscount > 0 &&
      !proof?.token &&
      'Confirm the staff discount with the code sent to the employee’s mobile, or clear the Employee ID.',
    forStaff && !employee?.data && 'Enter the Employee ID of the staff member having the meal.',
    isComplimentary &&
      !forStaff &&
      !customerName.trim() &&
      'Enter the name of the customer having the meal.',
    needsApprover &&
      !approval?.token &&
      'Select the approver and enter the code sent to them to approve the meal.',
    // Not yet known whether the counter has a machine: never billed before it is.
    !isComplimentary &&
      byMachine &&
      cardMachineQuery.isPending &&
      'Checking the card machine. Try again in a moment.',
    !isComplimentary &&
      byMachine &&
      !cardMachineQuery.isPending &&
      !cardMachine &&
      (cardMachineQuery.isError ? getApiErrorMessage(cardMachineQuery.error) : noCardMachine),
    !isComplimentary && paymentMode === 'OTHER' && !otherVia && 'Choose UPI or Card.',
    !isComplimentary &&
      paymentMode === 'OTHER' &&
      !paymentReference.trim() &&
      'Enter the transaction ID.',
  ].filter((problem): problem is string => Boolean(problem));
  const takesCash = paymentMode === 'CASH' && !isComplimentary;

  const showDetails = detailsOpen || isComplimentary;
  // What the folded Customer details hold, so nothing typed hides unseen.
  const detailsSummary = [
    customerName.trim(),
    customerMobile,
    employeeCode.trim() && `Employee ${employeeCode.trim()}`,
    instructions.trim() && 'Note added',
  ]
    .filter(Boolean)
    .join(' · ');

  function resetBill() {
    setCart([]);
    setRoomNumber('');
    setBedNumber('');
    setBedSearch((search) => search + 1);
    setInstructions('');
    setDetailsOpen(true);
    setCustomerMobile('');
    setCustomerName('');
    setEmployeeCode('');
    setStaffProof(null);
    setStaffCode('');
    setIsComplimentary(false);
    setComplimentaryFor('STAFF');
    setApproverId('');
    setApproverProof(null);
    setApproverCode('');
    setPaymentMode('CASH');
    setPaymentReference('');
    setOtherVia(null);
    setSendNow(false);
    setCashReceived(0);
    setSubmitted(false);
    setClientOrderId(newClientOrderId());
  }

  function addItem(item: PosMenuItem, scanned?: PosCounterBatch) {
    // An MRP item goes on the bill only by the batch scanned off its pack (the user,
    // 2026-12-04); + adds another pack of the batch last scanned. Added by hand, it names no
    // batch: the server takes the earliest.
    const batch = needsScan(item) ? (scanned ?? lastBatchOf(item)) : undefined;
    const reason = unavailableReason(item, quantityInCart(item.id));
    // More than the counter has: said the moment it is asked for (the user, 2026-12-09).
    const tellStock = () =>
      showToast({
        duration: 3000,
        title: stockLimitText(item.itemName, item.stock ?? 0),
        variant: 'error',
      });

    if (needsScan(item) && !batch) {
      if (isStockReason(reason)) tellStock();
      else setSearchMessage(`Scan the pack to add ${item.itemName}.`);
      return;
    }
    const problem = batch && batchProblem(item, batch, batchInCart(item.id, batch));
    if (problem) {
      setSearchMessage(problem);
      return;
    }
    if (reason) {
      if (isStockReason(reason)) tellStock();
      return;
    }

    const ref = batch && { batchNumber: batch.batchNumber, expiryDate: batch.expiryDate };
    setLastAddedId(item.id);
    setCart((lines) => {
      const index = lines.findIndex(
        (line) =>
          line.item.id === item.id &&
          !line.note &&
          (ref && line.batch ? sameBatch(line.batch, ref) : !ref && !line.batch),
      );

      if (index === -1) return [...lines, { batch: ref, item, note: '', quantity: 1 }];

      return lines.map((line, at) =>
        at === index ? { ...line, quantity: line.quantity + 1 } : line,
      );
    });
  }

  function changeQuantity(index: number, delta: number) {
    setCart((lines) =>
      lines.flatMap((line, at) => {
        if (at !== index) return [line];
        const quantity = line.quantity + delta;
        if (quantity <= 0) return [];
        if (delta > 0 && unavailableReason(line.item, quantityInCart(line.item.id))) return [line];
        const batch = line.batch && batchOf(line.item, line.batch);
        if (
          delta > 0 &&
          line.batch &&
          (!batch || batchProblem(line.item, batch, batchInCart(line.item.id, line.batch)))
        ) {
          return [line];
        }
        return [{ ...line, quantity }];
      }),
    );
  }

  /** Fewer of a line: a scanned pack is scanned back (ReturnPackDialog), anything else just goes. */
  function takeOff(index: number, count: number) {
    const line = cart[index];
    if (!line) return;
    if (line.batch) setReturning({ count, item: line.item });
    else changeQuantity(index, -count);
  }

  /** A pack scanned back: one less of its batch, from the line it was last added to. */
  function returnPack({ count, item }: { count: number; item: PosMenuItem }, ref: BatchRef) {
    const index = cart
      .map((line) => line.item.id === item.id && line.batch && sameBatch(line.batch, ref))
      .lastIndexOf(true);
    changeQuantity(index, -1);
    setReturning(count > 1 ? { count: count - 1, item } : null);
  }

  /** A damaged pack is written off first: if that fails, it stays on the bill to try again. */
  async function takeBack(
    asked: { count: number; item: PosMenuItem },
    ref: BatchRef,
    damaged: boolean,
  ) {
    if (damaged) {
      setWritingOff(true);
      try {
        await organizationApi.discardPosPack({
          batchNumber: ref.batchNumber,
          counterId: counter!.id,
          expiryDate: ref.expiryDate ?? undefined,
          itemId: asked.item.itemId,
        });
        void menuQuery.refetch();
      } catch (error) {
        showToast({
          description: getApiErrorMessage(error),
          title: 'Pack not written off, still on the bill',
          variant: 'error',
        });
        return;
      } finally {
        setWritingOff(false);
      }
    }
    returnPack(asked, ref);
  }

  /** The batches of an item on the bill, however many lines (notes) each is on. */
  function packsOnBill(item: PosMenuItem) {
    const packs: Array<{ batch: BatchRef; item: PosMenuItem; quantity: number }> = [];
    for (const line of cart) {
      if (line.item.id !== item.id || !line.batch) continue;
      const found = packs.find((pack) => sameBatch(pack.batch, line.batch!));
      if (found) found.quantity += line.quantity;
      else packs.push({ batch: line.batch, item, quantity: line.quantity });
    }
    return packs;
  }

  /** A typed quantity: 0 takes the item off; otherwise its last line (no note, usually its
   * only one) takes up the difference. */
  function setItemQuantity(item: PosMenuItem, quantity: number) {
    const index = lastLineOf(item.id);
    const delta = quantity - quantityInCart(item.id);

    if (delta < 0 && cart[index]?.batch) {
      setReturning({ count: -delta, item });
      return;
    }

    setCart((lines) =>
      quantity === 0
        ? lines.filter((line) => line.item.id !== item.id)
        : lines.flatMap((line, at) =>
            at !== index
              ? [line]
              : line.quantity + delta > 0
                ? [{ ...line, quantity: line.quantity + delta }]
                : [],
          ),
    );
  }

  const packsHere: ScannedPack[] = menu.flatMap((item) =>
    (item.batches ?? []).map((batch) => ({ batch, item })),
  );

  /**
   * The pack a barcode gun scan (GS1: batch and expiry), or a batch number typed by hand, names
   * among this counter's MRP batches: the one to sell, several when items share the batch
   * number (ask which), or why it cannot be sold. Null when the text is no pack at all (an item name
   * or code).
   */
  function readPack(raw: string): ScannedPack[] | string | null {
    const packs = packsHere;
    const found = findPacks(raw, packs);

    if (!found || 'problem' in found) {
      if (found?.problem === 'expiry') {
        return `The pack says batch ${found.batch} expires on ${indiaDate(found.expiry)}, but this counter’s batch ${found.batch} expires on ${indiaDate(found.expected ?? '')}. Check the pack with the store.`;
      }
      if (found?.problem === 'batch') {
        return `Batch ${found.batch} is not at this counter: sell only what is on its shelf.`;
      }
      return found
        ? 'This barcode carries no batch number: type the batch number printed on the pack.'
        : null;
    }

    const problemOf = ({ batch, item }: (typeof dated)[number]) => {
      const reason = unavailableReason(item, quantityInCart(item.id));
      return (
        batchProblem(item, batch, batchInCart(item.id, batch)) ??
        (reason && `${item.itemName}: ${reason.toLowerCase()}.`)
      );
    };
    const { packs: dated } = found;
    const sellable = dated.filter((pack) => !problemOf(pack));
    const items = new Set(dated.map((pack) => pack.item.id));
    // One batch number on two items: the cashier says which.
    if (items.size > 1) return dated;
    const pick = sellable[0] ?? dated[0]!;
    return problemOf(pick) ?? [pick];
  }

  /** Enter in the search box (and a barcode scanner, which types the code and Enter): the item
   * with exactly that code, else the pack scanned (MRP), else the first item shown. */
  function addFromSearch() {
    if (!term) return;
    const isCode = (item: PosMenuItem) =>
      item.itemCode.toLowerCase() === term || item.menuItemCode.toLowerCase() === term;
    const coded = menu.find(isCode);
    const pack = coded ? null : readPack(search.trim());

    if (typeof pack === 'string') {
      // Cleared, or the next scan would be typed onto the end of this one.
      setSearch('');
      setSearchMessage(pack);
      return;
    }
    if ((pack || coded) && isRepeatScan(search)) {
      setSearch('');
      setSearchMessage('The scanner read that pack twice: it is counted once.');
      return;
    }
    if (pack) {
      setSearch('');
      setSearchMessage('');
      if (pack.length > 1) setChoosing(pack);
      else addItem(pack[0]!.item, pack[0]!.batch);
      return;
    }

    const item = coded ?? shown[0];
    const reason = item && unavailableReason(item, quantityInCart(item.id));

    if (!item) {
      setSearchMessage(`Nothing matches “${search.trim()}”.`);
    } else if (needsScan(item)) {
      setSearchMessage(`Scan the pack to add ${item.itemName}.`);
    } else if (reason) {
      setSearchMessage(`${item.itemName}: ${reason.toLowerCase()}.`);
    } else {
      addItem(item);
      setSearch('');
      setSearchMessage('');
    }
  }

  const bill = useMutation({
    mutationFn: async ({ payload }: { payload: PosBillInput; summary: string; total: number }) =>
      (await organizationApi.createPosBill(payload)).data,
    onError: (error, queued) => {
      // No answer at all: keep the bill on this till and send it when the connection is back.
      // Its clientOrderId makes the resend safe even if this one did reach the server.
      if (isNetworkError(error) && unsent.queue(queued)) {
        // The queued bill carries the paid payment now.
        release(queued.payload.onlinePaymentId);
        resetBill();
        showToast({
          description:
            'Saved on this till; it will be sent when the connection is back. Not yet sent: no bill number, and the kitchen has not got it.',
          title: 'Bill saved, not sent',
          variant: 'info',
        });
        return;
      }

      // Same clientOrderId on the next try: if the bill was in fact made, that returns it.
      showToast({
        description: getApiErrorMessage(error),
        title: 'Bill not completed',
        variant: 'error',
      });
      void menuQuery.refetch();
    },
    onSuccess: (saved, order) => {
      invalidatePosBillQueries(queryClient);
      setCompleted(saved);
      printOrder(saved);
      release(order.payload.onlinePaymentId);
      resetBill();
    },
  });

  function complete() {
    setSubmitted(true);
    if (problems.length > 0 || bill.isPending || onlinePayment) {
      return;
    }

    const order = {
      payload: {
        channel,
        clientOrderId,
        approverId: needsApprover ? approverId : undefined,
        approverToken: needsApprover ? approval?.token : undefined,
        complimentaryFor: isComplimentary ? complimentaryFor : undefined,
        complimentaryReason: isComplimentary ? complimentaryWho.slice(0, 200) : undefined,
        counterId: counter!.id,
        customerMobile: customerMobile || undefined,
        customerName: customerName.trim() || undefined,
        employeeCode: employeeCode.trim() || undefined,
        employeeToken: staffDiscount > 0 ? proof?.token : undefined,
        instructions: instructions.trim() || undefined,
        isComplimentary,
        lines: cart.map((line) => ({
          ...(line.batch
            ? {
                batchNumber: line.batch.batchNumber,
                expiryDate: line.batch.expiryDate ?? undefined,
              }
            : {}),
          menuId: line.item.id,
          note: line.note.trim() || undefined,
          quantity: line.quantity,
        })),
        paymentMode: isComplimentary
          ? undefined
          : paymentMode === 'OTHER'
            ? otherVia!
            : paymentMode,
        paymentReference:
          !isComplimentary && paymentMode === 'OTHER' ? paymentReference.trim() : undefined,
        roomNumber: channel === 'ROOM' ? roomNumber.trim() : undefined,
        bedNumber: channel === 'ROOM' && bedNumber ? bedNumber : undefined,
      } satisfies PosBillInput,
      summary: cart.map((line) => `${line.quantity} × ${line.item.itemName}`).join(', '),
      total: totals.grandTotal,
    };

    if (paidOnline) {
      // The guest has already paid: this bill takes that payment, in its mode, never a new one.
      bill.mutate({
        ...order,
        payload: {
          ...order.payload,
          complimentaryReason: undefined,
          isComplimentary: false,
          onlinePaymentId: paidOnline.id,
          // Kept before payments carried their mode: a machine's was a card.
          paymentMode:
            paidOnline.paymentMode ?? (paidOnline.provider === 'PINELABS' ? 'CARD' : 'UPI'),
          paymentReference: paidOnline.paidReference ?? undefined,
        },
      });
      return;
    }

    if (onlineVia) {
      // The bill is made once the guest has paid, with the provider's payment on it.
      const {
        channel: billChannel,
        counterId,
        employeeCode: code,
        employeeToken,
        lines,
      } = order.payload;
      setOnlinePayment({
        ...order,
        request: {
          channel: billChannel,
          counterId,
          // Razorpay shows who is paying; the bill keeps them too.
          customerMobile: order.payload.customerMobile,
          customerName: order.payload.customerName,
          employeeCode: code,
          employeeToken,
          lines,
          // The Pine Labs machine shows its UPI QR instead of taking a card.
          paymentMode: paymentMode === 'UPI' ? 'UPI' : undefined,
          provider: onlineVia,
        },
      });
      return;
    }

    bill.mutate(order);
  }

  useEffect(() => {
    if (!sendNow || cardMachineQuery.isPending) return;
    setSendNow(false);
    // Not ready (nothing on the bill, say): only picked; Complete order sends it.
    if (problems.length === 0 && cardMachine && !paidOnline) complete();
  });

  /** Gives up a paid payment no bill could take, leaving a note on the till to refund it. */
  async function abandonPayment(payment: OnlinePayment) {
    const confirmed = await confirm({
      confirmLabel: 'Abandon payment',
      description: `The guest has paid. No bill will take this payment: refund it through ${providerLabels[payment.provider]}.`,
      title: `Abandon the ${formatMoney(payment.amount)} payment?`,
      tone: 'danger',
    });

    if (!confirmed) return;
    changeHeld((list) =>
      list.map((entry) =>
        entry.payment.id === payment.id
          ? { ...entry, abandonedAt: new Date().toISOString() }
          : entry,
      ),
    );
  }

  // Billing without the mouse. F2 and F9 work anywhere on the page; "/", "+", "-" and Delete
  // only outside a text field, where they would be typing. Re-bound each render for fresh state.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement;

      if (event.ctrlKey || event.metaKey || event.altKey || target.closest('[role="dialog"]')) {
        return;
      }
      const typing = Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
      const index = cart.map((entry) => entry.item.id).lastIndexOf(lastAddedId);
      const line = index === -1 ? cart.length - 1 : index;

      if (event.key === 'F2' || (event.key === '/' && !typing)) {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (event.key === 'F9') {
        complete();
      } else if (!typing && line >= 0 && (event.key === '+' || event.key === '-')) {
        if (event.key === '+') changeQuantity(line, 1);
        else takeOff(line, 1);
      } else if (!typing && line >= 0 && event.key === 'Delete') {
        takeOff(line, cart[line]!.quantity);
      } else if (!typing && /^[\w\](]$/.test(event.key)) {
        // A barcode gun types wherever the focus is: off a text field, its scan goes to the
        // search box (the key itself goes on into it, so nothing is lost).
        searchRef.current?.focus();
        return;
      } else {
        return;
      }
      event.preventDefault();
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // The POS gate has already found this computer mapped to a till; the user still needs the
  // right to bill at its counter.
  const tillProblem = countersQuery.isError
    ? getApiErrorMessage(countersQuery.error)
    : countersQuery.isSuccess && counters.length === 0
      ? 'You don’t have access to this till’s counter. Ask an admin to give you access to its location.'
      : null;

  if (tillProblem) {
    return (
      <section className="space-y-4">
        <AppPageHeader title="POS" />
        <PosClosed problem={tillProblem} />
      </section>
    );
  }

  if (!counter) {
    return (
      <section className="space-y-4">
        <AppPageHeader title="POS" />
        <NoCounter isLoading={countersQuery.isLoading} />
      </section>
    );
  }

  // The till opens only once the cashier has started their shift at this counter.
  if (!counter.shift.open) {
    return (
      <section className="space-y-4">
        <AppPageHeader
          action={
            <div className="flex flex-wrap items-center gap-2">
              <CounterPicker
                counter={counter}
                counters={counters}
                onChange={(id) => {
                  setCounterId(id);
                  resetBill();
                }}
              />
            </div>
          }
          description="Start your shift to open the till."
          title="POS"
        />
        {/* Straight to billing: the shift opens by itself at the counter shown (the user,
            2026-12-24, tills of several counters too; 2026-12-29, after a handover too). */}
        <ShiftStartPanel
          autoOpen={!seenOpen.current.has(counter.id)}
          counter={counter}
          key={counter.id}
        />
      </section>
    );
  }

  // The item's last line on the bill: the "−" on its menu card takes one off that.
  const lastLineOf = (menuId: string) => cart.map((line) => line.item.id).lastIndexOf(menuId);
  const noteLine = noteOpenFor === null ? undefined : cart[noteOpenFor];
  const cashPending = Math.max(totals.grandTotal - cashReceived, 0);
  // Expired packs on the counter's shelf: not sold, they go back to the store.
  const expiredHere = menu.flatMap((item) =>
    (item.batches ?? []).filter((batch) => batch.expired).map((batch) => ({ batch, item })),
  );
  const returnHref = '/pos/return?expired=1';
  /** The most of an MRP item the bill may hold: its other lines, and what its last line's batch has. */
  const limitOf = (item: PosMenuItem) => {
    const batch = needsScan(item) ? lastBatchOf(item) : undefined;
    return batch
      ? {
          max: quantityInCart(item.id) - batchInCart(item.id, batch) + batch.qty,
          text: `Only ${batch.qty} of ${item.itemName} batch ${batch.batchNumber} left at this counter.`,
        }
      : undefined;
  };
  const cashChange = Math.max(cashReceived - totals.grandTotal, 0);

  return (
    // On a wide screen the till is exactly the window below the top bar (less <main>'s padding):
    // the menu and the bill each scroll in their own box.
    <section className="space-y-3 lg:-mb-7 lg:flex lg:h-[calc(100dvh-var(--app-header-h)-2rem)] lg:min-h-[32rem] lg:flex-col">
      <AppPageHeader
        action={
          <div className="flex flex-wrap items-center gap-2">
            <UnsentBillsButton unsent={unsent} />
            {/* The browser's own full screen: no tabs or address bar on the till. Esc leaves it. */}
            <Button
              onClick={() =>
                void (document.fullscreenElement
                  ? document.exitFullscreen()
                  : document.documentElement.requestFullscreen())
              }
              className={tillBarButton}
              size="sm"
              type="button"
              variant="outline"
            >
              <Maximize className="h-4 w-4" />
              Full screen
            </Button>
            <Button asChild className={tillBarButton} size="sm" variant="outline">
              <Link href="/pos/history">
                <History className="h-4 w-4" />
                History
              </Link>
            </Button>
            <Button asChild className={tillBarButton} size="sm" variant="outline">
              <Link href="/pos/orders">
                <ListOrdered className="h-4 w-4" />
                Orders
              </Link>
            </Button>
            <CounterPicker
              counter={counter}
              counters={counters}
              onChange={(id) => {
                setCounterId(id);
                resetBill();
              }}
            />
          </div>
        }
        title="POS"
      />

      {channels.length === 0 ? (
        <p
          className="rounded-card border border-ds-border bg-ds-subtle px-4 py-3 text-sm text-ds-text-2"
          role="note"
        >
          You cannot bill orders here: no kind of order is ticked on your operator record
          {hasPermission('POS_ROOM_ORDER') ? ', and this restaurant takes no room orders' : ''}. An
          admin ticks them on Access, Operators.
        </p>
      ) : null}
      {menuQuery.data?.handoverWaiting ? (
        <p
          className="rounded-card border border-ds-border bg-ds-subtle px-4 py-3 text-sm text-ds-text-2"
          role="note"
        >
          Kitchen items can’t be sold yet: the last shift’s handover is waiting for its review. MRP
          items sell as usual.
        </p>
      ) : null}
      {/* One strip for what shapes the menu: order type, the room, food types and search. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-card border border-ds-border bg-ds-surface px-2.5 py-2 text-ds-text-2 shadow-card">
        {channels.length > 1 ? (
          <div
            aria-label="Order type"
            className="flex rounded-control bg-ds-status-neutral-bg p-0.5"
            role="group"
          >
            {channels.map((value) => (
              <button
                aria-pressed={channel === value}
                className={cn(
                  'h-8 rounded-[9px] px-4 text-[13px] font-semibold transition-colors duration-150 pointer-coarse:h-11',
                  channel === value
                    ? 'bg-ds-primary text-white shadow-xs'
                    : 'text-ds-text-3 hover:text-ds-text',
                )}
                key={value}
                onClick={() => setChannel(value)}
                type="button"
              >
                {value === 'COUNTER' ? 'Counter' : 'Room'}
              </button>
            ))}
          </div>
        ) : null}
        {channel === 'ROOM' && counterId ? (
          <BedPicker
            counterId={counterId}
            key={bedSearch}
            onChange={(room, bed) => {
              setRoomNumber(room);
              setBedNumber(bed);
            }}
            value={roomLabel({ bedId: bedNumber, roomName: roomNumber })}
          />
        ) : null}
        <div aria-label="Food types shown" className="flex flex-wrap gap-x-4 gap-y-2" role="group">
          {allFoodTypes.map((type) => (
            <span className="inline-flex items-center gap-2 text-[13px] font-medium" key={type}>
              {foodTypeLabels[type]}
              <Toggle
                ariaLabel={`Show ${foodTypeLabels[type]}`}
                checked={foodTypes.has(type)}
                onChange={(checked) =>
                  setFoodTypes((current) => {
                    const next = new Set(current);
                    if (checked) next.add(type);
                    else next.delete(type);
                    return next;
                  })
                }
              />
            </span>
          ))}
        </div>
        <label className="relative ml-auto min-w-48 flex-1 sm:max-w-80">
          <span className="sr-only">Search the menu</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ds-muted" />
          <Input
            className="h-9 pr-10 pl-9"
            onChange={(event) => {
              setSearch(event.target.value);
              setSearchMessage('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addFromSearch();
              } else if (event.key === 'Escape') {
                setSearch('');
                setSearchMessage('');
              }
            }}
            placeholder="Search food items or code"
            ref={searchRef}
            value={search}
          />
          <ClearSearchButton
            className="absolute top-1/2 right-0.5 -translate-y-1/2"
            onClear={() => {
              setSearch('');
              setSearchMessage('');
              searchRef.current?.focus();
            }}
            value={search}
          />
        </label>
      </div>
      {searchMessage ? (
        <p className="text-sm text-ds-status-bad-fg" role="status">
          {searchMessage}
        </p>
      ) : null}
      {expiredHere.length > 0 ? (
        <section
          aria-label="Expired at this counter"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card bg-ds-status-bad-bg px-3 py-2 text-sm text-ds-status-bad-fg"
        >
          <span className="font-semibold">Expired: do not sell, return to the store.</span>
          <span>
            {expiredHere
              .map(
                ({ batch, item }) => `${item.itemName} batch ${batch.batchNumber} (${batch.qty})`,
              )
              .join(', ')}
          </span>
          {canOpenPath(returnHref, hasPermission) ? (
            <Link className="ml-auto font-semibold underline" href={returnHref}>
              Return to store
            </Link>
          ) : null}
        </section>
      ) : null}

      {/* The menu and the bill take the whole width; the till's orders are a tap away (Orders). */}
      <div className="flex flex-col items-stretch gap-3 lg:min-h-0 lg:flex-1 lg:flex-row">
        <QrOrdersRail restaurantId={counter.restaurantId} />
        <div className="grid min-w-0 flex-1 gap-3 lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_360px] lg:grid-rows-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1fr)_380px]">
          <Panel className="min-w-0 rounded-none border-0 bg-transparent p-0 pt-1.5 pl-1.5 shadow-none lg:overflow-y-auto lg:pr-1.5 lg:pb-3">
            {menuQuery.isLoading ? (
              <Skeleton className="h-72 w-full" />
            ) : menuQuery.isError ? (
              <p className="py-10 text-center text-sm text-ds-status-bad-fg">
                {getApiErrorMessage(menuQuery.error)}
              </p>
            ) : menu.length === 0 ? (
              <p className="py-10 text-center text-sm text-ds-muted">
                {`Nothing on this restaurant's menu is sold for ${channel === 'ROOM' ? 'rooms' : 'the counter'}.`}
              </p>
            ) : (
              <div className="space-y-3">
                {/* Every item at once, the categories a row of chips above them, pinned while the
                    items scroll (the user, 2026-12-28: no category screen first). */}
                <ul
                  aria-label="Categories"
                  className="sticky top-0 z-10 -mx-1.5 -mt-1.5 flex flex-wrap gap-1.5 border-b border-ds-divider bg-ds-page/90 px-1.5 pt-1.5 pb-2.5 backdrop-blur-sm"
                >
                  {[{ count: menu.length, id: ALL_ITEMS, name: 'All items' }, ...categories].map(
                    (category) => {
                      const picked =
                        !term &&
                        (category.id === ALL_ITEMS
                          ? categoryId === null || categoryId === ALL_ITEMS
                          : categoryId === category.id);

                      return (
                        <li key={category.id || 'other'}>
                          <button
                            aria-pressed={picked}
                            className={cn(
                              'flex h-8 items-center rounded-full border px-3.5 text-[13px] font-semibold whitespace-nowrap transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary active:scale-[0.97] pointer-coarse:h-11 pointer-coarse:px-4',
                              picked
                                ? 'border-ds-primary bg-ds-primary text-white shadow-sm shadow-ds-primary/25'
                                : 'border-ds-border bg-ds-surface text-ds-text hover:border-ds-primary-border hover:bg-ds-primary-soft',
                            )}
                            onClick={() => {
                              setCategoryId(category.id === ALL_ITEMS ? null : category.id);
                              setSearch('');
                              setSearchMessage('');
                            }}
                            type="button"
                          >
                            {category.name}{' '}
                            <span
                              className={cn(
                                'ml-1 font-normal tabular-nums',
                                picked ? 'text-white/80' : 'text-ds-muted',
                              )}
                            >
                              ({category.count})
                            </span>
                          </button>
                        </li>
                      );
                    },
                  )}
                </ul>
                {term ? (
                  <h2 className="text-[14px] leading-snug font-semibold text-ds-text">
                    Results for “{search.trim()}”
                  </h2>
                ) : null}
                {shown.length === 0 ? (
                  <p className="py-10 text-center text-sm text-ds-muted">No item matches.</p>
                ) : (
                  <ul className="grid grid-cols-2 gap-x-2 gap-y-3 pt-2 sm:grid-cols-[repeat(auto-fill,minmax(10.25rem,1fr))]">
                    {shown.map((item) => {
                      const inCart = quantityInCart(item.id);
                      const reason = unavailableReason(item, inCart);
                      const left = item.stock === null ? null : Math.max(0, item.stock - inCart);

                      return (
                        <li
                          className={cn(
                            'relative flex flex-col justify-between gap-2 rounded-tile border bg-ds-surface p-2.5 shadow-xs transition-[border-color,background-color,box-shadow,translate] duration-150',
                            inCart > 0
                              ? 'border-ds-primary bg-ds-primary-soft/40 shadow-md shadow-ds-primary/10'
                              : 'border-ds-border hover:border-ds-primary-border hover:shadow-md motion-safe:hover:-translate-y-0.5',
                            reason && inCart === 0 && 'bg-ds-surface/60 shadow-none',
                          )}
                          key={item.id}
                        >
                          {/* What is left to add, on the card's top left (the user, 2026-12-09). Both marks sit on the
                              top border within the card's width, so neighbours' never meet (2026-12-24). */}
                          {left === null ? null : (
                            <span
                              className={cn(
                                'absolute top-0 left-3 grid h-5 -translate-y-1/2 min-w-5 place-items-center rounded-full px-1.5 text-[11px] font-bold tabular-nums ring-2 ring-ds-page',
                                left > 0
                                  ? 'bg-ds-primary text-white'
                                  : 'bg-ds-status-neutral-bg text-ds-muted',
                              )}
                            >
                              {left}
                              <span className="sr-only"> left</span>
                            </span>
                          )}
                          {/* Takes a staff discount: the card's top right corner edged yellow (the user, 2026-12-24). */}
                          {item.isDiscountable ? (
                            <span
                              className="absolute -top-px -right-px h-7 w-7 rounded-tr-tile border-t-3 border-r-3 border-yellow-400"
                              title="Discountable"
                            >
                              <span className="sr-only">Discountable</span>
                            </span>
                          ) : null}
                          <div className="space-y-1">
                            <div className="flex items-start gap-2">
                              <span className="mt-0.5">
                                <FoodTypeMarker type={item.foodType} />
                              </span>
                              <span
                                className={cn(
                                  'line-clamp-2 min-w-0 flex-1 text-[13.5px] leading-snug font-semibold',
                                  reason && inCart === 0 ? 'text-ds-muted' : 'text-ds-text',
                                )}
                              >
                                {item.itemName}
                              </span>
                            </div>
                            {reason ? (
                              <p className="truncate pl-6 text-[11.5px] text-ds-status-bad-fg">
                                {reason}
                              </p>
                            ) : null}
                          </div>
                          {/* Price on the left, its button on the right: one short row. */}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span
                              className={cn(
                                'text-[14px] font-semibold tabular-nums',
                                reason && inCart === 0 ? 'text-ds-muted' : 'text-ds-text',
                              )}
                            >
                              {item.price === null ? '—' : formatMoney(item.price)}
                            </span>
                            {inCart > 0 ? (
                              <div className="expand-in flex h-8 w-27 items-center justify-between rounded-control bg-ds-primary text-white pointer-coarse:h-11 pointer-coarse:w-32">
                                <button
                                  aria-label={`One less ${item.itemName}`}
                                  className="grid h-full w-9 place-items-center rounded-l-control pointer-coarse:w-11 hover:bg-ds-primary-hover"
                                  onClick={() => takeOff(lastLineOf(item.id), 1)}
                                  type="button"
                                >
                                  <Minus className="h-4 w-4" />
                                </button>
                                <button
                                  aria-label={`Type how many ${item.itemName} (now ${inCart})`}
                                  className="grid h-full flex-1 place-items-center hover:bg-ds-primary-hover"
                                  onClick={() => setQuantityFor(item)}
                                  type="button"
                                >
                                  {/* Keyed by the count, so each add pops it again. */}
                                  <span className="pop text-sm font-bold tabular-nums" key={inCart}>
                                    {inCart}
                                  </span>
                                </button>
                                <button
                                  aria-label={`Add ${item.itemName}`}
                                  className={cn(
                                    'grid h-full w-9 place-items-center rounded-r-control pointer-coarse:w-11 hover:bg-ds-primary-hover disabled:opacity-40',
                                    isStockReason(reason) && 'opacity-40',
                                  )}
                                  disabled={Boolean(reason) && !isStockReason(reason)}
                                  onClick={() => addItem(item)}
                                  type="button"
                                >
                                  <Plus className="h-4 w-4" />
                                </button>
                              </div>
                            ) : (
                              // An item that goes on the bill by scanning its pack: its button says so.
                              <button
                                aria-label={`${needsScan(item) ? 'Scan' : 'Add'} ${item.itemName}`}
                                className={cn(
                                  'h-8 min-w-16 rounded-control border border-ds-primary-border bg-ds-primary-soft px-3 text-[12.5px] font-bold tracking-wide text-ds-link transition-colors duration-150 hover:border-ds-primary hover:bg-ds-primary hover:text-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary pointer-coarse:h-11 pointer-coarse:min-w-20 disabled:cursor-not-allowed',
                                  reason &&
                                    'border-ds-border bg-transparent text-ds-muted hover:border-ds-border hover:bg-ds-subtle hover:bg-none hover:text-ds-muted',
                                )}
                                disabled={Boolean(reason) && !isStockReason(reason)}
                                onClick={() => addItem(item)}
                                type="button"
                              >
                                {needsScan(item) ? 'SCAN' : 'ADD'}
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </Panel>

          {/* Below lg the bill stacks under the menu: a floating bar keeps the total in view and
            takes the cashier to the bill (payment and Complete order) in one tap. */}
          {cart.length > 0 ? (
            <div className="fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 flex items-center gap-3 rounded-2xl bg-ds-text px-4 py-2.5 text-white shadow-2xl shadow-ds-text/30 nav:bottom-4 lg:hidden">
              <span className="min-w-0 flex-1 text-sm">
                {itemCount} item{itemCount === 1 ? '' : 's'} ·{' '}
                <span className="font-semibold tabular-nums">{formatMoney(totals.grandTotal)}</span>
              </span>
              <Button
                className="h-10"
                onClick={() =>
                  document
                    .getElementById('pos-complete')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }
                type="button"
              >
                Bill &amp; pay
              </Button>
            </div>
          ) : null}
          {/* One column, top to bottom as a bill is taken; it scrolls under its pinned foot (the
            total, Cancel and Complete order), which sticks below the shell header. */}
          <Panel
            className="flex scroll-mt-[calc(var(--app-header-h)+1rem)] flex-col gap-2.5 p-3.5 pb-24 lg:overflow-y-auto lg:pb-4"
            id="pos-bill"
          >
            {canAddComplimentary ? (
              <Toggle
                checked={isComplimentary}
                label="Complimentary meal"
                onChange={setIsComplimentary}
              />
            ) : null}
            {isComplimentary ? (
              <div
                aria-label="Complimentary for"
                className="grid grid-cols-2 gap-1 rounded-control-lg bg-ds-subtle p-1"
                role="group"
              >
                {(['STAFF', 'CUSTOMER'] as const).map((value) => (
                  <button
                    aria-pressed={complimentaryFor === value}
                    className={cn(
                      'h-10 rounded-xl text-[13px] font-semibold transition focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary pointer-coarse:h-11',
                      complimentaryFor === value
                        ? 'bg-ds-primary text-white shadow-md shadow-ds-primary/25'
                        : 'text-ds-text-2 hover:bg-ds-surface hover:text-ds-text',
                    )}
                    key={value}
                    onClick={() => setComplimentaryFor(value)}
                    type="button"
                  >
                    {value === 'STAFF' ? 'For staff' : 'For customer'}
                  </button>
                ))}
              </div>
            ) : null}

            {/* Who the bill is for and the note, folded to one line when not wanted (the user,
                2026-12-28); a complimentary meal needs them, so it keeps them open. */}
            <button
              aria-controls="pos-details"
              aria-expanded={showDetails}
              className="flex min-h-10 w-full items-center justify-between gap-3 rounded-control border border-ds-border bg-ds-surface px-3 py-2 text-left transition-colors duration-150 hover:border-ds-primary-border hover:bg-ds-primary-soft/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary disabled:cursor-default disabled:hover:border-ds-border disabled:hover:bg-ds-surface pointer-coarse:min-h-11"
              disabled={isComplimentary}
              onClick={() => setDetailsOpen((open) => !open)}
              type="button"
            >
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold text-ds-text">
                  Customer details
                </span>
                {showDetails ? null : (
                  <span className="block truncate text-xs text-ds-muted">
                    {detailsSummary || 'Optional: instruction, name, mobile, Employee ID'}
                  </span>
                )}
              </span>
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  'h-4 w-4 shrink-0 text-ds-muted transition-[rotate] duration-150',
                  showDetails && 'rotate-180',
                )}
              />
            </button>
            {showDetails ? (
              <div className="expand-in space-y-2.5" id="pos-details">
                <div>
                  <Label htmlFor="pos-instructions">
                    Any instruction{' '}
                    <span className="font-normal text-ds-muted">(optional, max 200)</span>
                  </Label>
                  <textarea
                    className="mt-1 field-sizing-content min-h-control w-full resize-none rounded-control border border-ds-input bg-ds-surface px-3.5 py-2 text-[14px] text-ds-text outline-hidden focus:ring-2 focus:ring-ds-primary"
                    id="pos-instructions"
                    maxLength={200}
                    onChange={(event) => setInstructions(event.target.value)}
                    placeholder="For the whole order"
                    value={instructions}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {forStaff ? null : (
                    <>
                      <div>
                        <Label htmlFor="pos-customer-name">
                          Customer name
                          {isComplimentary ? (
                            <span className="text-ds-status-bad-fg"> *</span>
                          ) : null}
                        </Label>
                        <Input
                          autoComplete="off"
                          id="pos-customer-name"
                          maxLength={100}
                          onChange={(event) => setCustomerName(event.target.value)}
                          placeholder={isComplimentary ? undefined : 'Optional'}
                          value={customerName}
                        />
                      </div>
                      <div>
                        <Label htmlFor="pos-mobile">Customer mobile</Label>
                        <Input
                          id="pos-mobile"
                          inputMode="numeric"
                          maxLength={10}
                          onChange={(event) =>
                            setCustomerMobile(event.target.value.replace(/\D/g, ''))
                          }
                          placeholder="Optional"
                          value={customerMobile}
                        />
                      </div>
                    </>
                  )}
                  {isComplimentary && !forStaff ? null : (
                    <div>
                      <Label htmlFor="pos-employee">
                        Employee ID
                        {forStaff ? <span className="text-ds-status-bad-fg"> *</span> : null}
                      </Label>
                      <Input
                        id="pos-employee"
                        maxLength={50}
                        onChange={(event) => setEmployeeCode(event.target.value)}
                        placeholder={forStaff ? 'e.g. M030634' : 'Optional'}
                        value={employeeCode}
                      />
                    </div>
                  )}
                </div>
              </div>
            ) : null}
            {forStaff && employee?.data ? (
              <dl className="-mt-1.5 grid grid-cols-2 gap-2 text-sm" role="status">
                <div className="rounded-control bg-ds-subtle px-3 py-2">
                  <dt className="text-xs text-ds-muted">Employee name</dt>
                  <dd className="font-semibold text-ds-text">{employee.data.employeeName}</dd>
                </div>
                <div className="rounded-control bg-ds-subtle px-3 py-2">
                  <dt className="text-xs text-ds-muted">Employee department</dt>
                  <dd className="font-semibold text-ds-text">
                    {employee.data.department ?? 'Not recorded'}
                  </dd>
                </div>
              </dl>
            ) : null}
            {needsApprover ? (
              <div className="space-y-1.5">
                <Label htmlFor="pos-approver">
                  Select approver <span className="text-ds-status-bad-fg">*</span>
                </Label>
                <div className="flex gap-2">
                  <select
                    className="h-10 min-w-0 flex-1 rounded-control border border-ds-input bg-ds-surface px-3 text-sm text-ds-text outline-hidden focus:ring-2 focus:ring-ds-primary"
                    id="pos-approver"
                    onChange={(event) => {
                      const id = event.target.value;
                      setApproverId(id);
                      sendApproverCode.reset();
                      confirmApproverCode.reset();
                      if (id) sendApproverCode.mutate(id);
                    }}
                    value={approverId}
                  >
                    <option value="">None</option>
                    {(approversQuery.data ?? []).map((approver) => (
                      <option key={approver.id} value={approver.id}>
                        {approver.name}
                      </option>
                    ))}
                  </select>
                  {!approval?.token && (approval || sendApproverCode.isError) ? (
                    <SendAgainButton
                      disabled={!approverId || sendApproverCode.isPending}
                      key={approval?.sentAt}
                      onClick={() => sendApproverCode.mutate(approverId)}
                      sentAt={approval?.sentAt}
                    />
                  ) : null}
                </div>
                {approval?.token ? (
                  <p className="text-xs font-semibold text-ds-status-ok-fg" role="status">
                    Approved by{' '}
                    {approversQuery.data?.find((approver) => approver.id === approverId)?.name}.
                  </p>
                ) : approval ? (
                  <div className="space-y-1.5 text-xs text-ds-text-3">
                    <p role="status">Code sent to the approver on {approval.sentTo}.</p>
                    <div className="flex items-end gap-2">
                      <div>
                        <Label htmlFor="pos-approver-code">Code from the approver</Label>
                        <Input
                          autoComplete="one-time-code"
                          id="pos-approver-code"
                          inputMode="numeric"
                          maxLength={6}
                          onChange={(event) =>
                            setApproverCode(event.target.value.replace(/\D/g, ''))
                          }
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter') return;
                            event.preventDefault();
                            if (approverCode.length === 6) {
                              confirmApproverCode.mutate({
                                code: approverCode,
                                otpId: approval.otpId,
                              });
                            }
                          }}
                          value={approverCode}
                        />
                      </div>
                      <Button
                        disabled={approverCode.length !== 6 || confirmApproverCode.isPending}
                        onClick={() =>
                          confirmApproverCode.mutate({ code: approverCode, otpId: approval.otpId })
                        }
                        size="sm"
                        type="button"
                      >
                        Confirm
                      </Button>
                    </div>
                  </div>
                ) : null}
                {sendApproverCode.isError || confirmApproverCode.isError ? (
                  <p className="text-xs text-ds-status-bad-fg" role="alert">
                    {getApiErrorMessage(sendApproverCode.error ?? confirmApproverCode.error)}
                  </p>
                ) : null}
              </div>
            ) : null}
            {!forStaff && employee?.data ? (
              <p className="-mt-1.5 text-xs text-ds-text-3" role="status">
                <span className="font-semibold text-ds-text">{employee.data.employeeName}</span>
                {employee.data.employmentType
                  ? ` · ${employmentTypeLabels[employee.data.employmentType]}`
                  : ''}
                {' · '}
                {employee.data.discountPercent && !isComplimentary ? (
                  <span className="font-semibold text-ds-status-ok-fg">
                    {employee.data.discountPercent}%{' '}
                    {employee.data.discountName ?? 'staff discount'}
                  </span>
                ) : (
                  'no staff discount here'
                )}
              </p>
            ) : employee?.isError ? (
              <p className="-mt-1.5 text-xs text-ds-status-bad-fg" role="alert">
                {getApiErrorMessage(employee.error)}
              </p>
            ) : null}
            {offeredDiscount > 0 && proof?.token ? (
              <p className="-mt-1.5 text-xs font-semibold text-ds-status-ok-fg" role="status">
                Staff discount confirmed.
              </p>
            ) : offeredDiscount > 0 ? (
              <div className="-mt-1.5 space-y-1.5 text-xs text-ds-text-3">
                {proof ? (
                  <>
                    <p role="status">Code sent to {proof.sentTo}.</p>
                    <div className="flex flex-wrap items-end gap-2">
                      <div>
                        <Label htmlFor="pos-staff-code">Code from the employee</Label>
                        <Input
                          autoComplete="one-time-code"
                          id="pos-staff-code"
                          inputMode="numeric"
                          maxLength={6}
                          onChange={(event) => setStaffCode(event.target.value.replace(/\D/g, ''))}
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter') return;
                            event.preventDefault();
                            if (staffCode.length === 6) {
                              confirmStaffCode.mutate({ code: staffCode, otpId: proof.otpId });
                            }
                          }}
                          value={staffCode}
                        />
                      </div>
                      <Button
                        disabled={staffCode.length !== 6 || confirmStaffCode.isPending}
                        onClick={() =>
                          confirmStaffCode.mutate({ code: staffCode, otpId: proof.otpId })
                        }
                        size="sm"
                        type="button"
                      >
                        Confirm
                      </Button>
                      <Button
                        disabled={sendStaffCode.isPending}
                        onClick={() => sendStaffCode.mutate(employeeCode.trim())}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        Send again
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>
                      The discount comes off once the employee confirms a code sent to their mobile.
                    </span>
                    <Button
                      disabled={sendStaffCode.isPending}
                      onClick={() => sendStaffCode.mutate(employeeCode.trim())}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      Send code
                    </Button>
                  </div>
                )}
                {sendStaffCode.isError || confirmStaffCode.isError ? (
                  <p className="text-ds-status-bad-fg" role="alert">
                    {getApiErrorMessage(sendStaffCode.error ?? confirmStaffCode.error)}
                  </p>
                ) : null}
              </div>
            ) : null}

            {isComplimentary ? null : (
              <div className="space-y-2">
                <p className="text-[13px] leading-none font-semibold text-ds-text">
                  Mode of payment
                </p>
                <div
                  aria-label="Payment mode"
                  className="grid grid-cols-4 gap-1 rounded-control-lg bg-ds-status-neutral-bg p-1"
                  role="group"
                >
                  {(channel === 'ROOM' ? roomPaymentModes : paymentModes).map((mode) => {
                    const Icon = paymentIcons[mode];

                    return (
                      <button
                        aria-pressed={paymentMode === mode}
                        className={cn(
                          'flex h-9 min-w-0 items-center justify-center gap-1.5 rounded-control text-[13px] font-semibold transition focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary pointer-coarse:h-11',
                          // A row of its own under the four ways to pay now.
                          mode === 'PAY_LATER' && 'col-span-4',
                          paymentMode === mode
                            ? 'bg-ds-primary text-white shadow-md shadow-ds-primary/25'
                            : 'text-ds-text-2 hover:bg-ds-surface hover:text-ds-text',
                        )}
                        key={mode}
                        onClick={() => {
                          setPaymentMode(mode);
                          setSendNow(mode === 'CARD' || mode === 'UPI');
                        }}
                        type="button"
                      >
                        <Icon aria-hidden="true" className="h-4 w-4 shrink-0" strokeWidth={1.9} />
                        {paymentModeLabels[mode]}
                      </button>
                    );
                  })}
                </div>
                {byMachine && cardMachine ? (
                  <p className="text-xs text-ds-text-3">Card machine · {cardMachine.name}</p>
                ) : byMachine && cardMachineQuery.isSuccess ? (
                  <p className="text-xs text-ds-status-bad-fg">{noCardMachine}</p>
                ) : paymentMode === 'OTHER' ? (
                  <ManualPayment
                    onReference={setPaymentReference}
                    onVia={setOtherVia}
                    reference={paymentReference}
                    via={otherVia}
                  />
                ) : null}
              </div>
            )}

            {/* What the guest handed over, note by note, and the change due: for the cashier only. */}
            {takesCash ? (
              <div className="space-y-2">
                <div aria-label="Cash received" className="grid grid-cols-5 gap-1.5" role="group">
                  {cashNotes.map((note) => (
                    <button
                      aria-label={`₹${note}`}
                      className="h-9 rounded-control border border-ds-border bg-ds-surface text-[13.5px] font-semibold text-ds-text tabular-nums transition-colors duration-150 hover:border-ds-primary-border hover:bg-ds-primary-soft hover:text-ds-link active:scale-[0.97] pointer-coarse:h-11"
                      key={note}
                      onClick={() => setCashReceived((sum) => sum + note)}
                      type="button"
                    >
                      {note}
                    </button>
                  ))}
                  <button
                    className="h-9 rounded-control border border-ds-primary-border bg-ds-primary-soft text-[12.5px] font-bold text-ds-link transition-colors duration-150 hover:border-ds-primary disabled:opacity-50 pointer-coarse:h-11"
                    disabled={totals.grandTotal === 0}
                    onClick={() => setCashReceived(totals.grandTotal)}
                    type="button"
                  >
                    Exact
                  </button>
                </div>
                <div className="flex items-center justify-between gap-3 rounded-control bg-ds-subtle px-3 py-2">
                  <div>
                    <p className="text-[11px] font-medium text-ds-muted">Received</p>
                    <p className="text-[16px] leading-tight font-bold text-ds-text tabular-nums">
                      {formatMoney(cashReceived)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-ds-muted">
                      {cashChange > 0 ? 'Change' : 'Pending'}
                    </p>
                    <p
                      className={cn(
                        'text-[16px] leading-tight font-bold tabular-nums',
                        cashChange > 0 ? 'text-ds-status-ok-fg' : 'text-ds-status-pending-fg',
                      )}
                    >
                      {formatMoney(cashChange > 0 ? cashChange : cashPending)}
                    </p>
                  </div>
                  <Button
                    disabled={cashReceived === 0}
                    onClick={() => setCashReceived(0)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Clear
                  </Button>
                </div>
              </div>
            ) : null}

            {/* The bill's lines head the panel (the user, 2026-12-28: space used well); the order is
                CSS only, so the form reads as before to a screen reader. */}
            {cart.length === 0 ? (
              <p className="order-first rounded-control border border-dashed border-ds-border px-3 py-3 text-center text-sm text-ds-muted">
                No items yet. Tap ADD on the menu.
              </p>
            ) : (
              <div className="order-first space-y-2 border-b border-ds-divider pb-3">
                {/* Tap an item for its kitchen note; × takes it off the bill. */}
                <ul aria-label="Items on the bill" className="flex flex-wrap gap-1.5">
                  {cart.map((line, index) => (
                    <li
                      className={cn(
                        'expand-in flex max-w-full items-center rounded-full border text-[13px] text-ds-text transition-colors duration-150',
                        noteOpenFor === index
                          ? 'border-ds-primary bg-ds-primary-soft'
                          : 'border-ds-primary-border bg-ds-primary-soft/50',
                      )}
                      key={`${line.item.id}-${index}`}
                    >
                      <button
                        className="min-w-0 truncate py-1.5 pr-1 pl-3 text-left font-semibold"
                        onClick={() => setNoteOpenFor(noteOpenFor === index ? null : index)}
                        title="Note for the kitchen"
                        type="button"
                      >
                        {line.quantity} × {line.item.itemName}
                        {line.batch ? (
                          <span className="font-normal text-ds-muted">
                            {' '}
                            · Batch {line.batch.batchNumber}
                          </span>
                        ) : null}
                        {line.note ? (
                          <span className="font-normal text-ds-muted"> · {line.note}</span>
                        ) : null}
                      </button>
                      <button
                        aria-label={`Remove ${line.item.itemName}`}
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ds-status-bad-fg hover:bg-ds-status-bad-bg pointer-coarse:h-10 pointer-coarse:w-10"
                        onClick={() => takeOff(index, line.quantity)}
                        type="button"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
                {noteLine ? (
                  <Input
                    aria-label={`Note for ${noteLine.item.itemName}`}
                    autoFocus
                    className="h-9 text-xs"
                    maxLength={200}
                    onChange={(event) =>
                      setCart((lines) =>
                        lines.map((entry, at) =>
                          at === noteOpenFor ? { ...entry, note: event.target.value } : entry,
                        ),
                      )
                    }
                    placeholder={`Note for ${noteLine.item.itemName} (less spicy, no onion…)`}
                    value={noteLine.note}
                  />
                ) : null}
                <div className="rounded-card bg-linear-to-br from-ds-primary-soft/70 to-ds-subtle px-3.5 py-3 ring-1 ring-ds-primary-border/40">
                  <BillTotals
                    {...totals}
                    discountPercent={staffDiscount}
                    gstRates={[...new Set(cart.map((line) => line.item.gstPercent))].filter(
                      Boolean,
                    )}
                  />
                </div>
              </div>
            )}

            <div className="space-y-2.5 lg:sticky lg:-bottom-4 lg:mt-auto lg:-mx-4 lg:-mb-4 lg:border-t lg:border-ds-divider lg:bg-ds-surface lg:px-4 lg:py-3">
              {submitted && problems.length > 0 ? (
                <ul className="space-y-0.5 text-sm text-ds-status-bad-fg" role="alert">
                  {problems.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              ) : null}
              {paidOnline ? (
                <div className="flex items-start justify-between gap-3 rounded-control bg-ds-status-ok-bg px-3 py-2">
                  <p className="text-sm text-ds-text" role="status">
                    {formatMoney(paidOnline.amount)} already received {paidThrough(paidOnline)}.
                    Complete order bills it; the guest does not pay again.
                  </p>
                  <Button
                    onClick={() => void abandonPayment(paidOnline)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    Abandon payment
                  </Button>
                </div>
              ) : null}
              {heldForOthers.map(({ cashierName, payment }) => (
                <p
                  className="rounded-control bg-ds-status-pending-bg px-3 py-2 text-sm text-ds-status-pending-fg"
                  key={payment.id}
                >
                  {formatMoney(payment.amount)} received {paidThrough(payment)} waits for{' '}
                  {cashierName ?? 'another cashier'} to sign in on this till and bill it.
                </p>
              ))}
              {toRefund.map(({ payment }) => (
                <div
                  className="flex items-start justify-between gap-3 rounded-control bg-ds-status-bad-bg px-3 py-2"
                  key={payment.id}
                >
                  <p className="text-sm text-ds-status-bad-fg">
                    {formatMoney(payment.amount)} paid {paidThrough(payment)} was not billed: refund
                    the guest.
                  </p>
                  <Button
                    onClick={() => release(payment.id)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    Refunded
                  </Button>
                </div>
              ))}
              <p className="flex flex-row-reverse items-baseline justify-between gap-2 text-ds-text">
                <span
                  className="pop inline-block text-[22px] leading-none font-bold tracking-[-0.02em] tabular-nums"
                  key={totals.grandTotal}
                >
                  {formatMoney(totals.grandTotal)}
                </span>
                <span className="text-[13px] font-medium text-ds-text-3">
                  Total ({itemCount} item{itemCount === 1 ? '' : 's'})
                </span>
              </p>
              <div className="grid grid-cols-[auto_1fr] gap-2">
                <Button
                  className="h-11 px-5 text-ds-status-bad-fg pointer-coarse:h-12 hover:border-ds-status-bad-fg/40 hover:bg-ds-status-bad-bg hover:text-ds-status-bad-fg"
                  // A paid bill is not cleared away: it is completed, or its payment abandoned.
                  disabled={bill.isPending || cart.length === 0 || paidOnline !== null}
                  onClick={resetBill}
                  type="button"
                  variant="outline"
                >
                  Cancel
                </Button>
                <Button
                  className="h-11 bg-linear-to-r from-[#2b82d9] to-ds-primary text-[15px] shadow-lg shadow-ds-primary/25 transition-[translate,box-shadow,filter] duration-150 hover:shadow-xl hover:shadow-ds-primary/30 hover:brightness-105 motion-safe:hover:-translate-y-px motion-safe:active:translate-y-0 pointer-coarse:h-12"
                  disabled={bill.isPending}
                  id="pos-complete"
                  onClick={complete}
                  type="button"
                >
                  {bill.isPending ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-5 w-5" />
                  )}
                  Complete order
                </Button>
              </div>
            </div>
          </Panel>
        </div>
      </div>

      <Modal
        footer={
          completed ? (
            <div className="flex flex-wrap gap-3">
              {canPrintBill ? (
                <Button onClick={() => void printBillCopy(completed)} type="button">
                  <Printer className="h-4 w-4" />
                  Print bill
                </Button>
              ) : null}
              {canPrintKot ? (
                <Button
                  onClick={() => void printKotCopy(completed)}
                  type="button"
                  variant="outline"
                >
                  <Printer className="h-4 w-4" />
                  Print KOT
                </Button>
              ) : null}
              <Button
                className="ml-auto"
                onClick={() => setCompleted(null)}
                type="button"
                variant="secondary"
              >
                New bill
              </Button>
            </div>
          ) : null
        }
        onClose={() => setCompleted(null)}
        open={completed !== null}
        title="Bill completed"
      >
        {completed ? (
          <div className="space-y-2 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-ds-status-ok-fg" />
            <p className="font-mono text-sm text-ds-muted">{completed.billNumber}</p>
            <p className="text-3xl font-bold text-ds-text">{formatMoney(completed.grandTotal)}</p>
            <p className="text-sm text-ds-text-2">
              {completed.isComplimentary
                ? 'Complimentary'
                : completed.paymentMode === 'PAY_LATER'
                  ? 'Pay later: collect it in Bill history'
                  : `Paid by ${completed.paymentMode ? paymentModeLabels[completed.paymentMode] : '—'}`}
              {completed.roomNumber
                ? completed.bedNumber
                  ? ` · Room ${completed.roomNumber} · Bed ${completed.bedNumber}`
                  : ` · Bed ${completed.roomNumber}`
                : ''}
            </p>
            <p className="text-sm text-ds-muted">
              Order number{' '}
              <span className="text-lg font-bold text-ds-text">{completed.orderNumber}</span>
            </p>
          </div>
        ) : null}
      </Modal>
      {quantityFor ? (
        <QuantityDialog
          inCart={quantityInCart(quantityFor.id)}
          item={quantityFor}
          limit={limitOf(quantityFor)}
          onClose={() => setQuantityFor(null)}
          onSet={(quantity) => {
            setItemQuantity(quantityFor, quantity);
            setQuantityFor(null);
          }}
        />
      ) : null}
      {returning ? (
        <ReturnPackDialog
          count={returning.count}
          isSaving={isWritingOff}
          itemName={returning.item.itemName}
          onClose={() => {
            if (!isWritingOff) setReturning(null);
          }}
          onReturn={(batch, damaged) => void takeBack(returning, batch, damaged)}
          packs={packsOnBill(returning.item)}
        />
      ) : null}
      {choosing ? (
        <PackChoiceDialog
          onClose={() => setChoosing(null)}
          onPick={(pack) => {
            setChoosing(null);
            addItem(pack.item, pack.batch);
          }}
          packs={packsHere}
          unsure={choosing}
        />
      ) : null}
      <UnsentBillsDialog unsent={unsent} />
      <OnlinePaymentDialog
        onClose={() => setOnlinePayment(null)}
        onPaid={(paid) => {
          if (!onlinePayment) return;
          // Kept until a bill takes it: if this one is refused, Complete bills the same payment.
          changeHeld((list) => [
            ...list.filter((entry) => entry.payment.id !== paid.id),
            {
              cashierId: currentUser?.id,
              cashierName: currentUser?.name ?? undefined,
              payment: paid,
            },
          ]);
          bill.mutate({
            ...onlinePayment,
            payload: {
              ...onlinePayment.payload,
              onlinePaymentId: paid.id,
              paymentReference: paid.paidReference ?? undefined,
            },
          });
          setOnlinePayment(null);
        }}
        request={onlinePayment?.request ?? null}
      />
    </section>
  );
}

/** "through Razorpay (pay_123)": where to find a paid online payment, to bill or refund it. */
function paidThrough(payment: OnlinePayment) {
  const reference = payment.paidReference ? ` (${payment.paidReference})` : '';

  return `through ${providerLabels[payment.provider]}${reference}`;
}
