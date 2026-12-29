import { CurrentUser, Permissions } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { getActorId, getIpAddress, type RequestContextLike } from '../common/request-context';
import {
  CancelPosOrderDto,
  ComplimentaryApproversQueryDto,
  SendApproverOtpDto,
  ComplimentaryRequestsQueryDto,
  CollectPaymentDto,
  CreatePosOrderDto,
  EnrollTillDto,
  EmployeeLookupQueryDto,
  ListPosOrdersQueryDto,
  PosCountersQueryDto,
  PosBedsQueryDto,
  PosMenuQueryDto,
  PosSummaryQueryDto,
  RecordPrintDto,
  SendStaffOtpDto,
  SetMenuAvailabilityDto,
  SetOrderPacksDto,
  VerifyStaffOtpDto,
} from './dto/pos.dto';
import { DiscardPackDto } from '../stock/dto/discard-stock.dto';
import { StockDiscardService } from '../stock/stock-discard.service';
import { PosService } from './pos.service';
import { StaffDiscountOtpService } from './staff-discount-otp.service';
import { RequireTill, TillGuard, tillKeyOf, type TillRequest } from './till.guard';

@ApiBearerAuth('access-token')
@ApiTags('pos')
@UseGuards(TillGuard)
@Controller('pos')
export class PosController {
  constructor(
    private readonly pos: PosService,
    private readonly staffOtp: StaffDiscountOtpService,
    private readonly discards: StockDiscardService,
  ) {}

