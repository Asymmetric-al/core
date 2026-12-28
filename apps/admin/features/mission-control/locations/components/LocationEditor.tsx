"use client";

import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldPrimitive,
  FieldTitle,
} from "@asym/ui/components/shadcn/field";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { Info, Loader2, Trash2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { useLinkedEntities, useUpsertLocation } from "../hooks/use-locations";
import { LOCATION_TYPE_OPTIONS } from "../location-labels";

import type { Location } from "../hooks/use-locations";
import type { ReactNode, RefObject } from "react";

const locationSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1, "Title is required"),
  summary: z.string().optional(),
  type: z.string().pipe(z.enum(["missionary", "project", "custom", "partner"])),
  linked_id: z.string().nullable().optional(),
  status: z.string().pipe(z.enum(["draft", "published"])),
  // Empty until typed or placed on the map, so a new location never
  // silently lands at 0, 0.
  lat: z
    .number()
    .min(-90, "Latitude is between -90 and 90.")
    .max(90, "Latitude is between -90 and 90.")
    .optional()
    .refine((value) => value !== undefined, "Enter a latitude."),
  lng: z
    .number()
    .min(-180, "Longitude is between -180 and 180.")
    .max(180, "Longitude is between -180 and 180.")
    .optional()
    .refine((value) => value !== undefined, "Enter a longitude."),
});

type LocationFormValues = z.input<typeof locationSchema>;

function toLocationFormValues(
  location: Partial<Location> | null,
): LocationFormValues {
  return {
    id: location?.id,
    title: location?.title ?? "",
    summary: location?.summary ?? "",
    type: location?.type ?? "custom",
    linked_id: location?.linked_id ?? null,
    status: location?.status ?? "draft",
    lat: location?.lat,
    lng: location?.lng,
  };
}

type FieldIssue = { readonly message: string };

function toFieldErrors(
  issues: readonly (FieldIssue | undefined)[],
  showErrors: boolean,
) {
  if (!showErrors) {
    return [];
  }

  return issues.flatMap((issue) => (issue ? [{ message: issue.message }] : []));
}

export interface LocationEditorProps {
  location: Partial<Location> | null;
  isOpen: boolean;
  finalFocus?: () => HTMLElement | boolean | null;
  onOpenChange: (open: boolean) => void;
  onDelete?: (id: string) => void;
}

function SaveLocationButton({
  children,
  formRef,
  pending,
}: {
  children: ReactNode;
  formRef: RefObject<HTMLFormElement | null>;
  pending: boolean;
}) {
  const saveRef = useRef<HTMLButtonElement>(null);
  const parkedRef = useRef(false);
  // A disabled submit button drops focus to the page, so focus waits on the
  // busy form until Save is usable again. Only focus parked here goes back:
  // Safari also focuses the form when a button in it is clicked.
  useLayoutEffect(() => {
    if (pending) {
      if (document.activeElement === saveRef.current) {
        formRef.current?.focus({ preventScroll: true });
        parkedRef.current = true;
      }

      return;
    }

    if (parkedRef.current && document.activeElement === formRef.current) {
      saveRef.current?.focus();
    }

    parkedRef.current = false;
  }, [formRef, pending]);
  // The form renders outside this subscription, so its busy state is set here.
  useLayoutEffect(() => {
    formRef.current?.setAttribute("aria-busy", String(pending));
  }, [formRef, pending]);

  // Stays enabled while fields are incomplete, so a press
  // shows what is missing instead of doing nothing.
  return (
    <Button
      ref={saveRef}
      focusableWhenDisabled={pending}
      disabled={pending}
      type="submit"
    >
      {pending && <Loader2 aria-hidden="true" className="animate-spin" />}
      {children}
    </Button>
  );
}

