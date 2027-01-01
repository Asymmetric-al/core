"use client";

import { REIMBURSEMENT_TEXT_LIMIT } from "@asym/api/field-accounts/reimbursements/answer";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId, useState } from "react";

import { useDayName } from "../../_lib/moment";
import { RadioQuestion } from "../../_lib/radio-question";
import { RecordForm, useChecked } from "./record-form";
import { HANDOFF_CHOICES, dayProblem, oneLine } from "./reimbursement-words";

import type { Handoff, useSaving } from "./reimbursements-api";
import type {
  HandoffMethod,
  PackageSaved,
  ReimbursementPackage,
} from "@asym/api/field-accounts/reimbursements/answer";

export function HandoffForm({
  chosen,
  saving,
  onSaved,
}: {
  chosen: ReimbursementPackage;
  saving: ReturnType<typeof useSaving<Handoff, PackageSaved>>;
  onSaved: (words: string) => void;
}) {
  const wayId = useId();
  const dayName = useDayName();
  const [handedTo, setHandedTo] = useState("");
  const [method, setMethod] = useState<HandoffMethod>();
  const [handedOn, setHandedOn] = useState("");
  const [reference, setReference] = useState("");

  const tooEarly = dayProblem(
    handedOn,
    chosen.items.map(({ incurredOn }) => incurredOn),
    dayName,
  );

  const form = useChecked(
    [
      {
        field: "handedTo",
        text: "Write who or what received it.",
        wrong: oneLine(handedTo) === "",
      },
      {
        field: "method",
        text: "Choose how you handed it over.",
        wrong: method === undefined,
      },
      {
        field: "handedOn",
        text: tooEarly ?? "Choose the day of the handoff.",
        wrong: handedOn === "" || tooEarly !== null,
      },
    ].flatMap(({ field, text, wrong }) => (wrong ? [{ field, text }] : [])),
  );

  const save = () => {
    if (!form.check() || method === undefined) {
      return;
    }

    saving.send(
      {
        packageId: chosen.packageId,
        handedTo: oneLine(handedTo),
        method,
        handedOn,
        reference: oneLine(reference) || null,
      },
      {
        onSaved: () =>
          onSaved(`Recorded: payment package ${chosen.number} is handed over.`),
      },
    );
  };

  return (
    <RecordForm
      title={`Record the handoff of payment package ${chosen.number}`}
      description="Record this after you have handed the package over outside Asym. You can’t take it back here. Asym sends nothing and moves no money."
      problems={form.shown}
      summary={form.summary}
      onChoose={(field) => {
        if (field === "method") {
          document.querySelector<HTMLElement>(`#${CSS.escape(wayId)}`)?.focus();
        } else {
          form.focusField(field);
        }
      }}
      failure={saving.error}
      isPending={saving.isPending}
      submitLabel="Record external handoff"
      onSubmit={save}
    >
      <LabeledField
        label="Who or what received it"
        description="For example your bank’s website, or a payroll company."
        error={form.problemOf("handedTo")}
      >
        <Input
          ref={form.fieldRef("handedTo")}
          value={handedTo}
          maxLength={REIMBURSEMENT_TEXT_LIMIT}
          onChange={({ target }) => setHandedTo(target.value)}
        />
      </LabeledField>
      <RadioQuestion
        id={wayId}
        question="How you handed it over"
        options={HANDOFF_CHOICES}
        value={method}
        onChange={(value) =>
          setMethod(HANDOFF_CHOICES.find((one) => one.value === value)?.value)
        }
        problem={form.problemOf("method")}
      />
      <LabeledField
        label="Day of the handoff"
        error={form.problemOf("handedOn")}
      >
        <Input
          ref={form.fieldRef("handedOn")}
          type="date"
          value={handedOn}
          onChange={({ target }) => setHandedOn(target.value)}
        />
      </LabeledField>
      <LabeledField
        label="Reference (optional)"
        description="For example the number of the upload."
      >
        <Input
          value={reference}
          maxLength={REIMBURSEMENT_TEXT_LIMIT}
          onChange={({ target }) => setReference(target.value)}
        />
      </LabeledField>
    </RecordForm>
  );
}
