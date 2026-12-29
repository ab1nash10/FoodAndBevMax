'use client';

import { useQuery } from '@tanstack/react-query';
import { fetchAllPages } from '@/components/csv-import-export';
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
 * The ready-made items of a location's open kitchens that are on a restaurant's menu there (no till
 * could sell another: the user, 2026-12-29), one entry per item: an item mapped under
 * several categories is still one item, and one of both kitchens is the Main Kitchen's.
 */
export function useReadymadeItems(hospitalId?: string) {
  return useQuery({
    enabled: Boolean(hospitalId),
    queryFn: async () => {
      // Live items are made to order, not posted as production (the server refuses them).
      const mappings = await fetchAllPages((page) =>
        organizationApi.listKitchenItems({
          hospitalId,
          isActive: true,
          itemType: 'READYMADE',
          limit: 100,
          onMenu: true,
          page,
          sortBy: 'createdAt',
          sortOrder: 'asc',
        }),
      );
      const byItem = new Map<string, (typeof mappings)[number]>();
      for (const mapping of mappings) {
        if (!mapping.kitchen.isActive) continue;
        if (!byItem.has(mapping.itemId) || /main kitchen/i.test(mapping.kitchen.kitchenName)) {
          byItem.set(mapping.itemId, mapping);
        }
      }
      return [...byItem.values()];
    },
    queryKey: queryKeys.kitchenProductionItems(hospitalId),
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
