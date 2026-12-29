import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class ListRestaurantOrdersQueryDto {
  @ApiProperty()
  @IsUUID()
  restaurantId!: string;
}

export class UpdateOrderStatusDto {
  @ApiProperty({ enum: OrderStatus })
  @IsEnum(OrderStatus)
  status!: OrderStatus;
}

export class DelayOrderDto {
  @ApiProperty({ enum: [5, 10, 15] })
  @IsIn([5, 10, 15])
  minutes!: number;
}

export class BoardLinkDto {
  @ApiPropertyOptional({ description: 'Replace the link; the old one stops working.' })
  @IsOptional()
  @IsBoolean()
  regenerate?: boolean;
}

export class SetQrCounterDto {
  @ApiProperty({
    description: 'The counter QR orders are billed at; null turns QR ordering off.',
    nullable: true,
    type: String,
  })
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  counterId!: string | null;
}

/** Why a steward could not hand a room order over; the till's and kitchen's screens show it. */
export const UNDELIVERED_REASONS = [
  'Patient discharged',
  'Patient not in room',
  'Patient refused it',
] as const;

export class MarkDeliveredDto {
  @ApiPropertyOptional({
    description: "A phone order's six digits, scanned from the guest's QR or typed.",
    example: '482913',
  })
  @IsOptional()
  @Matches(/^\d{6}$/, { message: 'The code is six digits.' })
  code?: string;
}

export class NotDeliveredDto {
  @ApiProperty({ enum: UNDELIVERED_REASONS })
  @IsIn(UNDELIVERED_REASONS)
  reason!: (typeof UNDELIVERED_REASONS)[number];
}

export class SetStewardDto {
  @ApiProperty({
    description: 'The steward (a Delivery Operator); null takes the order off them.',
    nullable: true,
    type: String,
  })
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  stewardId!: string | null;

  @ApiPropertyOptional({
    description:
      'A Pay later bill still due: the Pine Labs machine the steward takes to collect it at the bed. Needed where the location has one set up.',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsUUID()
  paymentMachineId?: string | null;
}

export class TakePaymentDto {
  @ApiProperty({
    description: 'Cash, or UPI or card paid away from the machine.',
    enum: ['CASH', 'CARD', 'UPI'],
  })
  @IsIn(['CASH', 'CARD', 'UPI'])
  paymentMode!: 'CASH' | 'CARD' | 'UPI';

  @ApiPropertyOptional({ description: 'The transaction ID: required for UPI and card.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentReference?: string;
}

export class StartMachinePaymentDto {
  @ApiProperty({
    description: "The guest's card, or the machine's UPI QR.",
    enum: ['CARD', 'UPI'],
  })
  @IsIn(['CARD', 'UPI'])
  paymentMode!: 'CARD' | 'UPI';
}
