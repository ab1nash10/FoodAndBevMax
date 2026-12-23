'use client';

import { useQuery } from '@tanstack/react-query';
import { organizationApi } from '@/lib/api';
import { fetchAllPages } from '@/components/csv-import-export';
import { queryKeys } from '@/lib/query-keys';

function useStoreStock(storeId?: string) {
  return useQuery({
    enabled: Boolean(storeId),
    queryFn: async () => {
      // Every batch: the panel lists all the store has, not a first page of it.
      const batches = await fetchAllPages((page) =>
        organizationApi.listStockBalances({
          itemType: 'MRP',
          limit: 100,
          locationId: storeId,
          locationType: 'STORE',
          page,
          sortBy: 'expiryDate',
          sortOrder: 'asc',
        }),
      );

      return batches.filter((stock) => stock.availableQty > 0);
    },
    queryKey: queryKeys.transferStoreStock(storeId),
  });
}

/** A restaurant's ready-made leftovers, to pass on to another restaurant. */
function useRestaurantStock(restaurantId?: string) {
  return useQuery({
    enabled: Boolean(restaurantId),
    queryFn: async () => {
      const response = await organizationApi.listRestaurantStock({
        itemType: 'READYMADE',
        limit: 100,
        locationId: restaurantId,
        sortBy: 'lastUpdatedOn',
        sortOrder: 'desc',
      });

      return response.data.items.filter((stock) => stock.availableQty > 0);
    },
    queryKey: queryKeys.restaurantStock('transfer-source', restaurantId),
  });
}

/** What a store, or a restaurant with leftovers, has to send. */
export function useSourceStock(sourceType: 'RESTAURANT' | 'STORE', sourceId?: string) {
  const storeStock = useStoreStock(sourceType === 'STORE' ? sourceId : undefined);
  const restaurantStock = useRestaurantStock(sourceType === 'RESTAURANT' ? sourceId : undefined);

  return sourceType === 'RESTAURANT' ? restaurantStock : storeStock;
}
