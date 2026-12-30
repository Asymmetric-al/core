"use client";

import {
  OPENING_FILE_SHOWS,
  openingFileShowsSchema,
} from "@asym/api/admin/accounting/opening-answer";
import type {
  OpeningFileShows,
  OpeningReview,
} from "@asym/api/admin/accounting/opening-answer";
import { FILES_CLOSED } from "@asym/api/files/uploads-closed";
import { OPENING_TEXT_LIMITS } from "@asym/api/admin/accounting/opening-package";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";

import { runDetached } from "../_lib/route-guards";
import { ACCOUNTING_QUERY_KEY, isNotAllowed } from "./accounting-api";
import { useProblems } from "./bank-forms";
import { FILES_NOT_SCANNED } from "./bank-words";
import { RadioQuestion, focusSoon } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { hasText } from "./chart-words";
import { oneLine } from "./entries-words";
import { LockedFields } from "./locked-fields";
import { Moment } from "./moment";
import {
  OPENING_FILE_ACCEPT,
  isOpeningFileMissing,
  keepOpeningFile,
  openingFilePath,
  openingFileProblem,
  uploadOpeningFile,
} from "./opening-api";
import { OPENING_PRIVACY, SHOWS_WORDS } from "./opening-words";
import { TextField } from "./text-field";

const DOWNLOAD_FAILURES = {
  403: NOT_ALLOWED,
};

interface Kept {
  file: File;
  shows: OpeningFileShows;
  label: string;
}