function LocationTypeField({
  form,
}: {
  form: ReturnType<typeof useLocationEditorForm>;
}) {
  return (
    <form.Field name="type">
      {(field) => {
        const showErrors =
          field.state.meta.isTouched || form.state.submissionAttempts > 0;

        const errors = toFieldErrors(field.state.meta.errors, showErrors);

        return (
          <FieldPrimitive.Root
            name={field.name}
            dirty={field.state.meta.isDirty}
            touched={field.state.meta.isTouched}
            invalid={errors.length > 0}
            render={<Field data-invalid={errors.length > 0} />}
          >
            <FieldPrimitive.Label nativeLabel={false} render={<FieldTitle />}>
              Marker type
            </FieldPrimitive.Label>
            <FieldContent>
              <Select<LocationFormValues["type"]>
                items={LOCATION_TYPE_OPTIONS}
                onOpenChange={(open) => {
                  if (!open) {
                    field.handleBlur();
                  }
                }}
                onValueChange={(value) => {
                  if (value !== null && value !== field.state.value) {
                    field.handleChange(value);
                    form.setFieldValue("linked_id", null);
                  }
                }}
                value={field.state.value}
              >
                <SelectTrigger aria-label="Marker type">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent>
                  {LOCATION_TYPE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {field.state.value === "custom" ? (
                <FieldPrimitive.Description render={<FieldDescription />}>
                  Use Custom to mark a place without linking it to another
                  record.
                </FieldPrimitive.Description>
              ) : null}
              <FieldPrimitive.Error
                match={errors.length > 0}
                render={<FieldError errors={errors} />}
              />
            </FieldContent>
          </FieldPrimitive.Root>
        );
      }}
    </form.Field>
  );
}

function LocationLinkedEntityField({
  form,
  linkedEntities,
}: {
  form: ReturnType<typeof useLocationEditorForm>;
  linkedEntities: ReturnType<typeof useLinkedEntities>["data"];
}) {
  return (
    <form.Subscribe selector={(state) => state.values.type}>
      {(selectedType) => {
        if (selectedType === "project") {
          return (
            <Alert role="note" variant="info">
              <Info aria-hidden="true" />
              <AlertTitle>Project links aren’t available yet</AlertTitle>
              <AlertDescription>
                Project markers can’t be linked to a project record. Describe
                the project in the summary instead.
              </AlertDescription>
            </Alert>
          );
        }

        if (selectedType === "missionary") {
          return (
            <form.Field name="linked_id">
              {(field) => {
                const showErrors =
                  field.state.meta.isTouched ||
                  form.state.submissionAttempts > 0;

                const errors = toFieldErrors(
                  field.state.meta.errors,
                  showErrors,
                );

                return (
                  <FieldPrimitive.Root
                    name={field.name}
                    dirty={field.state.meta.isDirty}
                    touched={field.state.meta.isTouched}
                    invalid={errors.length > 0}
                    render={<Field data-invalid={errors.length > 0} />}
                  >
                    <FieldPrimitive.Label
                      nativeLabel={false}
                      render={<FieldTitle />}
                    >
                      Link to missionary
                    </FieldPrimitive.Label>
                    <FieldContent>
                      <SearchableSelect
                        items={(linkedEntities?.missionaries ?? []).map(
                          (missionary) => ({
                            value: missionary.id,
                            label:
                              missionary.full_name?.trim() || missionary.id,
                          }),
                        )}
                        onOpenChange={(open) => {
                          if (!open) {
                            field.handleBlur();
                          }
                        }}
                        onValueChange={(value) => {
                          if (value === null) {
                            return;
                          }

                          field.handleChange(value);
                        }}
                        value={field.state.value ?? null}
                        aria-label="Link to missionary"
                        placeholder="Select a missionary"
                      />
                      <FieldPrimitive.Error
                        match={errors.length > 0}
                        render={<FieldError errors={errors} />}
                      />
                    </FieldContent>
                  </FieldPrimitive.Root>
                );
              }}
            </form.Field>
          );
        }

        return null;
      }}
    </form.Subscribe>
  );
}

function useLocationEditorForm(
  location: LocationEditorProps["location"],
  upsertLocation: SaveLocation,
  onOpenChange: LocationEditorProps["onOpenChange"],
  setSubmitError: (message: string | null) => void,
) {
  const form = useAsymForm({
    defaultValues: toLocationFormValues(location),
    validators: {
      onChange: locationSchema,
    },
    onSubmit: async ({ value }) => {
      const { lat, lng } = value;

      if (lat === undefined || lng === undefined) {
        return;
      }

      setSubmitError(null);

      try {
        const fields = locationSchema.parse(value);

        await upsertLocation({
          ...fields,
          lat,
          lng,
          linked_id: ["missionary", "project"].includes(value.type)
            ? (value.linked_id ?? null)
            : null,
        });
        toast.success("Location saved");
        onOpenChange(false);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Could not save this location. Try again.";

        setSubmitError(message);
        toast.error(message);
      }
    },
  });

  return form;
}

type SaveLocation = ReturnType<typeof useUpsertLocation>["mutateAsync"];

export function LocationForm({
  location,
  isOpen,
  finalFocus,
  onOpenChange,
  onDelete,
  upsertLocation,
  isSaving,
  linkedEntities,
}: LocationEditorProps & {
  upsertLocation: SaveLocation;
  isSaving: boolean;
  linkedEntities: ReturnType<typeof useLinkedEntities>["data"];
}) {
  const locationId = location?.id;
  const publishedId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const form = useLocationEditorForm(
    location,
    upsertLocation,
    onOpenChange,
    setSubmitError,
  );

  return (
    <Sheet open={isOpen} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-full max-w-md sm:max-w-md"
        finalFocus={finalFocus}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <SheetHeader>
            <SheetTitle>
              <span className="block pr-11">
                {locationId ? "Edit location" : "Add location"}
              </span>
            </SheetTitle>
            <SheetDescription>
              {locationId
                ? "Change the marker's details or move it by editing its coordinates."
                : "Enter the coordinates in decimal degrees, or close this and use Place on map to drop a pin."}
            </SheetDescription>
          </SheetHeader>

          {submitError ? (
            <Alert variant="destructive">
              <AlertTitle>Location could not save</AlertTitle>
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          ) : null}
          <form
            ref={formRef}
            tabIndex={-1}
            className="space-y-6 px-4 outline-none"
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              form.handleSubmit().catch(globalThis.reportError);
            }}
          >
            <form.AppField name="title">
              {(field) => (
                <field.TextField
                  label="Title"
                  placeholder="Amazon Medical Center"
                />
              )}
            </form.AppField>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <form.AppField name="lat">
                {(field) => (
                  <field.NumberField
                    allowEmpty
                    label="Latitude"
                    placeholder="Between -90 and 90"
                    step="any"
                  />
                )}
              </form.AppField>

              <form.AppField name="lng">
                {(field) => (
                  <field.NumberField
                    allowEmpty
                    label="Longitude"
                    placeholder="Between -180 and 180"
                    step="any"
                  />
                )}
              </form.AppField>
            </div>

            <LocationTypeField form={form} />

            <LocationLinkedEntityField
              form={form}
              linkedEntities={linkedEntities}
            />

            <form.AppField name="summary">
              {(field) => (
                <field.TextareaField
                  inputClassName="min-h-25 resize-none"
                  label="Summary"
                  placeholder="A short description of the work here"
                />
              )}
            </form.AppField>

            <form.Field name="status">
              {(field) => (
                <FieldLabel htmlFor={publishedId}>
                  <Field orientation="horizontal">
                    <FieldContent>
                      <FieldTitle>Published</FieldTitle>
                      <FieldDescription>
                        No public page shows locations yet.
                      </FieldDescription>
                    </FieldContent>
                    <Switch
                      id={publishedId}
                      aria-label="Published"
                      checked={field.state.value === "published"}
                      onBlur={field.handleBlur}
                      onCheckedChange={(checked) =>
                        field.handleChange(checked ? "published" : "draft")
                      }
                    />
                  </Field>
                </FieldLabel>
              )}
            </form.Field>

            {/* The Mobilize sheet footer: Cancel left of the primary, and
                below it when the footer stacks; Delete sits apart. */}
            <form.Subscribe
              selector={(state) => isSaving || state.isSubmitting}
            >
              {(pending) => (
                <SheetFooter className="flex-col-reverse px-0 pt-6 sm:flex-row sm:flex-wrap sm:justify-end">
                  {locationId && onDelete ? (
                    <Button
                      className="sm:mr-auto"
                      disabled={pending}
                      onClick={() => onDelete(locationId)}
                      type="button"
                      variant="destructive"
                    >
                      <Trash2 aria-hidden="true" /> Delete location
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onOpenChange(false)}
                  >
                    Cancel
                  </Button>
                  <SaveLocationButton formRef={formRef} pending={pending}>
                    {locationId ? "Save changes" : "Save location"}
                  </SaveLocationButton>
                </SheetFooter>
              )}
            </form.Subscribe>
          </form>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function LocationEditor(props: LocationEditorProps) {
  const { mutateAsync, isPending } = useUpsertLocation();
  const { data } = useLinkedEntities();

  return (
    <LocationForm
      {...props}
      upsertLocation={mutateAsync}
      isSaving={isPending}
      linkedEntities={data}
    />
  );
}
