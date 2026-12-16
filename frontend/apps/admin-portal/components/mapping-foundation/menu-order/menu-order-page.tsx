'use client';

import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  ChevronsUp,
  GripVertical,
  Loader2,
  Move,
} from 'lucide-react';
import Link from 'next/link';
import { type DragEvent, useId, useState } from 'react';
import type { MenuArrangement } from '@aahar/api-client';
import { useAuth } from '@/components/auth-provider';
import { AppPageHeader, RecordAvatar } from '@/components/design-system';
import { getLocationTitle, useLocationContext } from '@/components/location-context';
import { LoadError, SetupNotice, useLocationName } from '@/components/location-empty-states';
import { useRestaurantOptions } from '@/components/mapping-foundation/restaurant-menus/restaurant-menus-page';
import { useToast } from '@/components/toast-provider';
import { Label, Panel, Select, Skeleton } from '@/components/ui';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';

/** Moves the entry at `from` to `to`, shifting the ones between. */
function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [entry] = next.splice(from, 1);
  next.splice(to, 0, entry!);
  return next;
}

const saveKey = ['menu-order-save'];

type Categories = MenuArrangement['categories'];

/** The order a menu is in, to tell whether a drag changed it. */
const orderOf = (categories: Categories) =>
  categories
    .map((entry) => [entry.categoryId, ...entry.items.map((item) => item.id)].join())
    .join('|');

/** To the top, up and down, as on Arrange categories: the drag's stand-in on touch and keyboard. */
function MoveButtons({
  index,
  last,
  name,
  onMove,
}: Readonly<{ index: number; last: number; name: string; onMove: (to: number) => void }>) {
  return (
    <span className="flex shrink-0 items-center gap-0.5 rounded-xl border border-ds-border bg-ds-subtle/70 p-0.5">
      {[
        { disabled: index === 0, icon: ChevronsUp, label: 'to the top', to: 0 },
        { disabled: index === 0, icon: ArrowUp, label: 'up', to: index - 1 },
        { disabled: index >= last, icon: ArrowDown, label: 'down', to: index + 1 },
      ].map((action) => (
        <button
          aria-label={`Move ${name} ${action.label}`}
          className="grid h-8 w-8 place-items-center rounded-lg text-ds-text-3 transition duration-150 hover:bg-ds-surface hover:text-ds-primary hover:shadow-xs disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:shadow-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary pointer-coarse:h-10 pointer-coarse:w-10"
          disabled={action.disabled}
          key={action.label}
          onClick={() => onMove(action.to)}
          type="button"
        >
          <action.icon aria-hidden="true" className="h-4 w-4" />
        </button>
      ))}
    </span>
  );
}

const grip = (
  <GripVertical
    aria-hidden="true"
    className="h-4 w-4 shrink-0 cursor-grab text-ds-muted transition-colors duration-150 group-hover/row:text-ds-primary pointer-coarse:hidden"
  />
);

/** The row being dragged: lifted, ringed in blue. */
const lifted = 'border-ds-primary opacity-80 shadow-card-hover ring-2 ring-ds-primary/25';

/**
 * The order guests see a restaurant's menu in, on the kiosk, the QR order page and the till
 * (2026-12-09): its categories, and the items in each. Every move is saved at once.
 */
