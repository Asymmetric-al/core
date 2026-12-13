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

export function DonorsPageActivityDialogs() {
  const view = useDonorsPageViewFields();
  const { selected: selectedDonor } = view.donors;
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
              {noteComposer.activityType === "note"
                ? "Add note"
                : noteComposer.activityType === "call"
                  ? "Log Call"
                  : noteComposer.activityType === "meeting"
                    ? "Log Meeting"
                    : "Log Email"}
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

              void handleNoteComposerSave();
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
                  placeholder={
                    noteComposer.activityType === "call"
                      ? "What did you discuss?"
                      : noteComposer.activityType === "meeting"
                        ? "Meeting notes..."
                        : "Type your note here..."
                  }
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
        donor={selectedDonor}
        onOpenChange={(open) => {
          if (open) {
            editDialog.open();

            return;
          }

          editDialog.close();
        }}
        onSuccess={refreshDonors}
        onNotSetUp={view.status.refusedNotSetUp}
        open={editDialog.isOpen}
      />
    </>
  );
}
