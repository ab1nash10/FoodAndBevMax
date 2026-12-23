import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

// Digits, or several joined with | or , as Plutus takes them.
const CODE = /^\d{1,3}([|,]\d{1,3})*$/;
const message = 'Enter a number code, such as 1 or 10.';

export class PinelabsModeDto {
  @ApiProperty({ example: '10' })
  @Matches(/^\d{1,3}$/, { message: 'Enter a number code of up to 3 digits, such as 10.' })
  code!: string;

  @ApiProperty({ example: 'UPI Sale' })
  @IsString()
  @IsNotEmpty({ message: 'Give every payment method a name.' })
  @MaxLength(80)
  name!: string;
}

export class PaymentCodesDto {
  @ApiProperty({ example: '1' })
  @MaxLength(30)
  @Matches(CODE, { message })
  pinelabsCardCode!: string;

  @ApiProperty({ example: '10' })
  @MaxLength(30)
  @Matches(CODE, { message })
  pinelabsUpiCode!: string;

  @ApiProperty({ type: [PinelabsModeDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PinelabsModeDto)
  pinelabsModes!: PinelabsModeDto[];
}
