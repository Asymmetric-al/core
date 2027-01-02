"use client";

import { RadioQuestion } from "./books-form";
import {
  KIND_OPTIONS,
  dayProblem,
  oneLine,
  referenceProblem,
} from "./entries-words";
import { TextField } from "./text-field";

const KINDS = KIND_OPTIONS.flatMap(({ value, title }) =>
  value === "reconciling" ? [] : [{ value, title }],
);

export interface PostingDraft {
  date: string;
  reference: string;
  kind: "ordinary" | "adjusting";
}

export const newPosting = (today: string): PostingDraft => ({
  date: today,
  reference: "",
  kind: "ordinary",
});

export const postingProblems = (
  id: string,
  { date, reference }: PostingDraft,
  today: string,
) => [
  { id: `${id}-date`, message: dayProblem(date, today) },
  { id: `${id}-reference`, message: referenceProblem(reference) },
];

export const askedPosting = (
  { date, reference, kind }: PostingDraft,
  reason: string,
) => ({
  entryDate: date,
  entryKind: kind,
  reason: oneLine(reason),
  reference: oneLine(reference) || null,
});

export function PostingFields({
  id,
  posting,
  onChange,
  problemOf,
  referenceHelp,
}: {
  id: string;
  posting: PostingDraft;
  onChange: (posting: PostingDraft) => void;
  problemOf: (id: string) => string | undefined;
  referenceHelp?: string;
}) {
  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <div className="w-full sm:w-56">
          <TextField
            id={`${id}-date`}
            label="Date"
            value={posting.date}
            onChange={(date) => onChange({ ...posting, date })}
            problem={problemOf(`${id}-date`)}
            type="date"
            autoFocus
            required
          />
        </div>
        <div className="min-w-0 flex-1 basis-56">
          <TextField
            id={`${id}-reference`}
            label={referenceHelp ? "Reference" : "Reference (optional)"}
            description={referenceHelp}
            value={posting.reference}
            onChange={(reference) => onChange({ ...posting, reference })}
            problem={problemOf(`${id}-reference`)}
          />
        </div>
      </div>
      <RadioQuestion
        id={`${id}-kind`}
        question="What kind of entry is it?"
        description="A soft-closed month only takes an adjusting entry, from someone with the right to adjust it."
        options={KINDS}
        value={posting.kind}
        onChange={(value) => {
          const next = KINDS.find((one) => one.value === value);

          if (next) {
            onChange({ ...posting, kind: next.value });
          }
        }}
        problem={undefined}
        required
      />
    </>
  );
}
