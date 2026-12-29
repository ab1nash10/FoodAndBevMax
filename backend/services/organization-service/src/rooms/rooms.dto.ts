import { ApiProperty, ApiPropertyOptional, PartialType, PickType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ActivePaginationQueryDto } from '../common/dto/active-pagination-query.dto';

const trimmed = () =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

export class CreateRoomDto {
  @ApiProperty()
  @IsUUID()
  hospitalId!: string;

  /** For a dine-in table: the restaurant it stands in, at the same location. Blank: a room or bed. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  restaurantId?: string;

  /** For a table: every restaurant its QR orders from, at the same location; the first is its main. */
  @ApiPropertyOptional({ type: [String] })
  @ArrayMaxSize(50)
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsArray()
  @IsOptional()
  @IsUUID(undefined, { each: true })
  restaurantIds?: string[];

  /** Kept as written: bed names such as "PG-ECO-06 (EWS)" are codes people read. */
  @ApiProperty({ example: 'PG-ECO-06 (EWS)' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(50)
  @trimmed()
  roomName!: string;

  /** The bed in that room ("A"); blank: the whole room. Not for a table. */
  @ApiPropertyOptional({ example: 'A' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  )
  bedId?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

/** A room or table stays at its location: its name and status change, and a table's restaurants. */
export class UpdateRoomDto extends PartialType(
  PickType(CreateRoomDto, ['bedId', 'isActive', 'restaurantIds', 'roomName']),
) {}

export const roomKinds = ['ROOM', 'TABLE'] as const;

export const roomSortFields = [
  'roomName',
  'roomCode',
  'isActive',
  'createdAt',
  'updatedAt',
] as const;

export class ListRoomsQueryDto extends ActivePaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;

  /** ROOM: rooms and beds only. TABLE: dine-in tables only. Blank: both. */
  @ApiPropertyOptional({ enum: roomKinds })
  @IsIn(roomKinds)
  @IsOptional()
  kind?: (typeof roomKinds)[number];

  /** One restaurant's tables. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  restaurantId?: string;

  @ApiPropertyOptional({ default: 'createdAt', enum: roomSortFields })
  @IsIn(roomSortFields)
  @IsOptional()
  sortBy?: (typeof roomSortFields)[number];
}
