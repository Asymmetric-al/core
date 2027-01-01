"use client";

import {
  MISSIONARY_STATEMENT_LIMIT,
  paymentMissionaryStatementAnswerSchema,
  statementLength,
} from "@asym/api/admin/payment-accounts/answer";
import type { SavedMissionaryStatement } from "@asym/api/admin/payment-accounts/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { Loader2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../../_lib/route-guards";

import {
  isUnknownOutcome,
  RefusedWriteError,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
} from "@/features/mission-control/route-answer";
import type { writeRoute } from "@/features/mission-control/route-answer";

export type StatementDraft = {
  text: string;
  version: number;
  besideSaved?: boolean;
};

type Problems = { words?: string; reason?: string; form?: string };

const TOO_LONG = `Write at most ${MISSIONARY_STATEMENT_LIMIT} characters.`;

const HIDDEN =
  "Donors don't see these words at the moment. Write them without a person's name, then save.";

const WRONG_REASON = "Enter a reason of 3 to 500 characters.";

const startingText = (organization: string) =>
  `Your gift supports the ministry of the missionary you chose. ${organization} is responsible for how all gifts are used.`;

const idsOf = (...ids: (string | false)[]) => ids.filter(Boolean).join(" ");

export function MissionaryStatementForm({
  legalEntityId,
  organization,
  saved,
  draft,
  held,
  readOnly,
  write,
  onDraftChange,
  onSaved,
  onTaken,
  onUnknown,
}: {
  legalEntityId: string;
  organization: string;
  saved: SavedMissionaryStatement;
  draft: StatementDraft | null;
  held: boolean;
  readOnly: boolean;
  write: typeof writeRoute;
  onDraftChange: (draft: StatementDraft | null) => void;
  onSaved: () => Promise<void>;
  onTaken: () => Promise<void>;
  onUnknown: (error: UnknownOutcomeError) => void;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const wordsField = useRef<HTMLTextAreaElement>(null);
  const reasonField = useRef<HTMLInputElement>(null);
  const id = useId();

  const text = draft?.text ?? saved.text ?? "";
  const length = statementLength(text);
  const offer = startingText(organization);
  const disabled = readOnly || saving;
  const besideSaved = !held && draft?.besideSaved === true;

  const change = (next: string) => {
    onDraftChange({ version: saved.version, ...draft, text: next });

    if (statementLength(next) <= MISSIONARY_STATEMENT_LIMIT) {
      setProblems((prev) => ({ ...prev, words: undefined }));
    }
  };

  const save = async (trimmed: string) => {
    try {
      const { result } = await write(
        () =>
          ownApiFetch("/api/admin/payment-accounts/missionary-statement", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              legalEntityId,
              statement: text,
              version: besideSaved
                ? saved.version
                : (draft?.version ?? saved.version),
              reason: trimmed,
            }),
          }),
        paymentMissionaryStatementAnswerSchema,
        { refused: "Request failed." },
      );

      if (result.legal_entity_id !== legalEntityId) {
        throw new UnknownOutcomeError(UNKNOWN_CHANGE);
      }

      setReason("");
      toast.success("Words saved", {
        description:
          result.missionary_statement === null
            ? "Checkout shows no words with a gift to a missionary now."
            : "Checkout shows them with every gift to a missionary.",
      });
      await onSaved();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Request failed.";

      if (isUnknownOutcome(error)) {
        toast.error("Words may have been saved", { description: message });
        onUnknown(error);

        return;
      }

      setProblems({ form: message });
      toast.error("Unable to save the words", { description: message });

      if (error instanceof RefusedWriteError && error.status === 409) {
        await onTaken();
      }
    }
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (disabled || held) {
      return;
    }

    const trimmed = reason.trim();
    const wordsFit = length <= MISSIONARY_STATEMENT_LIMIT;
    const reasonFits = trimmed.length >= 3 && trimmed.length <= 500;

    if (!wordsFit || !reasonFits) {
      setProblems({
        words: wordsFit ? undefined : TOO_LONG,
        reason: reasonFits ? undefined : WRONG_REASON,
      });
      (wordsFit ? reasonField : wordsField).current?.focus();

      return;
    }

    setProblems({});
    setSaving(true);
    await save(trimmed);
    setSaving(false);
  };

  return (
    <form
      onSubmit={(event) => runDetached(handleSubmit(event))}
      className="flex flex-col gap-3 border-t border-border pt-4"
    >
      <Field data-invalid={problems.words ? true : undefined}>
        <FieldLabel htmlFor={`${id}-words`}>
          What donors read when they give to a missionary
        </FieldLabel>
        <Textarea
          id={`${id}-words`}
          ref={wordsField}
          dir="auto"
          value={text}
          disabled={disabled}
          aria-invalid={problems.words ? true : undefined}
          aria-describedby={idsOf(
            saved.withheld && `${id}-hidden`,
            `${id}-help`,
            `${id}-count`,
            problems.words !== undefined && `${id}-words-error`,
          )}
          onChange={(event) => change(event.target.value)}
        />
        {saved.withheld ? (
          <p id={`${id}-hidden`} className="text-sm font-medium">
            {HIDDEN}
          </p>
        ) : null}
        <FieldDescription id={`${id}-help`}>
          The same words show for every missionary, so don&apos;t name one.
          Donors see them once you save. To show nothing, save the field empty.
        </FieldDescription>
        <p
          id={`${id}-count`}
          className="text-sm text-muted-foreground tabular-nums"
        >
          {length} of {MISSIONARY_STATEMENT_LIMIT} characters
        </p>
        {problems.words ? (
          <FieldError id={`${id}-words-error`}>{problems.words}</FieldError>
        ) : null}
      </Field>

      {length === 0 && !disabled ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p className="text-muted-foreground">You can start from this text:</p>
          <p id={`${id}-offer`} className="wrap-anywhere">
            {offer}
          </p>
          <div className="flex flex-wrap *:h-auto *:min-h-8 *:max-w-full *:whitespace-normal">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-describedby={`${id}-offer`}
              onClick={() => {
                change(offer);
                wordsField.current?.focus();
              }}
            >
              Use this text
            </Button>
          </div>
        </div>
      ) : null}

      <Field data-invalid={problems.reason ? true : undefined}>
        <FieldLabel htmlFor={`${id}-reason`}>
          Reason for changing these words
        </FieldLabel>
        <Input
          id={`${id}-reason`}
          ref={reasonField}
          value={reason}
          maxLength={500}
          disabled={disabled}
          aria-required="true"
          aria-invalid={problems.reason ? true : undefined}
          aria-describedby={problems.reason ? `${id}-reason-error` : undefined}
          onChange={(event) => {
            setReason(event.target.value);

            if (event.target.value.trim().length >= 3) {
              setProblems((prev) => ({ ...prev, reason: undefined }));
            }
          }}
          placeholder="e.g. The board approved these words"
        />
        {problems.reason ? (
          <FieldError id={`${id}-reason-error`}>{problems.reason}</FieldError>
        ) : null}
      </Field>

      {problems.form ? <FieldError>{problems.form}</FieldError> : null}

      {besideSaved ? (
        <div
          role="group"
          aria-labelledby={`${id}-saved`}
          className="flex flex-col items-start gap-2 text-sm"
        >
          <p id={`${id}-saved`} className="font-medium">
            Saved now
          </p>
          <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">
            {saved.text ?? "Nothing. Donors read no words with these gifts."}
          </p>
          <p className="text-muted-foreground">
            Save again to replace this with your words.
          </p>
          <div className="flex flex-wrap *:h-auto *:min-h-8 *:max-w-full *:whitespace-normal">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => {
                onDraftChange(null);
                setProblems({});
                wordsField.current?.focus();
              }}
            >
              Keep the saved words
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap *:h-auto *:min-h-8 *:max-w-full *:whitespace-normal">
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={disabled || held}
        >
          {saving ? (
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          ) : null}
          Save these words
        </Button>
      </div>
    </form>
  );
}
