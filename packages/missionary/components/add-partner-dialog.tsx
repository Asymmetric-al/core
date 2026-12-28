"use client";

import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { FieldGroup } from "@asym/ui/components/shadcn/field";
import { Loader2 } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { addPartner, AddPartnerRefused } from "./add-partner-api";
import {
  createInitialPartnerFormValues,
  PARTNER_FREQUENCY_OPTIONS,
  partnerSchema,
} from "./add-partner-form-model";
import { useParkedSubmit } from "../hooks/use-parked-submit";

export interface AddPartnerDialogProps {
  onSuccess?: () => void;
  onNotSetUp?: () => void;
  trigger?: React.ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const PARTNER_TYPE_OPTIONS = [
  { label: "Person", value: "Person" },
  { label: "Church", value: "Church" },
  { label: "Organization", value: "Organization" },
  { label: "I don't know yet", value: "Individual" },
] as const;

function AddPartnerButton({
  canSubmit,
  isSubmitting,
  formRef,
}: {
  canSubmit: boolean;
  isSubmitting: boolean;
  formRef: React.RefObject<HTMLFormElement | null>;
}) {
  const saveRef = useParkedSubmit({
    formRef,
    disabled: !canSubmit || isSubmitting,
    pending: isSubmitting,
  });

  return (
    <Button
      ref={saveRef}
      aria-busy={isSubmitting}
      disabled={!canSubmit || isSubmitting}
      type="submit"
    >
      {isSubmitting ? (
        <>
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span className="sr-only">Adding partner</span>
        </>
      ) : (
        "Add Partner"
      )}
    </Button>
  );
}

function logPartnerSubmitError(cause: unknown) {
  console.error("Error submitting partner form:", cause);
}

export function AddPartnerDialog({
  onSuccess,
  onNotSetUp,
  trigger,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: AddPartnerDialogProps) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = isControlled ? controlledOnOpenChange : setInternalOpen;

  const formRef = React.useRef<HTMLFormElement>(null);

  const form = useAsymForm({
    defaultValues: createInitialPartnerFormValues(),
    canSubmitWhenInvalid: true,
    validators: {
      onChange: partnerSchema,
    },
    onSubmitInvalid: () => {
      requestAnimationFrame(() => {
        formRef.current
          ?.querySelector<HTMLElement>('[aria-invalid="true"]')
          ?.focus();
      });
    },
    onSubmit: async ({ value }) => {
      try {
        await addPartner(partnerSchema.parse(value));

        toast.success("Partner added successfully");
        form.reset(createInitialPartnerFormValues());
        setOpen?.(false);
        onSuccess?.();
      } catch (error: unknown) {
        console.error("Error adding partner:", error);

        if (onNotSetUp && isWorkerRecordNotSetUpError(error)) {
          onNotSetUp();

          return;
        }

        // Plain words, never the server's own message (WP2b, AL-2675).
        if (error instanceof AddPartnerRefused && error.status === 409) {
          toast.error("This form was already used for a different partner.", {
            description: "Press Add Partner again.",
          });
        } else if (error instanceof AddPartnerRefused && error.status < 502) {
          toast.error("The partner wasn't added.", {
            description:
              "Something went wrong on our side, so nothing was saved. Your details are still in the form.",
          });
        } else {
          toast.error("We couldn't confirm the partner was added.", {
            description:
              "Check your connection, then press Add Partner again with the same details. The partner won't be added twice.",
          });
        }
      }
    },
  });

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        form.reset(createInitialPartnerFormValues());
      }

      setOpen?.(nextOpen);
    },
    [form, setOpen],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {trigger ? <DialogTrigger render={trigger} /> : null}
      <DialogContent className="sm:max-w-125" scrollable>
        <DialogHeader>
          <DialogTitle>Add partner</DialogTitle>
          <DialogDescription>
            Enter the details for your new ministry partner
          </DialogDescription>
        </DialogHeader>

        <form
          ref={formRef}
          tabIndex={-1}
          className="flex flex-col gap-6 outline-none"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            form.handleSubmit().catch(logPartnerSubmitError);
          }}
        >
          <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <form.AppField name="name">
              {(field) => (
                <field.TextField
                  className="sm:col-span-2"
                  label="Name"
                  placeholder="Person, church or organization"
                />
              )}
            </form.AppField>

            <form.AppField name="phone">
              {(field) => (
                <field.TextField
                  className="sm:col-span-2"
                  label="Phone"
                  placeholder="(555) 000-0000"
                />
              )}
            </form.AppField>

            <form.AppField name="type">
              {(field) => (
                <field.SelectField
                  label="Who is this partner?"
                  description="For a couple or family, choose “I don't know yet”. Your office can record who belongs together."
                  options={PARTNER_TYPE_OPTIONS}
                  placeholder="Choose one"
                />
              )}
            </form.AppField>

            <form.AppField name="frequency">
              {(field) => (
                <field.SelectField
                  label="Expected giving frequency"
                  description="What you expect from this partner. It doesn’t set up a recurring gift."
                  options={PARTNER_FREQUENCY_OPTIONS}
                  placeholder="Choose one"
                />
              )}
            </form.AppField>

            <form.AppField name="location">
              {(field) => (
                <field.TextField
                  className="sm:col-span-2"
                  label="Location"
                  placeholder="Denver, CO"
                />
              )}
            </form.AppField>
          </FieldGroup>

          <div className="grid grid-cols-2 gap-3 pt-4">
            <Button
              onClick={() => handleOpenChange(false)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>

            <form.Subscribe
              selector={(state) => ({
                canSubmit: ![
                  state.fieldMeta.name,
                  state.fieldMeta.location,
                ].some((field) => field?.isTouched && !field.isValid),
                isSubmitting: state.isSubmitting,
              })}
            >
              {({ canSubmit, isSubmitting }) => (
                <AddPartnerButton
                  canSubmit={canSubmit}
                  isSubmitting={isSubmitting}
                  formRef={formRef}
                />
              )}
            </form.Subscribe>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
