import { CurrentUser, Permissions } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { getActorId, getIpAddress, type RequestContextLike } from '../common/request-context';
import {
  CreateMultiRestaurantQrDto,
  ListMultiRestaurantQrsQueryDto,
  UpdateMultiRestaurantQrDto,
} from './multi-restaurant-qrs.dto';
import { MultiRestaurantQrsService } from './multi-restaurant-qrs.service';

const ok = <T>(data: T) => ({ data, message: 'Success', success: true });

/** Restaurant admins' screen: a restaurant's own QR is theirs too (RESTAURANT_*). */
@ApiBearerAuth('access-token')
@ApiTags('multi-restaurant-qrs')
@Controller('multi-restaurant-qrs')
export class MultiRestaurantQrsController {
  constructor(private readonly qrs: MultiRestaurantQrsService) {}

  @Get()
  @Permissions('RESTAURANT_VIEW')
  @ApiOperation({ summary: 'Get multi-restaurant QR codes' })
  @ApiOkResponse({ description: 'Returned.' })
  async list(@Query() query: ListMultiRestaurantQrsQueryDto) {
    return ok(await this.qrs.list(query));
  }

  @Post()
  @Permissions('RESTAURANT_UPDATE')
  @ApiOperation({ summary: 'Add a QR for several restaurants of a location' })
  @ApiOkResponse({ description: 'Created.' })
  async create(
    @Body() body: CreateMultiRestaurantQrDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return ok(
      await this.qrs.create(body, { actorId: getActorId(user), ipAddress: getIpAddress(request) }),
    );
  }

  @Put(':id')
  @Permissions('RESTAURANT_UPDATE')
  @ApiOperation({ summary: 'Rename it, change its restaurants or its status' })
  @ApiOkResponse({ description: 'Updated.' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateMultiRestaurantQrDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return ok(
      await this.qrs.update(id, body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
    );
  }
}
