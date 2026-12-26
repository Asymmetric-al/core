"use client";

import {
  SEALED_CARE_FILE_BYTES,
  SEALED_CARE_FILE_TYPES,
} from "@asym/database/sealed-care";
import { FileDropZone } from "@asym/ui/components/primitives/file-drop-zone";
import type { FileDropZoneWords } from "@asym/ui/components/primitives/file-drop-zone";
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
import { FieldError } from "@asym/ui/components/shadcn/field";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";

import { sealedCareFileProblem } from "../../hooks/use-care";
import type { useAddSealedCareFile } from "../../hooks/use-care";
import { sealedCareFailure } from "./run-change";

const WORDS: FileDropZoneWords = {
  accepted: "PDF, JPEG or PNG",
  limits: "At most 15 MB",
  drop: "Drop a file here, or choose one.",
  choose: "Choose a file",
  replace: "Choose another file",
  remove: "Take away",
  chosen: (fileName) => `${fileName} is chosen.`,
  removed: (fileName) => `${fileName} is taken away.`,
  refused: (refusals) =>
    refusals.some(({ fileSize }) => fileSize > SEALED_CARE_FILE_BYTES)
      ? "This file is larger than 15 MB."
      : "Choose one PDF, JPEG or PNG file.",
};

const FAILURE =
  "The file may not have been added. Try again with the same file, and it is added only once.";

export function AddCaseFileDialog({
  add,
  onClose,
}: {
  add: ReturnType<typeof useAddSealedCareFile>;
  onClose: () => void;
}) {
  const id = useId();
  const sending = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const send = async () => {
    if (sending.current) {
      return;
    }

    const found =
      file === null ? "Choose a file first." : sealedCareFileProblem(file);

    setProblem(found);
    setRefusal(null);

    if (file === null || found !== null) {
      return;
    }

    sending.current = true;
    setPending(true);

    try {
      await add.mutateAsync(file);
      toast.success("File added");
      onClose();
    } catch (error) {
      setRefusal(
        error instanceof Error ? sealedCareFailure(error, FAILURE) : FAILURE,
      );
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>Add a file to this case</DialogTitle>
          <DialogDescription>
            Nobody can change or remove a file once it is added. Core checks its
            type and size, not whether it is safe to open.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            send().catch(globalThis.reportError);
          }}
        >
          {refusal === null ? null : (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{refusal}</AlertDescription>
            </Alert>
          )}
          <fieldset
            disabled={pending}
            aria-describedby={problem === null ? undefined : `${id}-problem`}
            className="contents"
          >
            <FileDropZone
              aria-label="File for this case"
              words={WORDS}
              accept={SEALED_CARE_FILE_TYPES}
              maxSize={SEALED_CARE_FILE_BYTES}
              onFileChange={(next) => {
                setFile(next);
                setProblem(null);
                setRefusal(null);
              }}
            />
          </fieldset>
          <FieldError id={`${id}-problem`}>{problem}</FieldError>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending} focusableWhenDisabled>
              {pending ? "Adding…" : "Add file"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
