"use client";

import { BOOKS_REFUSED } from "@asym/api/admin/accounting/answer";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { AlertCircle, Hourglass } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { FieldLink, ProblemSummary, TickBox, focusSoon } from "./books-form";
import {
  EARLIER_RECORDS,
  LIMITS,
  QUESTIONS,
  QUESTION_ORDER,
  optionOf,
  reasonProblem,
} from "./books-words";
import { ChartList } from "./chart-list";
import { Day, Moment } from "./moment";
import { SECTIONS } from "./section-ids";
import { ChartStatus, useChart } from "./use-chart";

import type { BooksChange } from "./accounting-api";
import type {
  AccountingBooks,
  BooksPreparation,
} from "@asym/api/admin/accounting/answer";
import type { ChartEntry } from "@asym/api/admin/accounting/native-choices";

export function Limits() {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        Before you start
      </h3>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
        {LIMITS.map((limit) => (
          <li key={limit}>{limit}</li>
        ))}
      </ul>
    </section>
  );
}

export function Answered({
  headingId,
  preparation,
}: {
  headingId: string;
  preparation: BooksPreparation;
}) {
  const { dateTimeFormat } = useLocaleFormat();
  const { answers } = preparation;

  const month = dateTimeFormat({ month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, answers.fiscalYearFirstMonth - 1, 1)),
  );

  const rows: [string, ReactNode][] = [
    [
      "Opening",
      <>
        {preparation.path === "opening_package"
          ? "With your own balances on "
          : "At zero on "}
        <Day on={answers.openingDate} />
      </>,
    ],
    ["Fiscal year", `Starts in ${month}`],
    ...QUESTION_ORDER.map((question): [string, ReactNode] => [
      QUESTIONS[question].term,
      optionOf(question, answers[question])?.title,
    ]),
  ];

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3
        id={headingId}
        tabIndex={-1}
        className="text-sm font-medium outline-none"
      >
        What was prepared
      </h3>
      <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
        {rows.map(([term, words]) => (
          <div key={term} className="flex flex-col gap-0.5">
            <dt className="font-medium">{term}</dt>
            <dd className="text-muted-foreground">{words}</dd>
          </div>
        ))}
      </dl>
      {preparation.attested ? (
        <figure className="flex flex-col gap-1 border-l-2 border-border pl-4 text-sm">
          <blockquote>{preparation.attestation}</blockquote>
          <figcaption className="text-muted-foreground wrap-anywhere">
            Stated <Moment at={preparation.attestedAt} />
            {preparation.attestedByName
              ? ` by ${preparation.attestedByName}`
              : null}
          </figcaption>
        </figure>
      ) : null}
    </section>
  );
}

export function changedAnswers(
  { answers: before }: BooksPreparation,
  { answers: now }: BooksPreparation,
) {
  const changed: [string, ReactNode][] = QUESTION_ORDER.filter(
    (question) => before[question] !== now[question],
  ).map((question) => [
    QUESTIONS[question].term,
    optionOf(question, now[question])?.title,
  ]);

  if (before.openingDate !== now.openingDate) {
    changed.push(["Opening date", <Day key="date" on={now.openingDate} />]);
  }

  if (JSON.stringify(before.chart) !== JSON.stringify(now.chart)) {
    changed.push(["Accounts", `${now.chart.length} accounts, not as before`]);
  }

  return changed;
}

export function PreparedChart({
  entries,
  reading,
}: {
  entries: readonly ChartEntry[];
  reading: ReturnType<typeof useChart>;
}) {
  const headingId = useId();

  if (entries.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        Accounts these books start with
      </h3>
      <ChartStatus {...reading} />
      {reading.chart ? (
        <ChartList
          kinds={reading.chart.kinds}
          entries={entries}
          keyOf={({ number }) => number}
        />
      ) : null}
    </section>
  );
}

