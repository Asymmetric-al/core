"use client";

import { FILES_CLOSED } from "@asym/api/files/uploads-closed";
import { Button } from "@asym/ui/components/shadcn/button";
import { useMutation } from "@tanstack/react-query";
import { createContext, useContext, useState } from "react";

import { isNotAllowed } from "./accounting-api";
import { FILES_NOT_SCANNED } from "./bank-words";
import { focusField } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { FileField } from "./file-field";
import { openingFileProblem, uploadOpeningFile } from "./opening-api";

export const EvidenceUploadsAllowed = createContext(false);

export function useEvidenceFile() {
  const [chosen, setChosen] = useState<File | null>(null);
  const [cleared, setCleared] = useState(0);
  const upload = useMutation({ mutationFn: uploadOpeningFile });
  const unfit = chosen === null ? undefined : openingFileProblem(chosen);

  const failure = upload.error
    ? (isNotAllowed(upload.error) && NOT_ALLOWED) || upload.error.message
    : undefined;

  return {
    name: chosen?.name ?? "",
    fileId: upload.data ?? null,
    pending: upload.isPending,
    problem: unfit ?? failure,
    cleared,
    choose: (file: File | null) => {
      setChosen(file);
      upload.reset();

      if (file && openingFileProblem(file) === undefined) {
        upload.mutate(file);
      }
    },
    clear: () => {
      setChosen(null);
      setCleared((times) => times + 1);
      upload.reset();
    },
  };
}

export type EvidenceFile = ReturnType<typeof useEvidenceFile>;

export const evidenceProblem = ({ pending, problem }: EvidenceFile) =>
  pending ? "Wait until the file has arrived." : problem;

export function EvidenceFileField({
  id,
  file,
  problem,
}: {
  id: string;
  file: EvidenceFile;
  problem: string | undefined;
}) {
  const { name, pending, fileId, cleared } = file;
  const allowed = useContext(EvidenceUploadsAllowed);

  return (
    <div className="flex flex-col gap-2">
      {allowed ? (
        <FileField
          key={cleared}
          id={id}
          label="File (optional)"
          description={`A letter, a bill or a list that shows this: a PDF, a photo or a CSV file, 15 MB at most. ${FILES_NOT_SCANNED}`}
          problem={file.problem ?? problem}
          onChoose={file.choose}
        />
      ) : (
        <p className="text-sm text-muted-foreground" id={id} tabIndex={-1}>
          {FILES_CLOSED}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="status" className="wrap-anywhere">
          {pending ? `Adding ${name}…` : null}
          {fileId ? `${name} was added.` : null}
        </p>
        {name && !pending ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Remove file ${name}`}
            onClick={() => {
              file.clear();
              focusField(id);
            }}
          >
            Remove
          </Button>
        ) : null}
      </div>
    </div>
  );
}
