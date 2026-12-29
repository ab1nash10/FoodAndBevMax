import { CurrentUser, Permissions } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { getActorId, getIpAddress, type RequestContextLike } from '../common/request-context';
import {
  ApproveHandoverDto,
  CloseDayDto,
  EndShiftDto,
  EndShiftWithoutTillDto,
  OpenShiftDto,
} from './dto/shift.dto';
import { ShiftsService } from './shifts.service';
import { RequireTill, TillGuard, type TillRequest } from './till.guard';

@ApiBearerAuth('access-token')
@ApiTags('pos')
@UseGuards(TillGuard)
@Controller('pos')
export class ShiftsController {
  constructor(private readonly shifts: ShiftsService) {}

  // No till: Inventory → Counter shifts, read in the portal.
  @Get('shift-stock')
  @Permissions('STOCK_VIEW', 'SHIFT_RECONCILE', 'SHIFT_APPROVE')
  @ApiOperation({ summary: 'Counter shifts that opened between two days, newest first' })
  async listShifts(
    @Query('hospitalId', ParseUUIDPipe) hospitalId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('counterId', new ParseUUIDPipe({ optional: true })) counterId?: string,
  ) {
    for (const day of [from, to]) {
      if (day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        throw new BadRequestException('from and to must be YYYY-MM-DD');
      }
    }
    return {
      data: await this.shifts.list({ counterId, from, hospitalId, to }),
      message: 'Success',
      success: true,
    };
  }

  @Get('shift-stock/:id')
  @Permissions('STOCK_VIEW', 'SHIFT_RECONCILE', 'SHIFT_APPROVE')
  @ApiOperation({ summary: 'A shift handover sheet and its operator sign-in sessions' })
  async shiftHandover(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.shifts.handover(id), message: 'Success', success: true };
  }

  @Post('shift-stock/:id/approve')
  @Permissions('POS_DAY_CLOSE')
  @ApiOperation({ summary: 'Approve a day-end handover: write off wastage, return the rest' })
  async approveHandover(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ApproveHandoverDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.shifts.approveHandover(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('shifts')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Permissions('POS_SHIFT_MANAGE')
  @ApiOperation({ summary: 'Open a shift at a counter, with the cash in the till' })
  @ApiOkResponse({ description: 'Shift opened.' })
  async open(
    @Body() body: OpenShiftDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike & Pick<TillRequest, 'till'>,
  ) {
    return {
      data: await this.shifts.open(
        body,
        { actorId: getActorId(user), ipAddress: getIpAddress(request) },
        request.till?.counterIds,
      ),
      message: 'Success',
      success: true,
    };
  }

  @Patch('shifts/:id/end')
  @RequireTill({ from: 'param', kind: 'shiftId', name: 'id' })
  @Permissions('POS_SHIFT_MANAGE', 'POS_DAY_CLOSE')
  @ApiOperation({ summary: 'End a shift with the cash counted: close it, or hand it over' })
  @ApiOkResponse({ description: 'Shift ended.' })
  async end(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EndShiftDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.shifts.end(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
        permissions: user?.permissions,
      }),
      message: 'Success',
      success: true,
    };
  }

  // No till: this is for the shift that no till can reach any more, refused for any other.
  @Patch('shifts/:id/end-without-till')
  @Permissions('POS_DAY_CLOSE')
  @ApiOperation({ summary: 'Close a shift whose counter no till reaches, with a reason' })
  @ApiOkResponse({ description: 'Shift ended.' })
  async endWithoutTill(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EndShiftWithoutTillDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.shifts.endWithoutTill(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }

  @Post('day-closes')
  @RequireTill({ from: 'body', kind: 'counterId' })
  @Permissions('POS_DAY_CLOSE')
  @ApiOperation({ summary: "Close a counter's business day once no shift is open" })
  @ApiOkResponse({ description: 'Day closed.' })
  async closeDay(
    @Body() body: CloseDayDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.shifts.closeDay(body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }
}
