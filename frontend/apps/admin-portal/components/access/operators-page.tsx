'use client';

import { Button } from '@aahar/ui';
import type { AccessUser, UserStatus } from '@aahar/api-client';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Pencil, Plus, XCircle } from 'lucide-react';
import { useState } from 'react';
import { UserDialog } from '@/components/access/user-dialog';
import { useAuth } from '@/components/auth-provider';
import { ClearFiltersButton } from '@/components/clear-filters-button';
import { DataTable } from '@/components/data-table';
import {
  AppPageHeader,
  DateTimeCell,
  EmptyState,
  ListPager,
  RowAction,
  tableStyles,
} from '@/components/design-system';
import { FilterField, FiltersMenu, ListToolbar, RefreshButton } from '@/components/list-toolbar';
import { useLocationContext } from '@/components/location-context';
import { LoadError } from '@/components/location-empty-states';
import { Badge, Panel, Select } from '@/components/ui';
import { FilterSearch } from '@/components/ui-controls';
import { userApi } from '@/lib/api';
import { useListLimit } from '@/lib/list-limit';
import { queryKeys } from '@/lib/query-keys';
import {
  useOnScopeChange,
  useUrlNumberParam,
  useUrlParam,
  useUrlSearchParam,
} from '@/lib/use-url-state';

