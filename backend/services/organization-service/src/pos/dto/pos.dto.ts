import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { OnlinePaymentProvider, OrderChannel, OrderStatus, PaymentMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsNotEmpty,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { StatusCountsQueryDto } from '../../common/dto/status-counts-query.dto';
import { toOptionalBoolean } from '../../common/values';

const tillChannels = [OrderChannel.COUNTER, OrderChannel.ROOM];

export class PosCountersQueryDto {
  @ApiPropertyOptional({
    description:
      'Only the counters of the till the calling computer is (by its DNS name); 404 when it is not mapped to a POS device.',
    type: Boolean,
  })
  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  till?: boolean;
}

export class EnrollTillDto {
  @ApiProperty({
    description:
      'This computer’s name, as Windows shows it; an admin must have listed the user with it on a POS device.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  computerName!: string;
}

export class PosMenuQueryDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiProperty({ enum: tillChannels })
  @IsIn(tillChannels)
  channel!: OrderChannel;
}

export class PosBedsQueryDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;
}

export class PosOrderLineDto {
  @ApiProperty({ description: 'The restaurant menu item.' })
  @IsUUID()
  menuId!: string;

  @ApiProperty({ maximum: 999, minimum: 1 })
  @IsInt()
  @Max(999)
  @Min(1)
  quantity!: number;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  @ApiPropertyOptional({
    description: 'MRP items: the batch scanned off the pack. The bill sells from that batch only.',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  batchNumber?: string;

  @ApiPropertyOptional({
    description: 'The scanned batch’s expiry, YYYY-MM-DD.',
    example: '2027-10-26',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  expiryDate?: string;
}

export class CreatePosOrderDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiProperty({
    description: "The till's own id for this bill: sending it again returns the same bill.",
  })
  @IsString()
  @MaxLength(64)
  clientOrderId!: string;

  // ponytail: the till bills counter and room orders; TABLE comes only from a table's QR until
  // the POS gets a table picker.
  @ApiProperty({ enum: tillChannels })
  @IsIn(tillChannels)
  channel!: OrderChannel;

  @ApiProperty({ type: [PosOrderLineDto] })
  @ArrayMaxSize(100)
  @ArrayMinSize(1)
  @Type(() => PosOrderLineDto)
  @ValidateNested({ each: true })
  lines!: PosOrderLineDto[];

  @ApiPropertyOptional({ example: '9876543210' })
  @IsOptional()
  @Matches(/^[6-9]\d{9}$/, { message: 'customerMobile must be a 10-digit Indian mobile number' })
  customerMobile?: string;

  @ApiPropertyOptional({ description: 'Who paid (optional).', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  customerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  employeeCode?: string;

  @ApiPropertyOptional({
    description: 'From POST /pos/employee/verify: confirms the staff discount at a till.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  employeeToken?: string;

  @ApiPropertyOptional({ description: 'Required for a room order.' })
  @ValidateIf((dto: CreatePosOrderDto) => dto.channel === OrderChannel.ROOM)
  @IsString()
  @MaxLength(50)
  roomNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  bedNumber?: string;

  /** A TABLE order's table, by name: set by a table's QR order when it is billed. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  tableName?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  instructions?: string;

  @ApiPropertyOptional({ default: false })
  @IsBoolean()
  @IsOptional()
  isComplimentary?: boolean;

  @ApiPropertyOptional({ description: 'Required for a complimentary meal.', maxLength: 200 })
  @ValidateIf((dto: CreatePosOrderDto) => dto.isComplimentary === true)
  @IsString()
  @MaxLength(200)
  complimentaryReason?: string;

  @ApiPropertyOptional({
    description: 'Whom a complimentary meal is for.',
    enum: ['STAFF', 'CUSTOMER'],
  })
  @IsOptional()
  @IsIn(['STAFF', 'CUSTOMER'])
  complimentaryFor?: 'CUSTOMER' | 'STAFF';

  @ApiPropertyOptional({
    description: 'The approver picked for a complimentary meal sent for approval.',
  })
  @IsOptional()
  @IsUUID()
  approverId?: string;

  @ApiPropertyOptional({
    description: 'From POST /pos/complimentary-approvers/verify: the approver confirmed the meal.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  approverToken?: string;

  @ApiPropertyOptional({
    description: 'Required unless the meal is complimentary.',
    enum: PaymentMode,
  })
  @ValidateIf((dto: CreatePosOrderDto) => dto.isComplimentary !== true)
  @IsEnum(PaymentMode)
  paymentMode?: PaymentMode;

  @ApiPropertyOptional({ description: 'Card slip, UPI reference or what "Other" was.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentReference?: string;

  @ApiPropertyOptional({
    description:
      'A paid online payment (UPI through Razorpay or PayU, a card on the Pine Labs machine) for exactly this bill: used once. Required for UPI where Razorpay or PayU is set up and the restaurant has no own UPI ID, and for cards at a counter with a Pine Labs machine.',
  })
  @IsOptional()
  @IsUUID()
  onlinePaymentId?: string;
}

/** The bill an online UPI payment is for: priced on the server, never by the till. */
export class StartOnlinePaymentDto extends PickType(CreatePosOrderDto, [
  'counterId',
  'customerMobile',
  'customerName',
  'employeeCode',
  'employeeToken',
] as const) {
  @ApiProperty({ enum: OnlinePaymentProvider })
  @IsEnum(OnlinePaymentProvider)
  provider!: OnlinePaymentProvider;

  @ApiPropertyOptional({
    description: 'A Pay later bill whose payment this is: its own total, no lines needed.',
  })
  @IsOptional()
  @IsUUID()
  orderId?: string;

  // The bill to price, as CreatePosOrderDto's; left out for a Pay later bill's payment.
  @ApiPropertyOptional({ enum: tillChannels })
  @ValidateIf((dto: StartOnlinePaymentDto) => !dto.orderId)
  @IsIn(tillChannels)
  channel?: OrderChannel;

  @ApiPropertyOptional({ type: [PosOrderLineDto] })
  @ValidateIf((dto: StartOnlinePaymentDto) => !dto.orderId)
  @ArrayMaxSize(100)
  @ArrayMinSize(1)
  @Type(() => PosOrderLineDto)
  @ValidateNested({ each: true })
  lines?: PosOrderLineDto[];

  @ApiPropertyOptional({
    description: 'Pine Labs only: the machine takes a card (the default) or shows a UPI QR.',
    enum: [PaymentMode.CARD, PaymentMode.UPI],
  })
  @IsOptional()
  @IsIn([PaymentMode.CARD, PaymentMode.UPI])
  paymentMode?: PaymentMode;
}

/** A Pay later bill's payment, taken at a till: in cash or a typed mode, or a paid online one. */
export class CollectPaymentDto {
  @ApiProperty({ description: 'The till counter collecting it: its open shift counts the money.' })
  @IsUUID()
  counterId!: string;

  @ApiPropertyOptional({ enum: PaymentMode })
  @ValidateIf((dto: CollectPaymentDto) => !dto.onlinePaymentId)
  @IsEnum(PaymentMode)
  paymentMode?: PaymentMode;

  @ApiPropertyOptional({ description: 'Card slip, UPI reference or what "Other" was.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentReference?: string;

  @ApiPropertyOptional({ description: 'A gateway or card-machine payment made for this bill.' })
  @IsOptional()
  @IsUUID()
  onlinePaymentId?: string;
}

export const posOrderSortFields = ['billNumber', 'grandTotal', 'placedAt'] as const;

export class ListPosOrdersQueryDto extends StatusCountsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  restaurantId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  counterId?: string;

  @ApiPropertyOptional({ description: 'Business date from (YYYY-MM-DD).' })
  @IsDateString()
  @IsOptional()
  from?: string;

  @ApiPropertyOptional({ description: 'Business date to (YYYY-MM-DD).' })
  @IsDateString()
  @IsOptional()
  to?: string;

  @ApiPropertyOptional({ enum: OrderChannel })
  @IsEnum(OrderChannel)
  @IsOptional()
  channel?: OrderChannel;

  @ApiPropertyOptional({ enum: PaymentMode })
  @IsEnum(PaymentMode)
  @IsOptional()
  paymentMode?: PaymentMode;

  @ApiPropertyOptional({ enum: OrderStatus })
  @IsEnum(OrderStatus)
  @IsOptional()
  status?: OrderStatus;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  isComplimentary?: boolean;

  @ApiPropertyOptional({ description: 'Pay later bills whose payment no till has collected yet.' })
  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => toOptionalBoolean(value))
  paymentDue?: boolean;

  @ApiPropertyOptional({ enum: posOrderSortFields })
  @IsIn(posOrderSortFields)
  @IsOptional()
  sortBy?: (typeof posOrderSortFields)[number];
}

export class PosSummaryQueryDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiPropertyOptional({ description: 'Business date (YYYY-MM-DD); today when omitted.' })
  @IsDateString()
  @IsOptional()
  date?: string;
}

export class CancelPosOrderDto {
  @ApiProperty({ maxLength: 200 })
  @IsString()
  @MaxLength(200)
  @Matches(/\S/, { message: 'reason is required' })
  reason!: string;
}

/** One batch handed over for a guest's order, and how many packs of it. */
export class OrderPackDto {
  @ApiProperty()
  @IsUUID()
  itemId!: string;

  @ApiProperty({ maxLength: 100 })
  @IsString()
  @Matches(/\S/, { message: 'batchNumber is required' })
  @MaxLength(100)
  batchNumber!: string;

  @ApiPropertyOptional({ description: 'YYYY-MM-DD; left out, the batch has none.' })
  @IsOptional()
  @IsDateString({ strict: true })
  expiryDate?: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(999)
  quantity!: number;
}

export class SetOrderPacksDto {
  @ApiProperty({ type: [OrderPackDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => OrderPackDto)
  packs!: OrderPackDto[];
}

export class SetMenuAvailabilityDto {
  @ApiProperty()
  @IsBoolean()
  isAvailable!: boolean;
}

export class EmployeeLookupQueryDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiProperty({ description: 'The Employee ID entered at the till.' })
  @IsString()
  @MaxLength(50)
  @Matches(/\S/, { message: 'code is required' })
  code!: string;
}

export class SendStaffOtpDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiProperty({ description: 'The Employee ID entered at the till.' })
  @IsString()
  @MaxLength(50)
  @Matches(/\S/, { message: 'employeeCode is required' })
  employeeCode!: string;
}

export class VerifyStaffOtpDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiProperty({ description: 'From POST /pos/employee/otp.' })
  @IsUUID()
  otpId!: string;

  @ApiProperty({ description: 'The 6-digit code the employee reads out.' })
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}

export class ComplimentaryRequestsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;
}

export class ComplimentaryApproversQueryDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;
}

export class SendApproverOtpDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiProperty({ description: 'One of GET /pos/complimentary-approvers.' })
  @IsUUID()
  approverId!: string;
}

/** One print of a bill's invoice (or IHC slip) or its KOT. */
export class RecordPrintDto {
  @ApiProperty({ enum: ['INVOICE', 'KOT'] })
  @IsIn(['INVOICE', 'KOT'])
  kind!: 'INVOICE' | 'KOT';
}
