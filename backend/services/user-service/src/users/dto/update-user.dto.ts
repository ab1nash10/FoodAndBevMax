import { UserStatus } from '@prisma/client';
import {
  ArrayMaxSize,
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
  ValidateIf,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { OPERATOR_ACCESS } from '../../common/operator-roles';
import { DisplayName } from '../../common/display-name.decorator';

// Left out = unchanged; null is checked like any value (only designation may be null).
const Optional = () => ValidateIf((_, value) => value !== undefined);

export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'John Doe' })
  @Optional()
  @IsNotEmpty()
  @IsString()
  @MaxLength(120)
  @DisplayName()
  name?: string;

  @ApiPropertyOptional({ example: '9999999999' })
  @Optional()
  @Matches(/^\d{10}$/)
  mobile?: string;

  @ApiPropertyOptional({ example: 'john@test.com' })
  @IsEmail()
  @Optional()
  email?: string;

  @ApiPropertyOptional({ enum: UserStatus })
  @IsEnum(UserStatus)
  @Optional()
  status?: UserStatus;

  @ApiPropertyOptional()
  @Optional()
  @IsUUID()
  roleId?: string;

  @ApiPropertyOptional({
    description:
      'Restaurant/POS, Delivery or Kitchen Operator, held beside the main role; null removes it, left out keeps it.',
    nullable: true,
  })
  @IsOptional()
  @IsUUID()
  operatorRoleId?: string | null;

  @ApiPropertyOptional({
    description:
      'With an operator role beside an admin role: the one location they work at as an operator (one of their locations).',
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

  @ApiPropertyOptional({ description: 'null clears it', example: 'Store Manager', nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  designation?: string | null;

  @ApiPropertyOptional({ description: 'Path returned by the avatar upload endpoint.' })
  @Optional()
  @IsString()
  @MaxLength(500)
  // Rendered as an image source: the upload path or https, never javascript: or data: URLs.
  @Matches(/^(\/(?!\/)|https:\/\/)/, { message: 'avatarUrl must be a relative path or https URL' })
  avatarUrl?: string;

  @ApiPropertyOptional({
    description: 'Replaces the locations this user may operate in.',
    type: [String],
  })
  @Optional()
  @ArrayMaxSize(500)
  @IsArray()
  @IsUUID(undefined, { each: true })
  hospitalIds?: string[];
}
