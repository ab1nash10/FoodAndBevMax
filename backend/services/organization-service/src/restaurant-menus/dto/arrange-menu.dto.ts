import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';

export class MenuArrangementQueryDto {
  @ApiProperty()
  @IsUUID()
  restaurantId!: string;
}

/** The Menu order screen's save: the whole order, sent on every move. */
export class ArrangeMenuDto {
  @ApiProperty()
  @IsUUID()
  restaurantId!: string;

  @ApiProperty({
    description: 'The menu categories, in the order guests see them.',
    type: [String],
  })
  @IsArray()
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  categoryIds!: string[];

  @ApiProperty({
    description: "The menu's entries in order (each category's items in theirs).",
    type: [String],
  })
  @IsArray()
  @ArrayMaxSize(10000)
  @IsUUID(undefined, { each: true })
  menuIds!: string[];
}
