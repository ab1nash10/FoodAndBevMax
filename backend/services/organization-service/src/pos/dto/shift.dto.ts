import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class OpenShiftDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiProperty({ description: 'Cash in the till when the shift starts.' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  openingCash!: number;
}

export class EndShiftDto {
  @ApiPropertyOptional({ description: 'Cash counted in the till, when someone counted it.' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  @IsOptional()
  countedCash?: number;

  @ApiProperty({
    description:
      'True hands the cash and stock over to the next cashier. False closes the counter for the day: the handover then waits for its review.',
  })
  @IsBoolean()
  handover!: boolean;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsString()
  @MaxLength(300)
  @IsOptional()
  note?: string;
}

export class EndShiftWithoutTillDto {
  @ApiPropertyOptional({ description: 'Cash counted, when someone counted it.' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10_000_000)
  @IsOptional()
  countedCash?: number;

  @ApiProperty({ description: 'Why it is ended without its till.', maxLength: 300 })
  @IsString()
  @IsNotEmpty({ message: 'Say why the shift is ended here.' })
  @MaxLength(300)
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  reason!: string;
}

export class HandoverWastageDto {
  @ApiProperty()
  @IsUUID()
  itemId!: string;

  @ApiProperty({
    description: 'The shift’s whole wastage of the item, stock already written off included.',
  })
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0)
  @Max(10_000_000)
  wastage!: number;
}

export class ApproveHandoverDto {
  @ApiProperty({ type: [HandoverWastageDto] })
  @IsArray()
  @ArrayMaxSize(1000)
  @ArrayUnique((row: HandoverWastageDto) => row.itemId)
  @ValidateNested({ each: true })
  @Type(() => HandoverWastageDto)
  rows!: HandoverWastageDto[];
}

export class CloseDayDto {
  @ApiProperty()
  @IsUUID()
  counterId!: string;

  @ApiPropertyOptional({ description: 'Business date (YYYY-MM-DD); today when omitted.' })
  @IsDateString()
  @IsOptional()
  date?: string;
}
