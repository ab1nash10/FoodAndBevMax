import { CurrentUser, Permissions } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { getActorId, getIpAddress, type RequestContextLike } from '../common/request-context';
import { DiscardStockDto } from './dto/discard-stock.dto';
import { ListStockBalancesQueryDto } from './dto/list-stock-balances-query.dto';
import { ListStockLedgersQueryDto } from './dto/list-stock-ledgers-query.dto';
import {
  LocationLevelsQueryDto,
  StoreLevelsQueryDto,
  StoreMovementsQueryDto,
} from './dto/store-levels-query.dto';
import { StockDiscardService } from './stock-discard.service';
import { StockService } from './stock.service';

@ApiBearerAuth('access-token')
@ApiTags('stock-discards')
@Controller('stock-discards')
export class StockDiscardsController {
  constructor(private readonly discards: StockDiscardService) {}

  @Post()
  @Permissions('STOCK_DISCARD')
  @ApiBody({ type: DiscardStockDto })
  @ApiOperation({ summary: 'Discard stock from one batch (expired, damaged, spoilt…)' })
  @ApiOkResponse({ description: 'Stock discarded successfully.' })
  async discard(
    @Body() body: DiscardStockDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.discards.discard(body, {
        actorId: getActorId(user),
        ipAddress: getIpAddress(request),
      }),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('stock-ledgers')
@Controller('stock-ledgers')
export class StockLedgersController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('STOCK_VIEW')
  @ApiOperation({ summary: 'Get stock ledger entries' })
  @ApiOkResponse({ description: 'Stock ledger entries returned successfully.' })
  async list(@Query() query: ListStockLedgersQueryDto) {
    return { data: await this.stock.listLedgers(query), message: 'Success', success: true };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('store-stock')
@Controller('store-stock/summary')
export class StoreStockSummaryController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('STOCK_VIEW')
  @ApiOperation({ summary: 'Get grouped store stock by store and item' })
  @ApiOkResponse({ description: 'Grouped store stock returned successfully.' })
  async list(@Query() query: ListStockBalancesQueryDto) {
    return {
      data: await this.stock.listStoreSummaries(query),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('store-stock')
@Controller('store-stock/levels')
export class StoreStockLevelsController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('STOCK_VIEW')
  @ApiOperation({ summary: 'Get store stock against its average daily issue (days of cover)' })
  @ApiOkResponse({ description: 'Store stock levels returned successfully.' })
  async list(@Query() query: StoreLevelsQueryDto) {
    return { data: await this.stock.listStoreLevels(query), message: 'Success', success: true };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('store-stock')
@Controller('store-stock/movements')
export class StoreStockMovementsController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('STOCK_VIEW')
  @ApiOperation({ summary: 'Get store stock received and sent out per day' })
  @ApiOkResponse({ description: 'Store stock movements returned successfully.' })
  async list(@Query() query: StoreMovementsQueryDto) {
    return {
      data: await this.stock.listStoreMovements(query),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('stock-balances')
@Controller('stock-balances')
export class StockBalancesController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('STOCK_VIEW')
  @ApiOperation({ summary: 'Get current stock balances' })
  @ApiOkResponse({ description: 'Stock balances returned successfully.' })
  async list(@Query() query: ListStockBalancesQueryDto) {
    return { data: await this.stock.listBalances(query), message: 'Success', success: true };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('restaurant-stock-ledgers')
@Controller('restaurant-stock-ledgers')
export class RestaurantStockLedgersController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('RESTAURANT_STOCK_VIEW')
  @ApiOperation({ summary: 'Get restaurant stock ledger entries' })
  @ApiOkResponse({ description: 'Restaurant stock ledger entries returned successfully.' })
  async list(@Query() query: ListStockLedgersQueryDto) {
    return {
      data: await this.stock.listRestaurantLedgers(query),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('restaurant-stock')
@Controller('restaurant-stock')
export class RestaurantStockController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('RESTAURANT_STOCK_VIEW')
  @ApiOperation({ summary: 'Get current restaurant stock balances' })
  @ApiOkResponse({ description: 'Restaurant stock balances returned successfully.' })
  async list(@Query() query: ListStockBalancesQueryDto) {
    return {
      data: await this.stock.listRestaurantBalances(query),
      message: 'Success',
      success: true,
    };
  }

  @Get('levels')
  @Permissions('RESTAURANT_STOCK_VIEW')
  @ApiOperation({ summary: 'Get restaurant stock against its average daily issue (days of cover)' })
  @ApiOkResponse({ description: 'Restaurant stock levels returned successfully.' })
  async levels(@Query() query: LocationLevelsQueryDto) {
    return {
      data: await this.stock.listRestaurantLevels(query),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('kitchen-stock-ledgers')
@Controller('kitchen-stock-ledgers')
export class KitchenStockLedgersController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('KITCHEN_STOCK_VIEW')
  @ApiOperation({ summary: 'Get kitchen stock ledger entries' })
  @ApiOkResponse({ description: 'Kitchen stock ledger entries returned successfully.' })
  async list(@Query() query: ListStockLedgersQueryDto) {
    return {
      data: await this.stock.listKitchenLedgers(query),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('kitchen-stock')
@Controller('kitchen-stock')
export class KitchenStockController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('KITCHEN_STOCK_VIEW')
  @ApiOperation({ summary: 'Get current kitchen stock balances' })
  @ApiOkResponse({ description: 'Kitchen stock balances returned successfully.' })
  async list(@Query() query: ListStockBalancesQueryDto) {
    return {
      data: await this.stock.listKitchenBalances(query),
      message: 'Success',
      success: true,
    };
  }

  @Get('restaurants')
  @Permissions('KITCHEN_STOCK_VIEW')
  @ApiOperation({ summary: 'Get what each restaurant holds now of every ready-made item' })
  @ApiOkResponse({ description: 'Ready-made stock by restaurant returned successfully.' })
  async restaurants(@Query() query: LocationLevelsQueryDto) {
    return {
      data: await this.stock.listRestaurantReadymade(query),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('counter-stock-ledgers')
@Controller('counter-stock-ledgers')
export class CounterStockLedgersController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('COUNTER_STOCK_VIEW')
  @ApiOperation({ summary: 'Get counter stock ledger entries' })
  @ApiOkResponse({ description: 'Counter stock ledger entries returned successfully.' })
  async list(@Query() query: ListStockLedgersQueryDto) {
    return {
      data: await this.stock.listCounterLedgers(query),
      message: 'Success',
      success: true,
    };
  }
}

@ApiBearerAuth('access-token')
@ApiTags('counter-stock')
@Controller('counter-stock')
export class CounterStockController {
  constructor(private readonly stock: StockService) {}

  @Get()
  @Permissions('COUNTER_STOCK_VIEW')
  @ApiOperation({ summary: 'Get current counter stock balances' })
  @ApiOkResponse({ description: 'Counter stock balances returned successfully.' })
  async list(@Query() query: ListStockBalancesQueryDto) {
    return {
      data: await this.stock.listCounterBalances(query),
      message: 'Success',
      success: true,
    };
  }

  @Get('levels')
  @Permissions('COUNTER_STOCK_VIEW')
  @ApiOperation({ summary: 'Get counter stock against its average daily issue (days of cover)' })
  @ApiOkResponse({ description: 'Counter stock levels returned successfully.' })
  async levels(@Query() query: LocationLevelsQueryDto) {
    return { data: await this.stock.listCounterLevels(query), message: 'Success', success: true };
  }
}
