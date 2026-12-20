"use client";

import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useParkedSubmit } from "@asym/missionary/hooks/use-parked-submit";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Loader2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { updateDonorDetails } from "./donor-mutation-client";
import {
  buildEditDonorPatch,
  createInitialEditDonorFormValues,
  editDonorSchema,
} from "./edit-donor-form-model";
import type {
  EditDonorFormValues,
  EditDonorFormSource,
  EditDonorPatch,
} from "./edit-donor-form-model";

const PREFERRED_CONTACT_OPTIONS = [
  { label: "Email", value: "email" },
  { label: "Phone", value: "phone" },
  { label: "Text", value: "text" },
] as const;

type EditableDonor = EditDonorFormSource & {
  id: string;
};

export interface EditDonorDialogProps {
  donor: EditableDonor | null;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
  onNotSetUp?: () => void;
  open: boolean;
}

async function updateDonor(donorId: string, value: EditDonorPatch) {
  const outcome = await updateDonorDetails({ donorId, value });

  if (!outcome.ok) {
    throw Object.assign(new Error(String(outcome.error)), {
      status: outcome.status,
      code: outcome.code,
    });
  }
}

function useEditDonorForm(
  donor: EditableDonor | null,
  savedValues: EditDonorFormValues,
  onSaved: (values: EditDonorFormValues) => void,
  onOpenChange: EditDonorDialogProps["onOpenChange"],
  onSuccess: EditDonorDialogProps["onSuccess"],
  onNotSetUp: EditDonorDialogProps["onNotSetUp"],
) {
  const form = useAsymForm({
    defaultValues: savedValues,
    validators: {
      onChange: editDonorSchema,
    },
    onSubmit: async ({ value, formApi }) => {
      if (!donor?.id) {
        toast.error("Select a partner first");

        return;
      }

      const patch = buildEditDonorPatch(savedValues, value);

      if (Object.keys(patch).length === 0) {
        onOpenChange(false);

        return;
      }

      try {
        await updateDonor(donor.id, patch);
        toast.success("Partner updated successfully");
        onSaved({ ...value });
        formApi.reset(value);
        onOpenChange(false);
        onSuccess?.();
      } catch (error: unknown) {
        console.error("Error updating partner:", error);

        if (onNotSetUp && isWorkerRecordNotSetUpError(error)) {
          onNotSetUp();

          return;
        }

        const message =
          error instanceof Error ? error.message : "Failed to update partner";

        toast.error(message);
      }
    },
  });

  return form;
}

function EditDonorSaveButton({
  canSubmit,
  isSubmitting,
  formRef,
  labelId,
}: {
  canSubmit: boolean;
  isSubmitting: boolean;
  formRef: React.RefObject<HTMLFormElement | null>;
  labelId: string;
}) {
  const disabled = !canSubmit || isSubmitting;

  const saveRef = useParkedSubmit({
    formRef,
    disabled,
    pending: isSubmitting,
  });

  return (
    <Button
      ref={saveRef}
      aria-labelledby={labelId}
      disabled={disabled}
      type="submit"
    >
      <span id={labelId} className="sr-only">
        {isSubmitting ? "Saving…" : "Save Changes"}
      </span>
      {isSubmitting ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        "Save Changes"
      )}
    </Button>
  );
}

function EditDonorIdentityFields({
  form,
}: {
  form: ReturnType<typeof useEditDonorForm>;
}) {
  return (
    <div className="space-y-4">
      <h4 className="text-sm font-semibold text-foreground">
        Basic information
      </h4>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <form.AppField name="name">
          {(field) => (
            <field.TextField className="sm:col-span-2" label="Full name" />
          )}
        </form.AppField>
      </div>
    </div>
  );
}

function EditDonorLocationField({
  form,
}: {
  form: ReturnType<typeof useEditDonorForm>;
}) {
  return (
    <div className="space-y-4">
      <h4 className="text-sm font-semibold text-foreground">Location</h4>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <form.AppField name="location">
          {(field) => (
            <field.TextField
              className="sm:col-span-2"
              label="Display Location (e.g. Denver, CO)"
              placeholder="City, State"
            />
          )}
        </form.AppField>
      </div>
    </div>
  );
}

