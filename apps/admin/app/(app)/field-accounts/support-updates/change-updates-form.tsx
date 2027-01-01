"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { useEffect, useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";

import { ProblemSummary } from "../problem-summary";
import { LAST_LINE } from "../support-person-words";
import { CHANNELS, KINDS, isAnyOn, sentWords } from "./update-words";
import { useSaveUpdates } from "./use-save-updates";

import type {
  SupportUpdates,
  SupportUpdatesChoice,
  SupportUpdatesSaved,
} from "@asym/api/field-accounts/support-updates/answer";

const MAY_BE_SAVED = "It may have been saved";

export function ChangeUpdatesForm({
  supportAssignmentId,
  name,
  choice,
  offered,
  onSaved,
  onCancel,
}: {
  supportAssignmentId: string;
  name: string;
  choice: SupportUpdatesChoice;
  offered: SupportUpdates;
  onSaved: (saved: SupportUpdatesSaved) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState(choice.updates);

  const { error, isPending, answerLost, send } = useSaveUpdates({
    supportAssignmentId,
    choice,
    onSaved,
  });

  const sendsSome = isAnyOn(offered);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    send(draft);
  };

  return (
    <form
      aria-labelledby={id}
      onSubmit={submit}
      className="flex max-w-prose min-w-0 flex-col gap-4"
    >
      <h4 ref={heading} id={id} tabIndex={-1} className="text-base font-medium">
        Change updates for {name}
      </h4>
      <ProblemSummary
        failure={error}
        titles={{
          refused: answerLost ? MAY_BE_SAVED : "It wasn’t saved",
          unknown: MAY_BE_SAVED,
        }}
      />
      <p>
        This changes only what they are told. It doesn’t change what they can
        see or whether they are associated.
      </p>
      {sendsSome ? null : (
        <p>
          Asym doesn’t send these updates yet. Your choice is kept for when it
          does.
        </p>
      )}
      {KINDS.map(({ kind, title }) => (
        <FieldSet key={kind} className="gap-3 pointer-coarse:gap-7">
          <FieldLegend variant="label">{title}</FieldLegend>
          {CHANNELS.map(({ channel, label }) => (
            <Field key={channel} orientation="horizontal">
              <Checkbox
                id={`${id}-${kind}-${channel}`}
                checked={draft[kind][channel]}
                readOnly={isPending}
                onCheckedChange={(checked) =>
                  setDraft((before) => ({
                    ...before,
                    [kind]: { ...before[kind], [channel]: checked },
                  }))
                }
                expandTouchTarget
              />
              <FieldLabel htmlFor={`${id}-${kind}-${channel}`}>
                {sentWords(label, !sendsSome || offered[kind][channel])}
              </FieldLabel>
            </Field>
          ))}
        </FieldSet>
      ))}
      <p className="font-medium">{LAST_LINE}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          aria-disabled={isPending}
          data-disabled={isPending ? "" : undefined}
        >
          {isPending ? "Saving…" : "Save"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={isPending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
