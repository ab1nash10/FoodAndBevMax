import { GrnEntryStatus } from '@prisma/client';
import { ApiProperty, ApiPropertyOptional, OmitType, PickType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

/** Blank text ("" or spaces) is the same as a field left out. */
const blank = (value: unknown) => typeof value === 'string' && value.trim() === '';

/** The ERP writes numbers as text ("9.80"): a numeric string counts as the number. */
const AsNumber = () =>
  Transform(({ value }: { value: unknown }) =>
    blank(value)
      ? undefined
      : typeof value === 'string' && Number.isFinite(Number(value))
        ? Number(value)
        : value,
  );

/** And a code may come as a number (12344): it counts as the text. */
const AsText = () =>
  Transform(({ value }: { value: unknown }) =>
    blank(value) ? undefined : typeof value === 'number' ? String(value) : value,
  );

/**
 * One row the ERP sends: one batch of one item of a GRN, in the ERP's own field names. A GRN
 * is every row with its grn_No; the GRN-wide fields repeat on each row. There is no transaction
 * number: AAHAR gives each request its own and returns it in the response.
 *
 * Every field but MRP is required (the user, 2026-12-24), checked by the service, not here: it
 * refuses a row missing one, naming it, and lists the GRN on ERP GRN errors. A Super Admin may
 * let the ERP leave out any but location, part_item_code, transaction_qty and grn_No, which
 * stock cannot move without. Those left out default: flag 0 (goods in),
 * batch "*", no expiry, date = when it came, item name and HSN code from the Item master.
 */
export class ErpGrnRowDto {
  @ApiPropertyOptional({
    description:
      'The AAHAR location: its code, or its name. The GRN goes to its Main Store. Needed to ' +
      'move stock.',
    example: 'BLK',
  })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @ApiPropertyOptional({
    description: 'The AAHAR item code. Needed to move stock.',
    example: 'FNB01921',
  })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  part_item_code?: string;

  @ApiPropertyOptional({
    description: 'Left out: the Item master’s name.',
    example: 'Kinley Water - 1000 Ml',
  })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  item_name?: string;

  @ApiPropertyOptional({
    description: 'Quantity sent, in the item’s unit. Needed to move stock.',
    example: '5',
  })
  @AsNumber()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @IsPositive()
  transaction_qty?: number;

  @ApiPropertyOptional({ example: 'No.' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  UOM?: string;

  @ApiPropertyOptional({ description: 'Left out: the Item master’s HSN code.', example: '998313' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(20)
  'HSN No'?: string;

  @ApiPropertyOptional({
    description:
      'When the goods moved. With no time zone it is India time. Left out: when AAHAR received it.',
    example: '2026-10-26 15:50:00',
  })
  @AsText()
  @IsOptional()
  @IsDateString()
  date?: string;

  @ApiPropertyOptional({ example: '9.80' })
  @AsNumber()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  'Unit Rate'?: number;

  @ApiPropertyOptional({ example: '15' })
  @AsNumber()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  MRP?: number;

  @ApiPropertyOptional({ example: 'IGST@18%' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  'Tax Rate'?: string;

  @ApiPropertyOptional({ example: '0' })
  @AsNumber()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  'Discount/Extra Charges'?: number;

  @ApiPropertyOptional({ example: '9.257' })
  @AsNumber()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  'Total Value'?: number;

  @ApiPropertyOptional({ example: 'M030634' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  issued_by?: string;

  @ApiPropertyOptional({ example: '392851' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  purchase_order?: string;

  @ApiPropertyOptional({ example: '918590' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  requisition?: string;

  @ApiPropertyOptional({
    description:
      'The ERP’s GRN number. Sent again, its rows are added to that GRN. Needed to move stock.',
    example: '12344',
  })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  grn_No?: string;

  @ApiPropertyOptional({ description: 'The vendor code.', example: 'CAGR0008' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  supplier?: string;

  @ApiPropertyOptional({ description: 'Left out: "*", no batch.', example: '*' })
  @AsText()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  batch?: string;

  @ApiPropertyOptional({
    description: 'Left out: the batch has no expiry.',
    example: '2027-10-26 15:50:00',
  })
  @AsText()
  @IsOptional()
  @IsDateString()
  expiry_date?: string;

  @ApiPropertyOptional({
    description:
      '0 = goods in (adds to the store), 1 = return to vendor (takes what the Main Store holds of ' +
      'the batch; the rest is owed until the batch comes back). Left out: 0.',
    enum: [0, 1],
    example: 0,
  })
  @AsNumber()
  @IsOptional()
  @IsIn([0, 1])
  flag?: 0 | 1;
}

/** Without these no stock can move: always needed, whatever the setting says. */
export const KEY_GRN_FIELDS = ['location', 'part_item_code', 'transaction_qty', 'grn_No'] as const;

/** The fields a Super Admin may make required (ErpGrnSetting), in the ERP sample's order. */
export const OPTIONAL_GRN_FIELDS = [
  'item_name',
  'UOM',
  'HSN No',
  'date',
  'Unit Rate',
  'MRP',
  'Tax Rate',
  'Discount/Extra Charges',
  'Total Value',
  'issued_by',
  'purchase_order',
  'requisition',
  'supplier',
  'batch',
  'expiry_date',
  'flag',
] as const;

export type OptionalGrnField = (typeof OPTIONAL_GRN_FIELDS)[number];

/** Which of the optional fields the ERP must send after all. */
export class ErpGrnSettingsDto {
  @ApiProperty({ enum: OPTIONAL_GRN_FIELDS, example: ['batch', 'expiry_date'], isArray: true })
  @IsArray()
  @ArrayUnique()
  @IsIn(OPTIONAL_GRN_FIELDS, { each: true })
  requiredFields!: OptionalGrnField[];
}

/**
 * What the store team fills in on a received GRN row: only what the ERP left blank (the user,
 * 2026-12-09). Batch and expiry only on goods in not yet scanned; their stock moves with them.
 */
export class FillGrnRowDto extends PickType(ErpGrnRowDto, [
  'UOM',
  'HSN No',
  'Unit Rate',
  'MRP',
  'Tax Rate',
  'Discount/Extra Charges',
  'Total Value',
  'issued_by',
  'purchase_order',
  'requisition',
  'supplier',
  'batch',
  'expiry_date',
] as const) {}

/** What the barcode gun read off a pack of a goods-in, and the item when the GRN asks which. */
export class ScanGrnBatchDto {
  @ApiProperty({
    description: 'What the gun typed: a GS1 barcode, or the batch number typed by hand.',
    example: '(01)08901234567890(17)271026(10)B-201',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  code!: string;

  @ApiPropertyOptional({ description: 'The item, when the batch is on two items of the GRN.' })
  @IsOptional()
  @IsUUID()
  itemId?: string;
}

/** Pauses (false) or resumes (true) a waiting reverse's automatic rerun. */
export class SetGrnEntryRerunDto {
  @ApiProperty({ example: false })
  @IsBoolean()
  active!: boolean;
}

/** Why a waiting reverse is closed: what became of the stock still owed to the vendor. */
export const CLOSE_REASONS = {
  COUNT_MISMATCH: 'Stock count was wrong',
  ERP_ERROR: 'ERP entry was wrong',
  OTHER: 'Other',
  SOLD: 'Sold or used',
  WASTED: 'Wasted or damaged',
} as const;

export type CloseReason = keyof typeof CLOSE_REASONS;

/** Closes a waiting reverse; the service asks for the reason in plain words if it is missing. */
export class CloseGrnEntryDto {
  @ApiPropertyOptional({ enum: Object.keys(CLOSE_REASONS), example: 'SOLD' })
  @IsOptional()
  @IsIn(Object.keys(CLOSE_REASONS))
  reason?: CloseReason;

  @ApiPropertyOptional({
    description: 'More about it; needed for OTHER.',
    example: 'Sold at the café before the return came',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** The ERP asks how much of a batch a location's Main Store holds, before it sends a return. */
export class ErpStockQueryDto {
  @ApiProperty({ description: 'The AAHAR location code (or name).', example: '21' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  location!: string;

  @ApiProperty({ example: 'ITM0004' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  part_item_code!: string;

  @ApiProperty({ example: 'B-201' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  batch!: string;
}

/** A page of GRNs (not rows). `search` matches the GRN number. */
export class ListGrnEntriesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: GrnEntryStatus })
  @IsEnum(GrnEntryStatus)
  @IsOptional()
  status?: GrnEntryStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  hospitalId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  storeId?: string;

  @ApiPropertyOptional({
    description: 'Only GRNs verified at or after this time (ISO 8601).',
    example: '2026-10-28T11:00:00+05:30',
  })
  @IsDateString()
  @IsOptional()
  verifiedSince?: string;

  @ApiPropertyOptional({
    description: 'Received on or after this day (India).',
    example: '2026-11-01',
  })
  @IsDateString()
  @IsOptional()
  receivedFrom?: string;

  @ApiPropertyOptional({
    description: 'Received on or before this day (India).',
    example: '2026-11-30',
  })
  @IsDateString()
  @IsOptional()
  receivedTo?: string;
}

/** A page of refused GRNs (ERP GRN errors), newest first. `search` matches the GRN number. */
export class ListGrnRefusalsQueryDto extends OmitType(ListGrnEntriesQueryDto, [
  'status',
  'storeId',
  'verifiedSince',
] as const) {}
