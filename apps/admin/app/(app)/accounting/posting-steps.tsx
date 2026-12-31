"use client";

import type {
  EntryPosted,
  EntryPreview,
  EntryRefusal,
  ListedEntry,
} from "@asym/api/admin/accounting/entries-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { useMutation } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { isNotAllowed } from "./accounting-api";
import { focusSoon } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { CHANGE_NOTHING, KIND_WORDS, refusalWords } from "./entries-words";
import { EntryLines } from "./entry-lines";
import { Day } from "./moment";
import { usePosting } from "./use-entries";

import type { Attempts, Sending } from "./use-change";
import type { PostingRules } from "./use-entries";

interface AskedWords {
  entryDate: string;
  entryKind: ListedEntry["entryKind"];
  reason: string;
  reference: string | null;
}

interface Checked<Asked> {
  key: string;
  asked: Asked;
  preview: EntryPreview;
}

const focusHeading = (heading: HTMLHeadingElement | null) => heading?.focus();

function CheckedEntry({
  title,
  asked,
  preview,
  children,
}: {
  title: string;
  asked: AskedWords;
  preview: EntryPreview;
  children: ReactNode;
}) {
  const headingId = useId();
  const refused = preview.refusals.length > 0;

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1 text-sm">
        <h3
          id={headingId}
          ref={focusHeading}
          tabIndex={-1}
          className="font-medium outline-none"
        >
          {title}
        </h3>
        <p className="text-muted-foreground">
          Nothing is posted yet. {CHANGE_NOTHING}
        </p>
      </div>
      {refused ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>This can’t be posted yet</AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {preview.refusals.map((refusal) => (
                <li key={`${refusal.reason}-${refusal.line}-${refusal.fundId}`}>
                  {refusalWords(refusal, preview)}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-col gap-0.5 text-sm">
        <p>
          <Day on={asked.entryDate} /> · {KIND_WORDS[asked.entryKind]}
        </p>
        <p className="wrap-anywhere text-muted-foreground">
          Why: {asked.reason}
        </p>
        {asked.reference ? (
          <p className="wrap-anywhere text-muted-foreground">
            Reference: {asked.reference}
          </p>
        ) : null}
      </div>
      {preview.lines.length > 0 ? <EntryLines {...preview} /> : null}
      {children}
    </section>
  );
}

export function PostingSteps<Asked extends AskedWords, Body>({
  id,
  words,
  check: checkAsked,
  bodyOf,
  rules,
  heading,
  unanswered,
  onPosted,
  renderForm,
  onCancel,
}: {
  id: string;
  words: { checked: string; notChecked: string; post: string };
  check: (asked: Asked) => Promise<EntryPreview>;
  bodyOf: (asked: Asked, previewSha256: string) => Body;
  rules: PostingRules<Body>;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered: Attempts<Body>;
  onPosted: (posted: EntryPosted) => void;
  renderForm: (
    sending: Sending<Asked>,
    problem: ReactNode,
    refused: readonly EntryRefusal[],
  ) => ReactNode;
  onCancel: () => void;
}) {
  const posting = usePosting(rules, heading, onPosted, unanswered);
  const [checked, setChecked] = useState<Checked<Asked> | null>(null);
  const [refused, setRefused] = useState<readonly EntryRefusal[]>([]);

  const check = useMutation({
    mutationFn: checkAsked,
    onSuccess: (preview, asked) => {
      posting.reset();
      setChecked({ key: crypto.randomUUID(), asked, preview });
      setRefused(preview.refusals.map(({ reason }) => reason));
    },
  });

  const checkProblem = check.isError ? (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{words.notChecked}</AlertTitle>
      <AlertDescription>
        {isNotAllowed(check.error) ? NOT_ALLOWED : check.error.message}
      </AlertDescription>
    </Alert>
  ) : null;

  const goBack = () => {
    setChecked(null);
    check.reset();
    posting.reset();
    focusSoon({
      get current() {
        return document.querySelector<HTMLElement>(`[id="${id}-date"]`);
      },
    });
  };

  const sha256 =
    checked?.preview.refusals.length === 0
      ? checked.preview.previewSha256
      : null;

  const busy = posting.sending.pending || check.isPending;

  return (
    <>
      <div hidden={checked !== null}>
        {renderForm(
          {
            pending: check.isPending,
            send: (asked) => check.mutate(asked),
            stored: null,
            onStored: () => undefined,
          },
          checkProblem,
          refused,
        )}
      </div>
      {checked ? (
        <CheckedEntry
          key={checked.key}
          title={words.checked}
          asked={checked.asked}
          preview={checked.preview}
        >
          {posting.problem}
          {checkProblem}
          <div className="flex flex-wrap gap-2">
            {posting.lastTryRefused ? (
              <Button
                type="button"
                disabled={busy}
                focusableWhenDisabled
                autoFocus
                onClick={() => check.mutate(checked.asked)}
              >
                {check.isPending ? "Checking…" : "Check again"}
              </Button>
            ) : null}
            {!posting.lastTryRefused && sha256 !== null ? (
              <Button
                type="button"
                disabled={busy}
                focusableWhenDisabled
                onClick={() =>
                  posting.sending.send(bodyOf(checked.asked, sha256))
                }
              >
                {posting.sending.pending ? "Posting…" : words.post}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={goBack}
            >
              Change it
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </Button>
          </div>
        </CheckedEntry>
      ) : null}
    </>
  );
}
