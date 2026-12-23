import {
  AUTH_PRISMA,
  AccessResolver,
  addressThrottler,
  AuditLoggerService,
  ChangeRelay,
  createThrottlerStorage,
  HealthCheckService,
  HospitalScopeGuard,
  HospitalScopeInterceptor,
  JwtAuthGuard,
  JwtStrategy,
  PublishChangesInterceptor,
  RbacGuard,
  UserThrottlerGuard,
} from '@aahar/auth';
import { LoggingModule } from '@aahar/logging';
import {
  getServiceEnvFilePaths,
  shouldUseRootEnvFileOnly,
  validateServiceEnvWithPort,
} from '@aahar/config';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditLogsModule } from './audit-logs/audit-logs.module';
import { ChangesController } from './changes/changes.controller';
import { CountersModule } from './counters/counters.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { EmployeesModule } from './employees/employees.module';
import { ErpGrnsModule } from './erp-grns/erp-grns.module';
import { ErpPostingsModule } from './erp-postings/erp-postings.module';
import { CommonModule } from './common/common.module';
import { PrismaService } from './common/prisma/prisma.service';
import { HealthController } from './health.controller';
import { HospitalsModule } from './hospitals/hospitals.module';
import { ItemCategoriesModule } from './item-categories/item-categories.module';
import { LegalEntitiesModule } from './legal-entities/legal-entities.module';
import { ItemPricesModule } from './item-prices/item-prices.module';
import { ItemsModule } from './items/items.module';
import { KitchenItemsModule } from './kitchen-items/kitchen-items.module';
import { KitchenProductionsModule } from './kitchen-productions/kitchen-productions.module';
import { KitchensModule } from './kitchens/kitchens.module';
import { LocationsModule } from './locations/locations.module';
import { PaymentMachinesModule } from './payment-machines/payment-machines.module';
import { PosDevicesModule } from './pos-devices/pos-devices.module';
import { OrderReportsModule } from './order-reports/order-reports.module';
import { PosModule } from './pos/pos.module';
import { RestaurantMenusModule } from './restaurant-menus/restaurant-menus.module';
import { RestaurantOrdersModule } from './restaurant-orders/restaurant-orders.module';
import { RestaurantsModule } from './restaurants/restaurants.module';
import { MultiRestaurantQrsModule } from './multi-restaurant-qrs/multi-restaurant-qrs.module';
import { RoomsModule } from './rooms/rooms.module';
import { StockModule } from './stock/stock.module';
import { StoreItemsModule } from './store-items/store-items.module';
import { StoresModule } from './stores/stores.module';
import { TimeSlotsModule } from './time-slots/time-slots.module';
import { EmployeeDiscountsModule } from './employee-discounts/employee-discounts.module';
import { ReportsModule } from './reports/reports.module';
import { TransferAcknowledgementsModule } from './transfer-acknowledgements/transfer-acknowledgements.module';
import { TransfersModule } from './transfers/transfers.module';

@Module({
  controllers: [ChangesController, HealthController],
  imports: [
    LoggingModule,
    AuditLogsModule,
    ErpPostingsModule,
    CommonModule,
    ConfigModule.forRoot({
      cache: true,
      envFilePath: getServiceEnvFilePaths(),
      expandVariables: true,
      ignoreEnvVars: shouldUseRootEnvFileOnly(),
      isGlobal: true,
      skipProcessEnv: shouldUseRootEnvFileOnly(),
      validate: (config) => validateServiceEnvWithPort(config, 'ORGANIZATION_SERVICE_PORT', 4003),
    }),
    PassportModule.register({ defaultStrategy: 'jwt' }),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      // Counted in Redis when REDIS_URL is set, so the limit holds across every instance.
      useFactory: (config: ConfigService) => ({
        storage: createThrottlerStorage(),
        throttlers: [
          {
            limit: config.get<number>('THROTTLE_LIMIT') ?? 100,
            ttl: config.get<number>('THROTTLE_TTL') ?? 60000,
          },
          // Signed-out traffic per network address; signed-in requests never count here.
          addressThrottler(config.get<number>('THROTTLE_ADDRESS_LIMIT')),
        ],
      }),
    }),
    CountersModule,
    DashboardModule,
    EmployeesModule,
    ErpGrnsModule,
    HospitalsModule,
    ItemCategoriesModule,
    LegalEntitiesModule,
    ItemPricesModule,
    ItemsModule,
    KitchenItemsModule,
    KitchenProductionsModule,
    KitchensModule,
    LocationsModule,
    PaymentMachinesModule,
    PosDevicesModule,
    OrderReportsModule,
    PosModule,
    RestaurantMenusModule,
    RestaurantOrdersModule,
    RestaurantsModule,
    RoomsModule,
    MultiRestaurantQrsModule,
    StockModule,
    StoreItemsModule,
    StoresModule,
    TimeSlotsModule,
    EmployeeDiscountsModule,
    ReportsModule,
    TransferAcknowledgementsModule,
    TransfersModule,
  ],
  providers: [
    AccessResolver,
    { provide: AUTH_PRISMA, useExisting: PrismaService },
    AuditLoggerService,
    ChangeRelay,
    HealthCheckService,
    JwtStrategy,
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    // After JwtAuthGuard: signed-in requests are counted per user, public ones per address.
    {
      provide: APP_GUARD,
      useClass: UserThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RbacGuard,
    },
    // Runs after RBAC: the caller may hold the permission, but only for their own locations.
    {
      provide: APP_GUARD,
      useClass: HospitalScopeGuard,
    },
    // Wraps the handler so the data layer can narrow reads to those same locations.
    {
      provide: APP_INTERCEPTOR,
      useClass: HospitalScopeInterceptor,
    },
    // Every other open screen hears of each save at once (GET /changes).
    {
      provide: APP_INTERCEPTOR,
      useClass: PublishChangesInterceptor,
    },
  ],
})
export class AppModule {}
