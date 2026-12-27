"use client";

import type {
  AccountingEntries,
  AskedEntry,
  EntryPosted,
  EntryPreview,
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

import { checkEntry, isNotAllowed } from "./accounting-api";
import { focusSoon } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { CHANGE_NOTHING, KIND_WORDS, refusalWords } from "./entries-words";
import { EntryForm } from "./entry-form";
import { EntryLines } from "./entry-lines";
import { Day } from "./moment";
import { usePosting } from "./use-entries";

import type { EntryToPost } from "./accounting-api";
import type { Writing } from "./entry-form";
import type { Attempts } from "./use-change";
import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";

interface Checked {
  key: string;
  entry: AskedEntry;
  preview: EntryPreview;
}

const focusHeading = (heading: HTMLHeadingElement | null) => heading?.focus();

function CheckedEntry({
  checked: { entry, preview },
  children,
}: {
  checked: Checked;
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
          Check this entry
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
          <Day on={entry.entryDate} /> · {KIND_WORDS[entry.entryKind]}
        </p>
        <p className="wrap-anywhere text-muted-foreground">
          Why: {entry.reason}
        </p>
        {entry.reference ? (
          <p className="wrap-anywhere text-muted-foreground">
            Reference: {entry.reference}
          </p>
        ) : null}
      </div>
      {preview.lines.length > 0 ? <EntryLines {...preview} /> : null}
      {children}
    </section>
  );
}

export function EntryWriter({
  writing,
  chart,
  entries,
  heading,
  unanswered,
  onPosted,
  onCancel,
}: {
  writing: Writing;
  chart: AccountingChart;
  entries: AccountingEntries;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered: Attempts<EntryToPost>;
  onPosted: (posted: EntryPosted) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [checked, setChecked] = useState<Checked | null>(null);
  const posting = usePosting(heading, onPosted, unanswered);

  const check = useMutation({
    mutationFn: (entry: AskedEntry) =>
      checkEntry({ legalEntityId: chart.legalEntityId, entry }),
    onSuccess: (preview, entry) => {
      posting.reset();
      setChecked({ key: crypto.randomUUID(), entry, preview });
    },
  });

  const checkProblem = check.isError ? (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>The entry wasn’t checked</AlertTitle>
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
        <EntryForm
          id={id}
          writing={writing}
          chart={chart}
          entries={entries}
          sending={{
            pending: check.isPending,
            send: (entry) => check.mutate(entry),
            stored: null,
            onStored: () => undefined,
          }}
          onCancel={onCancel}
        >
          {checkProblem}
        </EntryForm>
      </div>
      {checked ? (
        <CheckedEntry key={checked.key} checked={checked}>
          {posting.problem}
          {checkProblem}
          <div className="flex flex-wrap gap-2">
            {posting.lastTryRefused ? (
              <Button
                type="button"
                disabled={busy}
                focusableWhenDisabled
                autoFocus
                onClick={() => check.mutate(checked.entry)}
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
                  posting.sending.send({
                    legalEntityId: chart.legalEntityId,
                    entry: checked.entry,
                    previewSha256: sha256,
                  })
                }
              >
                {posting.sending.pending ? "Posting…" : "Post entry"}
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
