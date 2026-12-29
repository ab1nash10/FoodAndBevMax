import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { RestaurantImagesController } from './restaurant-images.controller';
import { RestaurantsController } from './restaurants.controller';
import { RestaurantsRepository } from './restaurants.repository';
import { RestaurantsService } from './restaurants.service';

@Module({
  controllers: [RestaurantImagesController, RestaurantsController],
  exports: [RestaurantsService],
  imports: [CommonModule],
  providers: [RestaurantsRepository, RestaurantsService],
})
export class RestaurantsModule {}