/** The people holding an operator role (POS, kitchen, delivery, inventory); admins are on /users. */
export function OperatorsPageClient() {
  const { hasPermission } = useAuth();
  // The server refuses the save without these, so the screen does not offer it.
  const canEdit = hasPermission('USER_UPDATE');
  const [editing, setEditing] = useState<AccessUser | null | undefined>(undefined);
  // Search, type, status and page live in the URL, as on every list.
  const [searchInput, setSearch, search] = useUrlSearchParam('q');
  const [typeFilter, setTypeFilter] = useUrlParam('type');
  const [statusFilter, setStatusFilter] = useUrlParam<'' | UserStatus>('status', '', [
    'ACTIVE',
    'DISABLED',
  ]);
  const [page, setPage] = useUrlNumberParam('page');
  const [limit, setLimit] = useListLimit(setPage, 25);
  const { isLoadingLocations, scopedHospitalId } = useLocationContext();

  useOnScopeChange(scopedHospitalId, isLoadingLocations, () => setPage(1));

  const operatorsQuery = useQuery({
    queryKey: queryKeys.accessUsers(
      'OPERATORS',
      search,
      scopedHospitalId ?? 'all',
      typeFilter,
      statusFilter,
      page,
      limit,
    ),
    queryFn: async () =>
      (
        await userApi.listUsers({
          group: 'OPERATORS',
          hospitalId: scopedHospitalId,
          limit,
          page,
          roleId: typeFilter || undefined,
          search,
          status: statusFilter || undefined,
        })
      ).data,
  });
  const rolesQuery = useQuery({
    queryKey: queryKeys.accessRoles(),
    queryFn: async () => (await userApi.listRoles({ limit: 100, page: 1 })).data,
  });
  const types = (rolesQuery.data?.items ?? []).filter((role) => role.isOperator);
  const operators = operatorsQuery.data?.items ?? [];
  const meta = operatorsQuery.data?.meta ?? { limit, page, total: 0, totalPages: 1 };
  const hasFilters = Boolean(searchInput || typeFilter || statusFilter);

  function changeFilter(apply: () => void) {
    apply();
    setPage(1);
  }

  function clearFilters() {
    changeFilter(() => {
      setSearch('');
      setTypeFilter('');
      setStatusFilter('');
    });
  }

  return (
    <section className="space-y-4">
      <AppPageHeader
        action={
          hasPermission('USER_CREATE') ? (
            <Button onClick={() => setEditing(null)} type="button">
              <Plus aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
              New Operator
            </Button>
          ) : undefined
        }
        count={operatorsQuery.data?.meta.total}
        description="Restaurant/POS, kitchen, delivery and inventory staff, each at one location."
        title="Operators"
      />
      <Panel className="overflow-hidden">
        <ListToolbar>
          <FilterSearch
            label="Search operators"
            onChange={(value) => changeFilter(() => setSearch(value))}
            placeholder="Name, email, mobile or code"
            value={searchInput}
          />
          <FiltersMenu activeCount={statusFilter ? 1 : 0}>
            <FilterField label="Status">
              <Select
                onChange={(event) =>
                  changeFilter(() => setStatusFilter(event.target.value as '' | UserStatus))
                }
                value={statusFilter}
              >
                <option value="">All</option>
                <option value="ACTIVE">Active</option>
                <option value="DISABLED">Disabled</option>
              </Select>
            </FilterField>
          </FiltersMenu>
          <RefreshButton onClick={() => void operatorsQuery.refetch()} />
          <ClearFiltersButton active={hasFilters} onClear={clearFilters} />
        </ListToolbar>
        <div className="border-b border-ds-divider p-3">
          <div className="max-w-xs">
            <FilterField label="Type">
              <Select
                onChange={(event) => changeFilter(() => setTypeFilter(event.target.value))}
                value={typeFilter}
              >
                <option value="">All</option>
                {types.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </Select>
            </FilterField>
          </div>
        </div>
        <DataTable
          className="min-w-[1000px]"
          columns={[
            {
              cell: (operator) => operator.name,
              cellClassName: tableStyles.title,
              header: 'Name',
              key: 'name',
            },
            {
              cell: (operator) => operator.email ?? '—',
              cellClassName: 'text-ds-text-2',
              header: 'Email',
              key: 'email',
            },
            {
              cell: (operator) => operator.mobile,
              cellClassName: 'text-ds-text-2',
              header: 'Mobile',
              key: 'mobile',
            },
            {
              cell: (operator) => operator.employeeCode,
              cellClassName: tableStyles.code,
              header: 'Code',
              key: 'code',
            },
            {
              // An admin who is also an operator (one sign-in, both screens): the admin role beside.
              cell: (operator) => {
                const admin = operator.roles.find((role) => !role.isOperator && !role.isAddOn);
                const types = operator.roles
                  .filter((role) => role !== admin)
                  .map((role) => role.name)
                  .join(', ');

                return admin ? (
                  <>
                    <span className="block">{types}</span>
                    <span className="block text-xs text-ds-muted">Also {admin.name}</span>
                  </>
                ) : (
                  types
                );
              },
              header: 'Type',
              key: 'type',
            },
            {
              // An admin who is also an operator operates at one location of theirs (2026-12-17).
              cell: (operator) => {
                const at = operator.hospitals.filter(
                  (hospital) => hospital.id === operator.operatorHospitalId,
                );
                const shown = (at.length ? at : operator.hospitals)
                  .map((hospital) => hospital.name)
                  .join(', ');

                return shown || <Badge variant="warning">None assigned</Badge>;
              },
              cellClassName: 'text-ds-text-2',
              header: 'Location',
              key: 'location',
            },
            {
              cell: (operator) => {
                const active = operator.status === 'ACTIVE';

                return (
                  <span
                    aria-label={active ? 'Active' : 'Disabled'}
                    className="inline-flex"
                    role="img"
                    title={active ? 'Active' : 'Disabled'}
                  >
                    {active ? (
                      <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-ds-status-ok-fg" />
                    ) : (
                      <XCircle aria-hidden="true" className="h-5 w-5 text-ds-status-bad-fg" />
                    )}
                  </span>
                );
              },
              header: 'Status',
              key: 'status',
            },
            {
              cell: (operator) =>
                operator.lastActiveAt ? (
                  <DateTimeCell value={operator.lastActiveAt} />
                ) : (
                  <span className="text-ds-muted">Signed out</span>
                ),
              header: 'Last active',
              key: 'lastActive',
            },
            {
              align: 'end',
              cell: (operator) =>
                canEdit ? (
                  <span className="flex justify-end">
                    <RowAction
                      icon={Pencil}
                      label={`Edit ${operator.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setEditing(operator);
                      }}
                      title="Edit"
                    />
                  </span>
                ) : null,
              className: 'pr-3',
              header: 'Actions',
              key: 'actions',
            },
          ]}
          loading={operatorsQuery.isLoading}
          placeholder={(colSpan) => (
            <tr>
              <td className="p-4" colSpan={colSpan}>
                {operatorsQuery.isError ? (
                  <div className="py-6">
                    <LoadError error={operatorsQuery.error} />
                  </div>
                ) : (
                  <EmptyState
                    action={
                      hasFilters ? (
                        <Button onClick={clearFilters} type="button" variant="outline">
                          Clear filters
                        </Button>
                      ) : undefined
                    }
                    description={
                      hasFilters
                        ? 'Try another name or clear the filters.'
                        : 'Add the first operator to give them access.'
                    }
                    title={hasFilters ? 'No operators match' : 'No operators found'}
                  />
                )}
              </td>
            </tr>
          )}
          rowKey={(operator) => operator.id}
          rows={operators}
        />
        <ListPager
          limit={meta.limit}
          noun="operator"
          onLimitChange={setLimit}
          onPageChange={setPage}
          page={meta.page}
          total={meta.total}
          totalPages={meta.totalPages}
        />
      </Panel>
      {editing !== undefined ? (
        <UserDialog
          access
          noun="operator"
          onClose={() => setEditing(undefined)}
          operatorRoles={types.filter((role) => role.isAddOn)}
          roles={types}
          user={editing}
        />
      ) : null}
    </section>
  );
}
