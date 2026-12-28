import { InventoryLocationType, TransferStatus } from '@prisma/client';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsIn, IsOptional, IsUUID } from 'class-validator';
import { StatusCountsQueryDto } from '../../common/dto/status-counts-query.dto';
import { toOptionalBoolean } from '../../common/values';

export const transferSortFields = [
  'createdAt',
  'transferDate',
  'transferNumber',
  'status',
  'updatedAt',
] as const;

export type TransferSortField = (typeof transferSortFields)[number];

export class ListTransfersQueryDto extends StatusCountsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;

  @ApiPropertyOptional({ enum: InventoryLocationType })
  @IsEnum(InventoryLocationType)
  @IsOptional()
  sourceType?: InventoryLocationType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  sourceId?: string;

  @ApiPropertyOptional({
    description: 'One type, or several separated by commas (RESTAURANT,COUNTER).',
    enum: InventoryLocationType,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',') : value,
  )
  @IsEnum(InventoryLocationType, { each: true })
  @IsOptional()
  destinationType?: InventoryLocationType[];

  @ApiPropertyOptional({ description: 'One id, or several separated by commas.' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.split(',') : value,
  )
  @IsOptional()
  @IsUUID(undefined, { each: true })
  destinationId?: string[];

  @ApiPropertyOptional({ description: 'Sent to this restaurant, or to one of its counters.' })
  @IsOptional()
  @IsUUID()
  toRestaurantId?: string;

  @ApiPropertyOptional({ description: 'Named for this operator, or for no one.' })
  @IsOptional()
  @IsUUID()
  forReceiverId?: string;

  @ApiPropertyOptional({ enum: TransferStatus })
  @IsEnum(TransferStatus)
  @IsOptional()
  status?: TransferStatus;

  @ApiPropertyOptional({
    description: 'true leaves cancelled transfers out (Stock distribute, the user 2026-12-28).',
    type: Boolean,
  })
  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  hideCancelled?: boolean;

  @ApiPropertyOptional({ example: '2026-06-01' })
  @IsDateString()
  @IsOptional()
  fromDate?: string;

  @ApiPropertyOptional({ example: '2026-06-30' })
  @IsDateString()
  @IsOptional()
  toDate?: string;

  @ApiPropertyOptional({ default: 'createdAt', enum: transferSortFields })
  @IsIn(transferSortFields)
  @IsOptional()
  sortBy?: TransferSortField;
}
