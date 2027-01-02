"use client";

import { useId, useState } from "react";

import { RadioQuestion } from "../../_lib/radio-question";
import {
  RecordForm,
  useChecked,
} from "../../field-accounts/reimbursements/record-form";
import { focusById } from "./focus-by-id";
import { RELEASES, holdName } from "./records-words";

import type { useReleasingHold } from "./records-api";
import type {
  HoldReleaseReason,
  RecordHold,
} from "@asym/api/field-accounts/records/answer";

export function ReleaseForm({
  legalEntityId,
  hold,
  saving,
  onSaved,
}: {
  legalEntityId: string;
  hold: RecordHold;
  saving: ReturnType<typeof useReleasingHold>;
  onSaved: (words: string) => void;
}) {
  const reasonId = useId();
  const [reason, setReason] = useState<HoldReleaseReason>();

  const form = useChecked(
    reason === undefined
      ? [{ field: "reason", text: "Choose why the hold ends." }]
      : [],
  );

  const save = () => {
    if (!form.check() || reason === undefined) {
      return;
    }

    saving.send(
      { legalEntityId, holdId: hold.id, reason },
      { onSaved: () => onSaved("The hold is released.") },
    );
  };

  return (
    <RecordForm
      title="Release this legal hold"
      description={`${holdName(hold)}. Reference ${hold.reference}. After the release, only the period of these records counts, unless another hold covers them.`}
      problems={form.shown}
      summary={form.summary}
      onChoose={() => focusById(reasonId)}
      failure={saving.error}
      isPending={saving.isPending}
      submitLabel="Release the hold"
      onSubmit={save}
    >
      <RadioQuestion
        id={reasonId}
        question="Why the hold ends"
        options={RELEASES}
        value={reason}
        onChange={(value) =>
          setReason(RELEASES.find((one) => one.value === value)?.value)
        }
        problem={form.problemOf("reason")}
      />
    </RecordForm>
  );
}
