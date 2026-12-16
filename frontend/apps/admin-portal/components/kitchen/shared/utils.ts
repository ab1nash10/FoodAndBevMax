'use client';

import { useQuery } from '@tanstack/react-query';
import { organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

export const listLimit = 10;

const dateFormatter = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function formatDate(value: string | null | undefined): string {
  if (!value) {
    return '-';
  }

  return dateFormatter.format(new Date(value));
}

export { useMyLocations as useHospitals } from '@/components/location-context';

/**
 * The ready-made items mapped to a kitchen, one entry per item (an item mapped under several
 * categories is still one item to produce). New production and the kitchen tablet both read it:
 * one query, so its cached list always has the one shape.
 */
export function useMappedKitchenItems(kitchenId?: string) {
  return useQuery({
    enabled: Boolean(kitchenId),
    queryFn: async () => {
      const response = await organizationApi.listKitchenItems({
        isActive: true,
        kitchenId,
        limit: 100,
        sortBy: 'createdAt',
        sortOrder: 'asc',
      });

      // Live items are made to order, not posted as production (the server refuses them).
      return response.data.items.filter(
        (mapping, index, all) =>
          mapping.item.itemType === 'READYMADE' &&
          all.findIndex((other) => other.itemId === mapping.itemId) === index,
      );
    },
    queryKey: queryKeys.kitchenProductionItems(kitchenId),
  });
}

export function useKitchens(hospitalId?: string) {
  return useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () => {
      const response = await organizationApi.listKitchens({
        hospitalId,
        isActive: true,
        limit: 100,
        sortBy: 'kitchenName',
        sortOrder: 'asc',
      });

      return response.data.items;
    },
    // Master data: fresh 5 minutes, refreshed whenever a kitchen is edited.
    queryKey: queryKeys.kitchenOptions('kitchen', hospitalId),
  });
}
