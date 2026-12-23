import { CurrentUser, Permissions, Roles, type JwtRequestUser } from '@aahar/auth';
import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { getIpAddress, type RequestContextLike } from '../common/request-context';
import { PaymentCodesDto } from './dto/payment-codes.dto';
import { PaymentCodesService } from './payment-codes.service';

@ApiTags('payment-codes')
@Controller('payment-codes')
export class PaymentCodesController {
  constructor(private readonly codes: PaymentCodesService) {}

  @Get()
  @Permissions('PAYMENT_MACHINE_VIEW')
  @ApiOperation({ summary: 'The codes sent to Pine Labs for card and UPI sales' })
  async get() {
    return { data: await this.codes.get(), message: 'Success', success: true };
  }

  // One setting for every location, so only a Super Admin changes it.
  @Put()
  @Roles('Super Admin')
  @ApiBody({ type: PaymentCodesDto })
  @ApiOperation({ summary: 'Change the Pine Labs payment codes (Super Admin)' })
  async save(
    @Body() body: PaymentCodesDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    const context = { actorId: user?.id, ipAddress: getIpAddress(request) };

    return { data: await this.codes.save(body, context), message: 'Success', success: true };
  }
}
