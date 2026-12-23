import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RestaurantOrdersService } from './restaurant-orders.service';

const placedAt = new Date('2026-12-23T05:00:00Z');
const line = (itemName: string, preparationTimeMinutes: number | null) => ({
  itemName,
  quantity: 2,
  restaurantMenu: { preparationTimeMinutes },
});

describe('kitchen board', () => {
  const findMany =
    vi.fn<
      (args: {
        select: { lines: { where: unknown } };
        where: { lines: unknown; status: { in: string[] } };
      }) => Promise<unknown[]>
    >();
  const findKitchen = vi.fn();
  const service = new RestaurantOrdersService(
    {} as never,
    { kitchen: { findFirst: findKitchen }, restaurantOrder: { findMany } } as never,
  );

  beforeEach(() => {
    findKitchen.mockResolvedValue({ kitchenName: 'Main Kitchen' });
    findMany.mockResolvedValue([]);
  });

  it('gives each order its slowest dish’s preparation time, 10 minutes when none is set', async () => {
    findMany.mockResolvedValue(
      [[line('Tea', 5), line('Biryani', 25)], [line('Samosa', null)]].map((lines, index) => ({
        id: `o${index}`,
        lines,
        orderNumber: `000${index + 1}`,
        placedAt,
        restaurant: { restaurantName: 'Cafe' },
        status: 'PLACED',
      })),
    );

    const { orders } = await service.kitchenBoard('k1');

    expect(orders.map((order) => order.readyBy)).toEqual([
      '2026-12-23T05:25:00.000Z',
      '2026-12-23T05:10:00.000Z',
    ]);
    expect(orders[0]?.items).toEqual([
      { name: 'Tea', quantity: 2 },
      { name: 'Biryani', quantity: 2 },
    ]);
  });

  // The user, 2026-12-23: what was typed when ordering reaches the kitchen.
  it('carries the order instructions and each dish’s note', async () => {
    findMany.mockResolvedValue([
      {
        id: 'o1',
        instructions: 'Less spicy',
        lines: [
          { ...line('Tea', 5), note: 'No sugar' },
          { ...line('Samosa', 5), note: null },
        ],
        orderNumber: '0001',
        placedAt,
        restaurant: { restaurantName: 'Cafe' },
        status: 'PLACED',
      },
    ]);

    const [order] = (await service.kitchenBoard('k1')).orders;

    expect(order).toMatchObject({
      instructions: 'Less spicy',
      items: [
        { name: 'Tea', note: 'No sugar', quantity: 2 },
        { name: 'Samosa', quantity: 2 },
      ],
    });
  });

  it('asks only for this kitchen’s dishes on orders not yet handed over', async () => {
    await service.kitchenBoard('k1');

    const { select, where } = findMany.mock.calls.at(-1)![0];
    const ofKitchen = { restaurantMenu: { kitchenId: 'k1' } };

    expect(where.status.in).toEqual(['PLACED', 'PREPARING', 'READY']);
    expect(where.lines).toEqual({ some: ofKitchen });
    expect(select.lines.where).toEqual(ofKitchen);
  });

  it('is not found for a kitchen outside the caller’s locations', async () => {
    findKitchen.mockResolvedValue(null);

    await expect(service.kitchenBoard('k1')).rejects.toThrow('Kitchen not found');
  });
});
