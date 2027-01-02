"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId, useState } from "react";

import {
  ActionDialog,
  ReasonField,
  reasonProblem,
  useFieldErrors,
  useLatchedSubmit,
} from "./worker-dialogs";
import { removeRealPhoto, setRealPhoto } from "./workers-api";
import type { Worker } from "./workers-api";

const PHOTO_MAX_BYTES = 4_000_000;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

function photoProblem(file: File | null): string | null {
  if (!file) {
    return "Choose a photo.";
  }

  if (!PHOTO_TYPES.includes(file.type)) {
    return "Choose a JPEG, PNG or WebP picture.";
  }

  return file.size > PHOTO_MAX_BYTES
    ? "Choose a picture of 4 MB or less."
    : null;
}

type DialogProps = { worker: Worker; onDone: (message: string) => void };

function usePhotoDialog() {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const latch = useLatchedSubmit();
  const fields = useFieldErrors();

  return {
    id,
    open,
    reason,
    latch,
    fields,
    openChange: (next: boolean) => {
      setOpen(next);

      if (!next) {
        setReason("");
        latch.setError(null);
        fields.reset();
      }
    },
    reasonField: (
      <ReasonField
        id={`${id}-reason`}
        value={reason}
        onChange={(next) => {
          setReason(next);
          fields.clear("reason");
        }}
        disabled={latch.pending}
        error={fields.errors.reason}
      />
    ),
  };
}

function SetPhotoDialog({ worker, onDone }: DialogProps) {
  const dialog = usePhotoDialog();
  const { id, latch, fields, reason } = dialog;
  const [file, setFile] = useState<File | null>(null);

  const openChange = (next: boolean) => {
    setFile(null);
    dialog.openChange(next);
  };

  const problem = fields.errors.photo;

  return (
    <ActionDialog
      trigger="Set real photo"
      triggerLabel={`Set real photo for ${worker.displayName}`}
      title={`Set ${worker.displayName}'s real photo`}
      description="The photo replaces any photo already recorded. Only people who may see the legal name can open it, and each opening is recorded."
      submitLabel={latch.pending ? "Saving…" : "Save photo"}
      latch={latch}
      open={dialog.open}
      onOpenChange={openChange}
      onSubmit={() => {
        const message = photoProblem(file);

        const valid = fields.check([
          ...(message
            ? [{ field: "photo" as const, message, focus: `${id}-photo` }]
            : []),
          ...reasonProblem(reason, `${id}-reason`),
        ]);

        if (!valid || !file) {
          return;
        }

        latch
          .run(async () => {
            await setRealPhoto(worker.assignmentId, file, reason);
            openChange(false);
            onDone("Real photo saved.");
          })
          .catch(globalThis.reportError);
      }}
    >
      <Field data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor={`${id}-photo`}>Photo</FieldLabel>
        <Input
          id={`${id}-photo`}
          type="file"
          accept={PHOTO_TYPES.join(",")}
          required
          disabled={latch.pending}
          aria-invalid={problem ? true : undefined}
          aria-describedby={
            problem ? `${id}-photo-note ${id}-photo-error` : `${id}-photo-note`
          }
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            fields.clear("photo");
          }}
        />
        <FieldDescription id={`${id}-photo-note`}>
          A JPEG, PNG or WebP picture of 4 MB or less. Location and camera
          details are removed.
        </FieldDescription>
        {problem ? (
          <FieldError id={`${id}-photo-error`}>{problem}</FieldError>
        ) : null}
      </Field>
      {dialog.reasonField}
    </ActionDialog>
  );
}

function RemovePhotoDialog({ worker, onDone }: DialogProps) {
  const dialog = usePhotoDialog();
  const { id, latch, fields, reason } = dialog;

  return (
    <ActionDialog
      trigger="Remove real photo"
      triggerLabel={`Remove real photo for ${worker.displayName}`}
      title={`Remove ${worker.displayName}'s real photo`}
      description="Nobody can open the photo once it is removed."
      submitLabel={latch.pending ? "Removing…" : "Remove photo"}
      latch={latch}
      open={dialog.open}
      onOpenChange={dialog.openChange}
      onSubmit={() => {
        if (!fields.check(reasonProblem(reason, `${id}-reason`))) {
          return;
        }

        latch
          .run(async () => {
            const { changed } = await removeRealPhoto(
              worker.assignmentId,
              reason,
            );

            dialog.openChange(false);
            onDone(
              changed ? "Real photo removed." : "No real photo was recorded.",
            );
          })
          .catch(globalThis.reportError);
      }}
    >
      {dialog.reasonField}
    </ActionDialog>
  );
}

export function WorkerRealPhoto({ worker }: { worker: Worker }) {
  const [message, setMessage] = useState("");

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <SetPhotoDialog worker={worker} onDone={setMessage} />
        <RemovePhotoDialog worker={worker} onDone={setMessage} />
      </div>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {message}
      </p>
    </div>
  );
}
