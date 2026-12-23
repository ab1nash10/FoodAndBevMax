'use client';

import { useBreadcrumbLabel } from '@/components/breadcrumbs';
import { useLocationContext } from '@/components/location-context';
import { useToast } from '@/components/toast-provider';
import { Field, Input, Select, Skeleton } from '@/components/ui';
import { getApiErrorMessage, organizationApi } from '@/lib/api';
import { recordHref } from '@/lib/navigation';
import type { LegalEntity, RestaurantInput } from '@aahar/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@aahar/ui';
import { BadgePercent, Clock3, Utensils } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ChangeEvent } from 'react';
import { useForm, type Path, type UseFormReturn } from 'react-hook-form';
import { SectionHeading } from '@/components/organization/shared/list-controls';
import {
  CheckboxLine,
  FormShell,
  FormWarning,
  ImageUploadField,
  SubmitButton,
} from '@/components/organization/shared/form-controls';
import { PhotoAdjust } from '@/components/organization/shared/photo-adjust';
import { applyValidationErrors } from '@/components/organization/shared/utils';
import { formatRestaurantLocationOption } from '@/components/organization/shared/locations';
import {
  getRestaurantImageError,
  isObjectUrl,
  restaurantFormDefaultValues,
  toRestaurantFormDefaults,
  toRestaurantInput,
  uploadRestaurantImage,
} from '@/components/organization/shared/restaurants';
import { restaurantSchema } from '@/components/organization/shared/schemas';
import { useHospitalOptions, useLegalEntityOptions } from '@/components/organization/shared/hooks';
import { LegalEntitySelect } from '@/components/organization/shared/legal-entity-select';
import type { RestaurantFormValues } from '@/components/organization/shared/types';
import { ShiftSettingsPanel } from '@/components/organization/shift-settings-panel';
import { StaffDiscountPanel } from '@/components/organization/staff-discount-panel';
import { queryKeys } from '@/lib/query-keys';
import { restaurantDetailQuery } from '@/lib/detail-queries';

const requiredFields = restaurantSchema.pick({ hospitalId: true, restaurantName: true });

/** Sets the restaurant's entity and fills its GST details from it; they stay editable. */
function chooseEntity(
  form: UseFormReturn<RestaurantFormValues>,
  entityId: string,
  entities: LegalEntity[] | undefined,
) {
  const filled = { shouldDirty: true, shouldValidate: true };
  const entity = entities?.find((option) => option.id === entityId);

  form.setValue('legalEntityId', entityId, filled);

  if (entity) {
    form.setValue('legalName', entity.entityName, filled);
    form.setValue('gstNumber', entity.gstNumber, filled);
    form.setValue('address', entity.entityAddress, filled);
    form.setValue('isRegisteredInGst', true, filled);
  }
}