function useKeepFile(legalEntityId: string, onKept: () => void) {
  const queryClient = useQueryClient();
  const uploaded = useRef<{ file: File; fileId: string } | null>(null);
  const [asked, setAsked] = useState<string | null>(null);

  const keep = useMutation({
    mutationFn: async ({ file, shows, label }: Kept) => {
      if (uploaded.current?.file !== file) {
        uploaded.current = { file, fileId: await uploadOpeningFile(file) };
      }

      const { fileId } = uploaded.current;
      setAsked(fileId);

      return await keepOpeningFile({ legalEntityId, fileId, shows, label });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      onKept();
    },
    onError: async (error) => {
      if (isOpeningFileMissing(error)) {
        uploaded.current = null;
        setAsked(null);
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
    },
  });

  return { keep, asked };
}

function FileForm({
  review,
  onDone,
}: {
  review: OpeningReview;
  onDone: () => void;
}) {
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [shows, setShows] = useState<OpeningFileShows>();
  const [label, setLabel] = useState("");
  const { keep, asked } = useKeepFile(review.legalEntityId, onDone);

  const keptAfterAll =
    keep.isError && review.files.some(({ fileId }) => fileId === asked);

  const settle = useEffectEvent(onDone);

  useEffect(() => {
    if (keptAfterAll) {
      settle();
    }
  }, [keptAfterAll]);

  const taken = review.files.some(
    (one) => one.label.toLowerCase() === oneLine(label).toLowerCase(),
  );

  const labelProblem = hasText(label, OPENING_TEXT_LIMITS.fileLabel)
    ? undefined
    : `Give a name of ${OPENING_TEXT_LIMITS.fileLabel} characters or fewer.`;

  const problems = useProblems([
    { id: `${id}-file`, message: openingFileProblem(file) },
    {
      id: `${id}-shows`,
      message: shows === undefined ? "Choose an answer." : undefined,
    },
    {
      id: `${id}-label`,
      message: taken ? "Another file here has this name." : labelProblem,
    },
  ]);

  const missing = problems.list("This file can’t be added yet");
  const fileProblem = problems.problemOf(`${id}-file`);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!keep.isPending && problems.check() && file && shows) {
      keep.mutate({ file, shows, label: oneLine(label) });
    }
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h4 id={`${id}-title`} className="text-sm font-medium">
          Add a file
        </h4>
        <p className="text-sm text-muted-foreground">
          Asym keeps the file with these books. Only people who may set up
          accounting can open it.
        </p>
      </div>
      {missing}
      <LockedFields locked={keep.isPending}>
        <Field data-invalid={fileProblem !== undefined}>
          <FieldLabel htmlFor={`${id}-file`}>File</FieldLabel>
          <Input
            id={`${id}-file`}
            type="file"
            accept={OPENING_FILE_ACCEPT}
            autoFocus
            aria-invalid={fileProblem !== undefined}
            aria-describedby={[
              `${id}-file-description`,
              ...(fileProblem ? [`${id}-file-problem`] : []),
            ].join(" ")}
            onClick={(event) => {
              event.currentTarget.value = "";
            }}
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
              keep.reset();
            }}
          />
          <FieldDescription id={`${id}-file-description`}>
            A PDF, a photo or a CSV file, 15 MB at most. {FILES_NOT_SCANNED}
          </FieldDescription>
          {fileProblem ? (
            <FieldError id={`${id}-file-problem`} role={undefined}>
              {fileProblem}
            </FieldError>
          ) : null}
        </Field>
        <RadioQuestion
          id={`${id}-shows`}
          question="What does it show?"
          options={OPENING_FILE_SHOWS.map((value) => ({
            value,
            title: SHOWS_WORDS[value],
          }))}
          value={shows}
          onChange={(value) => setShows(openingFileShowsSchema.parse(value))}
          problem={problems.problemOf(`${id}-shows`)}
        />
        <TextField
          id={`${id}-label`}
          label="Name"
          description={`What your team calls it. ${OPENING_PRIVACY}`}
          value={label}
          onChange={setLabel}
          problem={problems.problemOf(`${id}-label`)}
        />
      </LockedFields>
      {keep.error && !missing ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>The file wasn’t added</AlertTitle>
          <AlertDescription>
            {isNotAllowed(keep.error) ? NOT_ALLOWED : keep.error.message}
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={keep.isPending} focusableWhenDisabled>
          {keep.isPending ? "Adding…" : "Add file"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onDone}
          disabled={keep.isPending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function OpeningFiles({
  review,
  canManage,
  canAdd,
}: {
  review: OpeningReview;
  canManage: boolean;
  canAdd: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [adding, setAdding] = useState(false);
  const { download, buttonProps } = useOwnApiDownload();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-sm font-medium outline-none"
        >
          Files that show your balances
        </h3>
        <p className="text-sm text-muted-foreground">
          A donor’s restriction and unpaid bills each need a file that shows
          them. One file can serve several lines.
        </p>
        {review.state === "open" && !review.filesCanBeAdded ? (
          <p className="text-sm text-muted-foreground">{FILES_CLOSED}</p>
        ) : null}
        {canManage && review.files.length > 0 ? (
          <p className="text-sm text-muted-foreground">{FILES_NOT_SCANNED}</p>
        ) : null}
      </div>
      {review.files.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border text-sm"
        >
          {review.files.map(({ fileId, label, shows, keptAt, keptByName }) => (
            <li
              key={fileId}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
            >
              <div className="flex min-w-0 flex-1 basis-56 flex-col">
                <span className="wrap-anywhere">{label}</span>
                <span className="text-muted-foreground wrap-anywhere">
                  {SHOWS_WORDS[shows]}. Added <Moment at={keptAt} />
                  {keptByName ? ` by ${keptByName}` : null}
                </span>
              </div>
              {canManage ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Download file ${label}`}
                  onClick={() =>
                    runDetached(
                      download(openingFilePath(fileId), {
                        fileName: "opening-evidence",
                        failures: DOWNLOAD_FAILURES,
                      }),
                    )
                  }
                  {...buttonProps}
                >
                  Download file
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">No files yet.</p>
      )}
      {canAdd && adding ? (
        <FileForm
          review={review}
          onDone={() => {
            setAdding(false);
            focusSoon(heading);
          }}
        />
      ) : null}
      {canAdd && review.filesCanBeAdded && !adding ? (
        <Button
          variant="outline"
          className="self-start"
          onClick={() => setAdding(true)}
        >
          Add a file
        </Button>
      ) : null}
    </section>
  );
}
