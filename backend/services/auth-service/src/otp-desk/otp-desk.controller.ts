import { Public } from '@aahar/auth';
import { Body, Controller, Get, Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsIn, IsString, IsUUID, MaxLength } from 'class-validator';
import { getIpAddress, type RequestContextLike } from '../common/request-context';
import { OtpDeskService } from './otp-desk.service';

class DeskSignInDto {
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MaxLength(200)
  password!: string;
}

class ShowCodeDto {
  @IsIn(['email', 'mobile'])
  channel!: 'email' | 'mobile';

  @IsUUID()
  userId!: string;
}

/**
 * The OTP desk's own door: not behind the dashboard sign-in (it is for when OTP sign-in is down),
 * so each call checks the desk token itself.
 */
@ApiTags('otp-desk')
@Controller('auth/otp-desk')
export class OtpDeskController {
  constructor(private readonly desk: OtpDeskService) {}

  @Public()
  @Post('sign-in')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiBody({ type: DeskSignInDto })
  @ApiOperation({ summary: 'Sign in to the OTP desk' })
  async signIn(@Body() body: DeskSignInDto, @Req() request: RequestContextLike) {
    return {
      data: await this.desk.signIn(body.email, body.password, getIpAddress(request)),
      success: true,
    };
  }

  @Public()
  @Get('codes')
  @ApiOperation({ summary: 'Sign-in codes sent in the last day (never the codes)' })
  async list(@Headers('authorization') authorization?: string) {
    this.desk.deskOf(authorization);
    return { data: await this.desk.list(), success: true };
  }

  @Public()
  @Post('codes/show')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiBody({ type: ShowCodeDto })
  @ApiOperation({ summary: 'Show a waiting sign-in code (logged)' })
  async show(
    @Body() body: ShowCodeDto,
    @Req() request: RequestContextLike,
    @Headers('authorization') authorization?: string,
  ) {
    const desk = this.desk.deskOf(authorization);
    return { data: await this.desk.show(body, desk, getIpAddress(request)), success: true };
  }
}
