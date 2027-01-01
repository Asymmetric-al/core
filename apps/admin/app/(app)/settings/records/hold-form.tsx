"use client";

import { HOLD_REFERENCE_LIMIT } from "@asym/api/field-accounts/records/answer";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId, useState } from "react";

import { RadioQuestion } from "../../_lib/radio-question";
import { runDetached } from "../../_lib/route-guards";
import { ReadProblem } from "../../field-accounts/read-problem";
import {
  RecordForm,
  useChecked,
} from "../../field-accounts/reimbursements/record-form";
import { oneLine } from "../../field-accounts/reimbursements/reimbursement-words";
import { Choice } from "./choice";
import { focusById } from "./focus-by-id";
import { HOLD_LIST_LIMIT, useAssignmentsToHold } from "./records-api";
import { BASES, HELD_FAMILIES, inNumbers } from "./records-words";

import type { usePlacingHold } from "./records-api";
import type {
  HeldFamily,
  HoldBasis,
} from "@asym/api/field-accounts/records/answer";

const ALL = "all";

function AssignmentChoice({
  legalEntityId,
  value,
  onChange,
}: {
  legalEntityId: string;
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const query = useAssignmentsToHold(legalEntityId);

  if (query.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading the support assignments…
      </p>
    );
  }

  if (query.isError) {
    return (
      <div className="flex flex-col items-start gap-2">
        <ReadProblem
          warning
          title="The support assignments couldn’t load"
          description="You can hold the records of all of them now, or try again to choose one."
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={() => runDetached(query.refetch())}
        >
          Try again
        </Button>
      </div>
    );
  }

  const { assignments, withheld, cut } = query.data;

  return (
    <div className="flex flex-col gap-2">
      <Choice
        label="Support assignment"
        options={[
          { value: ALL, label: "All support assignments" },
          ...assignments.map(({ id, name }) => ({ value: id, label: name })),
        ]}
        value={value ?? ALL}
        onChange={(next) => onChange(next === ALL ? null : next)}
      />
      {withheld ? (
        <p className="text-sm text-muted-foreground">
          Support assignments with a protected person, or with one whose
          security level nobody has reviewed, aren’t in this list. Hold the
          records of all of them instead.
        </p>
      ) : null}
      {cut ? (
        <p className="text-sm text-muted-foreground">
          Only the newest {inNumbers(HOLD_LIST_LIMIT)} are in this list. For
          another one, hold the records of all of them.
        </p>
      ) : null}
    </div>
  );
}

export function HoldForm({
  legalEntityId,
  today,
  canChooseAssignment,
  saving,
  onSaved,
}: {
  legalEntityId: string;
  today: string;
  canChooseAssignment: boolean;
  saving: ReturnType<typeof usePlacingHold>;
  onSaved: (words: string) => void;
}) {
  const basisId = useId();
  const [assignment, setAssignment] = useState<string | null>(null);
  const [family, setFamily] = useState<HeldFamily | null>(null);
  const [basis, setBasis] = useState<HoldBasis>();
  const [reference, setReference] = useState("");
  const [reviewOn, setReviewOn] = useState("");

  const form = useChecked(
    [
      {
        field: "basis",
        text: "Choose why the records must stay.",
        wrong: basis === undefined,
      },
      {
        field: "reference",
        text: "Write a reference.",
        wrong: oneLine(reference) === "",
      },
      {
        field: "reviewOn",
        text: "Choose today or a later day.",
        wrong: reviewOn < today,
      },
    ].flatMap(({ field, text, wrong }) => (wrong ? [{ field, text }] : [])),
  );

  const save = () => {
    if (!form.check() || basis === undefined) {
      return;
    }

    saving.send(
      {
        legalEntityId,
        supportAssignmentId: assignment,
        family,
        basis,
        reference: oneLine(reference),
        reviewOn,
      },
      {
        onSaved: ({ released }) =>
          onSaved(
            released
              ? "This hold was placed before, and somebody has released it since."
              : "The hold is placed. Its records stay until somebody releases it.",
          ),
      },
    );
  };

  return (
    <RecordForm
      title="Place a legal hold"
      description="The records stay, also after their period, until somebody releases the hold. Support, expenses and payments go on as before."
      problems={form.shown}
      summary={form.summary}
      onChoose={(field) => {
        if (field === "basis") {
          focusById(basisId);
        } else {
          form.focusField(field);
        }
      }}
      failure={saving.error}
      isPending={saving.isPending}
      submitLabel="Place the hold"
      onSubmit={save}
    >
      <RadioQuestion
        id={basisId}
        question="Why the records must stay"
        options={BASES}
        value={basis}
        onChange={(value) =>
          setBasis(BASES.find((one) => one.value === value)?.value)
        }
        problem={form.problemOf("basis")}
      />
      {canChooseAssignment ? (
        <AssignmentChoice
          legalEntityId={legalEntityId}
          value={assignment}
          onChange={setAssignment}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          You can’t open support assignments, so this hold covers all of them.
        </p>
      )}
      <Choice
        label="Kind of records"
        options={[
          { value: ALL, label: "All kinds" },
          ...HELD_FAMILIES.map(({ value, title }) => ({ value, label: title })),
        ]}
        value={family ?? ALL}
        onChange={(next) =>
          setFamily(
            HELD_FAMILIES.find(({ value }) => value === next)?.value ?? null,
          )
        }
      />
      <LabeledField
        label="Reference"
        description="For example the number of the case. Everybody who manages these records can read it."
        error={form.problemOf("reference")}
      >
        <Input
          ref={form.fieldRef("reference")}
          value={reference}
          maxLength={HOLD_REFERENCE_LIMIT}
          onChange={({ target }) => setReference(target.value)}
        />
      </LabeledField>
      <LabeledField
        label="Look at it again on"
        description="The hold goes on after this day. Asym only says that somebody should look at it."
        error={form.problemOf("reviewOn")}
      >
        <Input
          ref={form.fieldRef("reviewOn")}
          type="date"
          min={today}
          value={reviewOn}
          onChange={({ target }) => setReviewOn(target.value)}
        />
      </LabeledField>
    </RecordForm>
  );
}