  @Get('counters')
  @Permissions('POS_ORDER_VIEW')
  @ApiOperation({
    summary: 'Counters the signed-in user may bill at; with till, only this browser’s till’s',
  })
  @ApiOkResponse({ description: 'Counters returned.' })
  async counters(
    @Query() query: PosCountersQueryDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.counters(
        query.till ? (tillKeyOf(request) ?? '') : undefined,
        getActorId(user),
      ),
      message: 'Success',
      success: true,
    };
  }

  // Any signed-in user: it only tells the caller about their own browser, and every POS screen
  // (whatever permission it needs) asks it first.
  @Get('whoami')
  @ApiOperation({
    summary: 'The till this browser was set up as (X-Till-Key), and whether the user may work it',
  })
  @ApiOkResponse({ description: 'Till returned.' })
  async whoami(@Req() request: RequestContextLike, @CurrentUser() user: JwtRequestUser) {
    return {
      data: await this.pos.tillAccess(tillKeyOf(request), getActorId(user)),
      message: 'Success',
      success: true,
    };
  }

  // Any signed-in user, from any page: these only tell the caller about their own shifts. The portal
  // asks for them on Log out, to have every open one ended first.
  @Get('my-shifts')
  @ApiOperation({ summary: 'The signed-in user’s own open shifts, oldest first' })
  @ApiOkResponse({ description: 'Shifts returned.' })
  async myShifts(@CurrentUser() user: JwtRequestUser) {
    const actorId = getActorId(user);

    return {
      data: actorId ? await this.pos.openShiftsOf(actorId) : [],
      message: 'Success',
      success: true,
    };
  }

  // Whether they have one at all: asked while idle, which an open shift keeps signed in.
  @Get('my-shift')
  @ApiOperation({ summary: 'The signed-in user’s own open shift, wherever it is; null if none' })
  @ApiOkResponse({ description: 'Shift returned.' })
  async myShift(@CurrentUser() user: JwtRequestUser) {
    const actorId = getActorId(user);

    return {
      data: actorId ? ((await this.pos.openShiftsOf(actorId))[0] ?? null) : null,
      message: 'Success',
      success: true,
    };
  }

  @Post('till')
  // Anyone who uses a POS screen: typing the right computer name is what opens the POS.
  @Permissions(
    'POS_DEVICE_UPDATE',
    'POS_ORDER_CREATE',
    'POS_ORDER_VIEW',
    'COUNTER_STOCK_VIEW',
    'COUNTER_STOCK_RECEIVE',
  )
  // Ten names a minute per user: enough for typos, too few to try many computer names.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Make the calling browser the till of the POS device with this computer’s name',
  })
  @ApiOkResponse({ description: 'Till key returned.' })
  async enrollTill(
    @Body() body: EnrollTillDto,
    @CurrentUser() user: JwtRequestUser,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.enrollTill(body.computerName, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'This computer is now a till',
      success: true,
    };
  }

  @Post('till/:posDeviceId/revoke')
  @Permissions('POS_DEVICE_UPDATE')
  @ApiOperation({ summary: 'Revoke the enrolled browser key for a POS device' })
  @ApiOkResponse({ description: 'Browser till key revoked.' })
  async revokeTill(
    @Param('posDeviceId', ParseUUIDPipe) posDeviceId: string,
    @CurrentUser() user: JwtRequestUser,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.revokeTill(posDeviceId, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Till access revoked',
      success: true,
    };
  }

  @Get('beds')
  @RequireTill({ from: 'query', kind: 'counterId' })
  @Permissions('POS_ORDER_CREATE')
  @ApiOperation({ summary: "The beds of a counter's location (Rooms & tables), for room orders" })
  @ApiOkResponse({ description: 'Beds returned.' })
  async beds(@Query() query: PosBedsQueryDto) {
    return { data: await this.pos.beds(query.counterId), message: 'Success', success: true };
  }

  @Get('menu')
  @RequireTill({ from: 'query', kind: 'counterId' })
  @Permissions('POS_ORDER_VIEW')
  @ApiOperation({ summary: "A counter's menu for a channel, with prices, availability and stock" })
  @ApiOkResponse({ description: 'Menu returned.' })
  async menu(@Query() query: PosMenuQueryDto) {
    return { data: await this.pos.menu(query), message: 'Success', success: true };
  }

  @Patch('menu/:id/availability')
  @RequireTill({ from: 'param', kind: 'menuId', name: 'id' })
  @Permissions('POS_MENU_UPDATE')
  @ApiOperation({ summary: 'Mark a menu item available or sold out' })
  @ApiOkResponse({ description: 'Availability saved.' })
  async setAvailability(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetMenuAvailabilityDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.setAvailability(id, body.isAvailable, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('orders')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Permissions('POS_ORDER_CREATE')
  @ApiOperation({ summary: 'Bill an order at a counter' })
  @ApiOkResponse({ description: 'Bill saved.' })
  async create(
    @Body() body: CreatePosOrderDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike & TillRequest,
  ) {
    return {
      data: await this.pos.createOrder(
        body,
        {
          actorId: getActorId(user),
          ipAddress: getIpAddress(request),
          permissions: user?.permissions,
        },
        request.till?.posDeviceId,
      ),
      message: 'Success',
      success: true,
    };
  }

  // Complimentary meals sent for approval (2026-12-07): by one who may add but not approve them.
  @Post('complimentary-requests')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Permissions('POS_COMPLIMENTARY_ADD')
  @ApiOperation({ summary: 'Send a complimentary meal for approval (billed once approved)' })
  @ApiOkResponse({ description: 'Sent for approval.' })
  async requestComplimentary(
    @Body() body: CreatePosOrderDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike & TillRequest,
  ) {
    return {
      data: await this.pos.requestComplimentary(
        body,
        {
          actorId: getActorId(user),
          ipAddress: getIpAddress(request),
          permissions: user?.permissions,
        },
        request.till?.posDeviceId,
      ),
      message: 'Success',
      success: true,
    };
  }

  @Get('complimentary-approvers')
  @Permissions('POS_COMPLIMENTARY_ADD', 'POS_COMPLIMENTARY_APPROVE')
  @ApiOperation({ summary: "Who may approve a complimentary meal at the counter's location" })
  @ApiOkResponse({ description: 'Approvers returned.' })
  async complimentaryApprovers(@Query() query: ComplimentaryApproversQueryDto) {
    return {
      data: await this.pos.complimentaryApprovers(query.counterId),
      message: 'Success',
      success: true,
    };
  }

  @Post('complimentary-approvers/otp')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Permissions('POS_COMPLIMENTARY_ADD')
  @ApiOperation({ summary: "Send a code to the approver's mobile to approve a complimentary meal" })
  @ApiOkResponse({ description: 'Code sent.' })
  async sendApproverOtp(@Body() body: SendApproverOtpDto) {
    return { data: await this.staffOtp.sendApprover(body), message: 'Success', success: true };
  }

  @Post('complimentary-approvers/verify')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Permissions('POS_COMPLIMENTARY_ADD')
  @ApiOperation({ summary: "Check the approver's code; right, a token the next bill uses up" })
  @ApiOkResponse({ description: 'Approved.' })
  async verifyApproverOtp(@Body() body: VerifyStaffOtpDto) {
    const { employeeToken } = await this.staffOtp.verify(body);

    return { data: { approverToken: employeeToken }, message: 'Success', success: true };
  }

  @Get('complimentary-requests')
  @Permissions('POS_COMPLIMENTARY_ADD', 'POS_COMPLIMENTARY_APPROVE')
  @ApiOperation({ summary: 'Complimentary meals waiting for approval, and those decided today' })
  @ApiOkResponse({ description: 'Requests returned.' })
  async complimentaryRequests(
    @Query() query: ComplimentaryRequestsQueryDto,
    @CurrentUser() user: JwtRequestUser | undefined,
  ) {
    return {
      data: await this.pos.listComplimentaryRequests(query.hospitalId, {
        actorId: getActorId(user),
        permissions: user?.permissions,
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('complimentary-requests/:id/approve')
  @Permissions('POS_COMPLIMENTARY_APPROVE')
  @ApiOperation({ summary: 'Approve a complimentary meal: bills it and sends it to the kitchen' })
  @ApiOkResponse({ description: 'Approved and billed.' })
  async approveComplimentary(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.approveComplimentary(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
        permissions: user?.permissions,
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('complimentary-requests/:id/reject')
  @Permissions('POS_COMPLIMENTARY_APPROVE')
  @ApiOperation({ summary: 'Reject a complimentary meal: nothing is billed' })
  @ApiOkResponse({ description: 'Rejected.' })
  async rejectComplimentary(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelPosOrderDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.rejectComplimentary(id, body.reason, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
        permissions: user?.permissions,
      }),
      message: 'Success',
      success: true,
    };
  }

  @Get('orders')
  @RequireTill({ optional: true })
  // Bill history, ticked per operator (2026-12-07); the till itself needs only POS_ORDER_VIEW.
  @Permissions('POS_ORDER_HISTORY')
  @ApiOperation({ summary: 'Counter bills: history, complimentary and cancelled' })
  @ApiOkResponse({ description: 'Bills returned.' })
  async list(@Query() query: ListPosOrdersQueryDto, @Req() request: TillRequest) {
    // From a till, its own counters' bills only (the guard has checked the key).
    return {
      data: await this.pos.list(query, request.till?.counterIds),
      message: 'Success',
      success: true,
    };
  }

  @Get('orders/:id')
  @RequireTill({ from: 'param', kind: 'billId', name: 'id' })
  @Permissions('POS_ORDER_VIEW')
  @ApiOperation({ summary: 'One bill with its lines, for viewing and reprinting' })
  @ApiOkResponse({ description: 'Bill returned.' })
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.pos.detail(id), message: 'Success', success: true };
  }

  @Post('orders/:id/prints')
  // The till's prints, Bill history's and Orders & reports' (a desk: no till).
  @RequireTill({ optional: true })
  @Permissions('POS_ORDER_VIEW', 'ORDER_REPORT_VIEW')
  @ApiOperation({
    summary: "Count a print of a bill's invoice or KOT; after the first, a duplicate",
  })
  @ApiOkResponse({ description: 'Copy number returned.' })
  async recordPrint(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordPrintDto,
    @CurrentUser() user: JwtRequestUser,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.recordPrint(id, body.kind, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  /** One pack, damaged, handed back at the till. Discarding anything more needs STOCK_DISCARD. */
  @Post('damaged-packs')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Permissions('POS_ORDER_CREATE')
  @ApiOperation({ summary: 'Write off one damaged pack handed back at a till' })
  @ApiOkResponse({ description: 'Pack written off.' })
  async discardPack(
    @Body() body: DiscardPackDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.discards.discardPack(body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Get('orders/:id/packs')
  @RequireTill({ from: 'param', kind: 'billId', name: 'id', optional: true })
  @Permissions('ORDER_UPDATE')
  @ApiOperation({ summary: "The MRP packs of a guest's order, with the batches they may be" })
  @ApiOkResponse({ description: 'Packs returned.' })
  async orderPacks(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.pos.orderPacks(id), message: 'Success', success: true };
  }

  @Put('orders/:id/packs')
  @RequireTill({ from: 'param', kind: 'billId', name: 'id', optional: true })
  @Permissions('ORDER_UPDATE')
  @ApiOperation({ summary: "The batches handed over for a guest's order: its stock follows them" })
  @ApiOkResponse({ description: 'Packs saved.' })
  async setOrderPacks(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetOrderPacksDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.setOrderPacks(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Patch('orders/:id/cancel')
  @RequireTill({ from: 'param', kind: 'billId', name: 'id' })
  @Permissions('POS_ORDER_CANCEL')
  @ApiOperation({ summary: 'Cancel a bill and put its stock back' })
  @ApiOkResponse({ description: 'Bill cancelled.' })
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelPosOrderDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.cancel(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
        permissions: user?.permissions,
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('orders/:id/collect')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Permissions('POS_ORDER_CREATE')
  @ApiOperation({ summary: "Collect a Pay later room bill's payment at this till" })
  @ApiOkResponse({ description: 'Payment collected.' })
  async collect(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CollectPaymentDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.pos.collect(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
        permissions: user?.permissions,
      }),
      message: 'Success',
      success: true,
    };
  }

  // Staff eat at every location, so this reads every location's employees: few enough per
  // cashier for typing IDs, too few to page through the directory.
  @Get('employee')
  @RequireTill()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Permissions('POS_ORDER_CREATE')
  @ApiOperation({ summary: 'Who an Employee ID is, and the staff discount they get here' })
  @ApiOkResponse({ description: 'Employee returned.' })
  async employee(@Query() query: EmployeeLookupQueryDto) {
    return { data: await this.pos.lookupEmployee(query), message: 'Success', success: true };
  }

  @Post('employee/otp')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Permissions('POS_ORDER_CREATE')
  @ApiOperation({ summary: "Send a code to the employee's mobile to confirm their staff discount" })
  @ApiOkResponse({ description: 'Code sent.' })
  async sendStaffOtp(@Body() body: SendStaffOtpDto) {
    return { data: await this.staffOtp.send(body), message: 'Success', success: true };
  }

  @Post('employee/verify')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Permissions('POS_ORDER_CREATE')
  @ApiOperation({ summary: 'Check the code; right, a token the next bill uses up' })
  @ApiOkResponse({ description: 'Staff discount confirmed.' })
  async verifyStaffOtp(@Body() body: VerifyStaffOtpDto) {
    return { data: await this.staffOtp.verify(body), message: 'Success', success: true };
  }

  @Get('stock-summary')
  @RequireTill({ from: 'query', kind: 'counterId' })
  @Permissions('COUNTER_STOCK_VIEW')
  @ApiOperation({ summary: "A counter's stock per item for a day: received, sold, available" })
  @ApiOkResponse({ description: 'Stock summary returned.' })
  async stockSummary(@Query() query: PosSummaryQueryDto) {
    return { data: await this.pos.stockSummary(query), message: 'Success', success: true };
  }

  @Get('summary')
  @RequireTill({ from: 'query', kind: 'counterId', optional: true })
  @Permissions('POS_ORDER_VIEW')
  @ApiOperation({ summary: "A counter's takings for a business day" })
  @ApiOkResponse({ description: 'Summary returned.' })
  async summary(@Query() query: PosSummaryQueryDto) {
    return { data: await this.pos.summary(query), message: 'Success', success: true };
  }
}
