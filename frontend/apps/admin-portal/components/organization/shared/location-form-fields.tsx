'use client';

import { useEffect } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { Field, FieldError, Input, Label, Select } from '@/components/ui';
import { getCitiesForState, INDIAN_STATES } from '@/lib/india-locations';
import { CheckboxLine, Textarea } from '@/components/organization/shared/form-controls';
import { SectionHeading } from '@/components/organization/shared/list-controls';
import { onlinePaymentOptions } from '@/components/organization/shared/locations';
import { LegalEntitySelect } from '@/components/organization/shared/legal-entity-select';
import { useLegalEntityOptions } from '@/components/organization/shared/hooks';
import type { HospitalFormValues } from '@/components/organization/shared/types';

type GatewayField =
  'payuClientId' | 'payuClientSecret' | 'payuMerchantId' | 'razorpayKeyId' | 'razorpayKeySecret';

const gatewayFields: Record<
  'PAYU' | 'RAZORPAY',
  {
    fields: Array<{ label: string; name: GatewayField; secret?: boolean }>;
    /** What happens without the keys: no shared account stands in (2026-12-16). */
    needed: string;
    title: string;
  }
> = {
  PAYU: {
    fields: [
      // The merchant key and salt PayU gives a business; the boxes keep their first names.
      { label: 'PayU key', name: 'payuClientId' },
      { label: 'PayU salt', name: 'payuClientSecret', secret: true },
      { label: 'PayU merchant ID (MID)', name: 'payuMerchantId' },
    ],
    needed:
      'The key and salt are needed. Without them this location refuses PayU payments, saying they are missing.',
    title: 'PayU Details',
  },
  RAZORPAY: {
    fields: [
      { label: 'Key ID', name: 'razorpayKeyId' },
      { label: 'Key secret', name: 'razorpayKeySecret', secret: true },
    ],
    needed:
      'Both are needed. Without them this location refuses Razorpay payments, saying the keys are missing.',
    title: 'RazorPay Details',
  },
};

/**
 * The picked gateway's account for this location. A secret is never shown: its box stays empty,
 * saying one is saved (by its last 4), and only a new one typed in replaces it.
 */
function GatewayDetails({
  disabled,
  form,
  savedSecrets,
}: Readonly<{
  disabled: boolean;
  form: UseFormReturn<HospitalFormValues>;
  savedSecrets?: Partial<Record<'payuClientSecret' | 'razorpayKeySecret', string | null>>;
}>) {
  const option = form.watch('onlinePaymentOption');
  if (option === 'NONE') return null;

  const gateway = gatewayFields[option];

  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-3 text-xs text-ds-muted">
        <span className="h-px flex-1 bg-ds-border" />
        {gateway.title}
        <span className="h-px flex-1 bg-ds-border" />
      </div>
      {gateway.fields.map((field) => {
        const saved =
          field.name === 'payuClientSecret' || field.name === 'razorpayKeySecret'
            ? savedSecrets?.[field.name]
            : null;

        return (
          <Field
            error={form.formState.errors[field.name]?.message}
            key={field.name}
            label={field.label}
            name={`location-${field.name}`}
          >
            <Input
              autoComplete={field.secret ? 'new-password' : 'off'}
              disabled={disabled}
              id={`location-${field.name}`}
              placeholder={saved ? `Saved (${saved}). Type a new one to replace it.` : undefined}
              spellCheck={false}
              type={field.secret ? 'password' : 'text'}
              {...form.register(field.name)}
            />
          </Field>
        );
      })}
      <p className="text-xs text-ds-muted">{gateway.needed}</p>
    </div>
  );
}

