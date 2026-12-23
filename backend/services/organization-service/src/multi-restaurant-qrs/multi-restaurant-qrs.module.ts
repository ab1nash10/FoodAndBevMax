import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { MultiRestaurantQrsController } from './multi-restaurant-qrs.controller';
import { MultiRestaurantQrsService } from './multi-restaurant-qrs.service';

@Module({
  controllers: [MultiRestaurantQrsController],
  imports: [CommonModule],
  providers: [MultiRestaurantQrsService],
})
export class MultiRestaurantQrsModule {}
