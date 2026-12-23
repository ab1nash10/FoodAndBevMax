import { UserStatus } from '@prisma/client';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OPERATOR_ACCESS } from '../../common/operator-roles';
import { CodeCase, DisplayName } from '../../common/display-name.decorator';

export class CreateUserDto {
  @ApiProperty({ example: 'EMP001' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(50)
  @CodeCase()
  employeeCode!: string;

  @ApiProperty({ example: 'John Doe' })
  @IsNotEmpty()
  @IsString()
  @MaxLength(120)
  @DisplayName()
  name!: string;

  @ApiProperty({ example: '9999999999' })
  @Matches(/^\d{10}$/)
  mobile!: string;

  @ApiProperty({ example: 'john@test.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({
    description:
      'Every role the user holds. At most one of them an operator role (Delivery, Kitchen or POS Operator).',
    type: [String],
  })
  @ArrayMaxSize(20)
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsArray()
  @IsUUID(undefined, { each: true })
  roleIds!: string[];

  @ApiPropertyOptional({
    description:
      'With an operator role beside another role: the one location they work at as an operator (one of their locations).',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  operatorHospitalId?: string | null;

  @ApiPropertyOptional({
    description:
      "The operator's access ticks: every one of them they should hold (codes from OPERATOR_ACCESS); left out keeps them.",
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(OPERATOR_ACCESS, { each: true })
  access?: string[];

  @ApiPropertyOptional({ example: 'Store Manager' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  designation?: string;

  @ApiPropertyOptional({ description: 'Path returned by the avatar upload endpoint.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  // Rendered as an image source: the upload path or https, never javascript: or data: URLs.
  @Matches(/^(\/(?!\/)|https:\/\/)/, { message: 'avatarUrl must be a relative path or https URL' })
  avatarUrl?: string;

  @ApiPropertyOptional({
    description:
      'Locations (hospitals) this user may operate in. A SINGLE-scope role requires exactly one; a MULTI-scope role requires at least one; an ALL-scope role ignores this.',
    type: [String],
  })
  @IsOptional()
  @ArrayMaxSize(500)
  @IsArray()
  @IsUUID(undefined, { each: true })
  hospitalIds?: string[];

  @ApiPropertyOptional({ enum: UserStatus })
  @IsEnum(UserStatus)
  @IsOptional()
  status?: UserStatus;
}
