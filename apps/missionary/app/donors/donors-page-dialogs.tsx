"use client";

import { useParkedSubmit } from "@asym/missionary/hooks/use-parked-submit";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import * as React from "react";

import { EditDonorDialog } from "./edit-donor-dialog";
import { useDonorsPageViewFields } from "./use-donors-page-view";

import type { DonorActivityType } from "./donor-mutation-client";

function noteDialogTitle(activityType: DonorActivityType): string {
  switch (activityType) {
    case "note": {
      return "Add note";
    }

    case "call": {
      return "Log Call";
    }

    case "meeting": {
      return "Log Meeting";
    }

    case "email": {
      return "Log Email";
    }

    default: {
      const exhaustive: never = activityType;
      throw new Error(`Unhandled activity type: ${String(exhaustive)}`);
    }
  }
}

function noteDialogPlaceholder(activityType: DonorActivityType): string {
  switch (activityType) {
    case "call": {
      return "What did you discuss?";
    }

    case "meeting": {
      return "Meeting notes...";
    }

    case "note":
    case "email": {
      return "Type your note here...";
    }

    default: {
      const exhaustive: never = activityType;
      throw new Error(`Unhandled activity type: ${String(exhaustive)}`);
    }
  }
}

export function DonorsPageActivityDialogs() {
  const view = useDonorsPageViewFields();
  const { selected: selectedDonor, held } = view.donors;
  const { noteComposer, editDialog } = view;
  const { refreshDonors } = view.actions;
  const handleNoteComposerClose = noteComposer.close;
  const handleNoteComposerSave = noteComposer.save;
  const noteFormRef = React.useRef<HTMLFormElement>(null);

  const noteSaveRef = useParkedSubmit({
    formRef: noteFormRef,
    disabled: noteComposer.isSaving || !noteComposer.noteInput.trim(),
    pending: noteComposer.isSaving,
  });

  return (
    <>
      <Dialog
        open={noteComposer.isOpen}
        onOpenChange={(open) => {
          if (open) {
            noteComposer.open();

            return;
          }

          noteComposer.close();
        }}
      >
        <DialogContent className="sm:max-w-125" scrollable>
          <DialogHeader>
            <DialogTitle>
              {noteDialogTitle(noteComposer.activityType)}
            </DialogTitle>
            <DialogDescription>
              Add to {selectedDonor?.name}&apos;s timeline.
            </DialogDescription>
          </DialogHeader>
          <form
            ref={noteFormRef}
            tabIndex={-1}
            className="grid gap-4 outline-none"
            onSubmit={(event) => {
              event.preventDefault();

              if (noteComposer.isSaving || !noteComposer.noteInput.trim()) {
                return;
              }

              handleNoteComposerSave().catch(() => undefined);
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="activity-note">Activity note</FieldLabel>
                <Textarea
                  id="activity-note"
                  required
                  maxLength={4000}
                  value={noteComposer.noteInput}
                  onChange={(e) => noteComposer.setNoteInput(e.target.value)}
                  placeholder={noteDialogPlaceholder(noteComposer.activityType)}
                  rows={6}
                />
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={handleNoteComposerClose}
              >
                Cancel
              </Button>
              <Button
                ref={noteSaveRef}
                type="submit"
                disabled={
                  noteComposer.isSaving || !noteComposer.noteInput.trim()
                }
              >
                {noteComposer.isSaving ? (
                  <Spinner data-icon="inline-start" aria-label="Saving" />
                ) : (
                  "Save"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <EditDonorDialog
        donor={selectedDonor ?? held}
        onOpenChange={(open) => {
          if (open) {
            editDialog.open();

            return;
          }

          editDialog.close();
        }}
        onSuccess={() => {
          refreshDonors().catch(() => undefined);
        }}
        onNotSetUp={view.status.refusedNotSetUp}
        open={editDialog.isOpen}
      />
    </>
  );
}