function RestaurantFormPageClient({
  onClose,
  restaurantId,
}: Readonly<{ onClose?: () => void; restaurantId?: string }>) {
  const isEditMode = Boolean(restaurantId);
  const { isAllLocations, scopedHospitalId } = useLocationContext();
  const form = useForm<RestaurantFormValues>({
    defaultValues: {
      ...restaurantFormDefaultValues,
      hospitalId: scopedHospitalId ?? restaurantFormDefaultValues.hospitalId,
    },
  });
  const hospitalId = form.watch('hospitalId');
  const restaurantName = form.watch('restaurantName');
  const hospitalOptionsQuery = useHospitalOptions();
  const legalEntitiesQuery = useLegalEntityOptions();
  const legalEntityField = form.register('legalEntityId');
  // A restaurant bills under its location's entity unless another one is chosen.
  const locationEntityId = (id: string) =>
    hospitalOptionsQuery.data?.find((hospital) => hospital.id === id)?.legalEntityId ?? '';
  const queryClient = useQueryClient();
  const router = useRouter();
  const { showToast } = useToast();
  const [coverFile, setCoverFile] = useState<File | undefined>();
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | undefined>();
  // The photo being placed in its frame: just chosen (a blob: URL of the raw file) or already saved.
  const [placing, setPlacing] = useState<{
    imageType: 'cover' | 'thumbnail';
    name: string;
    src: string;
  } | null>(null);
  const [imageErrors, setImageErrors] = useState<{ cover?: string; thumbnail?: string }>({});
  const [isUploadingImages, setIsUploadingImages] = useState(false);
  const [isStaffDiscountOpen, setIsStaffDiscountOpen] = useState(false);
  const [isShiftSettingsOpen, setIsShiftSettingsOpen] = useState(false);
  const [thumbnailFile, setThumbnailFile] = useState<File | undefined>();
  const [thumbnailPreviewUrl, setThumbnailPreviewUrl] = useState<string | undefined>();
  // The first required field still missing, in the schema's own words.
  const disabledReason = requiredFields.safeParse({ hospitalId, restaurantName }).error?.issues[0]
    ?.message;

  const restaurantQuery = useQuery({
    ...restaurantDetailQuery(restaurantId),
    enabled: isEditMode,
  });
  useBreadcrumbLabel(
    restaurantId,
    restaurantQuery.data?.restaurantName ?? (restaurantQuery.isError ? 'Not found' : undefined),
  );

  // A refresh (live changes: someone else saved) refills the form only while it is untouched,
  // so it never wipes what is being typed or the images picked but not yet saved.
  const isFormDirty = form.formState.isDirty || Boolean(thumbnailFile ?? coverFile);
  useEffect(() => {
    if (!restaurantQuery.data || isFormDirty) {
      return;
    }

    form.reset(toRestaurantFormDefaults(restaurantQuery.data));
    setThumbnailPreviewUrl(restaurantQuery.data.thumbnailUrl ?? undefined);
    setCoverPreviewUrl(restaurantQuery.data.coverImageUrl ?? undefined);
    setThumbnailFile(undefined);
    setCoverFile(undefined);
  }, [form, isFormDirty, restaurantQuery.data]);

  useEffect(() => {
    if (!isEditMode && scopedHospitalId && form.getValues('hospitalId') !== scopedHospitalId) {
      form.setValue('hospitalId', scopedHospitalId, { shouldValidate: true });
    }
  }, [form, isEditMode, scopedHospitalId]);

  // A new restaurant starts with its location's entity, also when the scope picked the location
  // (no change event) or the locations loaded after it was picked.
  const startingEntityId = isEditMode ? '' : locationEntityId(hospitalId);

  useEffect(() => {
    if (startingEntityId && !form.getValues('legalEntityId')) {
      chooseEntity(form, startingEntityId, legalEntitiesQuery.data);
    }
  }, [form, legalEntitiesQuery.data, startingEntityId]);

  useEffect(() => {
    return () => {
      if (isObjectUrl(coverPreviewUrl)) {
        URL.revokeObjectURL(coverPreviewUrl);
      }
    };
  }, [coverPreviewUrl]);

  useEffect(() => {
    return () => {
      if (isObjectUrl(thumbnailPreviewUrl)) {
        URL.revokeObjectURL(thumbnailPreviewUrl);
      }
    };
  }, [thumbnailPreviewUrl]);

  const saveRestaurantMutation = useMutation({
    mutationFn: (body: RestaurantInput) =>
      restaurantId
        ? organizationApi.updateRestaurant(restaurantId, body)
        : organizationApi.createRestaurant(body),
    onSuccess(response) {
      const href = recordHref('/masters/restaurants', {
        name: response.data.restaurantCode || response.data.restaurantName,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurants() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.restaurantOptions() });
      if (restaurantId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.restaurant(restaurantId) });
      }
      showToast({
        action: { href, label: `View ${response.data.restaurantName}` },
        description: response.data.restaurantCode
          ? `Restaurant Code: ${response.data.restaurantCode}`
          : undefined,
        recordId: response.data.id,
        title: restaurantId ? 'Restaurant updated' : 'Restaurant created',
        variant: 'success',
      });
      if (onClose) onClose();
      else router.push(href);
    },
  });

  const handleImageChange =
    (imageType: 'cover' | 'thumbnail') => (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];

      if (!file) {
        return;
      }

      const error = getRestaurantImageError(file);

      if (error) {
        setImageErrors((current) => ({ ...current, [imageType]: error }));
        event.target.value = '';
        return;
      }

      setImageErrors((current) => ({ ...current, [imageType]: undefined }));
      // Placed in its frame first; the framed JPEG is what is kept.
      setPlacing({ imageType, name: file.name, src: URL.createObjectURL(file) });
      event.target.value = '';
    };

  const stopPlacing = () => {
    if (
      placing &&
      isObjectUrl(placing.src) &&
      placing.src !== coverPreviewUrl &&
      placing.src !== thumbnailPreviewUrl
    ) {
      URL.revokeObjectURL(placing.src);
    }
    setPlacing(null);
  };

  const keepPlacedPhoto = (imageType: 'cover' | 'thumbnail', file: File) => {
    const previewUrl = URL.createObjectURL(file);

    stopPlacing();
    if (imageType === 'thumbnail') {
      setThumbnailFile(file);
      setThumbnailPreviewUrl((currentPreviewUrl) => {
        if (isObjectUrl(currentPreviewUrl)) URL.revokeObjectURL(currentPreviewUrl);
        return previewUrl;
      });
    } else {
      setCoverFile(file);
      setCoverPreviewUrl((currentPreviewUrl) => {
        if (isObjectUrl(currentPreviewUrl)) URL.revokeObjectURL(currentPreviewUrl);
        return previewUrl;
      });
    }
  };

  const handleSubmit = form.handleSubmit(async (values) => {
    const parsed = restaurantSchema.safeParse(values);

    if (!parsed.success) {
      applyValidationErrors(form, parsed.error);
      return;
    }

    setIsUploadingImages(true);

    try {
      const [thumbnailUrl, coverImageUrl] = await Promise.all([
        thumbnailFile
          ? uploadRestaurantImage(thumbnailFile)
          : Promise.resolve(restaurantQuery.data?.thumbnailUrl ?? undefined),
        coverFile
          ? uploadRestaurantImage(coverFile)
          : Promise.resolve(restaurantQuery.data?.coverImageUrl ?? undefined),
      ]);

      await saveRestaurantMutation.mutateAsync(
        toRestaurantInput(parsed.data, {
          coverImageUrl,
          thumbnailUrl,
        }),
      );
    } catch (error) {
      showToast({
        description: getApiErrorMessage(error),
        title: restaurantId ? 'Restaurant was not updated' : 'Restaurant was not created',
        variant: 'error',
      });
    } finally {
      setIsUploadingImages(false);
    }
  });

  if (isEditMode && restaurantQuery.isLoading) {
    return (
      <FormShell
        backHref="/masters/restaurants"
        icon={Utensils}
        onClose={onClose}
        title="Edit restaurant"
      >
        <div className="grid gap-4">
          <Skeleton className="h-16" />
          <Skeleton className="h-64" />
          <Skeleton className="h-40" />
        </div>
      </FormShell>
    );
  }

  if (isEditMode && restaurantQuery.isError) {
    return (
      <FormShell
        backHref="/masters/restaurants"
        icon={Utensils}
        onClose={onClose}
        title="Edit restaurant"
      >
        <p className="text-sm font-medium text-ds-status-bad-fg">
          {getApiErrorMessage(restaurantQuery.error)}
        </p>
      </FormShell>
    );
  }

  return (
    <FormShell
      backHref="/masters/restaurants"
      icon={Utensils}
      onClose={onClose}
      subtitle={isEditMode ? undefined : 'Create a restaurant profile for location food service.'}
      title={
        isEditMode
          ? `Edit ${restaurantQuery.data?.restaurantName ?? 'restaurant'}`
          : 'Create Restaurant'
      }
    >
      <form
        className="grid gap-7"
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className="space-y-4">
          <SectionHeading title="Basic information" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              error={form.formState.errors.hospitalId?.message}
              label="Location"
              name="restaurant-location"
              required
            >
              <Select
                disabled={hospitalOptionsQuery.isLoading || !isAllLocations}
                id="restaurant-location"
                {...form.register('hospitalId', {
                  // The entity follows the location, unless another one was chosen.
                  onChange: (event: ChangeEvent<HTMLSelectElement>) => {
                    const entityId = form.getValues('legalEntityId');

                    if (!entityId || entityId === locationEntityId(hospitalId)) {
                      chooseEntity(
                        form,
                        locationEntityId(event.target.value),
                        legalEntitiesQuery.data,
                      );
                    }
                  },
                })}
                // Controlled: a scoped location is set before its option loads, which left the
                // select showing "Select location".
                value={hospitalId}
              >
                <option value="">Select location</option>
                {hospitalOptionsQuery.data?.map((hospital) => (
                  <option key={hospital.id} value={hospital.id}>
                    {formatRestaurantLocationOption(hospital)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              error={form.formState.errors.restaurantName?.message}
              label="Name"
              name="restaurant-name"
              required
            >
              <Input id="restaurant-name" {...form.register('restaurantName')} />
            </Field>
            {isEditMode ? (
              <Field label="Restaurant code" name="restaurant-code">
                <Input
                  id="restaurant-code"
                  readOnly
                  value={restaurantQuery.data?.restaurantCode ?? 'Auto-generated'}
                />
              </Field>
            ) : null}
            <Field
              error={form.formState.errors.email?.message}
              label="Email"
              name="restaurant-email"
            >
              <Input id="restaurant-email" {...form.register('email')} />
            </Field>
            <Field
              error={form.formState.errors.mobile?.message}
              label="Mobile"
              name="restaurant-mobile"
            >
              <Input id="restaurant-mobile" {...form.register('mobile')} />
            </Field>
          </div>
          <CheckboxLine
            input={
              <input
                className="h-4 w-4"
                type="checkbox"
                {...form.register('isActive', {
                  // Offline means not active: the two always move together.
                  onChange: (event: { target: { checked: boolean } }) =>
                    form.setValue('isOffline', !event.target.checked, { shouldDirty: true }),
                })}
              />
            }
          >
            Active
          </CheckboxLine>
        </div>

        <div className="space-y-4 border-t border-ds-divider pt-6">
          <SectionHeading title="FSSAI" />
          <Field
            error={form.formState.errors.fssaiNumbers?.message}
            label="FSSAI"
            name="restaurant-fssai"
          >
            <Input
              id="restaurant-fssai"
              placeholder="12345678901234, 98765432109876"
              {...form.register('fssaiNumbers')}
            />
          </Field>
        </div>

        <div className="space-y-4 border-t border-ds-divider pt-6">
          <SectionHeading title="Images" />
          <div className="grid gap-4 sm:grid-cols-2">
            <ImageUploadField
              error={imageErrors.thumbnail}
              id="restaurant-thumbnail"
              label="Thumbnail upload"
              onAdjust={{
                label: 'Adjust thumbnail',
                open: () =>
                  thumbnailPreviewUrl &&
                  setPlacing({
                    imageType: 'thumbnail',
                    name: 'thumbnail',
                    src: thumbnailPreviewUrl,
                  }),
              }}
              onChange={handleImageChange('thumbnail')}
              previewUrl={thumbnailPreviewUrl}
            />
            <ImageUploadField
              error={imageErrors.cover}
              id="restaurant-cover"
              label="Cover upload"
              onAdjust={{
                label: 'Adjust cover',
                open: () =>
                  coverPreviewUrl &&
                  setPlacing({ imageType: 'cover', name: 'cover', src: coverPreviewUrl }),
              }}
              onChange={handleImageChange('cover')}
              previewUrl={coverPreviewUrl}
            />
          </div>
          <p className="text-xs text-ds-muted">
            The cover is the banner guests see at the top of the QR menu on their phone.
          </p>
          {placing ? (
            <PhotoAdjust
              aspect={placing.imageType === 'cover' ? 2 : 1}
              name={placing.name}
              onCancel={stopPlacing}
              onDone={(file) => keepPlacedPhoto(placing.imageType, file)}
              src={placing.src}
              title={
                placing.imageType === 'cover' ? 'Place the cover photo' : 'Place the thumbnail'
              }
            />
          ) : null}
        </div>

        <div className="space-y-4 border-t border-ds-divider pt-6">
          <SectionHeading title="GST Information" />
          <Field
            error={form.formState.errors.legalEntityId?.message}
            label="Entity"
            name="restaurant-legal-entity"
          >
            <LegalEntitySelect
              id="restaurant-legal-entity"
              value={form.watch('legalEntityId')}
              {...legalEntityField}
              onChange={(event) => chooseEntity(form, event.target.value, legalEntitiesQuery.data)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              error={form.formState.errors.panNumber?.message}
              label="PAN Number"
              name="restaurant-pan"
            >
              <Input id="restaurant-pan" {...form.register('panNumber')} />
            </Field>
            <Field
              error={form.formState.errors.gstNumber?.message}
              label="GST Number"
              name="restaurant-gst"
            >
              <Input id="restaurant-gst" {...form.register('gstNumber')} />
            </Field>
            <Field
              error={form.formState.errors.legalName?.message}
              label="Legal name"
              name="restaurant-legal-name"
            >
              <Input id="restaurant-legal-name" {...form.register('legalName')} />
            </Field>
          </div>
          <Field
            error={form.formState.errors.address?.message}
            label="Address"
            name="restaurant-address"
          >
            <Input id="restaurant-address" {...form.register('address')} />
          </Field>
        </div>

        <div className="space-y-4 border-t border-ds-divider pt-6">
          <SectionHeading title="Banking information" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              error={form.formState.errors.unitNameForQr?.message}
              label="Unit Name for QR Code"
              name="restaurant-qr-unit"
            >
              <Input id="restaurant-qr-unit" {...form.register('unitNameForQr')} />
            </Field>
            <Field
              error={form.formState.errors.bankNameBranch?.message}
              label="Bank Name & Branch"
              name="restaurant-bank"
            >
              <Input id="restaurant-bank" {...form.register('bankNameBranch')} />
            </Field>
            <Field
              error={form.formState.errors.ifscCode?.message}
              label="IFSC Code"
              name="restaurant-ifsc"
            >
              <Input id="restaurant-ifsc" {...form.register('ifscCode')} />
            </Field>
            <Field
              error={form.formState.errors.accountNumber?.message}
              label="Account number"
              name="restaurant-account"
            >
              <Input id="restaurant-account" {...form.register('accountNumber')} />
            </Field>
            <Field
              error={form.formState.errors.upiId?.message}
              label="UPI ID"
              name="restaurant-upi"
            >
              <Input id="restaurant-upi" {...form.register('upiId')} />
            </Field>
          </div>
        </div>

        <div className="space-y-4 border-t border-ds-divider pt-6">
          <SectionHeading title="More options" />
          <div className="grid gap-3 md:grid-cols-3">
            {[
              ['isOffline', 'Offline'],
              ['isOpen24x7', 'Open 24x7'],
              ['isPosOrdersEnabled', 'POS Orders'],
              ['isInRoomDiningEnabled', 'In-room dining'],
              // Its dine-in tables' QRs take orders (Rooms & tables → Tables).
              ['isAtTableDiningEnabled', 'At Table Dining'],
              ['isTakeawayEnabled', 'Takeaway'],
              ['isOnlineOrdersEnabled', 'Online orders'],
              ['isInventoryEnabled', 'Inventory'],
              ['isIhcOnly', 'IHC Only'],
              // Veg only, delivery, home delivery and in-car dining are no longer offered; their
              // saved values (like the Sodexo MID/TID) still round-trip unchanged.
            ].map(([name, label]) => (
              <CheckboxLine
                input={
                  <input
                    className="h-4 w-4"
                    type="checkbox"
                    {...form.register(
                      name as Path<RestaurantFormValues>,
                      name === 'isOffline'
                        ? {
                            onChange: (event: { target: { checked: boolean } }) =>
                              form.setValue('isActive', !event.target.checked, {
                                shouldDirty: true,
                              }),
                          }
                        : undefined,
                    )}
                  />
                }
                key={name}
              >
                {label}
              </CheckboxLine>
            ))}
          </div>
        </div>

        {restaurantId ? (
          // Saved on its own from the panel; this form never sends staffDiscountApplicable.
          <div className="space-y-4 border-t border-ds-divider pt-6">
            <SectionHeading title="Staff discount" />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-ds-muted">
                Whether staff get a discount here, and its Employee Discount rules.
              </p>
              <Button onClick={() => setIsStaffDiscountOpen(true)} type="button" variant="outline">
                <BadgePercent className="h-4 w-4" />
                Staff discount
              </Button>
            </div>
          </div>
        ) : null}

        {restaurantId ? (
          // Saved on its own from the panel, like the staff discount.
          <div className="space-y-4 border-t border-ds-divider pt-6">
            <SectionHeading title="Shifts" />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-ds-muted">
                Whether each cashier opens and closes their own shift, or shifts follow fixed times.
              </p>
              <Button onClick={() => setIsShiftSettingsOpen(true)} type="button" variant="outline">
                <Clock3 className="h-4 w-4" />
                Shift settings
              </Button>
            </div>
          </div>
        ) : null}

        <div className="space-y-4 border-t border-ds-divider pt-6">
          <SectionHeading title="ERP Fields" />
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              error={form.formState.errors.sunBu?.message}
              label="Field SUN BU"
              name="restaurant-sun-bu"
            >
              <Input id="restaurant-sun-bu" {...form.register('sunBu')} />
            </Field>
            <Field
              error={form.formState.errors.sunT1?.message}
              label="Field T1"
              name="restaurant-sun-t1"
            >
              <Input id="restaurant-sun-t1" {...form.register('sunT1')} />
            </Field>
            <Field
              error={form.formState.errors.sunT2?.message}
              label="Field T2"
              name="restaurant-sun-t2"
            >
              <Input id="restaurant-sun-t2" {...form.register('sunT2')} />
            </Field>
          </div>
        </div>
        <FormWarning
          isVisible={hospitalOptionsQuery.isError}
          message={getApiErrorMessage(hospitalOptionsQuery.error)}
        />
        <div className="flex justify-end">
          <SubmitButton
            disabledReason={disabledReason}
            isPending={saveRestaurantMutation.isPending || isUploadingImages}
            label={isEditMode ? 'Save changes' : 'Create Restaurant'}
          />
        </div>
      </form>
      <ShiftSettingsPanel
        onClose={() => setIsShiftSettingsOpen(false)}
        restaurant={isShiftSettingsOpen ? (restaurantQuery.data ?? null) : null}
      />
      <StaffDiscountPanel
        onClose={() => setIsStaffDiscountOpen(false)}
        restaurant={isStaffDiscountOpen ? (restaurantQuery.data ?? null) : null}
      />
    </FormShell>
  );
}

export function RestaurantCreatePageClient() {
  return <RestaurantFormPageClient />;
}

export function RestaurantEditPageClient({
  onClose,
  restaurantId,
}: Readonly<{ onClose?: () => void; restaurantId: string }>) {
  return <RestaurantFormPageClient onClose={onClose} restaurantId={restaurantId} />;
}
