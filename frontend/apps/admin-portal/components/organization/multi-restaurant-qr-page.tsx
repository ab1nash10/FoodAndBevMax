'use client';

import type { MultiRestaurantQr } from '@aahar/api-client';
import { Button } from '@aahar/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, QrCode } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { DataTable } from '@/components/data-table';
import { RecordAvatar, RowAction, tableStyles } from '@/components/design-system';
import { useLocationContext } from '@/components/location-context';
import {
  EditMasterDialog,
  type EditMasterValues,
} from '@/components/organization/shared/edit-master-dialog';
import {
  PageHeader,
  PaginationControls,
  QueryState,
} from '@/components/organization/shared/list-controls';
import { getLocationDisplayName } from '@/components/organization/shared/locations';
import { MenuQrDialog } from '@/components/organization/shared/menu-qr-dialog';
import { CheckboxLine } from '@/components/organization/shared/form-controls';
import { QrZipButton } from '@/components/qr-zip-button';
import { useToast } from '@/components/toast-provider';
import { fetchAllPages } from '@/components/csv-import-export';
import { Panel } from '@/components/ui';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { withBasePath } from '@/lib/base-path';
import { useListLimit } from '@/lib/list-limit';
import { fetchQrOrigin } from '@/lib/qr-order';
import { queryKeys } from '@/lib/query-keys';
import { useUrlNumberParam } from '@/lib/use-url-state';
import { cn } from '@/lib/utils';

/** The address a multi-restaurant QR opens on a guest's phone. */
export const multiOrderUrl = (origin: string, id: string) =>
  `${origin}${withBasePath(`/order/multi/${id}`)}`;

const restaurantNames = (qr: MultiRestaurantQr, separator: string) =>
  qr.restaurants.map((restaurant) => restaurant.restaurantName).join(separator);

const listKey = ['multi-restaurant-qrs'] as const;

/**
 * One QR for several restaurants at a location (the user, 2026-12-23): scanned, the guest picks
 * dishes from any of them, pays once, and picks each restaurant's order up at its counter.
 */