export function EarlierRecords({
  found,
}: {
  found: AccountingBooks["earlierActivity"];
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        What Asym already holds for this legal entity
      </h3>
      <dl className="grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
        {EARLIER_RECORDS.map(({ title, activity }) => (
          <div key={title} className="flex justify-between gap-4">
            <dt>{title}</dt>
            <dd className="text-muted-foreground">
              {activity && found.includes(activity) ? "Found" : "None"}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const ASKS_FOR_FUND = new Set<BooksPreparation["waitingFor"][number]>([
  "cost_fund_missing",
  "cost_fund_not_usable",
]);

export function WaitingFor({
  reasons,
}: {
  reasons: BooksPreparation["waitingFor"];
}) {
  const [first, ...others] = reasons;

  if (!first) {
    return null;
  }

  const ready = first === "books_not_usable_yet";
  const needsFund = reasons.some((reason) => ASKS_FOR_FUND.has(reason));

  return (
    <Alert role="note" variant={ready ? "default" : "warning"}>
      {ready ? (
        <Hourglass aria-hidden="true" />
      ) : (
        <AlertCircle aria-hidden="true" />
      )}
      <AlertTitle>
        {ready
          ? "Prepared, but can’t start yet"
          : "These books can’t start yet"}
      </AlertTitle>
      <AlertDescription>
        {others.length > 0 ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {reasons.map((reason) => (
              <li key={reason}>{BOOKS_REFUSED[reason]}</li>
            ))}
          </ul>
        ) : (
          <p>{BOOKS_REFUSED[first]}</p>
        )}
        {needsFund ? (
          <FieldLink
            id={SECTIONS.giftRules}
            message="Choose the fund for processing fees"
          />
        ) : null}
        {ready ? (
          <p>
            Nobody has to do anything now. Until then, Asym doesn’t keep these
            books.
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function DecisionForm({
  title,
  description,
  reasonLabel,
  acceptance,
  submitLabel,
  pendingLabel,
  pending,
  destructive = false,
  onDecide,
  onCancel,
  children,
}: {
  title: string;
  description: string;
  reasonLabel: string;
  acceptance: { text: string; sha256: string } | null;
  submitLabel: string;
  pendingLabel: string;
  pending: boolean;
  destructive?: boolean;
  onDecide: (reason: string, accepted: string) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState("");
  const [ticked, setTicked] = useState("");
  const [checked, setChecked] = useState(false);
  const accepted = acceptance === null || ticked === acceptance.sha256;
  const missingReason = reasonProblem(reason.trim());

  const missingTick = accepted ? undefined : BOOKS_REFUSED.acceptance_missing;

  const problems = [
    missingReason ? { id: `${id}-reason`, message: missingReason } : null,
    missingTick ? { id: `${id}-accepted`, message: missingTick } : null,
  ].filter((problem) => problem !== null);

  const reasonShown = checked ? missingReason : undefined;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    if (problems.length > 0) {
      setChecked(true);
      focusSoon(summary);

      return;
    }

    onDecide(reason.trim(), ticked);
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${id}-title`} className="text-sm font-medium">
          {title}
        </h3>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {checked && problems.length > 0 ? (
        <ProblemSummary
          ref={summary}
          title="Something is missing"
          problems={problems}
        />
      ) : null}
      <Field data-invalid={reasonShown !== undefined}>
        <FieldLabel htmlFor={`${id}-reason`}>{reasonLabel}</FieldLabel>
        <Textarea
          id={`${id}-reason`}
          autoFocus
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={3}
          aria-invalid={reasonShown !== undefined}
          aria-describedby={
            reasonShown ? `${id}-hint ${id}-problem` : `${id}-hint`
          }
        />
        <FieldDescription id={`${id}-hint`}>
          Your team and your accountant will see this.
        </FieldDescription>
        {reasonShown ? (
          <FieldError id={`${id}-problem`}>{reasonShown}</FieldError>
        ) : null}
      </Field>
      {acceptance ? (
        <TickBox
          id={`${id}-accepted`}
          checked={accepted}
          onChange={(tick) => setTicked(tick ? acceptance.sha256 : "")}
          problem={checked ? missingTick : undefined}
        >
          {acceptance.text}
        </TickBox>
      ) : null}
      {children}
      <div className="flex flex-wrap gap-2">
        <Button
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
          Go back
        </Button>
      </div>
    </form>
  );
}

export type Deciding = "approve" | "abandon";

interface DecisionProps {
  books: AccountingBooks;
  preparation: BooksPreparation;
  canManage: boolean;
  pending: boolean;
  deciding: Deciding | null;
  onDeciding: (deciding: Deciding) => void;
  onChange: (change: BooksChange) => void;
  onLeave: () => void;
  children?: ReactNode;
}

export function Decisions({
  books,
  preparation,
  canManage,
  canApprove,
  pending,
  deciding,
  onDeciding,
  onChange,
  onLeave,
  children,
}: DecisionProps & { canApprove: boolean }) {
  const ready = preparation.waitingFor.length === 0;

  const target = {
    legalEntityId: books.legalEntityId,
    preparation: preparation.preparation,
  };

  if (!canManage) {
    return (
      <p className="text-sm text-muted-foreground">
        Finance staff and administrators of this organization can{" "}
        {ready ? "approve or abandon" : "abandon"} this.
      </p>
    );
  }

  if (deciding === "abandon") {
    return (
      <DecisionForm
        title="Abandon this preparation?"
        description="It stays on record, and you can prepare these books again."
        reasonLabel="Why are you abandoning it?"
        acceptance={null}
        submitLabel="Abandon preparation"
        pendingLabel="Abandoning…"
        pending={pending}
        destructive
        onDecide={(reason) =>
          onChange({ action: "abandon", body: { ...target, reason } })
        }
        onCancel={onLeave}
      >
        {children}
      </DecisionForm>
    );
  }

  if (deciding === "approve") {
    return (
      <DecisionForm
        title="Start these books in Asym?"
        description="From then on, Asym keeps the books of this legal entity. You can’t undo this."
        reasonLabel="Why are you starting them?"
        acceptance={{
          text: preparation.acceptance,
          sha256: preparation.contentSha256,
        }}
        submitLabel="Approve and start"
        pendingLabel="Starting…"
        pending={pending}
        onDecide={(reason, accepted) =>
          onChange({
            action: "approve",
            body: {
              ...target,
              contentSha256: accepted,
              accepted: true,
              reason,
            },
          })
        }
        onCancel={onLeave}
      >
        {children}
      </DecisionForm>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {ready && canApprove ? (
        <Button onClick={() => onDeciding("approve")}>Approve and start</Button>
      ) : null}
      <Button variant="outline" onClick={() => onDeciding("abandon")}>
        Abandon preparation
      </Button>
    </div>
  );
}

export function OpenPreparation({ children, ...props }: DecisionProps) {
  const { books, preparation, deciding } = props;
  const headingId = useId();
  const reading = useChart();

  return (
    <div className="flex flex-col gap-6">
      {deciding === null ? children : null}
      <WaitingFor reasons={preparation.waitingFor} />
      <Answered headingId={headingId} preparation={preparation} />
      <PreparedChart entries={preparation.answers.chart} reading={reading} />
      <EarlierRecords found={books.earlierActivity} />
      <Limits />
      <Decisions {...props} canApprove={reading.chart !== null}>
        {children}
      </Decisions>
    </div>
  );
}

export function PastPreparations({
  preparations,
}: {
  preparations: readonly BooksPreparation[];
}) {
  const headingId = useId();

  if (preparations.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        Abandoned preparations
      </h3>
      <ol aria-labelledby={headingId} className="flex flex-col gap-3 text-sm">
        {preparations.map(({ preparation, answers, decision }) => (
          <li key={preparation} className="flex flex-col gap-0.5">
            <p className="font-medium wrap-anywhere">
              Opening on <Day on={answers.openingDate} />
              {decision ? (
                <>
                  , abandoned <Moment at={decision.decidedAt} />
                  {decision.decidedByName
                    ? ` by ${decision.decidedByName}`
                    : null}
                </>
              ) : null}
            </p>
            {decision ? (
              <p className="text-muted-foreground wrap-anywhere">
                Why: {decision.reason}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
