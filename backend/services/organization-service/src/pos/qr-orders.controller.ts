import { Public } from '@aahar/auth';
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CreateMultiQrOrderDto,
  CreateQrOrderDto,
  QrGuestDto,
  QrGuestOtpDto,
  QrGuestVerifyDto,
  QrMenuQueryDto,
  QrOrderStatusQueryDto,
} from './dto/qr.dto';
import { QrOrdersService } from './qr-orders.service';

// Guests on the hospital's Wi-Fi share one network address.
const sharedAddressLimit = { default: { limit: 600, ttl: 60_000 } };
// Each OTP is an SMS: a few a minute from one address, five a day to one number (the service).
const guestOtpLimit = { default: { limit: 20, ttl: 60_000 } };
// In the address, as the board's and the kiosk's: a custom header would need a CORS preflight.
const tokenQuery = { description: "The restaurant's board link secret.", name: 'token' };

const ok = <T>(data: T) => ({ data, message: 'Success', success: true });

/** The guest's phone, from the restaurant's QR: no sign-in, the board link secret instead. */
@ApiTags('qr')
@Controller('qr')
export class QrOrdersController {
  constructor(private readonly qr: QrOrdersService) {}

  @Get('rooms/:roomId')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: "A room's QR: the room and the restaurants that deliver to it" })
  @ApiOkResponse({ description: 'Room returned.' })
  async room(@Param('roomId', ParseUUIDPipe) roomId: string) {
    return ok(await this.qr.room(roomId));
  }

  @Post('rooms/:roomId/orders')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: "Order from a room's restaurants, paid once; delivered to the bed" })
  @ApiOkResponse({ description: 'Orders placed, awaiting payment.' })
  async createRoomOrder(
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Body() body: CreateMultiQrOrderDto,
  ) {
    return ok(await this.qr.createRoomOrder(roomId, body));
  }

  @Get('tables/:tableId')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: "A table's QR: its restaurant's ordering link, with the table" })
  @ApiOkResponse({ description: 'Table returned.' })
  async table(@Param('tableId', ParseUUIDPipe) tableId: string) {
    return ok(await this.qr.table(tableId));
  }

  @Get('multi/:id')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({
    summary: 'A multi-restaurant QR: its restaurants, each with its ordering secret',
  })
  @ApiOkResponse({ description: 'Returned.' })
  async multi(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.qr.multi(id));
  }

  @Post('multi/:id/orders')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: 'Order from several restaurants, paid once; picked up at each' })
  @ApiOkResponse({ description: 'Orders placed, awaiting payment.' })
  async createMulti(@Param('id', ParseUUIDPipe) id: string, @Body() body: CreateMultiQrOrderDto) {
    return ok(await this.qr.createMultiOrder(id, body));
  }

  @Get('multi-orders/:groupId')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: 'Where a multi-restaurant order stands; once paid, each is billed' })
  @ApiOkResponse({ description: 'Orders returned.' })
  async groupStatus(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Query() query: QrOrderStatusQueryDto,
  ) {
    return ok(await this.qr.groupStatus(groupId, query.key));
  }

  @Post('multi-orders/:groupId/cancel')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: 'The guest gives up on paying a multi-restaurant order' })
  @ApiOkResponse({ description: 'Orders returned.' })
  async groupCancel(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Query() query: QrOrderStatusQueryDto,
  ) {
    return ok(await this.qr.groupCancel(groupId, query.key));
  }

  @Get(':restaurantId/menu')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: 'What a guest can order now, for their room or for pickup' })
  @ApiOkResponse({ description: 'Menu returned.' })
  async menu(
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Query() query: QrMenuQueryDto,
  ) {
    return ok(await this.qr.menu(restaurantId, query.token, query.channel));
  }

  @Post(':restaurantId/guest-otp')
  @Public()
  @Throttle(guestOtpLimit)
  @ApiQuery(tokenQuery)
  @ApiOperation({ summary: 'A guest signs in: an OTP to the mobile they give, with their name' })
  @ApiOkResponse({ description: 'OTP sent; the mobile it went to, masked.' })
  async guestOtp(
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Query('token') token: string | undefined,
    @Body() body: QrGuestOtpDto,
  ) {
    return ok(await this.qr.sendGuestOtp(restaurantId, token, body));
  }

  @Post(':restaurantId/guest-verify')
  @Public()
  @Throttle(guestOtpLimit)
  @ApiQuery(tokenQuery)
  @ApiOperation({ summary: "Confirms the guest's OTP: the phone's sign-in, good for 30 days" })
  @ApiOkResponse({ description: 'Signed in.' })
  async guestVerify(
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Query('token') token: string | undefined,
    @Body() body: QrGuestVerifyDto,
  ) {
    return ok(await this.qr.verifyGuestOtp(restaurantId, token, body));
  }

  @Post(':restaurantId/guest-discount')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiQuery(tokenQuery)
  @ApiOperation({ summary: "A signed-in guest's staff discount here (an employee's mobile)" })
  @ApiOkResponse({ description: 'The discount percent; 0 for anyone not an employee.' })
  async guestDiscount(
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Query('token') token: string | undefined,
    @Body() body: QrGuestDto,
  ) {
    return ok(await this.qr.guestDiscount(restaurantId, token, body.guestToken));
  }

  @Post(':restaurantId/orders')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiQuery(tokenQuery)
  @ApiOperation({ summary: 'Place a QR order: priced here, with a UPI link to pay it' })
  @ApiOkResponse({ description: 'Order placed, awaiting payment.' })
  async create(
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Query('token') token: string | undefined,
    @Body() body: CreateQrOrderDto,
  ) {
    return ok(await this.qr.createOrder(restaurantId, token, body));
  }

  @Post('orders/:id/cancel')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({
    summary: 'The guest gives up on paying: cancel the payment (billed if paid meanwhile)',
  })
  @ApiOkResponse({ description: 'Order returned.' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Query() query: QrOrderStatusQueryDto) {
    return ok(await this.qr.cancel(id, query.key));
  }

  @Post('orders/:id/cancel-order')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: 'The guest cancels their paid order before the kitchen accepts it' })
  @ApiOkResponse({ description: 'Order returned, cancelled.' })
  async cancelPlaced(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: QrOrderStatusQueryDto,
  ) {
    return ok(await this.qr.cancelPlaced(id, query.key));
  }

  @Get('orders/:id')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: "Where a guest's QR order stands; once paid, it is billed" })
  @ApiOkResponse({ description: 'Order returned.' })
  async status(@Param('id', ParseUUIDPipe) id: string, @Query() query: QrOrderStatusQueryDto) {
    return ok(await this.qr.status(id, query.key));
  }

  @Get('orders/:id/invoice')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({ summary: "A guest's billed QR order: its tax invoice, as the till prints it" })
  @ApiOkResponse({ description: 'Bill returned.' })
  async invoice(@Param('id', ParseUUIDPipe) id: string, @Query() query: QrOrderStatusQueryDto) {
    return ok(await this.qr.invoice(id, query.key));
  }
}