export function MultiRestaurantQrPageClient() {
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('RESTAURANT_UPDATE');
  const { showToast } = useToast();
  const { scopedHospitalId, selectedLocation } = useLocationContext();
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage);
  const [editing, setEditing] = useState<MultiRestaurantQr | 'new' | null>(null);
  const [shown, setShown] = useState<MultiRestaurantQr | null>(null);
  // The restaurants ticked in the form; null: the QR's own (none for a new one).
  const [picked, setPicked] = useState<string[] | null>(null);
  const [pickError, setPickError] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());

  const listQuery = useQuery({
    queryFn: async () =>
      (
        await organizationApi.listMultiRestaurantQrs({
          hospitalId: scopedHospitalId,
          limit,
          page,
        })
      ).data,
    queryKey: [...listKey, scopedHospitalId ?? 'all', limit, page],
  });
  const editingHospitalId =
    editing === 'new' ? scopedHospitalId : editing ? editing.hospitalId : undefined;
  const restaurantsQuery = useQuery({
    enabled: Boolean(editingHospitalId),
    queryFn: async () =>
      (
        await organizationApi.listRestaurants({
          hospitalId: editingHospitalId,
          isActive: true,
          limit: 100,
          sortBy: 'restaurantName',
          sortOrder: 'asc',
        })
      ).data.items,
    queryKey: queryKeys.restaurants('multi-qr-picker', editingHospitalId ?? 'none'),
  });
  const items = listQuery.data?.items ?? [];
  const meta = listQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  const chosen = picked ?? (editing && editing !== 'new' ? editing.restaurantIds : []);
  const checkedRows = items.filter((row) => checked.has(row.id));
  const addBlocker = scopedHospitalId ? undefined : 'Choose a location at the top first';

  const saveMutation = useMutation({
    mutationFn: ({ isActive, name }: EditMasterValues) =>
      editing === 'new'
        ? organizationApi.createMultiRestaurantQr({
            hospitalId: scopedHospitalId ?? '',
            isActive,
            name,
            restaurantIds: chosen,
          })
        : organizationApi.updateMultiRestaurantQr((editing as MultiRestaurantQr).id, {
            isActive,
            name,
            restaurantIds: chosen,
          }),
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'QR was not saved',
        variant: 'error',
      });
    },
    onSuccess(response) {
      void queryClient.invalidateQueries({ queryKey: listKey });
      showToast({
        recordId: response.data.id,
        title: editing === 'new' ? `${response.data.name} added` : 'QR updated',
        variant: 'success',
      });
      close();
    },
  });

  function close() {
    setEditing(null);
    setPicked(null);
    setPickError(false);
  }

  async function multiCodes(rows: MultiRestaurantQr[]) {
    const origin = await fetchQrOrigin();

    return rows.map((row) => ({
      subtitle: restaurantNames(row, ' · '),
      title: row.name,
      url: multiOrderUrl(origin, row.id),
    }));
  }

  const toggle = (id: string) =>
    setPicked(chosen.includes(id) ? chosen.filter((kept) => kept !== id) : [...chosen, id]);

  return (
    <section className="space-y-5">
      <PageHeader
        action={
          <>
            <QrZipButton
              all={() =>
                fetchAllPages((qrPage) =>
                  organizationApi.listMultiRestaurantQrs({
                    hospitalId: scopedHospitalId,
                    limit: 100,
                    page: qrPage,
                  }),
                )
              }
              codes={multiCodes}
              ticked={checkedRows}
              zipName="multi-restaurant-qr-codes"
            />
            {canEdit ? (
              <Button
                disabled={Boolean(addBlocker)}
                onClick={() => setEditing('new')}
                title={addBlocker}
                type="button"
              >
                <Plus className="h-4 w-4" />
                New QR
              </Button>
            ) : null}
          </>
        }
        count={meta.total}
        icon={QrCode}
        subtitle="One QR for several restaurants: guests order from any of them, pay once, and pick each order up at its restaurant."
        title="Multi-restaurant QR"
      />
      <Panel className="overflow-hidden">
        <DataTable
          className="phone-cards min-w-160 table-fixed"
          columns={[
            {
              cell: (row) => (
                <span className="flex min-w-0 items-center gap-3">
                  <RecordAvatar name={row.name} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className={cn('truncate', tableStyles.title)}>{row.name}</span>
                    <span className={cn('truncate', tableStyles.code)}>
                      {getLocationDisplayName(row.hospital)}
                    </span>
                  </span>
                </span>
              ),
              className: 'w-[30%]',
              header: 'QR',
              key: 'name',
            },
            {
              cell: (row) => restaurantNames(row, ', '),
              cellClassName: 'text-ds-text-2',
              header: 'Restaurants',
              key: 'restaurants',
            },
            {
              cell: (row) => (row.isActive ? 'Active' : 'Inactive'),
              className: 'w-[14%]',
              header: 'Status',
              key: 'status',
            },
            {
              cell: (row) => (
                <span className="flex justify-end gap-1">
                  <RowAction
                    icon={QrCode}
                    label={`Menu and ordering QR for ${row.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setShown(row);
                    }}
                  />
                  {canEdit ? (
                    <RowAction
                      icon={Pencil}
                      label={`Edit ${row.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setEditing(row);
                      }}
                    />
                  ) : null}
                </span>
              ),
              cellClassName: 'pr-3',
              className: 'w-36',
              header: 'Actions',
              hideHeader: true,
              key: 'actions',
            },
          ]}
          placeholder={(colSpan) => (
            <QueryState
              colSpan={colSpan}
              error={listQuery.error}
              isError={listQuery.isError}
              isLoading={listQuery.isLoading}
              label="multi-restaurant QR codes"
            />
          )}
          rowKey={(row) => row.id}
          rows={items}
          selection={{
            checked,
            label: (row) => row.name,
            noun: 'QR codes',
            onChange: setChecked,
          }}
        />
        <PaginationControls
          limit={meta.limit}
          onLimitChange={setLimit}
          onPageChange={setPage}
          page={meta.page}
          total={meta.total}
          totalPages={meta.totalPages}
        />
      </Panel>
      {shown ? (
        <MenuQrDialog
          description={`Anyone can scan this code to order from ${restaurantNames(shown, ', ')} on their own phone, pay once by UPI and pick each order up at its restaurant.`}
          fileName={`multi-restaurant-${shown.id}-menu-qr`}
          getUrl={(origin) => multiOrderUrl(origin, shown.id)}
          id={shown.id}
          isLive={shown.isActive}
          linkNote="Anyone with this link can order from these restaurants, like scanning the QR."
          name={shown.name}
          onClose={() => setShown(null)}
          printNote={`Scan to order from ${restaurantNames(shown, ' · ')}`}
          steps="Point a phone camera at the code. Guests add dishes from any of the restaurants, pay once by UPI and collect each order at its counter."
        />
      ) : null}
      <EditMasterDialog
        asTyped
        isPending={saveMutation.isPending}
        location={
          editing === 'new'
            ? selectedLocation
              ? getLocationDisplayName(selectedLocation)
              : ''
            : editing
              ? getLocationDisplayName(editing.hospital)
              : ''
        }
        nameLabel="Name"
        onClose={close}
        onSave={(values) => {
          if (chosen.length < 2) {
            setPickError(true);
            return;
          }
          saveMutation.mutate(values);
        }}
        record={
          editing === 'new'
            ? { isActive: true, name: '' }
            : editing
              ? { isActive: editing.isActive, name: editing.name }
              : null
        }
        title={editing === 'new' ? 'New QR' : editing ? `Edit ${editing.name}` : ''}
      >
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-semibold text-ds-text">
            Restaurants <span className="text-ds-status-bad-fg">*</span>
          </legend>
          {restaurantsQuery.isLoading ? (
            <p className="text-sm text-ds-muted">Loading restaurants…</p>
          ) : (restaurantsQuery.data ?? []).length === 0 ? (
            <p className="text-sm text-ds-muted">No active restaurants at this location.</p>
          ) : (
            (restaurantsQuery.data ?? []).map((restaurant) => (
              <CheckboxLine
                input={
                  <input
                    checked={chosen.includes(restaurant.id)}
                    className="h-4 w-4"
                    onChange={() => toggle(restaurant.id)}
                    type="checkbox"
                  />
                }
                key={restaurant.id}
              >
                {restaurant.restaurantName}
              </CheckboxLine>
            ))
          )}
          {pickError && chosen.length < 2 ? (
            <p className="text-sm font-medium text-ds-status-bad-fg" role="alert">
              Pick at least two restaurants.
            </p>
          ) : null}
        </fieldset>
      </EditMasterDialog>
    </section>
  );
}
