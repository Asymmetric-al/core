"use client";

import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { usePreferences } from "@payloadcms/ui";
import { useId, useEffect, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import { isBoolean } from "../../../../../../lib/value-guards";

type WorkspaceValues = {
  inspectorOpen: boolean;
  showSlugChip: boolean;
};

const workspaceSchema = z.object({
  inspectorOpen: z.boolean(),
  showSlugChip: z.boolean(),
});

const defaultWorkspace: WorkspaceValues = {
  inspectorOpen: true,
  showSlugChip: true,
};

type NativeDocumentWorkspaceSettingsDialogProps = {
  open: boolean;
  preferenceKey: string;
  sectionLabel: string;
  onOpenChange: (open: boolean) => void;
};

function WorkspaceSettingsForm({
  initialValues,
  preferenceKey,
  onSaved,
  onCancel,
}: {
  initialValues: WorkspaceValues;
  preferenceKey: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const pendingActionLabelId = useId();

  const { setPreference } = usePreferences();

  const form = useAsymForm({
    defaultValues: initialValues,
    validators: {
      onChange: workspaceSchema,
    },
    onSubmit: async ({ value }) => {
      const parsed = workspaceSchema.parse(value);

      await setPreference(preferenceKey, parsed, true);
      onSaved();
    },
  });

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        runDetached(form.handleSubmit());
      }}
    >
      <form.AppField name="inspectorOpen">
        {(field) => (
          <field.SwitchField
            label="Inspector"
            description="Show document state, details and links beside the form."
          />
        )}
      </form.AppField>

      <form.AppField name="showSlugChip">
        {(field) => (
          <field.SwitchField
            label="Slug"
            description="Show the page address under the title."
          />
        )}
      </form.AppField>

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <form.Subscribe
          selector={(state) => ({
            canSubmit: state.canSubmit,
            isSubmitting: state.isSubmitting,
          })}
        >
          {({ canSubmit, isSubmitting }) => (
            <Button
              aria-labelledby={`${pendingActionLabelId}-18`}
              focusableWhenDisabled={isSubmitting}
              type="submit"
              disabled={!canSubmit || isSubmitting}
            >
              <span id={`${pendingActionLabelId}-18`}>
                {isSubmitting ? "Saving…" : "Save preferences"}
              </span>
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
}

function WorkspaceSettingsInner({
  preferenceKey,
  onDismiss,
}: {
  preferenceKey: string;
  onDismiss: () => void;
}) {
  const { getPreference } = usePreferences();
  const [attempt, setAttempt] = useState(1);
  const [failedAttempt, setFailedAttempt] = useState(0);

  const [initialValues, setInitialValues] = useState<WorkspaceValues | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const pref = await getPreference<Partial<WorkspaceValues> | null>(
        preferenceKey,
      ).catch(() => undefined);

      if (cancelled) {
        return;
      }

      if (pref === undefined) {
        setFailedAttempt(attempt);

        return;
      }

      setInitialValues({
        inspectorOpen: isBoolean(pref?.inspectorOpen)
          ? pref.inspectorOpen
          : defaultWorkspace.inspectorOpen,
        showSlugChip: isBoolean(pref?.showSlugChip)
          ? pref.showSlugChip
          : defaultWorkspace.showSlugChip,
      });
    };

    runDetached(load());

    return () => {
      cancelled = true;
    };
  }, [attempt, getPreference, preferenceKey]);

  if (!initialValues && failedAttempt > 0) {
    const isTrying = attempt > failedAttempt;

    return (
      <div className="flex flex-col gap-6">
        <Alert variant="destructive">
          <AlertDescription>
            Your preferences couldn’t load. Check your connection and try again.
          </AlertDescription>
        </Alert>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDismiss}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={isTrying}
            focusableWhenDisabled
            onClick={() => setAttempt(attempt + 1)}
          >
            {isTrying ? "Trying…" : "Try again"}
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (!initialValues) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading preferences…
      </p>
    );
  }

  return (
    <WorkspaceSettingsForm
      key={`${initialValues.inspectorOpen}-${initialValues.showSlugChip}`}
      initialValues={initialValues}
      preferenceKey={preferenceKey}
      onSaved={onDismiss}
      onCancel={onDismiss}
    />
  );
}

export function NativeDocumentWorkspaceSettingsDialog({
  open,
  preferenceKey,
  sectionLabel,
  onOpenChange,
}: NativeDocumentWorkspaceSettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{sectionLabel} workspace</DialogTitle>
          <DialogDescription>
            Choose what the document workspace shows. Saved to your account.
          </DialogDescription>
        </DialogHeader>

        {open ? (
          <WorkspaceSettingsInner
            preferenceKey={preferenceKey}
            onDismiss={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