export function LocationMasterFormFields({
  disabled = false,
  form,
  savedSecrets,
}: Readonly<{
  disabled?: boolean;
  form: UseFormReturn<HospitalFormValues>;
  /** The saved location's masked secrets, to say one is saved. */
  savedSecrets?: Partial<Record<'payuClientSecret' | 'razorpayKeySecret', string | null>>;
}>) {
  const selectedState = form.watch('state');
  const selectedCity = form.watch('city');
  const cityOptions = getCitiesForState(selectedState);
  const entities = useLegalEntityOptions().data;

  useEffect(() => {
    if (selectedCity && cityOptions.length > 0 && !cityOptions.includes(selectedCity)) {
      form.setValue('city', '');
    }
  }, [cityOptions, form, selectedCity]);

  return (
    <div className="grid gap-6">
      <SectionHeading title="Location details" />
      {/* First: the location's name and address follow from its entity. */}
      <Field
        error={form.formState.errors.legalEntityId?.message}
        label="Entity"
        name="location-legal-entity"
      >
        <LegalEntitySelect
          disabled={disabled}
          id="location-legal-entity"
          value={form.watch('legalEntityId')}
          {...form.register('legalEntityId', {
            onChange: (event: { target: { value: string } }) => {
              const entity = entities?.find((option) => option.id === event.target.value);
              const set = { shouldDirty: true, shouldValidate: true };
              if (entity?.locationName) form.setValue('title', entity.locationName, set);
              // An address typed by hand stays; one an entity filled in is replaced.
              const address = form.getValues('address')?.trim();
              const fromEntity = entities?.some(
                (option) => option.entityAddress.trim() === address,
              );
              if (entity && (!address || fromEntity)) {
                form.setValue('address', entity.entityAddress, set);
              }
            },
          })}
        />
      </Field>
      <div className="grid gap-4 md:grid-cols-2">
        <Field
          error={form.formState.errors.title?.message}
          label="Title"
          name="location-title"
          required
        >
          <Input disabled={disabled} id="location-title" {...form.register('title')} />
        </Field>
        <Field
          error={form.formState.errors.locationCode?.message}
          label="Location code"
          name="location-code"
          required
        >
          <Input
            disabled={disabled}
            id="location-code"
            placeholder="DEL-01"
            {...form.register('locationCode')}
          />
        </Field>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field
          error={form.formState.errors.displayName?.message}
          label="Display name"
          name="location-display-name"
        >
          <Input disabled={disabled} id="location-display-name" {...form.register('displayName')} />
        </Field>
        <Field
          error={form.formState.errors.invoicePrefix?.message}
          label="Invoice prefix"
          name="location-invoice-prefix"
        >
          <Input
            disabled={disabled}
            id="location-invoice-prefix"
            placeholder="eg. MAX-LKO or INV-LKO"
            {...form.register('invoicePrefix')}
          />
        </Field>
      </div>
      <Field error={form.formState.errors.address?.message} label="Address" name="location-address">
        <Textarea disabled={disabled} id="location-address" {...form.register('address')} />
      </Field>
      <div className="grid gap-4 md:grid-cols-3">
        <Field
          error={form.formState.errors.state?.message}
          label="State"
          name="location-state"
          required
        >
          <Select disabled={disabled} id="location-state" {...form.register('state')}>
            <option value="">Select state</option>
            {INDIAN_STATES.map((state) => (
              <option key={state} value={state}>
                {state}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          error={form.formState.errors.city?.message}
          label="City"
          name="location-city"
          required
        >
          <Select
            disabled={disabled || !selectedState}
            id="location-city"
            {...form.register('city')}
            // React shows the city, after the state's cities are in the list. Left to the form, a
            // saved city was set before its options existed and read "Select city" (2026-11-22).
            value={selectedCity ?? ''}
          >
            <option value="">Select city</option>
            {cityOptions.map((city) => (
              <option key={city} value={city}>
                {city}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          error={form.formState.errors.postalCode?.message}
          label="Postal code"
          name="location-postal-code"
        >
          <Input
            disabled={disabled}
            id="location-postal-code"
            inputMode="numeric"
            maxLength={6}
            placeholder="226010"
            {...form.register('postalCode')}
          />
        </Field>
      </div>
      <div className="grid gap-4 md:grid-cols-4">
        <Field error={form.formState.errors.latitude?.message} label="Latitude" name="latitude">
          <Input disabled={disabled} id="latitude" {...form.register('latitude')} />
        </Field>
        <Field error={form.formState.errors.longitude?.message} label="Longitude" name="longitude">
          <Input disabled={disabled} id="longitude" {...form.register('longitude')} />
        </Field>
        <Field error={form.formState.errors.area?.message} label="Area" name="location-area">
          <Input
            disabled={disabled}
            id="location-area"
            placeholder="0"
            {...form.register('area')}
          />
        </Field>
        <Field
          error={form.formState.errors.ipAddress?.message}
          label="IP Address"
          name="location-ip-address"
        >
          <Input disabled={disabled} id="location-ip-address" {...form.register('ipAddress')} />
        </Field>
      </div>
      <Field
        error={form.formState.errors.visitingCardAddress?.message}
        label="Address for Visiting Card"
        name="visiting-card-address"
      >
        <Textarea
          disabled={disabled}
          id="visiting-card-address"
          {...form.register('visitingCardAddress')}
        />
      </Field>
      <div className="space-y-3">
        <Label className="block" htmlFor="online-payment-option">
          Online Payment Option
        </Label>
        <div className="grid gap-3 sm:grid-cols-3" id="online-payment-option">
          {onlinePaymentOptions.map((option) => (
            <CheckboxLine
              input={
                <input
                  className="h-4 w-4"
                  disabled={disabled}
                  type="radio"
                  value={option.value}
                  {...form.register('onlinePaymentOption')}
                />
              }
              key={option.value}
            >
              {option.label}
            </CheckboxLine>
          ))}
        </div>
        <FieldError>{form.formState.errors.onlinePaymentOption?.message}</FieldError>
      </div>
      <GatewayDetails disabled={disabled} form={form} savedSecrets={savedSecrets} />
      <div className="space-y-1.5">
        <CheckboxLine
          input={
            <input
              className="h-4 w-4"
              disabled={disabled}
              type="checkbox"
              {...form.register('scanToSell')}
            />
          }
        >
          Scan to sell MRP items
        </CheckboxLine>
        <p className="text-xs text-ds-muted">
          {form.watch('scanToSell')
            ? 'On the till, an MRP item is added only by scanning its pack.'
            : 'On the till, MRP items are added by hand with ADD. Stock goes out earliest expiry first.'}
        </p>
      </div>
      <CheckboxLine
        input={
          <input
            className="h-4 w-4"
            disabled={disabled}
            type="checkbox"
            {...form.register('isActive')}
          />
        }
      >
        Active
      </CheckboxLine>
    </div>
  );
}
