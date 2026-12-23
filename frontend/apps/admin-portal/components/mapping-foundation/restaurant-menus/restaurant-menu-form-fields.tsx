'use client';

import { Button, cn } from '@aahar/ui';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Plus, X } from 'lucide-react';
import { useFieldArray, type UseFormReturn } from 'react-hook-form';
import type {
  Item,
  ItemCategory,
  ItemType,
  Restaurant,
  RestaurantMenu,
  RestaurantMenuPositionType,
} from '@aahar/api-client';
import { Field, FieldError, Input, Select } from '@/components/ui';
import {
  dayOfWeekValues,
  formatEnum,
  gstSlabs,
  positionTypeValues,
  serveAtOptions,
  type RestaurantMenuFormValues,
} from '@/components/mapping-foundation/restaurant-menus/shared';
import { fetchAllPages } from '@/components/csv-import-export';
import { organizationApi } from '@/lib/api';
import { Textarea } from '@/components/organization/shared/form-controls';
import { MultiSelectDropdown, TimeSelect, timeLabel, Toggle } from '@/components/ui-controls';

/** The usual windows a hospital restaurant sells in; one tap fills one in. */
const mealWindows = [
  { from: '07:00', label: 'Breakfast', to: '11:00' },
  { from: '12:00', label: 'Lunch', to: '15:00' },
  { from: '16:00', label: 'Evening snacks', to: '19:00' },
  { from: '19:00', label: 'Dinner', to: '23:00' },
] as const;

const itemTypes: Array<{ hint: string; label: string; value: ItemType }> = [
  { hint: 'Packaged, from a store', label: 'MRP', value: 'MRP' },
  { hint: 'Made ahead in a kitchen', label: 'Readymade', value: 'READYMADE' },
  { hint: 'Made to order in a kitchen', label: 'Live', value: 'LIVE' },
];

type BooleanField = 'isActive' | 'isAvailable' | 'isDiscountable' | 'isFeatured' | 'isGstInclusive';

function formatPositionType(value: RestaurantMenuPositionType): string {
  if (value === 'BEFORE_ITEM') {
    return 'Before Item';
  }

  if (value === 'AFTER_ITEM') {
    return 'After Item';
  }

  return formatEnum(value);
}

/** A store or kitchen already selling an item at this location, and under which category. */
interface MenuSource {
  categoryId: string;
  itemId: string;
  kitchenId: string | null;
  /** Store items: the MRP their newest GRN brought, the price a menu starts from. */
  lastMrp?: number | null;
  storeId: string | null;
}

/**
 * Where items are already sold from at the restaurant's location, to fill in the form: an item
 * picked for the first time there is mapped by the server as the menu item is saved. Also the
 * location's stores and kitchens to choose from.
 */
function useSources(hospitalId: string | undefined) {
  const enabled = Boolean(hospitalId);
  const query = (page: number) => ({ hospitalId, isActive: true, limit: 100, page });
  const mapped = useQuery({
    enabled,
    queryFn: async (): Promise<MenuSource[]> => {
      const [stores, kitchens] = await Promise.all([
        fetchAllPages((page) => organizationApi.listStoreItems(query(page))),
        fetchAllPages((page) => organizationApi.listKitchenItems(query(page))),
      ]);

      return [
        ...kitchens.map((mapping) => ({
          categoryId: mapping.category?.id ?? '',
          itemId: mapping.itemId,
          kitchenId: mapping.kitchenId,
          storeId: null,
        })),
        ...stores.map((mapping) => ({
          categoryId: mapping.category?.id ?? '',
          itemId: mapping.itemId,
          kitchenId: null,
          lastMrp: mapping.lastMrp,
          storeId: mapping.storeId,
        })),
      ];
    },
    queryKey: ['store-items', 'menu-source', hospitalId],
  });
  const stores = useQuery({
    enabled,
    queryFn: () => fetchAllPages((page) => organizationApi.listStores(query(page))),
    queryKey: ['stores', 'menu-source', hospitalId],
  });
  const kitchens = useQuery({
    enabled,
    queryFn: () => fetchAllPages((page) => organizationApi.listKitchens(query(page))),
    queryKey: ['kitchens', 'menu-source', hospitalId],
  });

  return {
    isLoading: mapped.isLoading || stores.isLoading || kitchens.isLoading,
    kitchens: kitchens.data ?? [],
    mapped: mapped.data ?? [],
    stores: stores.data ?? [],
  };
}