function EditDonorPersonalFields({
  form,
}: {
  form: ReturnType<typeof useEditDonorForm>;
}) {
  return (
    <div className="space-y-4">
      <h4 className="text-sm font-semibold text-foreground">
        Personal details
      </h4>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <form.AppField name="organization">
          {(field) => <field.TextField label="Organization" />}
        </form.AppField>

        <form.AppField name="spouse">
          {(field) => <field.TextField label="Spouse" />}
        </form.AppField>

        <form.AppField name="birthday">
          {(field) => <field.TextField label="Birthday" type="date" />}
        </form.AppField>

        <form.AppField name="anniversary">
          {(field) => <field.TextField label="Anniversary" type="date" />}
        </form.AppField>
      </div>
    </div>
  );
}

export function EditDonorDialog({
  donor,
  onOpenChange,
  onSuccess,
  onNotSetUp,
  open,
}: EditDonorDialogProps) {
  const pendingActionLabelId = React.useId();
  const formRef = React.useRef<HTMLFormElement>(null);

  const initialValues = React.useMemo(
    () => createInitialEditDonorFormValues(donor),
    [donor],
  );

  const [lastSave, setLastSave] = React.useState<{
    source: EditDonorFormValues;
    values: EditDonorFormValues;
  } | null>(null);

  const savedValues =
    lastSave?.source === initialValues ? lastSave.values : initialValues;

  const form = useEditDonorForm(
    donor,
    savedValues,
    (values) => setLastSave({ source: initialValues, values }),
    onOpenChange,
    onSuccess,
    onNotSetUp,
  );

  const identity = donor?.id ?? "";
  const shownIdentity = React.useRef(identity);
  React.useEffect(() => {
    if (shownIdentity.current === identity) {
      return;
    }

    shownIdentity.current = identity;
    form.reset(initialValues);
  }, [form, identity, initialValues]);

  const handleClose = React.useCallback(() => {
    form.reset(savedValues);
    onOpenChange(false);
  }, [form, savedValues, onOpenChange]);

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose();

          return;
        }

        onOpenChange(nextOpen);
      }}
      open={open}
    >
      <DialogContent className="sm:max-w-175" scrollable>
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold tracking-tight">
            Edit partner
          </DialogTitle>
          <DialogDescription>
            Update {donor?.name}&apos;s information.
          </DialogDescription>
        </DialogHeader>

        <form
          ref={formRef}
          tabIndex={-1}
          className="space-y-6 py-4 outline-none"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            form.handleSubmit().catch(() => undefined);
          }}
        >
          <EditDonorIdentityFields form={form} />

          <div className="space-y-4">
            <h4 className="text-sm font-semibold text-foreground">
              Contact information
            </h4>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <form.AppField name="phone">
                {(field) => <field.TextField label="Primary phone" />}
              </form.AppField>

              <form.AppField name="mobile">
                {(field) => <field.TextField label="Mobile / Text" />}
              </form.AppField>

              <form.AppField name="work_phone">
                {(field) => <field.TextField label="Work phone" />}
              </form.AppField>

              <form.AppField name="preferred_contact">
                {(field) => (
                  <field.SelectField
                    label="Preferred contact"
                    options={PREFERRED_CONTACT_OPTIONS}
                    placeholder="No preference"
                  />
                )}
              </form.AppField>

              <form.AppField name="website">
                {(field) => <field.TextField label="Website" />}
              </form.AppField>
            </div>
          </div>

          <EditDonorLocationField form={form} />

          <EditDonorPersonalFields form={form} />

          <DialogFooter className="gap-2 pt-4 sm:gap-0">
            <Button onClick={handleClose} type="button" variant="outline">
              Cancel
            </Button>

            <form.Subscribe
              selector={(state) => ({
                canSubmit: state.canSubmit,
                isSubmitting: state.isSubmitting,
              })}
            >
              {({ canSubmit, isSubmitting }) => (
                <EditDonorSaveButton
                  canSubmit={canSubmit}
                  isSubmitting={isSubmitting}
                  formRef={formRef}
                  labelId={`${pendingActionLabelId}-22`}
                />
              )}
            </form.Subscribe>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
