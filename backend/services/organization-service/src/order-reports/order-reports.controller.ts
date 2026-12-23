import { CurrentUser, Permissions } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { getActorId, getIpAddress, type RequestContextLike } from '../common/request-context';
import { CancelPosOrderDto } from '../pos/dto/pos.dto';
import {
  CreateAmendmentDto,
  FindAmendableQueryDto,
  ListAmendmentsQueryDto,
  ListOrderReportQueryDto,
  OperatorsQueryDto,
} from './dto/order-reports.dto';
import { OrderReportsService } from './order-reports.service';

const ok = <T>(data: T, message = 'Success') => ({ data, message, success: true });

@ApiBearerAuth('access-token')
@ApiTags('order-reports')
@Controller('order-reports')
export class OrderReportsController {
  constructor(private readonly reports: OrderReportsService) {}

  @Get()
  @Permissions('ORDER_REPORT_VIEW')
  @ApiOperation({ summary: 'Counter bills with their steps, flags, money and payment' })
  @ApiOkResponse({ description: 'Bills returned.' })
  async list(@Query() query: ListOrderReportQueryDto) {
    return ok(await this.reports.list(query));
  }

  @Get('operators')
  @Permissions('ORDER_REPORT_VIEW')
  @ApiOperation({ summary: 'Users who have made bills, for the POS Operator filter' })
  @ApiOkResponse({ description: 'Operators returned.' })
  async operators(@Query() query: OperatorsQueryDto) {
    return ok(await this.reports.operators(query));
  }

  @Post('orders/:id/reject')
  @Permissions('ORDER_UPDATE')
  @ApiOperation({ summary: "Reject a guest's new QR order: cancelled and refunded at once" })
  @ApiOkResponse({ description: 'Rejected.' })
  async rejectQrOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return ok(
      await this.reports.rejectQrOrder(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
    );
  }

  @Post('orders/:id/cancel-refund')
  @Permissions('ORDER_UPDATE')
  @ApiOperation({ summary: "Cancel a guest's QR or kiosk order and refund it at once" })
  @ApiOkResponse({ description: 'Cancelled.' })
  async cancelAndRefund(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return ok(
      await this.reports.cancelAndRefund(id, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
    );
  }

  @Get('refunds')
  @Permissions('ORDER_REPORT_VIEW')
  @ApiOperation({
    summary: 'Online payments owed back to the guest: not billed, or their bill cancelled',
  })
  @ApiOkResponse({ description: 'Payments returned.' })
  async refunds(@Query() query: OperatorsQueryDto) {
    return ok(await this.reports.refunds(query));
  }

  @Post('refunds/:id/refunded')
  @Permissions('ORDER_AMEND')
  @ApiOperation({ summary: 'Mark an online payment owed back as refunded through its provider' })
  @ApiOkResponse({ description: 'Marked refunded.' })
  async markRefunded(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    // Without REFUND_APPROVE it waits for an approver (the user, 2026-12-21).
    const done = await this.reports.refundOrAsk(id, {
      actorId: getActorId(user),
      ipAddress: getIpAddress(request),
      permissions: user?.permissions,
    });
    return ok(done, done.refunded ? 'Marked refunded' : 'Sent for approval');
  }

  @Post('refunds/:id/refund')
  @Permissions('ORDER_AMEND')
  @ApiOperation({
    summary: 'Refund an online payment owed back through its gateway (PayU, Razorpay), and mark it',
  })
  @ApiOkResponse({ description: 'Refunded.' })
  async refund(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    const done = await this.reports.refundOrAsk(
      id,
      {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
        permissions: user?.permissions,
      },
      { send: true },
    );
    return ok(done, done.refunded ? 'Refunded' : 'Sent for approval');
  }

  @Post('refunds/:id/approve')
  @Permissions('REFUND_APPROVE')
  @ApiOperation({ summary: 'Approve a refund waiting for approval: it is done as it was asked' })
  @ApiOkResponse({ description: 'Refunded.' })
  async approveRefund(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    await this.reports.approveRefund(id, {
      actorId: getActorId(user),
      ipAddress: getIpAddress(request),
      permissions: user?.permissions,
    });
    return ok({ refunded: true }, 'Refunded');
  }

  @Post('refunds/:id/reject')
  @Permissions('REFUND_APPROVE')
  @ApiOperation({ summary: 'Reject a refund waiting for approval, with why: it stays owed' })
  @ApiOkResponse({ description: 'Rejected.' })
  async rejectRefund(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelPosOrderDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    await this.reports.rejectRefund(id, body.reason.trim(), {
      actorId: getActorId(user),
      ipAddress: getIpAddress(request),
    });
    return ok({ rejected: true }, 'Rejected');
  }

  @Get('amendments')
  @Permissions('ORDER_REPORT_VIEW')
  @ApiOperation({ summary: 'Amendments made to bills, newest first' })
  @ApiOkResponse({ description: 'Amendments returned.' })
  async amendments(@Query() query: ListAmendmentsQueryDto) {
    return ok(await this.reports.amendments(query));
  }

  @Get('amendable')
  @Permissions('ORDER_AMEND')
  @ApiOperation({ summary: 'Bills of the last 48 hours with this order or bill number' })
  @ApiOkResponse({ description: 'Bills returned.' })
  async amendable(@Query() query: FindAmendableQueryDto) {
    return ok(await this.reports.findAmendable(query));
  }

  @Get(':id/bill')
  @Permissions('ORDER_REPORT_VIEW')
  @ApiOperation({ summary: 'One bill with its lines, for printing its invoice' })
  @ApiOkResponse({ description: 'Bill returned.' })
  async bill(@Param('id', ParseUUIDPipe) id: string) {
    return ok(await this.reports.bill(id));
  }

  @Post(':id/amendments')
  @Permissions('ORDER_AMEND')
  @ApiOperation({ summary: 'Change a bill’s payment mode, with remarks (within 48 hours)' })
  @ApiOkResponse({ description: 'Bill amended.' })
  async amend(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateAmendmentDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return ok(
      await this.reports.amend(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      'Bill amended',
    );
  }

  @Post(':id/cancel')
  @Permissions('ORDER_AMEND')
  @ApiOperation({
    summary: 'Cancel a bill, paid by hand or online, with a reason (within 48 hours)',
  })
  @ApiOkResponse({ description: 'Bill cancelled.' })
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelPosOrderDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return ok(
      await this.reports.cancel(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      'Bill cancelled',
    );
  }
}