function SectionDivider({ children }: Readonly<{ children: string }>) {
  return (
    <div className="flex items-center gap-3 text-sm text-ds-muted">
      <span className="h-px flex-1 bg-ds-border" />
      {children}
      <span className="h-px flex-1 bg-ds-border" />
    </div>
  );
}

export function RestaurantMenuFormFields({
  categories,
  form,
  isEditing,
  items,
  menuItemCode,
  referenceMenus,
  restaurants,
}: Readonly<{
  categories: ItemCategory[] | undefined;
  form: UseFormReturn<RestaurantMenuFormValues>;
  isEditing: boolean;
  items: Item[] | undefined;
  /** The menu item's code when editing; a new one is generated on save. */
  menuItemCode?: string;
  referenceMenus: RestaurantMenu[] | undefined;
  restaurants: Restaurant[] | undefined;
}>) {
  const { errors } = form.formState;
  const times = useFieldArray({ control: form.control, name: 'availableTimes' });
  const values = form.watch();
  const shouldShowReferenceMenu =
    values.positionType === 'BEFORE_ITEM' || values.positionType === 'AFTER_ITEM';
  const hospitalId = restaurants?.find(
    (restaurant) => restaurant.id === values.restaurantId,
  )?.hospitalId;
  const sources = useSources(hospitalId);
  const item = items?.find((option) => option.id === values.itemId);
  // The restaurant may list an item once per category (the page passes its other entries).
  const onMenu = new Set(
    (referenceMenus ?? [])
      .filter((menu) => menu.restaurantId === values.restaurantId)
      .map((menu) => `${menu.itemId}|${menu.categoryId ?? ''}`),
  );
  const sourceValue = values.kitchenId
    ? `k:${values.kitchenId}`
    : values.storeId
      ? `s:${values.storeId}`
      : '';
  const isStoreItem = values.itemType === 'MRP';
  const sourceNoun = !values.itemType ? 'Store / Kitchen' : isStoreItem ? 'Store' : 'Kitchen';

  /** MRP is sold from a store; Readymade and Live are made in any kitchen (2026-12-23). */
  function sourcesFor(type: ItemType | '') {
    if (!type) return [];
    if (type === 'MRP') {
      return sources.stores.map(({ id, storeName }) => ({ label: storeName, value: `s:${id}` }));
    }
    return sources.kitchens.map(({ id, kitchenName }) => ({
      label: kitchenName,
      value: `k:${id}`,
    }));
  }

  const sourceOptions = sourcesFor(values.itemType);
  const legacySource =
    Boolean(sourceValue) &&
    !sources.isLoading &&
    !sourceOptions.some(({ value }) => value === sourceValue);

  /** Takes a "k:<kitchen>" or "s:<store>" option, or '' for none. */
  function chooseSource(value: string, itemId: string) {
    const [kind, id = ''] = value.split(':');

    set('kitchenId', kind === 'k' ? id : '');
    set('storeId', kind === 's' ? id : '');
    if (kind === 's') priceFrom(itemId, id);
  }

  /** The type decides stores or kitchens: keeps a source that still fits, else the only one. */
  function chooseType(type: ItemType | '', itemId: string, current: string) {
    const options = sourcesFor(type);
    const kept = options.find(({ value }) => value === current);

    set('itemType', type);
    chooseSource((kept ?? (options.length === 1 ? options[0] : undefined))?.value ?? '', itemId);
  }

  /** Fills the price from the store's MRP (the user, 2026-12-22); a price typed is kept. */
  function priceFrom(itemId: string, storeId: string) {
    const mrp = sources.mapped.find(
      (source) => source.itemId === itemId && source.storeId === storeId,
    )?.lastMrp;

    if (mrp != null) {
      if (!values.price) set('price', String(mrp));
      if (!values.roomPrice) set('roomPrice', String(mrp));
    }
  }

  function set<TName extends keyof RestaurantMenuFormValues>(
    name: TName,
    value: RestaurantMenuFormValues[TName],
  ) {
    // The page sets these errors itself, and one left behind would stop the next save.
    form.clearErrors(name);
    form.setValue(name, value as never, { shouldDirty: true, shouldValidate: true });
  }

  const windows = values.availableTimes ?? [];
  const allDay = windows.every((window) => !window.from && !window.to);

  function chip(label: string, hours: string, on: boolean, onClick: () => void) {
    return (
      <button
        aria-pressed={on}
        className={cn(
          'flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] transition',
          on
            ? 'border-ds-primary bg-ds-primary-soft text-ds-link'
            : 'border-ds-border text-ds-text-2 hover:bg-ds-subtle',
        )}
        key={label}
        onClick={onClick}
        type="button"
      >
        <span className="font-semibold">{label}</span>
        {hours ? <span className={on ? undefined : 'text-ds-muted'}>{hours}</span> : null}
      </button>
    );
  }

  function switchLine(label: string, name: BooleanField) {
    return (
      <label
        className="flex w-fit cursor-pointer items-center gap-3 text-sm font-semibold text-ds-text-2"
        key={name}
      >
        <Toggle ariaLabel={label} checked={values[name]} onChange={(next) => set(name, next)} />
        {label}
      </label>
    );
  }

  return (
    <div className="grid gap-4">
      <Field error={errors.restaurantId?.message} label="Restaurant" name="restaurant-id" required>
        <Select
          id="restaurant-id"
          onChange={(event) => {
            set('restaurantId', event.target.value);
            // Another restaurant may be at another location, with other mapped items.
            set('itemId', '');
            set('kitchenId', '');
            set('storeId', '');
            set('categoryId', '');
            set('itemType', '');
            set('referenceMenuId', '');
          }}
          value={values.restaurantId}
        >
          <option value="">Select restaurant</option>
          {restaurants?.map((restaurant) => (
            <option key={restaurant.id} value={restaurant.id}>
              {restaurant.restaurantName} (
              {restaurant.hospital?.hospitalName ?? restaurant.restaurantCode})
            </option>
          ))}
        </Select>
      </Field>
      <Field error={errors.itemId?.message} label="Food item" name="menu-item-id" required>
        <Select
          disabled={!values.restaurantId}
          id="menu-item-id"
          onChange={(event) => {
            const chosen = items?.find((option) => option.id === event.target.value);
            // Sold here already: the same store or kitchen and category, to change if wanted.
            const source = sources.mapped.find((option) => option.itemId === chosen?.id);

            set('itemId', chosen?.id ?? '');
            chooseType(
              chosen?.itemType ?? '',
              chosen?.id ?? '',
              source?.kitchenId
                ? `k:${source.kitchenId}`
                : source?.storeId
                  ? `s:${source.storeId}`
                  : '',
            );
            // Not the category it is already on this menu under: that would be a repeat.
            const repeat = onMenu.has(`${chosen?.id}|${source?.categoryId}`);
            set('categoryId', repeat ? '' : (source?.categoryId ?? ''));

            // Start from the item's own preparation time; the menu can change it.
            if (chosen?.preparationTimeMinutes != null && !values.preparationTimeMinutes) {
              set('preparationTimeMinutes', String(chosen.preparationTimeMinutes));
            }
          }}
          value={values.itemId}
        >
          <option value="">
            {!values.restaurantId
              ? 'Choose a restaurant first'
              : sources.isLoading
                ? 'Loading items…'
                : 'Select an item'}
          </option>
          {values.itemId && !item ? <option value={values.itemId}>Current item</option> : null}
          {items?.map((option) => (
            <option key={option.id} value={option.id}>
              {option.itemName}
            </option>
          ))}
        </Select>
      </Field>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-[13px] font-semibold text-ds-text-2">
          Item type <span className="text-ds-status-bad-fg">*</span>
        </legend>
        <div className="flex flex-col gap-2 sm:flex-row">
          {itemTypes.map(({ hint, label, value }) => {
            // Any type, once an item is picked (2026-12-23): the same item may be MRP on one menu
            // and Readymade or Live on another.
            const barred = !values.itemId;

            return (
              <label
                className={cn(
                  'flex flex-1 items-start gap-2.5 rounded-control-lg border px-3 py-2.5 transition',
                  values.itemType === value
                    ? 'border-ds-primary bg-ds-primary-soft'
                    : 'border-ds-border',
                  barred ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-ds-subtle',
                )}
                key={value}
              >
                <input
                  aria-describedby={`item-type-${value}`}
                  aria-label={label}
                  checked={values.itemType === value}
                  className="mt-0.5 h-4 w-4 accent-ds-primary"
                  disabled={barred}
                  name="item-type"
                  onChange={() => chooseType(value, values.itemId, sourceValue)}
                  type="radio"
                />
                <span className="grid">
                  <span className="text-sm font-semibold text-ds-text">{label}</span>
                  <span className="text-xs text-ds-muted" id={`item-type-${value}`}>
                    {hint}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
        <FieldError>{errors.itemType?.message}</FieldError>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field error={errors.kitchenId?.message} label={sourceNoun} name="source-id" required>
          <Select
            disabled={!values.itemType}
            id="source-id"
            onChange={(event) => chooseSource(event.target.value, values.itemId)}
            value={sourceValue}
          >
            <option value="">
              {!values.itemType
                ? 'Choose the item type first'
                : sourceOptions.length || sources.isLoading
                  ? `Select a ${sourceNoun.toLowerCase()}`
                  : `No ${sourceNoun.toLowerCase()} at this location`}
            </option>
            {legacySource ? <option value={sourceValue}>As saved before</option> : null}
            {sourceOptions.map(({ label, value }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field error={errors.categoryId?.message} label="Food category" name="category-id" required>
          <Select
            id="category-id"
            onChange={(event) => set('categoryId', event.target.value)}
            value={values.categoryId}
          >
            <option value="">Select category</option>
            {categories?.map((category) => (
              <option
                disabled={
                  category.id !== values.categoryId && onMenu.has(`${values.itemId}|${category.id}`)
                }
                key={category.id}
                value={category.id}
              >
                {category.categoryName}
                {onMenu.has(`${values.itemId}|${category.id}`) ? ' (already on menu)' : ''}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Menu item code" name="menu-item-code">
        <Input
          disabled
          id="menu-item-code"
          readOnly
          value={menuItemCode ?? 'Auto-generated after save'}
        />
      </Field>
      <Field error={errors.addOn?.message} label="Add-On" name="add-on">
        <Input id="add-on" {...form.register('addOn')} />
      </Field>

      <div className="grid gap-3.5 py-1">
        {switchLine('Available in QR', 'isAvailable')}
        {switchLine('Active', 'isActive')}
        {switchLine('Discountable', 'isDiscountable')}
        {switchLine('Featured on the kiosk', 'isFeatured')}
      </div>

      <Field
        error={errors.preparationTimeMinutes?.message}
        label="Preparation Time (In Minutes)"
        name="preparation-time"
      >
        <Input
          id="preparation-time"
          inputMode="numeric"
          min={0}
          type="number"
          {...form.register('preparationTimeMinutes')}
        />
      </Field>
      <Field error={errors.serves?.message} label="Serves (No. of People)" name="serves">
        <Input id="serves" inputMode="numeric" min={1} type="number" {...form.register('serves')} />
      </Field>
      <Field error={errors.accompaniments?.message} label="Accompaniments" name="accompaniments">
        <Textarea id="accompaniments" {...form.register('accompaniments')} />
      </Field>

      <SectionDivider>Availability</SectionDivider>
      <div className="grid gap-2">
        <p className="text-[13px] font-semibold text-ds-text-2">When it&apos;s on sale</p>
        <div className="flex flex-wrap gap-2">
          {chip('All day', '', allDay, () => times.replace([{ from: '', to: '' }]))}
          {mealWindows.map((meal) => {
            const at = windows.findIndex(
              (window) => window.from === meal.from && window.to === meal.to,
            );
            const empty = windows.findIndex((window) => !window.from && !window.to);

            return chip(
              meal.label,
              `${timeLabel(meal.from)} – ${timeLabel(meal.to)}`,
              at >= 0,
              () => {
                const window = { from: meal.from, to: meal.to };

                if (at >= 0 && windows.length === 1) times.replace([{ from: '', to: '' }]);
                else if (at >= 0) times.remove(at);
                else if (empty >= 0) times.update(empty, window);
                else times.append(window);
              },
            );
          })}
        </div>
      </div>
      {/* One row per window it is on sale in. */}
      <div className="grid gap-2">
        {times.fields.map((row, index) => {
          const label = (end: 'from' | 'to') =>
            index === 0 ? `Available ${end}` : `Available ${end}, time ${index + 1}`;
          const pick = (end: 'from' | 'to', time: string) =>
            form.setValue(`availableTimes.${index}.${end}`, time, {
              shouldDirty: true,
              shouldValidate: form.formState.isSubmitted,
            });
          const window = windows[index] ?? { from: '', to: '' };

          return (
            <div
              className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto] items-center gap-2"
              key={row.id}
            >
              <TimeSelect
                aria-label={label('from')}
                onChange={(time) => pick('from', time)}
                placeholder="From"
                value={window.from}
              />
              <ArrowRight aria-hidden="true" className="h-4 w-4 text-ds-muted" />
              <TimeSelect
                after={window.from || undefined}
                aria-label={label('to')}
                onChange={(time) => pick('to', time)}
                placeholder="To"
                value={window.to}
              />
              {times.fields.length > 1 ? (
                <Button
                  aria-label={`Remove time ${index + 1}`}
                  onClick={() => times.remove(index)}
                  type="button"
                  variant="ghost"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
      <FieldError>{errors.availableTimes?.message}</FieldError>
      <Button
        className="-mt-1 justify-self-start"
        onClick={() => times.append({ from: '', to: '' })}
        type="button"
        variant="outline"
      >
        <Plus aria-hidden="true" className="h-4 w-4" />
        Add time
      </Button>
      <p className="-mt-2 text-xs text-ds-muted">
        Tap a meal to add its hours, or pick your own. With no times it&apos;s on sale all day.
      </p>
      <Field error={errors.daysOfWeek?.message} label="Days of week" name="days-of-week">
        <MultiSelectDropdown
          id="days-of-week"
          onChange={(daysOfWeek) => set('daysOfWeek', daysOfWeek)}
          options={dayOfWeekValues.map((day) => ({ label: formatEnum(day), value: day }))}
          placeholder="Every day"
          value={values.daysOfWeek}
        />
      </Field>
      {/* A new menu item always goes last; only an edit can move it. */}
      {isEditing ? (
        <Field error={errors.positionType?.message} label="Position in menu" name="position-type">
          <Select
            id="position-type"
            onChange={(event) => {
              const positionType = event.target.value as RestaurantMenuPositionType | '';

              set('positionType', positionType);

              if (positionType !== 'BEFORE_ITEM' && positionType !== 'AFTER_ITEM') {
                set('referenceMenuId', '');
              }
            }}
            value={values.positionType}
          >
            <option value="">Keep current position</option>
            {positionTypeValues.map((positionType) => (
              <option key={positionType} value={positionType}>
                {formatPositionType(positionType)}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {isEditing && shouldShowReferenceMenu ? (
        <Field
          error={errors.referenceMenuId?.message}
          label="Reference item"
          name="reference-menu-id"
          required
        >
          <Select id="reference-menu-id" {...form.register('referenceMenuId')}>
            <option value="">Select menu item</option>
            {referenceMenus?.map((menu) => (
              <option key={menu.id} value={menu.id}>
                {menu.item.itemName} ({menu.item.itemCode})
              </option>
            ))}
          </Select>
        </Field>
      ) : null}

      <SectionDivider>Pricing</SectionDivider>
      <Field error={errors.gstPercent?.message} label="GST Slab" name="gst-percent">
        <Select id="gst-percent" {...form.register('gstPercent')}>
          {gstSlabs.map((slab) => (
            <option key={slab} value={String(slab)}>
              {slab}%
            </option>
          ))}
        </Select>
      </Field>
      {switchLine('GST Inclusive?', 'isGstInclusive')}
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-[13px] font-semibold text-ds-text-2">Serve at</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {serveAtOptions.map((option) => (
            <label
              className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ds-text-2"
              key={option.value}
            >
              <input
                checked={values.serveAt === option.value}
                className="h-4 w-4 accent-ds-primary"
                name="serve-at"
                onChange={() => set('serveAt', option.value)}
                type="radio"
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
      {values.serveAt !== 'ROOM' ? (
        <Field error={errors.price?.message} label="Price" name="price" required>
          <Input
            id="price"
            inputMode="decimal"
            min={0}
            step="0.01"
            type="number"
            {...form.register('price')}
          />
        </Field>
      ) : null}
      {values.serveAt !== 'COUNTER' ? (
        <Field error={errors.roomPrice?.message} label="In-Room Price" name="room-price" required>
          <Input
            id="room-price"
            inputMode="decimal"
            min={0}
            step="0.01"
            type="number"
            {...form.register('roomPrice')}
          />
        </Field>
      ) : null}
    </div>
  );
}
