import { ApiProperty, ApiPropertyOptional, PartialType, PickType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ActivePaginationQueryDto } from '../common/dto/active-pagination-query.dto';

export class CreateMultiRestaurantQrDto {
  @ApiProperty()
  @IsUUID()
  hospitalId!: string;

  /** What it is called on the list and printed under the QR, e.g. "Ground floor food court". */
  @ApiProperty({ example: 'Ground floor food court' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(80)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  name!: string;

  /** Two or more of the location's restaurants. */
  @ApiProperty({ type: [String] })
  @ArrayMinSize(2, { message: 'Pick at least two restaurants.' })
  @ArrayMaxSize(30)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  restaurantIds!: string[];

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

/** It stays at its location: name, restaurants and status change. */
export class UpdateMultiRestaurantQrDto extends PartialType(
  PickType(CreateMultiRestaurantQrDto, ['isActive', 'name', 'restaurantIds']),
) {}

export class ListMultiRestaurantQrsQueryDto extends ActivePaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;
}
