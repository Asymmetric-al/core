"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { ProblemSummary, focusSoon } from "./books-form";
import { reasonProblem } from "./books-words";
import { TextField } from "./text-field";

import type { ShownProblem } from "./books-form";
import type { Sending } from "./use-change";

interface MaybeProblem {
  id: string;
  message: string | undefined;
}

export function ChangeForm<Change>({
  id,
  title,
  description,
  reasonLabel,
  reasonDescription = "Your team and your accountant will see this.",
  submitLabel,
  pendingLabel = "Saving…",
  destructive = false,
  sending: { pending, send, stored, onStored },
  problems: given,
  changeOf,
  onCancel,
  renderFields,
  furtherQuestion,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  reasonLabel: string;
  reasonDescription?: string;
  submitLabel: string;
  pendingLabel?: string;
  destructive?: boolean;
  sending: Sending<Change>;
  problems: readonly MaybeProblem[];
  changeOf: (reason: string) => Change | null;
  onCancel: () => void;
  renderFields?: (problemOf: (id: string) => string | undefined) => ReactNode;
  furtherQuestion?: ReactNode;
  children?: ReactNode;
}) {
  const titleId = useId();
  const summary = useRef<HTMLDivElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const wasPending = useRef(false);
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const reasonId = `${id}-reason`;

  useEffect(() => {
    if (
      wasPending.current &&
      !pending &&
      document.activeElement === document.body
    ) {
      submitButton.current?.focus();
    }

    wasPending.current = pending;
  }, [pending]);

  const now = [
    ...given,
    { id: reasonId, message: reasonProblem(reason.trim()) },
  ].flatMap(({ id: field, message }): ShownProblem[] =>
    message === undefined ? [] : [{ id: field, message }],
  );

  const missing = checked && now.length > 0;

  const problemOf = (field: string) =>
    checked ? now.find((problem) => problem.id === field)?.message : undefined;

  const compare = useEffectEvent((content: string) =>
    onStored(JSON.stringify(changeOf(reason.trim())) === content),
  );

  useEffect(() => {
    if (stored !== null) {
      compare(stored);
    }
  }, [stored]);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    if (now.length > 0) {
      setChecked(true);
      focusSoon(summary);

      return;
    }

    const change = changeOf(reason.trim());

    if (change !== null) {
      send(change);
    }
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={titleId}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={titleId} className="text-sm font-medium wrap-anywhere">
          {title}
        </h3>
        {description ? (
          <p className="text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {missing ? (
        <ProblemSummary
          ref={summary}
          title="This can’t be saved yet"
          problems={now}
        />
      ) : null}
      {renderFields?.(problemOf)}
      <TextField
        id={reasonId}
        label={reasonLabel}
        description={reasonDescription}
        value={reason}
        onChange={setReason}
        problem={problemOf(reasonId)}
        multiline
        autoFocus={renderFields === undefined}
      />
      {furtherQuestion}
      {missing ? null : children}
      <div className="flex flex-wrap gap-2 *:h-auto *:min-h-9 *:max-w-full *:whitespace-normal">
        <Button
          ref={submitButton}
          type="submit"
          variant={destructive ? "destructive" : "default"}
          disabled={pending}
          focusableWhenDisabled
        >
          {pending ? pendingLabel : submitLabel}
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
