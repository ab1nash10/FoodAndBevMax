import { CurrentUser, Permissions, Public } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Put,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { OnlinePaymentStatus } from '@prisma/client';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { getActorId, getIpAddress, type RequestContextLike } from '../common/request-context';
import {
  BoardLinkDto,
  ListRestaurantOrdersQueryDto,
  MarkDeliveredDto,
  NotDeliveredDto,
  SetQrCounterDto,
  SetStewardDto,
  StartMachinePaymentDto,
  TakePaymentDto,
  UpdateOrderStatusDto,
  DelayOrderDto,
} from './dto/order-requests.dto';
import { PushOrderDto } from './dto/push-order.dto';
import { OnlinePaymentsService } from '../pos/online-payments.service';
import { PosService } from '../pos/pos.service';
import { StewardPaymentsService } from '../pos/steward-payments.service';
import { RestaurantOrdersService } from './restaurant-orders.service';

// POS terminals, kiosks and board TVs often share one network address, so they get more room
// than the default per-address limit.
const sharedAddressLimit = { default: { limit: 600, ttl: 60_000 } };

@ApiTags('restaurant-orders')
@Controller()
export class RestaurantOrdersController {
  constructor(
    private readonly orders: RestaurantOrdersService,
    private readonly stewardPayments: StewardPaymentsService,
    private readonly payments: OnlinePaymentsService,
    private readonly pos: PosService,
  ) {}

  @Post('orders')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiHeader({
    description:
      "A POS device's key, or the restaurant's order key (kiosk, QR ordering, other apps).",
    name: 'x-order-key',
  })
  @ApiOperation({ summary: 'Send a guest order (or its cancellation) from any channel' })
  @ApiOkResponse({ description: 'Order saved.' })
  async push(@Headers('x-order-key') orderKey: string | undefined, @Body() body: PushOrderDto) {
    return { data: await this.orders.pushOrder(orderKey, body), message: 'Success', success: true };
  }

