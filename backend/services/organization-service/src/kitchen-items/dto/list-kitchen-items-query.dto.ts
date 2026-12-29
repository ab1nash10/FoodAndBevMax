import { ApiPropertyOptional } from '@nestjs/swagger';
import { ItemType } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';
import { ActivePaginationQueryDto } from '../../common/dto/active-pagination-query.dto';
import { toOptionalBoolean } from '../../common/values';

export const kitchenItemSortFields = ['createdAt', 'isActive', 'updatedAt'] as const;

export type KitchenItemSortField = (typeof kitchenItemSortFields)[number];

export class ListKitchenItemsQueryDto extends ActivePaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  kitchenId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @ApiPropertyOptional({ enum: [ItemType.READYMADE, ItemType.LIVE] })
  @IsOptional()
  @IsIn([ItemType.READYMADE, ItemType.LIVE])
  itemType?: typeof ItemType.LIVE | typeof ItemType.READYMADE;

  @ApiPropertyOptional({
    description: "Only items a kitchen makes for a restaurant's menu (of hospitalId, when given)",
    type: Boolean,
  })
  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  onMenu?: boolean;

  @ApiPropertyOptional({ default: 'createdAt', enum: kitchenItemSortFields })
  @IsIn(kitchenItemSortFields)
  @IsOptional()
  sortBy?: KitchenItemSortField;
}
