import type {
  Item,
  ItemCategory,
  ItemCategoryInput,
  ItemCategoryListQuery,
  ItemInput,
  ItemListQuery,
  ItemPrice,
  ItemPriceInput,
  ItemPriceListQuery,
  KitchenItem,
  KitchenItemInput,
  KitchenItemListQuery,
  MenuArrangement,
  MenuArrangementInput,
  ResolveItemPriceQuery,
  ResolvedItemPrice,
  RestaurantMenu,
  RestaurantMenuInput,
  RestaurantMenuListQuery,
  StoreItem,
  StoreItemInput,
  StoreItemListQuery,
  TimeSlot,
  TimeSlotInput,
  TimeSlotListQuery,
} from './catalog';
import type {
  DashboardNavCounts,
  DashboardRecords,
  DashboardRecordsQuery,
  DashboardServiceDay,
  DashboardSetup,
  LocationNames,
} from './dashboard';
import type { KitchenTicketFeed } from './kitchen-printer';
import type {
  BoardFeed,
  OrderStatus,
  ComplimentaryRequest,
  PosBill,
  PosBillInput,
  KioskMenu,
  PosBillListQuery,
  PosCollectInput,
  PosBillSummary,
  PosChannel,
  PosCounter,
  PosDaySummary,
  PosOwnShift,
  PosShift,
  ShiftCheckStatus,
  ShiftReasons,
  ShiftReconciliation,
  OnlinePayment,
  OnlinePaymentInput,
  OnlinePaymentProvider,
  PosMenu,
  PosEmployee,
  PosStockSummary,
  EmployeeDiscount,
  EmployeeDiscountInput,
  EmployeeDiscountListQuery,
  RestaurantOrder,
  Delivery,
  MachinePaymentState,
  KitchenBoardFeed,
  RoomDeliveries,
  StewardMachine,
  OrderPackInput,
  OrderPackItem,
  OrderStep,
  UndeliveredReason,
  RefundOwed,
  QrChannel,
  QrGuest,
  QrMenu,
  QrOrderInput,
  QrOrderView,
  MultiQrOrderInput,
  MultiQrOrderView,
  KioskPaidOrderInput,
  AmendableBill,
  OrderAmendment,
  OrderAmendmentInput,
  OrderReportQuery,
  OrderReportRow,
} from './orders';
import {
  createApiClient,
  type ApiClientOptions,
  type ApiList,
  type ApiResponse,
  type ImportRequest,
  type ImportResult,
  type ListQuery,
} from './http';
import type {
  LocationStockLevels,
  LocationStockLevelsQuery,
  RestaurantReadymadeStock,
  StockBalance,
  StockDiscardInput,
  StockBalanceListQuery,
  StockLedger,
  StockLedgerListQuery,
  StoreStockLevels,
  StoreStockLevelsQuery,
  StoreStockMovementDay,
  StoreStockMovementsQuery,
  StoreStockSummary,
  Transfer,
  TransferAcknowledgement,
  TransferAcknowledgementInput,
  TransferAcknowledgementListQuery,
  TransferInput,
  TransferListQuery,
  CounterShiftListItem,
  ShiftHandover,
  TransferReceiver,
} from './inventory';
import type {
  KitchenProduction,
  KitchenProductionInput,
  KitchenProductionListQuery,
} from './kitchen';
import type {
  Counter,
  CounterInput,
  CounterListQuery,
  Employee,
  EmployeeInput,
  EmployeeListQuery,
  EmployeeValidation,
  Hospital,
  HospitalInput,
  LegalEntity,
  LegalEntityInput,
  LegalEntityListQuery,
  HospitalListQuery,
  Kitchen,
  QrRoom,
  QrMulti,
  MultiRestaurantQr,
  MultiRestaurantQrInput,
  QrTable,
  Room,
  RoomInput,
  RoomListQuery,
  KitchenInput,
  KitchenListQuery,
  Location,
  LocationInput,
  LocationListQuery,
  Restaurant,
  RestaurantInput,
  RestaurantListQuery,
  Store,
  StoreInput,
  StoreListQuery,
} from './organization';
import type {
  PaymentMachine,
  PaymentMachineInput,
  PaymentMachineListQuery,
  PaymentMachineLog,
  PosDevice,
  PosDeviceInput,
  PosDeviceListQuery,
  PosDeviceUserOption,
} from './pos';

/** The codes sent to Pine Labs to say how the guest pays (AllowedPaymentMode). */
export interface PinelabsMode {
  code: string;
  name: string;
}

export interface PaymentCodes {
  pinelabsCardCode: string;
  /** Every payment method and its Pine Labs code, as edited (starts as the Pine Labs document). */
  pinelabsModes: PinelabsMode[];
  pinelabsUpiCode: string;
}