  @Post('restaurants/:id/order-key')
  @ApiBearerAuth('access-token')
  @Permissions('RESTAURANT_UPDATE')
  @ApiOperation({
    summary: "Issue the restaurant's order key for kiosks, QR and other apps (shown once)",
  })
  @ApiOkResponse({ description: 'Key issued.' })
  async issueRestaurantKey(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.issueRestaurantKey(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Get('order-board/:restaurantId')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiHeader({ description: 'Or ?token=: the restaurant board secret.', name: 'x-board-token' })
  @ApiOperation({ summary: 'Pickup board feed for a TV: open orders, meal slot, open hours' })
  @ApiOkResponse({ description: 'Board returned.' })
  async board(
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Headers('x-board-token') headerToken: string | undefined,
    @Query('token') queryToken: string | undefined,
  ) {
    return {
      data: await this.orders.board(restaurantId, headerToken ?? queryToken),
      message: 'Success',
      success: true,
    };
  }

  @Get('restaurant-orders')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_VIEW')
  @ApiOperation({ summary: "Kitchen screen: a restaurant's open orders today" })
  @ApiOkResponse({ description: 'Orders returned.' })
  async list(@Query() query: ListRestaurantOrdersQueryDto) {
    return {
      data: await this.orders.listActive(query.restaurantId),
      message: 'Success',
      success: true,
    };
  }

  @Get('restaurant-orders/kitchen-board/:kitchenId')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_VIEW')
  @ApiOperation({ summary: "Kitchen board: a kitchen's dishes on orders not yet handed over" })
  @ApiOkResponse({ description: 'Kitchen board returned.' })
  async kitchenBoard(@Param('kitchenId', ParseUUIDPipe) kitchenId: string) {
    return { data: await this.orders.kitchenBoard(kitchenId), message: 'Success', success: true };
  }

  @Get('restaurant-orders/room-deliveries')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_VIEW')
  @ApiOperation({
    summary: "Room deliveries: a restaurant's open room orders, their stewards, delivered today",
  })
  @ApiOkResponse({ description: 'Room deliveries returned.' })
  async roomDeliveries(@Query() query: ListRestaurantOrdersQueryDto) {
    return {
      data: await this.orders.roomDeliveries(query.restaurantId),
      message: 'Success',
      success: true,
    };
  }

  @Get('restaurant-orders/:id/history')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_VIEW')
  @ApiOperation({ summary: 'Every step of an order, from ordering to delivery, and who took it' })
  @ApiOkResponse({ description: 'Order history returned.' })
  async history(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.orders.history(id), message: 'Success', success: true };
  }

  @Get('restaurant-orders/stewards')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_STEWARD_ASSIGN')
  @ApiOperation({ summary: "Stewards (Delivery Operators) of a restaurant's location" })
  @ApiOkResponse({ description: 'Stewards returned.' })
  async stewards(@Query() query: ListRestaurantOrdersQueryDto) {
    return {
      data: await this.orders.stewards(query.restaurantId),
      message: 'Success',
      success: true,
    };
  }

  @Get('restaurant-orders/steward-machines')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_STEWARD_ASSIGN')
  @ApiOperation({
    summary: "Pine Labs machines a restaurant's stewards may carry to collect Pay later bills",
  })
  @ApiOkResponse({ description: 'Machines returned.' })
  async stewardMachines(@Query() query: ListRestaurantOrdersQueryDto) {
    return {
      data: await this.orders.stewardMachines(query.restaurantId),
      message: 'Success',
      success: true,
    };
  }

  @Patch('restaurant-orders/:id/steward')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_STEWARD_ASSIGN')
  @ApiOperation({ summary: 'Give an order to a steward, or take it off them (null)' })
  @ApiOkResponse({ description: 'Steward saved.' })
  async setSteward(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetStewardDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    const context = { actorId: getActorId(user), ipAddress: getIpAddress(request) };

    return {
      data: await this.orders.setSteward(
        id,
        body.stewardId,
        context,
        body.paymentMachineId,
        // The machine payment under way goes off the machine it was sent to; one the guest paid
        // meanwhile is the bill's, collected into its counter's shift as the steward's would be.
        async (paymentId, counterId) => {
          const last = await this.payments.cancel(paymentId);

          if (last.status === OnlinePaymentStatus.PAID) {
            await this.pos.collect(id, { counterId, onlinePaymentId: paymentId }, context);
          }
        },
      ),
      message: 'Success',
      success: true,
    };
  }

  @Get('restaurant-orders/:id/machine-payment')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_DELIVER')
  @ApiOperation({
    summary: "The steward's Pine Labs payment for a Pay later bill; paid, it is collected",
  })
  @ApiOkResponse({ description: 'Payment returned.' })
  async machinePayment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.stewardPayments.check(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurant-orders/:id/machine-payment')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_DELIVER')
  @ApiOperation({
    summary: "The steward sends a Pay later bill's total to their Pine Labs machine at the bed",
  })
  @ApiOkResponse({ description: 'Payment started.' })
  async startMachinePayment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StartMachinePaymentDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.stewardPayments.start(id, body.paymentMode, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurant-orders/:id/collect')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_DELIVER')
  @ApiOperation({
    summary:
      'The steward takes a Pay later bill in cash, or as a UPI or card payment made elsewhere',
  })
  @ApiOkResponse({ description: 'Payment collected.' })
  async takePayment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TakePaymentDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.stewardPayments.take(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurant-orders/:id/machine-payment/cancel')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_DELIVER')
  @ApiOperation({ summary: "The steward lets their machine's payment go; paid, it is collected" })
  @ApiOkResponse({ description: 'Payment returned.' })
  async cancelMachinePayment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.stewardPayments.cancel(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Get('restaurant-orders/deliveries')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_DELIVER')
  @ApiOperation({ summary: "A steward's own room orders today: ready to take, and coming" })
  @ApiOkResponse({ description: 'Deliveries returned.' })
  async myDeliveries(@CurrentUser() user: JwtRequestUser | undefined) {
    return {
      data: await this.orders.myDeliveries(getActorId(user) ?? ''),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurant-orders/:id/delivered')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_DELIVER')
  @ApiOperation({ summary: 'The steward hands over a ready room order given to them' })
  @ApiOkResponse({ description: 'Order delivered.' })
  async markDelivered(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: MarkDeliveredDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.markDelivered(id, body.code, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurant-orders/:id/not-delivered')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_DELIVER')
  @ApiOperation({ summary: 'The steward could not hand it over: it comes off them, with why' })
  @ApiOkResponse({ description: 'Order given back.' })
  async notDelivered(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: NotDeliveredDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.notDelivered(id, body.reason, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurant-orders/:id/picked-up')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_UPDATE')
  @ApiOperation({ summary: 'A ready room order has left the kitchen with its steward' })
  @ApiOkResponse({ description: 'Order updated.' })
  async pickedUp(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.pickedUp(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurant-orders/:id/delay')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_UPDATE')
  @ApiOperation({ summary: 'Push an order’s expected-ready time back 5, 10 or 15 minutes' })
  @ApiOkResponse({ description: 'Order delayed.' })
  async delay(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DelayOrderDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.delay(id, body.minutes, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Patch('restaurant-orders/:id/status')
  @ApiBearerAuth('access-token')
  @Permissions('ORDER_UPDATE')
  @ApiOperation({ summary: 'Move an order to preparing, ready, collected or cancelled' })
  @ApiOkResponse({ description: 'Order updated.' })
  async setStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateOrderStatusDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    const context = {
      actorId: getActorId(user),
      ipAddress: getIpAddress(request),
      permissions: user?.permissions,
    };

    return {
      // A guest's QR order is the sale of whoever accepts it.
      data: await this.orders.setStatus(id, body.status, context, undefined, (tx) =>
        this.pos.creditAccepter(tx, id, context),
      ),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurants/:id/board-link')
  @ApiBearerAuth('access-token')
  @Permissions('RESTAURANT_UPDATE')
  @ApiOperation({ summary: "The restaurant's TV board link (created on first use)" })
  @ApiOkResponse({ description: 'Board link returned.' })
  async boardLink(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BoardLinkDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.boardLink(id, body.regenerate ?? false, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Get('kitchen-printer/:restaurantId')
  @Public()
  @Throttle(sharedAddressLimit)
  @ApiOperation({
    summary: "Kitchen printer feed: the last hour's orders as kitchen tickets (KOTs)",
  })
  @ApiOkResponse({ description: 'Kitchen tickets returned.' })
  async kitchenTickets(
    @Param('restaurantId', ParseUUIDPipe) restaurantId: string,
    @Query('token') token: string | undefined,
  ) {
    return {
      data: await this.orders.kitchenTickets(restaurantId, token),
      message: 'Success',
      success: true,
    };
  }

  @Post('restaurants/:id/kitchen-printer-link')
  @ApiBearerAuth('access-token')
  @Permissions('RESTAURANT_UPDATE')
  @ApiOperation({ summary: "The restaurant's kitchen printer link (created on first use)" })
  @ApiOkResponse({ description: 'Kitchen printer link returned.' })
  async kitchenPrinterLink(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BoardLinkDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.kitchenPrinterLink(id, body.regenerate ?? false, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Put('restaurants/:id/kiosk-counter')
  @ApiBearerAuth('access-token')
  @Permissions('RESTAURANT_UPDATE')
  @ApiOperation({
    summary: 'The counter kiosk orders are billed at; null stops the kiosk taking them',
  })
  @ApiOkResponse({ description: 'Kiosk counter saved.' })
  async setKioskCounter(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetQrCounterDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.setKioskCounter(id, body.counterId, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('pos-devices/:id/api-key')
  @ApiBearerAuth('access-token')
  @Permissions('POS_DEVICE_UPDATE')
  @ApiOperation({ summary: 'Issue a new order key for a POS device (shown once)' })
  @ApiOkResponse({ description: 'Key issued.' })
  async issuePosKey(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.orders.issuePosKey(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }
}
