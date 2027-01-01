import { receivingKeySchema } from "@asym/api/email/receiving/answers";
import type { ReceivingStatus } from "@asym/api/email/receiving/answers";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import { Eye, EyeOff } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";

import { KeyHint, ReceivingLink, ReceivingProblem } from "./receiving-parts";
import { canSetUp, hasKey, needsOtherKey } from "./receiving-words";
import type { ReceivingAct } from "./receiving-words";
import type { Receiving } from "./use-receiving";

const isSaving = (act: ReceivingAct) => act.kind === "save_key";

const isDropping = (act: ReceivingAct) =>
  act.kind === "change" && act.change === "cancel_key";

function KeyForm({
  label,
  receiving,
  revision,
  onSaved,
  onCancel,
}: {
  label: string;
  receiving: Receiving;
  revision: number;
  onSaved: (savedRevision?: number) => void;
  onCancel?: () => void;
}) {
  const fieldId = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const [key, setKey] = useState("");
  const [isShown, setShown] = useState(false);
  const [mistake, setMistake] = useState<string | null>(null);
  const problem = mistake ?? receiving.problemOf(isSaving);
  const helpId = `${fieldId}-help`;
  const errorId = `${fieldId}-error`;
  const noun = label.toLowerCase();

  const save = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (receiving.isBusy) {
      return;
    }

    const checked = receivingKeySchema.safeParse(key);

    if (!checked.success) {
      setMistake(checked.error.issues[0]?.message ?? null);
      fieldRef.current?.focus();

      return;
    }

    setMistake(null);
    receiving.run(
      { kind: "save_key", revision, key: checked.data },
      (end, saved) => {
        if (end === "done") {
          onSaved(saved?.revision);
        } else {
          fieldRef.current?.focus();
        }
      },
    );
  };

  return (
    <form method="post" onSubmit={save} className="flex flex-col gap-4">
      <Field data-invalid={problem !== null}>
        <FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
        <InputGroup>
          <InputGroupInput
            ref={fieldRef}
            id={fieldId}
            type={isShown ? "text" : "password"}
            value={key}
            autoComplete="off"
            spellCheck={false}
            placeholder="re_xxxxxxxxxxxxxxxxxxxx"
            aria-invalid={problem !== null}
            aria-describedby={
              problem === null ? helpId : `${errorId} ${helpId}`
            }
            onChange={(event) => {
              setKey(event.target.value);
              setMistake(null);
            }}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              aria-label={`${isShown ? "Hide" : "Show"} ${noun}`}
              onClick={() => setShown(!isShown)}
            >
              {isShown ? (
                <EyeOff aria-hidden="true" className="size-4" />
              ) : (
                <Eye aria-hidden="true" className="size-4" />
              )}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        <FieldDescription id={helpId}>
          Create a second key with Full access under{" "}
          <ReceivingLink href="https://resend.com/api-keys">
            Resend API keys
          </ReceivingLink>
          . Asym keeps it encrypted, only reads with it and never sends with it.
        </FieldDescription>
        <FieldError id={errorId}>{problem}</FieldError>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={receiving.isBusy}>
          {receiving.isActing(isSaving) ? "Saving…" : "Save and check"}
        </Button>
        {onCancel ? (
          <Button
            type="button"
            variant="outline"
            disabled={receiving.isBusy}
            onClick={onCancel}
          >
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export function ReceivingKey({
  status,
  receiving,
  onLeave,
}: {
  status: ReceivingStatus;
  receiving: Receiving;
  onLeave: () => void;
}) {
  const headingId = useId();
  const [isReplacing, setReplacing] = useState(false);
  const { keyHint, waitingKeyHint, revision } = status;
  const isOpen = canSetUp(status);

  const checkSaved = (savedRevision?: number) => {
    setReplacing(false);
    onLeave();

    if (savedRevision !== undefined) {
      receiving.run({ kind: "check", revision: savedRevision });
    }
  };

  if (!hasKey(status)) {
    return isOpen ? (
      <KeyForm
        label="Receiving key"
        receiving={receiving}
        revision={revision}
        onSaved={checkSaved}
      />
    ) : null;
  }

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h3 id={headingId} className="font-medium">
        Receiving key
      </h3>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">
            {keyHint === null ? "Saved key" : "Key in use"}
          </dt>
          <dd>
            <KeyHint hint={keyHint ?? waitingKeyHint ?? ""} />
          </dd>
        </div>
        {keyHint !== null && waitingKeyHint !== null ? (
          <div>
            <dt className="text-muted-foreground">New key</dt>
            <dd>
              <KeyHint hint={waitingKeyHint} />
              <p className="text-muted-foreground">
                It takes over once a check confirms it.
              </p>
            </dd>
          </div>
        ) : null}
      </dl>
      {isReplacing && isOpen ? (
        <KeyForm
          label="New receiving key"
          receiving={receiving}
          revision={revision}
          onSaved={checkSaved}
          onCancel={() => {
            setReplacing(false);
            receiving.forget();
            onLeave();
          }}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {isOpen ? (
            <Button
              variant={needsOtherKey(status) ? "default" : "outline"}
              size="sm"
              focusableWhenDisabled
              disabled={receiving.isBusy}
              onClick={() => {
                receiving.forget();
                setReplacing(true);
              }}
            >
              Replace key
            </Button>
          ) : null}
          {keyHint !== null && waitingKeyHint !== null ? (
            <Button
              variant="outline"
              size="sm"
              focusableWhenDisabled
              disabled={receiving.isBusy}
              onClick={() =>
                receiving.run(
                  { kind: "change", revision, change: "cancel_key" },
                  (end) => {
                    if (end === "done") {
                      onLeave();
                    }
                  },
                )
              }
            >
              Drop new key
            </Button>
          ) : null}
        </div>
      )}
      <ReceivingProblem
        text={receiving.problemOf(
          (act) => isDropping(act) || (isSaving(act) && !isReplacing),
        )}
      />
    </section>
  );
}
