"use client";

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
import { AlertCircle } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { BOOKS_REFUSED } from "@asym/api/admin/accounting/answer";
import { OPENING_LINE_LIMIT } from "@asym/api/admin/accounting/opening-package";

import { runDetached } from "../_lib/route-guards";
import { counted } from "./bank-words";
import { RadioQuestion } from "./books-form";
import { OPENING_FILE_BYTES, readOpeningFile } from "./opening-file";
import { OPENING_PRIVACY, excessWords, plainLine } from "./opening-words";

import type { OpeningFileRead } from "./opening-file";
import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";
import type { OpeningLine } from "@asym/api/admin/accounting/opening-package";

const PROBLEMS_SHOWN = 50;

const WAYS = [
  { value: "replace", title: "Put them in place of the lines here now" },
  { value: "add", title: "Add them to the lines here now" },
];

function Read({ read }: { read: OpeningFileRead }) {
  switch (read.state) {
    case "unreadable": {
      return (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>This file can’t be used</AlertTitle>
          <AlertDescription>{read.message}</AlertDescription>
        </Alert>
      );
    }

    case "problems": {
      const shown = read.problems.slice(0, PROBLEMS_SHOWN);
      const others = read.problems.length - shown.length;

      return (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>No line was brought in yet</AlertTitle>
          <AlertDescription>
            <p>Correct these rows in your file and choose it again:</p>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {shown.map(({ row, message }) => (
                <li key={`${row}-${message}`} className="wrap-anywhere">
                  Row {row}: {message}
                </li>
              ))}
            </ul>
            {others > 0 ? <p>And {counted(others, "other problem")}.</p> : null}
          </AlertDescription>
        </Alert>
      );
    }

    case "read": {
      const excess = read.lines.reduce(
        (sum, { balance }) => sum + (balance ?? 0),
        0,
      );

      return (
        <p role="status" className="text-sm">
          {counted(read.lines.length, "line")} read. {excessWords(excess)}
        </p>
      );
    }

    default: {
      return read satisfies never;
    }
  }
}

export function OpeningImport({
  review,
  pending,
  onSave,
  onCancel,
  children,
}: {
  review: OpeningReview;
  pending: boolean;
  onSave: (lines: readonly OpeningLine[]) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [read, setRead] = useState<OpeningFileRead | null>(null);
  const [way, setWay] = useState<string>();
  const [checked, setChecked] = useState(false);
  const now = review.lines.map((line) => plainLine(line));
  const lines = read?.state === "read" ? read.lines : null;
  const together = way === "add" ? [...now, ...(lines ?? [])] : lines;

  const fileProblem =
    read === null || (lines === null && checked) ? "Choose a file." : undefined;

  const wayProblem =
    now.length > 0 && way === undefined ? "Choose an answer." : undefined;

  const tooMany =
    together !== null && together.length > OPENING_LINE_LIMIT
      ? BOOKS_REFUSED.package_too_long
      : undefined;

  const choose = async (file: File | undefined) => {
    if (!file) {
      setRead(null);

      return;
    }

    setRead(
      file.size > OPENING_FILE_BYTES
        ? { state: "unreadable", message: "This file is larger than 2 MB." }
        : readOpeningFile(new Uint8Array(await file.arrayBuffer()), {
            funds: review.fundChoices,
            files: review.files,
          }),
    );
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    if (together === null || wayProblem || tooMany) {
      setChecked(true);

      return;
    }

    onSave(together);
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
          Bring lines from a spreadsheet
        </h4>
        <p className="text-sm text-muted-foreground">
          Download the file, fill it in with your spreadsheet program, save it
          as CSV and choose it here. The Gift column takes the ID at the end of
          a gift’s address in Asym, or how your own records name it. The
          Evidence column takes the name of a file you added here.{" "}
          {OPENING_PRIVACY}
        </p>
      </div>
      <Field data-invalid={checked && fileProblem !== undefined}>
        <FieldLabel htmlFor={`${id}-file`}>Your spreadsheet</FieldLabel>
        <Input
          id={`${id}-file`}
          type="file"
          accept=".csv,text/csv"
          autoFocus
          aria-invalid={checked && fileProblem !== undefined}
          aria-describedby={[
            `${id}-file-description`,
            ...(checked && fileProblem ? [`${id}-file-problem`] : []),
          ].join(" ")}
          onClick={(event) => {
            event.currentTarget.value = "";
          }}
          onChange={(event) => runDetached(choose(event.target.files?.[0]))}
        />
        <FieldDescription id={`${id}-file-description`}>
          A CSV file with {OPENING_LINE_LIMIT} lines or fewer.
        </FieldDescription>
        {checked && fileProblem ? (
          <FieldError id={`${id}-file-problem`}>{fileProblem}</FieldError>
        ) : null}
      </Field>
      {read ? <Read read={read} /> : null}
      {lines && now.length > 0 ? (
        <RadioQuestion
          id={`${id}-way`}
          question="What should happen with these lines?"
          options={WAYS}
          value={way}
          onChange={setWay}
          problem={checked ? wayProblem : undefined}
        />
      ) : null}
      {tooMany ? <FieldError>{tooMany}</FieldError> : null}
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} focusableWhenDisabled>
          {pending ? "Saving…" : "Save these lines"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
