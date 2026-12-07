import { Module } from '@nestjs/common';
import { AuditLogService } from '../common/audit/audit-log.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { PosModule } from '../pos/pos.module';
import { RestaurantOrdersController } from './restaurant-orders.controller';
import { RestaurantOrdersService } from './restaurant-orders.service';

@Module({
  controllers: [RestaurantOrdersController],
  // A steward collects a Pay later bill at the bed on a Pine Labs machine, as the till would.
  imports: [PosModule],
  providers: [AuditLogService, PrismaService, RestaurantOrdersService],
})
export class RestaurantOrdersModule {}
