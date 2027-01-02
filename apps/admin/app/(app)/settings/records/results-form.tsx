"use client";

import { RecordForm } from "../../field-accounts/reimbursements/record-form";
import { inNumbers, kindName, recordsIn } from "./records-words";

import type { useSavingResults } from "./records-api";
import type { RecordKind } from "@asym/api/field-accounts/records/answer";

const datesOf = (count: number) =>
  count === 1
    ? "The date of 1 record is recorded."
    : `The dates of ${recordsIn(count)} are recorded.`;

const leftWith = (count: number) =>
  count === 1 ? " 1 is left." : ` ${inNumbers(count)} are left.`;

export function ResultsForm({
  legalEntityId,
  kind: { purpose, due, next },
  saving,
  onSaved,
}: {
  legalEntityId: string;
  kind: RecordKind;
  saving: ReturnType<typeof useSavingResults>;
  onSaved: (words: string) => void;
}) {
  const description = [
    `The period of ${recordsIn(due)} has started. Asym records until which day each one is kept. Another choice of period doesn’t change that day later.`,
    next.moves === 0
      ? ""
      : `${recordsIn(next.moves)} ${next.moves === 1 ? "gets" : "get"} another day than was recorded before, because the review changed.`,
    next.records < due
      ? `Only ${inNumbers(next.records)} fit in one step. Do it again for the others.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <RecordForm
      title={`Record the dates of ${kindName(purpose)}`}
      description={description}
      failure={saving.error}
      isPending={saving.isPending}
      submitLabel="Record the dates"
      onSubmit={() =>
        saving.send(
          { legalEntityId, purpose, reviewedSha256: next.sha256 },
          {
            onSaved: ({ recorded, remaining }) =>
              onSaved(
                `${datesOf(recorded)}${remaining === 0 ? "" : leftWith(remaining)}`,
              ),
          },
        )
      }
    />
  );
}
