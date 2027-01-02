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
import { useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { isNotAllowed } from "./accounting-api";
import { inDollars } from "./amounts";
import { WaitsForCheck } from "./book-check";
import { LOAN_RULE_ID, SECTIONS } from "./section-ids";
import { focusSoon } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { CHANGE_NOTHING, KIND_WORDS, refusalWords } from "./entries-words";
import { EntryLines } from "./entry-lines";
import { Day } from "./moment";
import { useBookHold } from "./use-book-check";
import { unansweredPostings, usePosting } from "./use-entries";

import type { Attempts, Sending } from "./use-change";
import type { PostingRules } from "./use-entries";

interface AskedWords {
  entryDate: string;
  entryKind: ListedEntry["entryKind"];
  reason: string;
  reference: string | null;
}

interface Checkable {
  refusals: readonly unknown[];
  previewSha256: string | null;
}

interface Checked<Asked, Preview> {
  key: string;
  asked: Asked;
  preview: Preview;
}

export interface CheckedStep<Asked, Preview> {
  asked: Asked;
  requested: Asked;
  preview: Preview;
  busy: boolean;
  stale: boolean;
  checkAgain: (asked: Asked) => void;
}

export interface ShownRefusal {
  key: string;
  words: string;
  entryId?: string | null;
  entryName?: string;
}

const focusHeading = (heading: HTMLHeadingElement | null) => heading?.focus();

function CheckedCard({
  title,
  refusals,
  onOpen,
  children,
}: {
  title: string;
  refusals: readonly ShownRefusal[];
  onOpen: ((entryId: string) => void) | undefined;
  children: ReactNode;
}) {
  const headingId = useId();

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
      {refusals.length > 0 ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>This can’t be posted yet</AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {refusals.map(({ key, words, entryId, entryName }) => (
                <li key={key}>
                  <span>{words}</span>
                  {entryId && onOpen ? (
                    <>
                      {" "}
                      <Button
                        type="button"
                        variant="link"
                        size="inline"
                        onClick={() => onOpen(entryId)}
                      >
                        Open {entryName ?? "that entry"}
                      </Button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {children}
    </section>
  );
}

export function CheckedEntry({
  asked,
  preview,
  children,
}: {
  asked: AskedWords;
  preview: Pick<EntryPreview, "lines" | "funds">;
  children?: ReactNode;
}) {
  return (
    <>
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
      {children}
      {preview.lines.length > 0 ? (
        <EntryLines lines={preview.lines} funds={preview.funds} />
      ) : null}
    </>
  );
}

interface StepsOf<Asked, Preview, Body, Posted> {
  words: { checked: string; notChecked: string; post: string };
  check: (asked: Asked) => Promise<Preview>;
  bodyOf: (asked: Asked, previewSha256: string) => Body;
  rules: PostingRules<Body, Posted>;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered?: Attempts<Body>;
  onPosted: (posted: Posted) => void | Promise<void>;
  onCancel: () => void;
  onOpen?: (entryId: string) => void;
}

export function CheckedSteps<Asked, Preview extends Checkable, Body, Posted>({
  changesAt,
  words,
  check: checkAsked,
  bodyOf,
  rules,
  heading,
  unanswered,
  refusalsOf,
  onPosted,
  renderForm,
  renderChecked,
  onCancel,
  onOpen,
}: StepsOf<Asked, Preview, Body, Posted> & {
  changesAt: string;
  refusalsOf: (preview: Preview, asked: Asked) => readonly ShownRefusal[];
  renderForm: (
    sending: Sending<Asked>,
    problem: ReactNode,
    last: Preview | null,
  ) => ReactNode;
  renderChecked: (step: CheckedStep<Asked, Preview>) => ReactNode;
}) {
  const formBox = useRef<HTMLDivElement>(null);
  const held = useBookHold() !== null;
  const waitsId = useId();
  const [ownUnanswered] = useState(unansweredPostings<Body>);

  const posting = usePosting(
    rules,
    heading,
    onPosted,
    unanswered ?? ownUnanswered,
  );

  const [checked, setChecked] = useState<Checked<Asked, Preview> | null>(null);
  const [last, setLast] = useState<Preview | null>(null);

  const check = useMutation({
    mutationFn: checkAsked,
    onSuccess: (preview, asked) => {
      posting.reset();
      setChecked({ key: crypto.randomUUID(), asked, preview });
      setLast(preview);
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
        return (
          (changesAt
            ? document.querySelector<HTMLElement>(`[id="${changesAt}"]`)
            : null) ??
          formBox.current?.querySelector<HTMLElement>(
            "input, textarea, [role='combobox']",
          ) ??
          null
        );
      },
    });
  };

  const retryCheck = posting.lastTryRefused || check.isError;
  const requested = checked ? (check.variables ?? checked.asked) : null;

  const stale =
    checked !== null &&
    requested !== null &&
    (check.isPending || check.isError) &&
    JSON.stringify(requested) !== JSON.stringify(checked.asked);

  const sha256 =
    !retryCheck && !stale && checked?.preview.refusals.length === 0
      ? checked.preview.previewSha256
      : null;

  const busy = posting.sending.pending || check.isPending;

  return (
    <>
      <div ref={formBox} hidden={checked !== null}>
        {renderForm(
          {
            pending: checked === null && check.isPending,
            send: (asked) => check.mutate(asked),
            stored: null,
            onStored: () => undefined,
          },
          checked === null ? checkProblem : null,
          last,
        )}
      </div>
      {checked ? (
        <CheckedCard
          key={checked.key}
          title={words.checked}
          refusals={stale ? [] : refusalsOf(checked.preview, checked.asked)}
          onOpen={onOpen}
        >
          {renderChecked({
            asked: checked.asked,
            requested: requested ?? checked.asked,
            preview: checked.preview,
            busy,
            stale,
            checkAgain: (asked) => check.mutate(asked),
          })}
          {check.isPending && !retryCheck ? (
            <p role="status" className="text-sm text-muted-foreground">
              Checking…
            </p>
          ) : null}
          {posting.problem}
          {checkProblem}
          <WaitsForCheck id={waitsId} />
          <div className="flex flex-wrap gap-2">
            {retryCheck ? (
              <Button
                type="button"
                disabled={busy}
                focusableWhenDisabled
                autoFocus
                onClick={() => check.mutate(check.variables ?? checked.asked)}
              >
                {check.isPending ? "Checking…" : "Check again"}
              </Button>
            ) : null}
            {!retryCheck && sha256 !== null ? (
              <Button
                type="button"
                disabled={busy || held}
                focusableWhenDisabled
                aria-describedby={held ? waitsId : undefined}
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
        </CheckedCard>
      ) : null}
    </>
  );
}

function LoanNotes({ preview }: { preview: EntryPreview }) {
  return (
    <>
      {preview.refusals.length === 0 &&
      preview.restrictedAmountCents === null ? (
        <p>The amount donors restricted is unknown.</p>
      ) : null}
      {preview.refusals.length === 0 &&
      preview.restrictedAmountCents !== null &&
      preview.restrictedAmountCents !== undefined &&
      preview.restrictedAmountCents > 0 ? (
        <p>
          Donors restricted {inDollars(preview.restrictedAmountCents)} of this
          loan. The lending fund must still use that money as its donors asked.
        </p>
      ) : null}
      {preview.refusals.some(({ reason }) => reason === "loans_not_decided") ? (
        <a className="underline" href={`#${LOAN_RULE_ID}`}>
          Check the rule for loans between funds
        </a>
      ) : null}
      {preview.refusals.some(
        ({ reason }) => reason === "loan_release_needed",
      ) ? (
        <a className="underline" href={`#${SECTIONS.restrictions}`}>
          Review donor restrictions
        </a>
      ) : null}
    </>
  );
}

export function PostingSteps<Asked extends AskedWords, Body>({
  id,
  renderForm,
  ...steps
}: StepsOf<Asked, EntryPreview, Body, EntryPosted> & {
  id: string;
  renderForm: (
    sending: Sending<Asked>,
    problem: ReactNode,
    refused: readonly EntryRefusal[],
  ) => ReactNode;
}) {
  return (
    <CheckedSteps<Asked, EntryPreview, Body, EntryPosted>
      {...steps}
      changesAt={`${id}-date`}
      refusalsOf={(preview) =>
        preview.refusals.map((refusal) => ({
          key: `${refusal.reason}-${refusal.line}-${refusal.fundId}-${refusal.reconciled?.bankAccount}`,
          words: refusalWords(refusal, preview),
          entryId: refusal.entryId,
          entryName: refusal.reference,
        }))
      }
      renderForm={(sending, problem, last) =>
        renderForm(
          sending,
          problem,
          last?.refusals.map(({ reason }) => reason) ?? [],
        )
      }
      renderChecked={({ asked, preview }) => (
        <CheckedEntry asked={asked} preview={preview}>
          <LoanNotes preview={preview} />
        </CheckedEntry>
      )}
    />
  );
}