export function MenuOrderPageClient() {
  const { hasPermission } = useAuth();
  const { scopedHospitalId } = useLocationContext();
  const locationName = useLocationName();
  const canEdit = hasPermission('RESTAURANT_MENU_UPDATE');
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const pickerId = useId();
  const [picked, setPicked] = useState('');
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  // The moves not yet all saved: shown at once, so quick clicks never jump back.
  const [draft, setDraft] = useState<MenuArrangement | null>(null);
  // A drag under way: its list (null: the categories; else the items of the category at that
  // place), where the dragged row is now, and the order it started from. Saved once, on drop.
  const [drag, setDrag] = useState<{
    index: number;
    list: number | null;
    start: Categories;
  } | null>(null);
  const [dragged, setDragged] = useState<Categories | null>(null);

  const restaurantsQuery = useRestaurantOptions(scopedHospitalId);
  const restaurants = restaurantsQuery.data ?? [];
  // A different location in the top bar has other restaurants: its first is picked.
  const restaurantId = restaurants.some((restaurant) => restaurant.id === picked)
    ? picked
    : (restaurants[0]?.id ?? '');
  const arrangementQuery = useQuery({
    enabled: Boolean(restaurantId),
    queryFn: async () => (await organizationApi.getMenuArrangement(restaurantId)).data,
    queryKey: queryKeys.restaurantMenus('arrangement', restaurantId),
  });
  const saving = useIsMutating({ mutationKey: saveKey }) > 0;
  const shown = draft?.restaurantId === restaurantId ? draft : arrangementQuery.data;

  const saveMutation = useMutation({
    mutationFn: (next: MenuArrangement) =>
      organizationApi.arrangeMenu({
        categoryIds: next.categories.flatMap((category) =>
          category.categoryId ? [category.categoryId] : [],
        ),
        menuIds: next.categories.flatMap((category) => category.items.map((item) => item.id)),
        restaurantId: next.restaurantId,
      }),
    mutationKey: saveKey,
    onError(error) {
      showToast({
        description: getApiErrorMessage(error),
        title: 'Menu order was not saved',
        variant: 'error',
      });
    },
    onSettled(response, error, next) {
      const key = queryKeys.restaurantMenus('arrangement', next.restaurantId);

      if (response) queryClient.setQueryData(key, response.data);
      if (error) void queryClient.invalidateQueries({ queryKey: key });
      // The last save of a run of moves: the saved order takes over again.
      if (queryClient.isMutating({ mutationKey: saveKey }) <= 1) setDraft(null);
    },
    // One save at a time, in the order the moves were made.
    scope: { id: 'menu-order' },
  });

  function save(categories: MenuArrangement['categories']) {
    const next = { categories, restaurantId };

    setDraft(next);
    saveMutation.mutate(next);
  }

  function toggle(key: string) {
    setOpened((current) => {
      const next = new Set(current);

      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  const categories = dragged ?? shown?.categories ?? [];

  /** Moves a category, or an item within the category at place `list`, from `from` to `to`. */
  function moved(list: number | null, from: number, to: number): Categories {
    return list === null
      ? move(categories, from, to)
      : categories.map((entry, place) =>
          place === list ? { ...entry, items: move(entry.items, from, to) } : entry,
        );
  }

  function dragStart(event: DragEvent, list: number | null, index: number) {
    event.dataTransfer.effectAllowed = 'move';
    setDrag({ index, list, start: categories });
    setDragged(categories);
  }

  function dragOver(event: DragEvent, list: number | null, index: number) {
    // Another list's drag passes on: a category dragged over an open category's items.
    if (!drag || drag.list !== list) return;
    event.preventDefault();
    event.stopPropagation();
    if (drag.index === index) return;
    setDragged(moved(list, drag.index, index));
    setDrag({ ...drag, index });
  }

  function dragEnd() {
    if (drag && dragged && orderOf(dragged) !== orderOf(drag.start)) save(dragged);
    setDrag(null);
    setDragged(null);
  }
  // Entries with no category always come last, so they are not moved.
  const movable = categories.filter((category) => category.categoryId !== null).length;
  const loading = restaurantsQuery.isLoading || (Boolean(restaurantId) && !shown);

  return (
    <section className="space-y-4">
      <AppPageHeader
        description="The order guests see a restaurant's menu in, on the kiosk, the QR order page and the till."
        title="Menu order"
      />

      {restaurantsQuery.data?.length === 0 ? (
        <SetupNotice href="/masters/restaurants/new" linkLabel="Create a restaurant">
          {locationName ? `${locationName} has no restaurant yet` : 'There is no restaurant yet'},
          so there is no menu to arrange.
        </SetupNotice>
      ) : null}

      <Panel className="overflow-hidden">
        {/* The blue band of the brand's dialogs: what is being arranged, and whether it is saved. */}
        <div className="space-y-3 bg-linear-to-r from-ds-primary to-[#1a66c2] px-4 py-4 text-white sm:px-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="w-full max-w-sm [&>*+*]:mt-2">
              <Label className="text-white" htmlFor={pickerId}>
                Restaurant
              </Label>
              <Select
                className="border-white/40 shadow-[0_8px_20px_-12px_rgb(0_0_0/0.5)]"
                disabled={restaurants.length === 0}
                id={pickerId}
                onChange={(event) => setPicked(event.target.value)}
                value={restaurantId}
              >
                {restaurants.map((restaurant) => (
                  <option key={restaurant.id} value={restaurant.id}>
                    {scopedHospitalId
                      ? restaurant.restaurantName
                      : `${restaurant.restaurantName} · ${getLocationTitle(restaurant.hospital)}`}
                  </option>
                ))}
              </Select>
            </div>
            <p
              aria-live="polite"
              className={cn(
                'flex items-center gap-1.5 text-[12.5px] font-semibold',
                (saving || saveMutation.isSuccess) &&
                  'rounded-full bg-white/15 px-3 py-1.5 ring-1 ring-white/25',
              )}
              role="status"
            >
              {saving ? (
                <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
              ) : saveMutation.isSuccess ? (
                <Check aria-hidden="true" className="h-3.5 w-3.5" />
              ) : null}
              {saving ? 'Saving…' : saveMutation.isSuccess ? 'Saved' : ''}
            </p>
          </div>
          <p className="flex items-start gap-2 text-[13px] text-white/85">
            <Move aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            {canEdit
              ? 'Drag a category into place, or use the arrows. Open a category to order its items the same way. Each move is saved at once.'
              : 'Open a category to see its items in order.'}
          </p>
        </div>

        <div className="p-4 sm:p-5">
          {restaurantsQuery.isError ? (
            <LoadError error={restaurantsQuery.error} />
          ) : arrangementQuery.isError && !shown ? (
            <LoadError error={arrangementQuery.error} />
          ) : loading ? (
            <div className="space-y-2.5">
              {[0, 1, 2, 3].map((key) => (
                <Skeleton className="h-15 rounded-2xl" key={key} />
              ))}
            </div>
          ) : restaurantId && categories.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-ds-border px-4 py-8 text-center text-[13px] text-ds-muted">
              Nothing is on this restaurant&apos;s menu yet. Add items on{' '}
              <Link
                className="font-semibold text-ds-primary underline-offset-2 hover:underline"
                href="/masters/restaurant-menus"
              >
                Restaurant menus
              </Link>
              .
            </p>
          ) : (
            <ol aria-label="Category order" className="space-y-2.5">
              {categories.map((category, index) => {
                const key = category.categoryId ?? '';
                const isOpen = opened.has(key);
                const fixed = category.categoryId === null;

                // The entry with no category stays last: no grip, no arrows, nothing drops on it.
                const sortable = canEdit && !fixed;

                return (
                  <li
                    className={cn(
                      'rounded-2xl border bg-ds-surface shadow-xs transition-[border-color,box-shadow,opacity] duration-150',
                      drag?.list === null && drag.index === index
                        ? lifted
                        : isOpen
                          ? 'border-ds-primary-border shadow-card'
                          : 'border-ds-border hover:border-ds-primary-border hover:shadow-card-hover',
                    )}
                    key={key}
                    onDragOver={sortable ? (event) => dragOver(event, null, index) : undefined}
                  >
                    <div
                      className="group/row flex items-center gap-3 px-3 py-2.5"
                      draggable={sortable}
                      onDragEnd={sortable ? dragEnd : undefined}
                      onDragStart={sortable ? (event) => dragStart(event, null, index) : undefined}
                    >
                      {sortable ? grip : null}
                      <button
                        aria-expanded={isOpen}
                        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-0.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ds-primary"
                        onClick={() => toggle(key)}
                        type="button"
                      >
                        <span
                          className={cn(
                            'grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors duration-150',
                            isOpen
                              ? 'bg-ds-primary text-white'
                              : 'bg-ds-subtle text-ds-text-3 group-hover/row:bg-ds-primary-soft group-hover/row:text-ds-primary',
                          )}
                        >
                          <ChevronRight
                            aria-hidden="true"
                            className={cn(
                              'h-4 w-4 transition-transform duration-150',
                              isOpen && 'rotate-90',
                            )}
                          />
                        </span>
                        <span className="grid h-7 min-w-7 shrink-0 place-items-center rounded-full bg-ds-primary-soft px-1.5 text-[12px] font-bold text-ds-primary tabular-nums">
                          {index + 1}
                        </span>
                        <RecordAvatar name={category.categoryName} />
                        <span className="truncate text-[15px] font-bold tracking-[-0.01em] text-ds-text">
                          {category.categoryName}
                        </span>
                        <span className="shrink-0 rounded-full bg-ds-subtle px-2.5 py-0.5 text-[11.5px] font-semibold text-ds-text-3">
                          {category.items.length} {category.items.length === 1 ? 'item' : 'items'}
                        </span>
                      </button>
                      {sortable ? (
                        <MoveButtons
                          index={index}
                          last={movable - 1}
                          name={category.categoryName}
                          onMove={(to) => save(moved(null, index, to))}
                        />
                      ) : null}
                    </div>
                    {isOpen ? (
                      <ol
                        aria-label={`${category.categoryName} items`}
                        className="space-y-1.5 rounded-b-2xl border-t border-ds-border bg-ds-subtle/60 py-3 pl-6 pr-3 sm:pl-12"
                      >
                        {category.items.map((item, itemIndex) => (
                          <li
                            className={cn(
                              'group/row flex items-center gap-3 rounded-xl border bg-ds-surface px-2.5 py-1.5 shadow-xs transition-[border-color,box-shadow,opacity] duration-150',
                              drag?.list === index && drag.index === itemIndex
                                ? lifted
                                : 'border-ds-border hover:border-ds-primary-border hover:shadow-card',
                            )}
                            draggable={canEdit}
                            key={item.id}
                            onDragEnd={canEdit ? dragEnd : undefined}
                            onDragOver={
                              canEdit ? (event) => dragOver(event, index, itemIndex) : undefined
                            }
                            onDragStart={
                              canEdit ? (event) => dragStart(event, index, itemIndex) : undefined
                            }
                          >
                            {canEdit ? grip : null}
                            <span className="grid h-6 min-w-6 shrink-0 place-items-center rounded-full bg-ds-subtle px-1 text-[11px] font-semibold text-ds-text-3 tabular-nums">
                              {itemIndex + 1}
                            </span>
                            <RecordAvatar name={item.itemName} size="sm" />
                            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ds-text">
                              {item.itemName}
                            </span>
                            {item.isActive && item.isAvailable ? null : (
                              <span
                                className={cn(
                                  'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold',
                                  item.isActive
                                    ? 'bg-ds-status-pending-bg text-ds-status-pending-fg'
                                    : 'bg-ds-subtle text-ds-muted',
                                )}
                              >
                                {item.isActive ? 'Not available' : 'Inactive'}
                              </span>
                            )}
                            {canEdit ? (
                              <MoveButtons
                                index={itemIndex}
                                last={category.items.length - 1}
                                name={item.itemName}
                                onMove={(to) => save(moved(index, itemIndex, to))}
                              />
                            ) : null}
                          </li>
                        ))}
                      </ol>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </Panel>
    </section>
  );
}
