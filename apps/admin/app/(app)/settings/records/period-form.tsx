"use client";

import { PERIOD_REASON_LIMIT } from "@asym/api/field-accounts/records/answer";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useState } from "react";

import { RadioQuestion } from "../../_lib/radio-question";
import {
  RecordForm,
  useChecked,
} from "../../field-accounts/reimbursements/record-form";
import { oneLine } from "../../field-accounts/reimbursements/reimbursement-words";
import { focusById } from "./focus-by-id";
import { lengthIn, periodChoices, periodNow } from "./records-words";

import type { useSavingPeriod } from "./records-api";
import type { PeriodRule } from "./records-words";

export function PeriodForm({
  legalEntityId,
  of: { name, schedule, choice },
  saving,
  onSaved,
}: {
  legalEntityId: string;
  of: PeriodRule;
  saving: ReturnType<typeof useSavingPeriod>;
  onSaved: (words: string) => void;
}) {
  const lengthId = useId();
  const [picked, setPicked] = useState<string>();
  const [reason, setReason] = useState("");
  const choices = periodChoices({ schedule, choice });
  const chosen = choices.find(({ value }) => value === picked);

  const form = useChecked(
    [
      {
        field: "length",
        text: "Choose a period.",
        wrong: chosen === undefined,
      },
      {
        field: "length",
        text: "This period counts already. Choose another one.",
        wrong:
          chosen !== undefined &&
          chosen.length === periodNow({ schedule, choice }),
      },
      { field: "reason", text: "Write why.", wrong: oneLine(reason) === "" },
    ].flatMap(({ field, text, wrong }) => (wrong ? [{ field, text }] : [])),
  );

  const save = () => {
    if (!form.check() || chosen === undefined) {
      return;
    }

    const { length } = chosen;

    saving.send(
      {
        legalEntityId,
        schedule: schedule.schedule,
        scheduleVersion: schedule.version,
        expectedVersion: choice?.version ?? 0,
        length,
        reason: oneLine(reason),
      },
      {
        onSaved: ({ superseded }) =>
          onSaved(
            superseded
              ? "This was saved before, and somebody has chosen another period since. Look at what the policy says now."
              : `Saved. The period of ${name} is now ${lengthIn(length, schedule.unit)}. It counts for records whose period starts from now on.`,
          ),
      },
    );
  };

  return (
    <RecordForm
      title={`Change the period of ${name}`}
      description="This counts for records whose period starts after you save. Every other record keeps the period it has."
      problems={form.shown}
      summary={form.summary}
      onChoose={(field) => {
        if (field === "length") {
          focusById(lengthId);
        } else {
          form.focusField(field);
        }
      }}
      failure={saving.error}
      isPending={saving.isPending}
      submitLabel="Save the period"
      onSubmit={save}
    >
      <RadioQuestion
        id={lengthId}
        question="How long to keep them"
        options={choices}
        value={picked}
        onChange={setPicked}
        problem={form.problemOf("length")}
      />
      <LabeledField
        label="Why"
        description="Everybody who manages these records can read this."
        error={form.problemOf("reason")}
      >
        <Textarea
          ref={form.fieldRef("reason")}
          value={reason}
          maxLength={PERIOD_REASON_LIMIT}
          onChange={({ target }) => setReason(target.value)}
        />
      </LabeledField>
    </RecordForm>
  );
}