export function createOrganizationApi(options: ApiClientOptions) {
  const client = createApiClient(options);

  return {
    createCounter(body: CounterInput) {
      return client.request<ApiResponse<Counter>>('/counters', {
        body,
        method: 'POST',
      });
    },
    createPaymentMachine(body: PaymentMachineInput) {
      return client.request<ApiResponse<PaymentMachine>>('/payment-machines', {
        body,
        method: 'POST',
      });
    },
    createPosDevice(body: PosDeviceInput) {
      return client.request<ApiResponse<PosDevice>>('/pos-devices', {
        body,
        method: 'POST',
      });
    },
    createEmployee(body: EmployeeInput) {
      return client.request<ApiResponse<Employee>>('/employees', {
        body,
        method: 'POST',
      });
    },
    createHospital(body: HospitalInput) {
      return client.request<ApiResponse<Hospital>>('/hospitals', {
        body,
        method: 'POST',
      });
    },
    createItem(body: ItemInput) {
      return client.request<ApiResponse<Item>>('/items', {
        body,
        method: 'POST',
      });
    },
    createLegalEntity(body: LegalEntityInput) {
      return client.request<ApiResponse<LegalEntity>>('/legal-entities', { body, method: 'POST' });
    },
    createItemCategory(body: ItemCategoryInput) {
      return client.request<ApiResponse<ItemCategory>>('/item-categories', {
        body,
        method: 'POST',
      });
    },
    createItemPrice(body: ItemPriceInput) {
      return client.request<ApiResponse<ItemPrice>>('/item-prices', {
        body,
        method: 'POST',
      });
    },
    createKitchenItem(body: KitchenItemInput) {
      return client.request<ApiResponse<KitchenItem>>('/kitchen-items', {
        body,
        method: 'POST',
      });
    },
    createKitchen(body: KitchenInput) {
      return client.request<ApiResponse<Kitchen>>('/kitchens', {
        body,
        method: 'POST',
      });
    },
    createKitchenProduction(body: KitchenProductionInput) {
      return client.request<ApiResponse<KitchenProduction>>('/kitchen-productions', {
        body,
        method: 'POST',
      });
    },
    createLocation(body: LocationInput) {
      return client.request<ApiResponse<Location>>('/locations', {
        body,
        method: 'POST',
      });
    },
    createRestaurant(body: RestaurantInput) {
      return client.request<ApiResponse<Restaurant>>('/restaurants', {
        body,
        method: 'POST',
      });
    },
    /** Stores a restaurant's picture; its address is then saved on the restaurant. */
    uploadRestaurantImage(file: File) {
      const body = new FormData();
      body.append('file', file);
      return client.request<ApiResponse<{ url: string }>>('/restaurants/images', {
        body,
        method: 'POST',
      });
    },
    createRestaurantMenu(body: RestaurantMenuInput) {
      return client.request<ApiResponse<RestaurantMenu>>('/restaurant-menus', {
        body,
        method: 'POST',
      });
    },
    createStore(body: StoreInput) {
      return client.request<ApiResponse<Store>>('/stores', {
        body,
        method: 'POST',
      });
    },
    createStoreItem(body: StoreItemInput) {
      return client.request<ApiResponse<StoreItem>>('/store-items', {
        body,
        method: 'POST',
      });
    },
    createTimeSlot(body: TimeSlotInput) {
      return client.request<ApiResponse<TimeSlot>>('/time-slots', {
        body,
        method: 'POST',
      });
    },
    createTransfer(body: TransferInput) {
      return client.request<ApiResponse<Transfer>>('/transfers', {
        body,
        method: 'POST',
      });
    },
    createTransferAcknowledgement(body: TransferAcknowledgementInput) {
      return client.request<ApiResponse<TransferAcknowledgement>>('/transfer-acknowledgements', {
        body,
        method: 'POST',
      });
    },
    deleteCounter(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/counters/${id}`, { method: 'DELETE' });
    },
    deletePaymentMachine(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/payment-machines/${id}`, {
        method: 'DELETE',
      });
    },
    deletePosDevice(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/pos-devices/${id}`, {
        method: 'DELETE',
      });
    },
    deleteEmployee(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/employees/${id}`, {
        method: 'DELETE',
      });
    },
    deleteHospital(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/hospitals/${id}`, { method: 'DELETE' });
    },
    deleteLegalEntity(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/legal-entities/${id}`, {
        method: 'DELETE',
      });
    },
    deleteItemPrice(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/item-prices/${id}`, {
        method: 'DELETE',
      });
    },
    deleteKitchenItem(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/kitchen-items/${id}`, {
        method: 'DELETE',
      });
    },
    deleteKitchen(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/kitchens/${id}`, { method: 'DELETE' });
    },
    deleteKitchenProduction(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/kitchen-productions/${id}`, {
        method: 'DELETE',
      });
    },
    deleteLocation(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/locations/${id}`, { method: 'DELETE' });
    },
    deleteRestaurant(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/restaurants/${id}`, {
        method: 'DELETE',
      });
    },
    deleteRestaurantMenu(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/restaurant-menus/${id}`, {
        method: 'DELETE',
      });
    },
    deleteStore(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/stores/${id}`, { method: 'DELETE' });
    },
    deleteStoreItem(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/store-items/${id}`, {
        method: 'DELETE',
      });
    },
    deleteTimeSlot(id: string) {
      return client.request<ApiResponse<{ id: string }>>(`/time-slots/${id}`, {
        method: 'DELETE',
      });
    },
    getDashboardRecords(query: DashboardRecordsQuery) {
      return client.request<ApiResponse<DashboardRecords>>('/dashboard/records', { query });
    },
    getDashboardSetup(query?: { hospitalId?: string }) {
      return client.request<ApiResponse<DashboardSetup>>('/dashboard/setup', { query });
    },
    /** A day's sales, channels, counters and kitchen queue (today when no date). */
    getDashboardService(query?: { compare?: 'day' | 'week'; date?: string; hospitalId?: string }) {
      return client.request<ApiResponse<DashboardServiceDay>>('/dashboard/service', { query });
    },
    /** The nav badges' three counts in one request. */
    getDashboardNavCounts(query?: { hospitalId?: string }) {
      return client.request<ApiResponse<DashboardNavCounts>>('/dashboard/nav-counts', { query });
    },
    /** Every active store, kitchen, restaurant and counter: id, name and code only. */
    getLocationNames() {
      return client.request<ApiResponse<LocationNames>>('/dashboard/location-names');
    },
    /** Public: the TV pickup board's feed, with the restaurant's board secret. */
    getBoardFeed(restaurantId: string, token: string) {
      // A query parameter, not a header: a custom header would need a CORS preflight.
      return client.request<ApiResponse<BoardFeed>>(`/order-board/${restaurantId}`, {
        query: { token },
      });
    },
    /** Public: the kitchen printer's tickets, with the restaurant's kitchen printer secret. */
    getKitchenTickets(restaurantId: string, token: string) {
      return client.request<ApiResponse<KitchenTicketFeed>>(`/kitchen-printer/${restaurantId}`, {
        query: { token },
      });
    },
    /** Public: the self-service kiosk's menu, with the restaurant's board secret. */
    getKioskMenu(restaurantId: string, token: string) {
      return client.request<ApiResponse<KioskMenu>>(`/kiosk/${restaurantId}/menu`, {
        query: { token },
      });
    },
    /** Public: the room-service menu behind the restaurant's QR, with its board secret. */
    getQrMenu(restaurantId: string, token: string, channel: QrChannel = 'ROOM') {
      return client.request<ApiResponse<QrMenu>>(`/qr/${restaurantId}/menu`, {
        query: { channel, token },
      });
    },
    /** Public: a guest signs in; an OTP goes to the mobile they give. */
    sendQrGuestOtp(restaurantId: string, token: string, body: { mobile: string; name: string }) {
      return client.request<ApiResponse<{ sentTo: string }>>(`/qr/${restaurantId}/guest-otp`, {
        body,
        method: 'POST',
        query: { token },
      });
    },
    /** Public: confirms the guest's OTP; the phone's sign-in, good for 30 days. */
    verifyQrGuestOtp(restaurantId: string, token: string, body: { mobile: string; otp: string }) {
      return client.request<ApiResponse<QrGuest>>(`/qr/${restaurantId}/guest-verify`, {
        body,
        method: 'POST',
        query: { token },
      });
    },
    /** Public: a signed-in guest's staff discount here; 0 unless theirs is an employee's mobile. */
    getQrGuestDiscount(restaurantId: string, token: string, guestToken: string) {
      return client.request<ApiResponse<{ discountPercent: number }>>(
        `/qr/${restaurantId}/guest-discount`,
        { body: { guestToken }, method: 'POST', query: { token } },
      );
    },
    /** Public: places a room-service order, priced on the server, with a UPI page to pay. */
    createQrOrder(restaurantId: string, token: string, body: QrOrderInput) {
      return client.request<ApiResponse<QrOrderView>>(`/qr/${restaurantId}/orders`, {
        body,
        method: 'POST',
        query: { token },
      });
    },
    /** Public: where a QR order stands; once paid, the server bills it. */
    getQrOrder(id: string, key: string) {
      return client.request<ApiResponse<QrOrderView>>(`/qr/orders/${id}`, { query: { key } });
    },
    /** Public: the guest cancels their paid order while the kitchen has not accepted it. */
    cancelQrPlacedOrder(id: string, key: string) {
      return client.request<ApiResponse<QrOrderView>>(`/qr/orders/${id}/cancel-order`, {
        method: 'POST',
        query: { key },
      });
    },
    /** Public: a multi-restaurant QR: its restaurants, each with its ordering secret. */
    getQrMulti(id: string) {
      return client.request<ApiResponse<QrMulti>>(`/qr/multi/${id}`);
    },
    /** Public: dishes from several restaurants, paid once; an order per restaurant. */
    /** Public: one order from a bed's QR across restaurants, paid once, delivered to the bed. */
    createRoomQrOrder(roomId: string, body: MultiQrOrderInput) {
      return client.request<ApiResponse<MultiQrOrderView>>(`/qr/rooms/${roomId}/orders`, {
        body,
        method: 'POST',
      });
    },
    createMultiQrOrder(id: string, body: MultiQrOrderInput) {
      return client.request<ApiResponse<MultiQrOrderView>>(`/qr/multi/${id}/orders`, {
        body,
        method: 'POST',
      });
    },
    /** Public: where a multi-restaurant order stands; once paid, each restaurant's is billed. */
    getMultiQrOrder(groupId: string, key: string) {
      return client.request<ApiResponse<MultiQrOrderView>>(`/qr/multi-orders/${groupId}`, {
        query: { key },
      });
    },
    /** Public: the guest gives up on paying a multi-restaurant order. */
    cancelMultiQrOrder(groupId: string, key: string) {
      return client.request<ApiResponse<MultiQrOrderView>>(`/qr/multi-orders/${groupId}/cancel`, {
        method: 'POST',
        query: { key },
      });
    },
    /** Public: a billed QR order's tax invoice, for the guest who holds its key. */
    getQrOrderInvoice(id: string, key: string) {
      return client.request<ApiResponse<PosBill>>(`/qr/orders/${id}/invoice`, { query: { key } });
    },
    /** Public: a kiosk order paid at the kiosk, by UPI (a QR for the amount) or card. */
    createKioskPaidOrder(restaurantId: string, token: string, body: KioskPaidOrderInput) {
      return client.request<ApiResponse<QrOrderView>>(`/kiosk/${restaurantId}/paid-orders`, {
        body,
        method: 'POST',
        query: { token },
      });
    },
    /** Public: the guest gives up on paying; billed instead if they paid meanwhile. */
    cancelGuestOrder(id: string, key: string) {
      return client.request<ApiResponse<QrOrderView>>(`/qr/orders/${id}/cancel`, {
        method: 'POST',
        query: { key },
      });
    },
    /** The counter kiosk orders are billed at; null stops the kiosk taking orders. */
    setRestaurantKioskCounter(restaurantId: string, counterId: string | null) {
      return client.request<ApiResponse<{ kioskCounterId: string | null }>>(
        `/restaurants/${restaurantId}/kiosk-counter`,
        { body: { counterId }, method: 'PUT' },
      );
    },
    /** Online payments owed back to the guest: not billed, or their bill cancelled. */
    listRefunds(hospitalId?: string) {
      return client.request<ApiResponse<{ items: RefundOwed[] }>>('/order-reports/refunds', {
        query: { hospitalId },
      });
    },
    /** Refunded through the provider by hand (id: the payment's): it leaves the refund list. */
    markPaymentRefunded(id: string) {
      return client.request<ApiResponse<{ refunded: boolean; requested: boolean }>>(
        `/order-reports/refunds/${id}/refunded`,
        { method: 'POST' },
      );
    },
    /** Sent back through the gateway that took it (PayU, Razorpay), then marked refunded. */
    refundPayment(id: string) {
      return client.request<ApiResponse<{ refunded: boolean; requested: boolean }>>(
        `/order-reports/refunds/${id}/refund`,
        { method: 'POST' },
      );
    },
    /** An approver approves a refund waiting for approval: done as it was asked. */
    approveRefund(id: string) {
      return client.request<ApiResponse<{ refunded: boolean }>>(
        `/order-reports/refunds/${id}/approve`,
        { method: 'POST' },
      );
    },
    /** An approver rejects a refund waiting for approval, with why: it stays owed. */
    rejectRefund(id: string, reason: string) {
      return client.request<ApiResponse<{ rejected: boolean }>>(
        `/order-reports/refunds/${id}/reject`,
        { body: { reason }, method: 'POST' },
      );
    },
    /** The restaurant's TV board secret, made on first use; regenerate turns the old link off. */
    /** The restaurant's kitchen printer link secret, made on first use; regenerate replaces it. */
    getRestaurantKitchenPrinterLink(restaurantId: string, regenerate = false) {
      return client.request<ApiResponse<{ token: string }>>(
        `/restaurants/${restaurantId}/kitchen-printer-link`,
        { body: { regenerate }, method: 'POST' },
      );
    },
    getRestaurantBoardLink(restaurantId: string, regenerate = false) {
      return client.request<ApiResponse<{ boardToken: string }>>(
        `/restaurants/${restaurantId}/board-link`,
        { body: { regenerate }, method: 'POST' },
      );
    },
    /** The restaurant's order key for kiosks, QR ordering and other apps; shown once. */
    issueRestaurantOrderKey(restaurantId: string) {
      return client.request<ApiResponse<{ apiKey: string }>>(
        `/restaurants/${restaurantId}/order-key`,
        { method: 'POST' },
      );
    },
    /** A new key for the POS to send orders with; shown once, the old key stops working. */
    issuePosDeviceKey(posDeviceId: string) {
      return client.request<ApiResponse<{ apiKey: string }>>(
        `/pos-devices/${posDeviceId}/api-key`,
        {
          method: 'POST',
        },
      );
    },
    /** Counters the signed-in user may bill at. */
    /**
     * With a till key, only the counters of the till this browser was set up as (404 when the
     * key is no till's, or there is none).
     */
    listPosCounters(tillKey?: string | null) {
      return client.request<ApiResponse<PosCounter[]>>('/pos/counters', {
        headers: tillKey === undefined ? undefined : { 'X-Till-Key': tillKey ?? '' },
        query: tillKey === undefined ? undefined : { till: 'true' },
      });
    },
    /** The till this browser was set up as, if any, and whether the user may work it. */
    posWhoAmI(tillKey: string | null) {
      return client.request<
        ApiResponse<{
          /** Whether the signed-in user is assigned to the location of the till's restaurants. */
          allowed: boolean;
          /** The locations of the till's restaurants: the POS opens while one is picked. */
          hospitalIds: string[];
          /** The POS device's Invoice print switch: the till prints each placed order's bill. */
          printInvoice: boolean;
          /** The POS device's KOT print switch: the till prints each placed order's KOT. */
          printKot: boolean;
          restaurants: string[];
          /** The POS device's name; null when this browser is no till. */
          till: string | null;
        }>
      >('/pos/whoami', { headers: tillKey ? { 'X-Till-Key': tillKey } : undefined });
    },
    /**
     * Sets up this browser as the POS device's till; the key comes back once. The computer's
     * name must be the device's Host Name.
     */
    /** Makes this browser the till of the POS device (at the user's locations) with this name. */
    enrollTill(computerName: string) {
      return client.request<ApiResponse<{ tillKey: string }>>('/pos/till', {
        body: { computerName },
        method: 'POST',
      });
    },
    /** Revokes the current browser key for a POS device. */
    revokeTill(posDeviceId: string) {
      return client.request<ApiResponse<{ revoked: boolean }>>(`/pos/till/${posDeviceId}/revoke`, {
        method: 'POST',
      });
    },
    /** The beds of the counter's location (Rooms & tables), for a room order's bed. */
    listPosBeds(counterId: string) {
      return client.request<
        ApiResponse<Array<{ bedId?: string | null; id: string; roomName: string }>>
      >('/pos/beds', {
        query: { counterId },
      });
    },
    getPosMenu(counterId: string, channel: PosChannel) {
      return client.request<ApiResponse<PosMenu>>('/pos/menu', { query: { channel, counterId } });
    },
    setPosMenuAvailability(menuId: string, isAvailable: boolean) {
      return client.request<ApiResponse<{ id: string; isAvailable: boolean }>>(
        `/pos/menu/${menuId}/availability`,
        { body: { isAvailable }, method: 'PATCH' },
      );
    },
    /** Bills an order; sending the same clientOrderId again returns the same bill. */
    createPosBill(body: PosBillInput) {
      return client.request<ApiResponse<PosBill>>('/pos/orders', { body, method: 'POST' });
    },
    listPosBills(query?: PosBillListQuery) {
      return client.request<ApiResponse<ApiList<PosBillSummary>>>('/pos/orders', { query });
    },
    /** Orders & Reports: every counter bill with its steps, flags and payment. */
    listOrderReports(query?: OrderReportQuery) {
      return client.request<ApiResponse<ApiList<OrderReportRow>>>('/order-reports', { query });
    },
    /** Users who have made bills, for the POS Operator filter. */
    listOrderReportOperators(hospitalId?: string) {
      return client.request<ApiResponse<{ items: Array<{ id: string; name: string }> }>>(
        '/order-reports/operators',
        { query: { hospitalId } },
      );
    },
    /** One bill for its invoice, from any portal page (no till needed). */
    getOrderReportBill(id: string) {
      return client.request<ApiResponse<PosBill>>(`/order-reports/${id}/bill`);
    },
    listOrderAmendments(query?: {
      hospitalId?: string;
      limit?: number;
      page?: number;
      search?: string;
    }) {
      return client.request<ApiResponse<ApiList<OrderAmendment>>>('/order-reports/amendments', {
        query,
      });
    },
    /** Bills of the last 48 hours with this order or bill number. */
    findAmendableBills(q: string, hospitalId?: string) {
      return client.request<ApiResponse<{ items: AmendableBill[] }>>('/order-reports/amendable', {
        query: { hospitalId, q },
      });
    },
    amendBill(id: string, body: OrderAmendmentInput) {
      return client.request<ApiResponse<{ id: string }>>(`/order-reports/${id}/amendments`, {
        body,
        method: 'POST',
      });
    },
    /** Cancels a bill from Order amendments, paid by hand or online, with why. */
    cancelOrderReportBill(id: string, reason: string) {
      return client.request<ApiResponse<PosBill>>(`/order-reports/${id}/cancel`, {
        body: { reason },
        method: 'POST',
      });
    },
    getPosBill(id: string) {
      return client.request<ApiResponse<PosBill>>(`/pos/orders/${id}`);
    },
    /** Counts a print of a bill's invoice or KOT: copy 1 is the original, later ones duplicates. */
    recordBillPrint(id: string, kind: 'INVOICE' | 'KOT') {
      return client.request<
        ApiResponse<{ copy: number; invoicePrints: number; kotPrints: number }>
      >(`/pos/orders/${id}/prints`, { body: { kind }, method: 'POST' });
    },
    /** The online UPI providers set up on the server, in the order to offer them. */
    /** The UPI gateway the counter's location offers: its Online Payment Option, if set up. */
    listOnlinePaymentProviders(counterId: string) {
      return client.request<ApiResponse<OnlinePaymentProvider[]>>(
        `/pos/online-payments/providers/${counterId}`,
      );
    },
    /** The counter's Pine Labs card machine, or null: cards go to it as provider PINELABS. */
    getCardMachine(counterId: string) {
      return client.request<ApiResponse<{ name: string } | null>>(
        `/pos/online-payments/card-machine/${counterId}`,
      );
    },
    startOnlinePayment(body: OnlinePaymentInput) {
      return client.request<ApiResponse<OnlinePayment>>('/pos/online-payments', {
        body,
        method: 'POST',
      });
    },
    /** Asks the provider while pending; PAID means the till can bill with it. */
    checkOnlinePayment(id: string) {
      return client.request<ApiResponse<OnlinePayment>>(`/pos/online-payments/${id}`);
    },
    cancelOnlinePayment(id: string) {
      return client.request<ApiResponse<OnlinePayment>>(`/pos/online-payments/${id}/cancel`, {
        body: {},
        method: 'POST',
      });
    },
    /** Takes a Pay later bill's payment at this till, into its open shift. */
    collectPosBillPayment(id: string, body: PosCollectInput) {
      return client.request<ApiResponse<PosBill>>(`/pos/orders/${id}/collect`, {
        body,
        method: 'POST',
      });
    },
    /** By one who may add a complimentary meal but not approve it: billed once approved. */
    requestComplimentary(body: PosBillInput) {
      return client.request<ApiResponse<ComplimentaryRequest>>('/pos/complimentary-requests', {
        body,
        method: 'POST',
      });
    },
    listComplimentaryRequests(hospitalId?: string) {
      return client.request<ApiResponse<ComplimentaryRequest[]>>('/pos/complimentary-requests', {
        query: { hospitalId },
      });
    },
    approveComplimentary(id: string) {
      return client.request<ApiResponse<PosBill>>(`/pos/complimentary-requests/${id}/approve`, {
        method: 'POST',
      });
    },
    rejectComplimentary(id: string, reason: string) {
      return client.request<ApiResponse<ComplimentaryRequest>>(
        `/pos/complimentary-requests/${id}/reject`,
        { body: { reason }, method: 'POST' },
      );
    },
    /** One damaged pack handed back at the till: written off its batch at the counter. */
    discardPosPack(body: {
      batchNumber: string;
      counterId: string;
      expiryDate?: string;
      itemId: string;
    }) {
      return client.request<ApiResponse<{ availableQty: number }>>('/pos/damaged-packs', {
        body,
        method: 'POST',
      });
    },
    getOrderPacks(id: string) {
      return client.request<ApiResponse<OrderPackItem[]>>(`/pos/orders/${id}/packs`);
    },
    setOrderPacks(id: string, packs: OrderPackInput[]) {
      return client.request<ApiResponse<OrderPackItem[]>>(`/pos/orders/${id}/packs`, {
        body: { packs },
        method: 'PUT',
      });
    },
    cancelPosBill(id: string, reason: string) {
      return client.request<ApiResponse<PosBill>>(`/pos/orders/${id}/cancel`, {
        body: { reason },
        method: 'PATCH',
      });
    },
    lookupPosEmployee(counterId: string, code: string) {
      return client.request<ApiResponse<PosEmployee>>('/pos/employee', {
        query: { code, counterId },
      });
    },
    /** Who may approve a complimentary meal at the counter's location. */
    listComplimentaryApprovers(counterId: string) {
      return client.request<ApiResponse<Array<{ id: string; name: string }>>>(
        '/pos/complimentary-approvers',
        { query: { counterId } },
      );
    },
    /** Texts the approver a code; read out at the till, it approves the complimentary meal. */
    sendApproverOtp(counterId: string, approverId: string) {
      return client.request<ApiResponse<{ otpId: string; sentTo: string }>>(
        '/pos/complimentary-approvers/otp',
        { body: { approverId, counterId }, method: 'POST' },
      );
    },
    verifyApproverOtp(counterId: string, otpId: string, code: string) {
      return client.request<ApiResponse<{ approverToken: string }>>(
        '/pos/complimentary-approvers/verify',
        { body: { code, counterId, otpId }, method: 'POST' },
      );
    },
    /** Texts the employee a code; the staff discount needs it read out at the till. */
    sendStaffDiscountOtp(counterId: string, employeeCode: string) {
      return client.request<ApiResponse<{ otpId: string; sentTo: string }>>('/pos/employee/otp', {
        body: { counterId, employeeCode },
        method: 'POST',
      });
    },
    verifyStaffDiscountOtp(counterId: string, otpId: string, code: string) {
      return client.request<ApiResponse<{ employeeToken: string }>>('/pos/employee/verify', {
        body: { code, counterId, otpId },
        method: 'POST',
      });
    },
    listEmployeeDiscounts(query?: EmployeeDiscountListQuery) {
      return client.request<ApiResponse<ApiList<EmployeeDiscount>>>('/employee-discounts', {
        query,
      });
    },
    createEmployeeDiscount(body: EmployeeDiscountInput) {
      return client.request<ApiResponse<EmployeeDiscount>>('/employee-discounts', {
        body,
        method: 'POST',
      });
    },
    /** Edit a rule, or archive (archived: true) / restore it. */
    updateEmployeeDiscount(
      id: string,
      body: Partial<EmployeeDiscountInput> & { archived?: boolean },
    ) {
      return client.request<ApiResponse<EmployeeDiscount>>(`/employee-discounts/${id}`, {
        body,
        method: 'PUT',
      });
    },
    getPosStockSummary(counterId: string, date?: string) {
      return client.request<ApiResponse<PosStockSummary>>('/pos/stock-summary', {
        query: { counterId, date },
      });
    },
    /** The signed-in user's own open shift, wherever it is; null when none. Needs no till. */
    getMyPosShift() {
      return client.request<ApiResponse<PosOwnShift | null>>('/pos/my-shift');
    },
    /** All of them: one per restaurant of the till they work, at most. */
    listMyPosShifts() {
      return client.request<ApiResponse<PosOwnShift[]>>('/pos/my-shifts');
    },
    /** Opens a shift at a counter with the cash in the till; it takes on a waiting handover. */
    openPosShift(counterId: string, openingCash: number) {
      return client.request<ApiResponse<PosShift>>('/pos/shifts', {
        body: { counterId, openingCash },
        method: 'POST',
      });
    },
    /**
     * Ends a shift with the cash counted: closes it, or hands it over to the next cashier. Only its
     * till may: `tillKey` is for a page that does not send the browser's by itself (Log out).
     */
    endPosShift(
      id: string,
      body: { countedCash?: number; handover: boolean; note?: string },
      tillKey?: string | null,
    ) {
      return client.request<ApiResponse<PosShift>>(`/pos/shifts/${id}/end`, {
        body,
        headers: tillKey ? { 'X-Till-Key': tillKey } : undefined,
        method: 'PATCH',
      });
    },
    /** Closes a shift whose counter no till reaches (admins only), with a reason. */
    endPosShiftWithoutTill(id: string, body: { countedCash?: number; reason: string }) {
      return client.request<ApiResponse<PosShift>>(`/pos/shifts/${id}/end-without-till`, {
        body,
        method: 'PATCH',
      });
    },
    closePosDay(counterId: string, date?: string) {
      return client.request<
        ApiResponse<{ businessDate: string; closedAt: string; closedByName: string | null }>
      >('/pos/day-closes', { body: { counterId, date }, method: 'POST' });
    },
    /** A day's ended shifts, each with its money check and where it stands. */
    listShiftReconciliations(query: {
      date?: string;
      hospitalId?: string;
      status?: ShiftCheckStatus;
    }) {
      return client.request<ApiResponse<{ date: string; items: ShiftReconciliation[] }>>(
        '/pos/shift-reconciliations',
        { query },
      );
    },
    /** The Kitchen Supervisor's reasons for a shift's differences; it then waits for approval. */
    saveShiftReasons(shiftId: string, reasons: ShiftReasons) {
      return client.request<ApiResponse<ShiftReconciliation>>(
        `/pos/shift-reconciliations/${shiftId}/reasons`,
        { body: { reasons }, method: 'PUT' },
      );
    },
    /** A Supervisor approves a shift: its money is final. */
    approveShift(shiftId: string, comment?: string) {
      return client.request<ApiResponse<ShiftReconciliation>>(
        `/pos/shift-reconciliations/${shiftId}/approve`,
        { body: { comment: comment || undefined }, method: 'POST' },
      );
    },
    /** A Supervisor sends a shift back to the Kitchen Supervisor, saying what to fix. */
    sendBackShift(shiftId: string, comment: string) {
      return client.request<ApiResponse<ShiftReconciliation>>(
        `/pos/shift-reconciliations/${shiftId}/send-back`,
        { body: { comment }, method: 'POST' },
      );
    },
    getPosDaySummary(counterId: string, date?: string) {
      return client.request<ApiResponse<PosDaySummary>>('/pos/summary', {
        query: { counterId, date },
      });
    },
    listRestaurantOrders(restaurantId: string) {
      return client.request<ApiResponse<RestaurantOrder[]>>('/restaurant-orders', {
        query: { restaurantId },
      });
    },
    /** A kitchen's dishes on every order not yet handed over. */
    getKitchenBoard(kitchenId: string) {
      return client.request<ApiResponse<KitchenBoardFeed>>(
        `/restaurant-orders/kitchen-board/${kitchenId}`,
      );
    },
    /** Stewards (Delivery Operators) at a restaurant's location. */
    listOrderStewards(restaurantId: string) {
      return client.request<ApiResponse<Array<{ employeeCode: string; id: string; name: string }>>>(
        '/restaurant-orders/stewards',
        { query: { restaurantId } },
      );
    },
    /** A restaurant's open room orders and who has them, and what was delivered today. */
    listRoomDeliveries(restaurantId: string) {
      return client.request<ApiResponse<RoomDeliveries>>('/restaurant-orders/room-deliveries', {
        query: { restaurantId },
      });
    },
    /** Every step of an order, from ordering to delivery, oldest first. */
    getOrderHistory(id: string) {
      return client.request<ApiResponse<OrderStep[]>>(`/restaurant-orders/${id}/history`);
    },
    /** The Pine Labs machines stewards of a restaurant's location may carry. */
    listStewardMachines(restaurantId: string) {
      return client.request<ApiResponse<StewardMachine[]>>('/restaurant-orders/steward-machines', {
        query: { restaurantId },
      });
    },
    /**
     * Gives an order to a steward, or (null) takes it off them. A Pay later bill still due goes
     * with the Pine Labs machine they collect it on, where the location has one set up.
     */
    setOrderSteward(id: string, stewardId: string | null, paymentMachineId?: string | null) {
      return client.request<ApiResponse<RestaurantOrder>>(`/restaurant-orders/${id}/steward`, {
        body: paymentMachineId ? { paymentMachineId, stewardId } : { stewardId },
        method: 'PATCH',
      });
    },
    /** The steward's machine payment for a Pay later bill; paid, it is collected onto the bill. */
    getMachinePayment(id: string) {
      return client.request<ApiResponse<MachinePaymentState>>(
        `/restaurant-orders/${id}/machine-payment`,
      );
    },
    /** Sends the bill's total to the steward's Pine Labs machine (a card, or its UPI QR). */
    startMachinePayment(id: string, paymentMode: 'CARD' | 'UPI') {
      return client.request<ApiResponse<MachinePaymentState>>(
        `/restaurant-orders/${id}/machine-payment`,
        { body: { paymentMode }, method: 'POST' },
      );
    },
    /** Lets the steward's machine payment go; one paid meanwhile is collected. */
    cancelMachinePayment(id: string) {
      return client.request<ApiResponse<MachinePaymentState>>(
        `/restaurant-orders/${id}/machine-payment/cancel`,
        { method: 'POST' },
      );
    },
    /** A steward's own room orders today: to take, coming, delivered and given back. */
    listMyDeliveries() {
      return client.request<ApiResponse<Delivery[]>>('/restaurant-orders/deliveries');
    },
    /** The steward could not hand it over: it comes off them, with why. */
    markOrderNotDelivered(id: string, reason: UndeliveredReason) {
      return client.request<ApiResponse<{ id: string; undeliveredReason: string }>>(
        `/restaurant-orders/${id}/not-delivered`,
        { body: { reason }, method: 'POST' },
      );
    },
    /** The steward hands over a ready room order given to them. */
    markOrderDelivered(id: string, code?: string) {
      return client.request<ApiResponse<RestaurantOrder>>(`/restaurant-orders/${id}/delivered`, {
        body: code ? { code } : undefined,
        method: 'POST',
      });
    },
    /** Cancels a guest's new QR order and sends their money back; refunded false says why. */
    rejectQrOrder(id: string) {
      return client.request<ApiResponse<{ reason?: string; refunded: boolean }>>(
        `/order-reports/orders/${id}/reject`,
        { method: 'POST' },
      );
    },
    delayRestaurantOrder(id: string, minutes: 5 | 10 | 15) {
      return client.request<ApiResponse<RestaurantOrder>>(`/restaurant-orders/${id}/delay`, {
        body: { minutes },
        method: 'POST',
      });
    },
    /** Cancels a QR or kiosk order and sends the money back; refunded false says why. */
    cancelAndRefundOrder(id: string) {
      return client.request<ApiResponse<{ reason?: string; refunded: boolean }>>(
        `/order-reports/orders/${id}/cancel-refund`,
        { method: 'POST' },
      );
    },
    pickUpRestaurantOrder(id: string) {
      return client.request<ApiResponse<RestaurantOrder>>(`/restaurant-orders/${id}/picked-up`, {
        method: 'POST',
      });
    },
    setRestaurantOrderStatus(id: string, status: OrderStatus) {
      return client.request<ApiResponse<RestaurantOrder>>(`/restaurant-orders/${id}/status`, {
        body: { status },
        method: 'PATCH',
      });
    },
    getCounter(id: string) {
      return client.request<ApiResponse<Counter>>(`/counters/${id}`);
    },
    getPaymentCodes() {
      return client.request<ApiResponse<PaymentCodes>>('/payment-codes');
    },
    savePaymentCodes(body: PaymentCodes) {
      return client.request<ApiResponse<PaymentCodes>>('/payment-codes', { body, method: 'PUT' });
    },
    getPaymentMachineLogs(id: string) {
      return client.request<ApiResponse<PaymentMachineLog[]>>(`/payment-machines/${id}/logs`);
    },
    getPaymentMachine(id: string) {
      return client.request<ApiResponse<PaymentMachine>>(`/payment-machines/${id}`);
    },
    getPosDevice(id: string) {
      return client.request<ApiResponse<PosDevice>>(`/pos-devices/${id}`);
    },
    getEmployee(id: string) {
      return client.request<ApiResponse<Employee>>(`/employees/${id}`);
    },
    getHospital(id: string) {
      return client.request<ApiResponse<Hospital>>(`/hospitals/${id}`);
    },
    getItem(id: string) {
      return client.request<ApiResponse<Item>>(`/items/${id}`);
    },
    getItemCategory(id: string) {
      return client.request<ApiResponse<ItemCategory>>(`/item-categories/${id}`);
    },
    getItemPrice(id: string) {
      return client.request<ApiResponse<ItemPrice>>(`/item-prices/${id}`);
    },
    getKitchenItem(id: string) {
      return client.request<ApiResponse<KitchenItem>>(`/kitchen-items/${id}`);
    },
    getKitchen(id: string) {
      return client.request<ApiResponse<Kitchen>>(`/kitchens/${id}`);
    },
    getKitchenProduction(id: string) {
      return client.request<ApiResponse<KitchenProduction>>(`/kitchen-productions/${id}`);
    },
    getLocation(id: string) {
      return client.request<ApiResponse<Location>>(`/locations/${id}`);
    },
    getRestaurant(id: string) {
      return client.request<ApiResponse<Restaurant>>(`/restaurants/${id}`);
    },
    getRestaurantMenu(id: string) {
      return client.request<ApiResponse<RestaurantMenu>>(`/restaurant-menus/${id}`);
    },
    getMenuArrangement(restaurantId: string) {
      return client.request<ApiResponse<MenuArrangement>>('/restaurant-menus/arrangement', {
        query: { restaurantId },
      });
    },
    arrangeMenu(body: MenuArrangementInput) {
      return client.request<ApiResponse<MenuArrangement>>('/restaurant-menus/arrangement', {
        body,
        method: 'PUT',
      });
    },
    getStore(id: string) {
      return client.request<ApiResponse<Store>>(`/stores/${id}`);
    },
    getStoreItem(id: string) {
      return client.request<ApiResponse<StoreItem>>(`/store-items/${id}`);
    },
    getTimeSlot(id: string) {
      return client.request<ApiResponse<TimeSlot>>(`/time-slots/${id}`);
    },
    getTransfer(id: string) {
      return client.request<ApiResponse<Transfer>>(`/transfers/${id}`);
    },
    getTransferAcknowledgement(id: string) {
      return client.request<ApiResponse<TransferAcknowledgement>>(
        `/transfer-acknowledgements/${id}`,
      );
    },
    listCounters(query?: CounterListQuery) {
      return client.request<ApiResponse<ApiList<Counter>>>('/counters', { query });
    },
    listPaymentMachines(query?: PaymentMachineListQuery) {
      return client.request<ApiResponse<ApiList<PaymentMachine>>>('/payment-machines', { query });
    },
    listPosDevices(query?: PosDeviceListQuery) {
      return client.request<ApiResponse<ApiList<PosDevice>>>('/pos-devices', { query });
    },
    listPosDeviceUserOptions(hospitalId: string) {
      return client.request<ApiResponse<PosDeviceUserOption[]>>('/pos-devices/user-options', {
        query: { hospitalId },
      });
    },
    listEmployees(query?: EmployeeListQuery) {
      return client.request<ApiResponse<ApiList<Employee>>>('/employees', { query });
    },
    listHospitals(query?: HospitalListQuery) {
      return client.request<ApiResponse<ApiList<Hospital>>>('/hospitals', { query });
    },
    listLegalEntities(query?: LegalEntityListQuery) {
      return client.request<ApiResponse<ApiList<LegalEntity>>>('/legal-entities', { query });
    },
    listItemCategories(query?: ItemCategoryListQuery) {
      return client.request<ApiResponse<ApiList<ItemCategory>>>('/item-categories', { query });
    },
    listItems(query?: ItemListQuery) {
      return client.request<ApiResponse<ApiList<Item>>>('/items', { query });
    },
    listItemPrices(query?: ItemPriceListQuery) {
      return client.request<ApiResponse<ApiList<ItemPrice>>>('/item-prices', { query });
    },
    listKitchenItems(query?: KitchenItemListQuery) {
      return client.request<ApiResponse<ApiList<KitchenItem>>>('/kitchen-items', { query });
    },
    listRooms(query?: RoomListQuery) {
      return client.request<ApiResponse<ApiList<Room>>>('/rooms', { query });
    },
    createRoom(body: RoomInput) {
      return client.request<ApiResponse<Room>>('/rooms', { body, method: 'POST' });
    },
    updateRoom(id: string, body: Partial<Omit<RoomInput, 'hospitalId'>>) {
      return client.request<ApiResponse<Room>>(`/rooms/${id}`, { body, method: 'PUT' });
    },
    listMultiRestaurantQrs(query?: ListQuery & { hospitalId?: string }) {
      return client.request<ApiResponse<ApiList<MultiRestaurantQr>>>('/multi-restaurant-qrs', {
        query,
      });
    },
    createMultiRestaurantQr(body: MultiRestaurantQrInput) {
      return client.request<ApiResponse<MultiRestaurantQr>>('/multi-restaurant-qrs', {
        body,
        method: 'POST',
      });
    },
    updateMultiRestaurantQr(id: string, body: Partial<Omit<MultiRestaurantQrInput, 'hospitalId'>>) {
      return client.request<ApiResponse<MultiRestaurantQr>>(`/multi-restaurant-qrs/${id}`, {
        body,
        method: 'PUT',
      });
    },
    /** Public: a room's QR, the room and the restaurants that deliver to it. */
    getQrRoom(roomId: string) {
      return client.request<ApiResponse<QrRoom>>(`/qr/rooms/${roomId}`);
    },
    /** Public: a table's QR, its restaurant's ordering link and the table. */
    getQrTable(tableId: string) {
      return client.request<ApiResponse<QrTable>>(`/qr/tables/${tableId}`);
    },
    listKitchens(query?: KitchenListQuery) {
      return client.request<ApiResponse<ApiList<Kitchen>>>('/kitchens', { query });
    },
    listKitchenProductions(query?: KitchenProductionListQuery) {
      return client.request<ApiResponse<ApiList<KitchenProduction>>>('/kitchen-productions', {
        query,
      });
    },
    listKitchenStock(query?: StockBalanceListQuery) {
      return client.request<ApiResponse<ApiList<StockBalance>>>('/kitchen-stock', { query });
    },
    listRestaurantReadymadeStock(query?: LocationStockLevelsQuery) {
      return client.request<ApiResponse<RestaurantReadymadeStock>>('/kitchen-stock/restaurants', {
        query,
      });
    },
    listKitchenStockLedgers(query?: StockLedgerListQuery) {
      return client.request<ApiResponse<ApiList<StockLedger>>>('/kitchen-stock-ledgers', {
        query,
      });
    },
    listLocations(query?: LocationListQuery) {
      return client.request<ApiResponse<ApiList<Location>>>('/locations', { query });
    },
    listRestaurants(query?: RestaurantListQuery) {
      return client.request<ApiResponse<ApiList<Restaurant>>>('/restaurants', { query });
    },
    listRestaurantMenus(query?: RestaurantMenuListQuery) {
      return client.request<ApiResponse<ApiList<RestaurantMenu>>>('/restaurant-menus', { query });
    },
    listStockBalances(query?: StockBalanceListQuery) {
      return client.request<ApiResponse<ApiList<StockBalance>>>('/stock-balances', { query });
    },
    listStockLedgers(query?: StockLedgerListQuery) {
      return client.request<ApiResponse<ApiList<StockLedger>>>('/stock-ledgers', { query });
    },
    listStoreStockSummaries(query?: StockBalanceListQuery) {
      return client.request<ApiResponse<ApiList<StoreStockSummary>>>('/store-stock/summary', {
        query,
      });
    },
    listStoreStockLevels(query?: StoreStockLevelsQuery) {
      return client.request<ApiResponse<StoreStockLevels>>('/store-stock/levels', { query });
    },
    listStoreStockMovements(query?: StoreStockMovementsQuery) {
      return client.request<ApiResponse<{ days: StoreStockMovementDay[] }>>(
        '/store-stock/movements',
        { query },
      );
    },
    listCounterStock(query?: StockBalanceListQuery) {
      return client.request<ApiResponse<ApiList<StockBalance>>>('/counter-stock', { query });
    },
    listCounterStockLedgers(query?: StockLedgerListQuery) {
      return client.request<ApiResponse<ApiList<StockLedger>>>('/counter-stock-ledgers', { query });
    },
    listCounterStockLevels(query?: LocationStockLevelsQuery) {
      return client.request<ApiResponse<LocationStockLevels>>('/counter-stock/levels', { query });
    },
    listRestaurantStock(query?: StockBalanceListQuery) {
      return client.request<ApiResponse<ApiList<StockBalance>>>('/restaurant-stock', { query });
    },
    listRestaurantStockLevels(query?: LocationStockLevelsQuery) {
      return client.request<ApiResponse<LocationStockLevels>>('/restaurant-stock/levels', {
        query,
      });
    },
    listRestaurantStockLedgers(query?: StockLedgerListQuery) {
      return client.request<ApiResponse<ApiList<StockLedger>>>('/restaurant-stock-ledgers', {
        query,
      });
    },
    listStoreItems(query?: StoreItemListQuery) {
      return client.request<ApiResponse<ApiList<StoreItem>>>('/store-items', { query });
    },
    listStores(query?: StoreListQuery) {
      return client.request<ApiResponse<ApiList<Store>>>('/stores', { query });
    },
    listTimeSlots(query?: TimeSlotListQuery) {
      return client.request<ApiResponse<ApiList<TimeSlot>>>('/time-slots', { query });
    },
    listTransfers(query?: TransferListQuery) {
      return client.request<ApiResponse<ApiList<Transfer>>>('/transfers', { query });
    },
    /** The location's operators who can be named to acknowledge a transfer. */
    listTransferReceivers(hospitalId: string, destinationType?: 'COUNTER') {
      return client.request<ApiResponse<TransferReceiver[]>>('/transfers/receivers', {
        query: { destinationType, hospitalId },
      });
    },
    /** Counter shifts at a location that opened between two days (today by default), newest first. */
    listCounterShifts(query: {
      counterId?: string;
      from?: string;
      hospitalId: string;
      to?: string;
    }) {
      return client.request<ApiResponse<CounterShiftListItem[]>>('/pos/shift-stock', { query });
    },
    /** A shift's handover sheet and its operator's sign-in sessions. */
    getShiftHandover(id: string) {
      return client.request<ApiResponse<ShiftHandover>>(`/pos/shift-stock/${id}`);
    },
    /** Approves a day-end handover: writes off the wastage, returns the rest to the kitchen. */
    approveShiftHandover(id: string, rows: Array<{ itemId: string; wastage: number }>) {
      return client.request<ApiResponse<ShiftHandover>>(`/pos/shift-stock/${id}/approve`, {
        body: { rows },
        method: 'POST',
      });
    },
    listTransferAcknowledgements(query?: TransferAcknowledgementListQuery) {
      return client.request<ApiResponse<ApiList<TransferAcknowledgement>>>(
        '/transfer-acknowledgements',
        { query },
      );
    },
    updateCounter(id: string, body: Partial<CounterInput>) {
      return client.request<ApiResponse<Counter>>(`/counters/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updatePaymentMachine(id: string, body: Partial<PaymentMachineInput>) {
      return client.request<ApiResponse<PaymentMachine>>(`/payment-machines/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updatePosDevice(id: string, body: Partial<PosDeviceInput>) {
      return client.request<ApiResponse<PosDevice>>(`/pos-devices/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateEmployee(id: string, body: Partial<EmployeeInput>) {
      return client.request<ApiResponse<Employee>>(`/employees/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateHospital(id: string, body: Partial<HospitalInput>) {
      return client.request<ApiResponse<Hospital>>(`/hospitals/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateItem(id: string, body: Partial<ItemInput>) {
      return client.request<ApiResponse<Item>>(`/items/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateLegalEntity(id: string, body: Partial<LegalEntityInput>) {
      return client.request<ApiResponse<LegalEntity>>(`/legal-entities/${id}`, {
        body,
        method: 'PUT',
      });
    },
    /** Throws part or all of one batch away (expired, damaged…), where it is held. */
    discardStock(body: StockDiscardInput) {
      return client.request<
        ApiResponse<{ availableQty: number; ledgerId: string; stockBalanceId: string }>
      >('/stock-discards', { body, method: 'POST' });
    },
    updateItemCategory(id: string, body: Partial<ItemCategoryInput>) {
      return client.request<ApiResponse<ItemCategory>>(`/item-categories/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateItemPrice(id: string, body: Partial<ItemPriceInput>) {
      return client.request<ApiResponse<ItemPrice>>(`/item-prices/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateKitchenItem(id: string, body: Partial<KitchenItemInput>) {
      return client.request<ApiResponse<KitchenItem>>(`/kitchen-items/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateKitchen(id: string, body: Partial<KitchenInput>) {
      return client.request<ApiResponse<Kitchen>>(`/kitchens/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateKitchenProduction(id: string, body: Partial<KitchenProductionInput>) {
      return client.request<ApiResponse<KitchenProduction>>(`/kitchen-productions/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateLocation(id: string, body: Partial<LocationInput>) {
      return client.request<ApiResponse<Location>>(`/locations/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateRestaurant(id: string, body: Partial<RestaurantInput>) {
      return client.request<ApiResponse<Restaurant>>(`/restaurants/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateRestaurantMenu(id: string, body: Partial<RestaurantMenuInput>) {
      return client.request<ApiResponse<RestaurantMenu>>(`/restaurant-menus/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateStore(id: string, body: Partial<StoreInput>) {
      return client.request<ApiResponse<Store>>(`/stores/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateStoreItem(id: string, body: Partial<StoreItemInput>) {
      return client.request<ApiResponse<StoreItem>>(`/store-items/${id}`, {
        body,
        method: 'PUT',
      });
    },
    updateTimeSlot(id: string, body: Partial<TimeSlotInput>) {
      return client.request<ApiResponse<TimeSlot>>(`/time-slots/${id}`, {
        body,
        method: 'PUT',
      });
    },
    cancelKitchenProduction(id: string) {
      return client.request<ApiResponse<KitchenProduction>>(`/kitchen-productions/${id}/cancel`, {
        method: 'PATCH',
      });
    },
    cancelTransfer(id: string) {
      return client.request<ApiResponse<Transfer>>(`/transfers/${id}/cancel`, {
        method: 'PATCH',
      });
    },
    dispatchTransfer(id: string) {
      return client.request<ApiResponse<Transfer>>(`/transfers/${id}/dispatch`, {
        method: 'PATCH',
      });
    },
    postKitchenProduction(id: string) {
      return client.request<ApiResponse<KitchenProduction>>(`/kitchen-productions/${id}/post`, {
        method: 'PATCH',
      });
    },
    resolveItemPrice(query: ResolveItemPriceQuery) {
      return client.request<ApiResponse<ResolvedItemPrice>>('/item-prices/resolve', { query });
    },
    validateEmployee(employeeCode: string) {
      return client.request<ApiResponse<EmployeeValidation>>(
        `/employees/validate/${encodeURIComponent(employeeCode)}`,
      );
    },
    importEmployees(body: ImportRequest) {
      return client.request<ApiResponse<ImportResult>>('/employees/import', {
        body,
        method: 'POST',
      });
    },
    importItems(body: ImportRequest) {
      return client.request<ApiResponse<ImportResult>>('/items/import', { body, method: 'POST' });
    },
    importRestaurantMenus(body: ImportRequest) {
      return client.request<ApiResponse<ImportResult>>('/restaurant-menus/import', {
        body,
        method: 'POST',
      });
    },
  };
}
