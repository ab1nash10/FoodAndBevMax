import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, test } from 'vitest';
import { CreateItemCategoryDto } from './create-item-category.dto';

const failing = <T extends object>(dto: new () => T, body: Record<string, unknown>) =>
  validateSync(plainToInstance(dto, body)).map((error) => error.property);

describe('item category fields', () => {
  test('a name needs at least one letter or number', () => {
    expect(failing(CreateItemCategoryDto, { categoryName: 'Hot Beverages' })).toEqual([]);
    expect(failing(CreateItemCategoryDto, { categoryName: '--- !' })).toEqual(['categoryName']);
    expect(failing(CreateItemCategoryDto, { categoryName: '' })).toEqual(['categoryName']);
  });
});
