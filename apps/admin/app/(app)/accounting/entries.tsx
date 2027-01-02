"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import type { ListedEntry } from "@asym/api/admin/accounting/entries-answer";
import type { FundLoan } from "@asym/api/admin/accounting/fund-transfers-answer";
import { BOOKED_PAYOUT_EVENTS } from "@asym/api/admin/accounting/processor-payouts";
import { Alert, AlertTitle } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useId, useRef, useState } from "react";

import { loadEntry } from "./accounting-api";
import { inDollars } from "./amounts";
import { SECTIONS } from "./section-ids";
import { WaitsForCheck } from "./book-check";
import { ChoiceField } from "./choice-field";
import {
  CORRECTION_WORDS,
  KIND_WORDS,
  ORIGIN_OPTIONS,
  SOURCE_WORDS,
  expenseWords,
} from "./entries-words";
import { EntryPage } from "./entry-page";
import { EntryWriter } from "./entry-writer";
import { LoansBetweenFunds } from "./fund-loans";
import { JournalImport } from "./journal-import";
import { Day, useDayName, useMonthName } from "./moment";
import { ACT_WORDS } from "./named-entries-words";
import { NamedWriter } from "./named-writer";
import type { NamedToPost } from "./named-entries-api";
import type { Reviewed } from "./journal-import";
import { payoutName } from "./payout-release-words";
import { PayoutTakingBack } from "./payouts-by-hand";
import { TransferWriter } from "./transfer-writer";
import { unansweredPostings } from "./unanswered-postings";
import type { PostingAttempts } from "./unanswered-postings";
import { useBookHold } from "./use-book-check";
import {
  LoadingChoice,
  ReadingStatus,
  entryQueryKey,
  useEntries,
} from "./use-entries";
import { usePeriods } from "./use-periods";

import type { EntryFilters, EntryToPost } from "./accounting-api";
import type { Choice } from "./choice-field";
import type { Writing } from "./entry-form";
import type { NamedWriting } from "./named-writer";
import type { BookedStep } from "./payouts-by-hand";
import type { PayoutToPost } from "./payouts-by-hand-api";
import type { TransferToPost } from "./transfers-api";

type View =
  | { at: "list" }
  | { at: "entry"; entryId: string; posted: string | null }
  | { at: "form"; writing: Writing }
  | { at: "named"; writing: NamedWriting }
  | { at: "import" }
  | { at: "move"; repayment?: FundLoan }
  | { at: "takeBack"; step: BookedStep; tries: PostingAttempts<PayoutToPost> };

const LIST: View = { at: "list" };

const NAMED: readonly NamedWriting[] = [
  { act: "gift_in_kind" },
  { act: "gift_from_history" },
];

const TITLES = {
  loading: "Loading your entries",
  failed: "Your entries couldn’t load",
  old: "These entries may be old",
};

const ALL = "all";

const withAll = (label: string, choices: readonly Choice[]): Choice[] => [
  { value: ALL, label },
  ...choices,
];

function Filters({
  chart,
  filters,
  onChange,
}: {
  chart: AccountingChart;
  filters: EntryFilters;
  onChange: (filters: EntryFilters) => void;
}) {
  const id = useId();
  const monthName = useMonthName();
  const { shown } = usePeriods();

  const months = (shown?.periods ?? [])
    .filter(({ periodStart }) => periodStart <= chart.today)
    .map(({ periodStart }) => periodStart)
    .sort((a, b) => b.localeCompare(a));

  const choose = (name: keyof EntryFilters) => (value: string) => {
    const { [name]: _, ...others } = filters;
    onChange(value === ALL ? others : { ...others, [name]: value });
  };

  return (
    <div
      role="group"
      aria-label="Which entries to show"
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
    >
      <ChoiceField
        id={`${id}-month`}
        label="Month"
        choices={withAll(
          "All months",
          months.map((start) => ({ value: start, label: monthName(start) })),
        )}
        value={filters.periodStart ?? ALL}
        onChange={choose("periodStart")}
      />
      <ChoiceField
        id={`${id}-fund`}
        label="Fund"
        choices={withAll(
          "All funds",
          chart.funds.map(({ fundId, name }) => ({
            value: fundId,
            label: name,
          })),
        )}
        value={filters.fundId ?? ALL}
        onChange={choose("fundId")}
      />
      <ChoiceField
        id={`${id}-account`}
        label="Account"
        choices={withAll(
          "All accounts",
          chart.accounts.map(({ accountId, number, name }) => ({
            value: accountId,
            label: `${number} ${name}`,
          })),
        )}
        value={filters.accountId ?? ALL}
        onChange={choose("accountId")}
      />
      <ChoiceField
        id={`${id}-origin`}
        label="Where from"
        choices={withAll("Anywhere", ORIGIN_OPTIONS)}
        value={filters.origin ?? ALL}
        onChange={choose("origin")}
      />
    </div>
  );
}

function sourceLine(source: NonNullable<ListedEntry["source"]>) {
  const { event, payout, releaseSequence } = source;
  const booked = BOOKED_PAYOUT_EVENTS.find((one) => one === event);

  if (
    payout &&
    payout.amount < 0 &&
    booked !== undefined &&
    booked !== "payout_taken_back"
  ) {
    return `${payoutName({ event: booked, amount: payout.amount })}, in release ${releaseSequence}`;
  }

  return `From a ${SOURCE_WORDS[event]} in release ${releaseSequence}`;
}

function EntryRow({
  entry,
  onOpen,
}: {
  entry: ListedEntry;
  onOpen: () => void;
}) {
  const dayName = useDayName();
  const amount = inDollars(entry.amountCents);

  return (
    <li className="flex flex-col gap-1 py-3 text-sm">
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-2">
          <span className="font-medium">
            <Day on={entry.entryDate} />
          </span>
          {entry.entryKind === "ordinary" ? null : (
            <Badge variant="outline">{KIND_WORDS[entry.entryKind]}</Badge>
          )}
          {entry.correction ? (
            <Badge variant="outline">
              {CORRECTION_WORDS[entry.correction]}
            </Badge>
          ) : null}
          {entry.correctedByEntryId ? (
            <Badge variant="secondary">Corrected</Badge>
          ) : null}
          {entry.source?.payout?.takenBackEntryId ? (
            <Badge variant="secondary">Taken back</Badge>
          ) : null}
        </div>
        <span className="font-medium tabular-nums">{amount}</span>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Open the entry of ${dayName(entry.entryDate)}, ${amount}`}
          onClick={onOpen}
        >
          Open
        </Button>
      </div>
      {entry.source ? (
        <p className="text-muted-foreground">{sourceLine(entry.source)}</p>
      ) : null}
      {entry.reason ? (
        <p className="wrap-anywhere text-muted-foreground">{entry.reason}</p>
      ) : null}
      {entry.expenses.length > 0 ? (
        <p className="wrap-anywhere text-muted-foreground">
          For: {entry.expenses.map(expenseWords).join("; ")}
        </p>
      ) : null}
      {entry.reference ? (
        <p className="wrap-anywhere text-muted-foreground">
          Reference: {entry.reference}
        </p>
      ) : null}
    </li>
  );
}

export function Entries({
  chart,
  canManage,
  canDecide,
}: {
  chart: AccountingChart;
  canManage: boolean;
  canDecide: boolean;
}) {
  const headingId = SECTIONS.entries;
  const heading = useRef<HTMLHeadingElement>(null);
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>(LIST);
  const [importing, setImporting] = useState(false);
  const [filters, setFilters] = useState<EntryFilters>({});
  const waitsId = useId();

  const [unanswered] = useState(() =>
    unansweredPostings<EntryToPost>(({ legalEntityId, entry }) => {
      if (entry.correction !== null) {
        return JSON.stringify({ legalEntityId, entry });
      }

      const { separate: _, ...asked } = entry;

      return JSON.stringify({ legalEntityId, entry: asked });
    }),
  );

  const [unsureReturns] = useState(
    () => new Map<string, PostingAttempts<PayoutToPost>>(),
  );

  const [unsureMoves] = useState(unansweredPostings<TransferToPost>);
  const [unsureNamed] = useState(unansweredPostings<NamedToPost>);
  const [unsureImports] = useState(unansweredPostings<Reviewed>);
  const held = useBookHold() !== null;
  const { legalEntityId } = chart;
  const reading = useEntries({ legalEntityId }, filters);
  const { first, entries } = reading;

  const show = (next: View) => {
    if (next.at === "list" || next.at === "import") {
      setImporting(next.at === "import");
    }

    setView(next);
    heading.current?.focus();
  };

  const open = (entryId: string) =>
    show({ at: "entry", entryId, posted: null });

  const write = (writing: Writing) => setView({ at: "form", writing });
  const filtered = Object.keys(filters).length > 0;
  const askOlder = reading.olderFailed ? "Try again" : "Show older entries";
  const olderLabel = reading.loadingMore ? "Loading…" : askOlder;

  const list = (
    <>
      {canManage ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={first === null || held}
              focusableWhenDisabled={held}
              aria-describedby={held ? waitsId : undefined}
              onClick={() => write({ correction: null, original: null })}
            >
              New entry
            </Button>
            <Button
              variant="outline"
              disabled={first === null || held}
              focusableWhenDisabled={held}
              aria-describedby={held ? waitsId : undefined}
              onClick={() => show({ at: "import" })}
            >
              Import journals
            </Button>
            {NAMED.map((writing) => (
              <Button
                key={writing.act}
                variant="outline"
                disabled={first === null || held}
                focusableWhenDisabled={held}
                aria-describedby={held ? waitsId : undefined}
                onClick={() => show({ at: "named", writing })}
              >
                {ACT_WORDS[writing.act].title}
              </Button>
            ))}
            {chart.funds.length > 1 ? (
              <Button
                variant="outline"
                disabled={first === null || held}
                focusableWhenDisabled={held}
                aria-describedby={held ? waitsId : undefined}
                onClick={() => setView({ at: "move" })}
              >
                Move money between funds
              </Button>
            ) : null}
          </div>
          <WaitsForCheck id={waitsId} />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can post
          entries.
        </p>
      )}
      {first ? (
        <LoansBetweenFunds
          legalEntityId={legalEntityId}
          canManage={canManage && !held}
          onRepay={(repayment) => show({ at: "move", repayment })}
          onOpen={(entryId) => show({ at: "entry", entryId, posted: null })}
        />
      ) : null}
      <Filters chart={chart} filters={filters} onChange={setFilters} />
      <ReadingStatus
        titles={TITLES}
        shown={first !== null}
        failed={reading.failed}
        retry={reading.retry}
      />
      {reading.changing ? <LoadingChoice title={TITLES.loading} /> : null}
      {first && !reading.changing && entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {filtered
            ? "No entry matches these choices."
            : "These books have no entries yet."}
        </p>
      ) : null}
      {entries.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          aria-busy={reading.changing}
          className="flex flex-col divide-y divide-border"
        >
          {entries.map((entry) => (
            <EntryRow
              key={entry.entryId}
              entry={entry}
              onOpen={() => open(entry.entryId)}
            />
          ))}
        </ul>
      ) : null}
      {reading.olderFailed ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Older entries couldn’t load</AlertTitle>
        </Alert>
      ) : null}
      {reading.more && !reading.changing ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={reading.loadingMore}
          focusableWhenDisabled
          onClick={reading.loadMore}
        >
          {olderLabel}
        </Button>
      ) : null}
    </>
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          Entries
        </h2>
        <p className="text-sm text-muted-foreground">
          What your books record, newest first. A posted entry never changes:
          you correct it with another one.
        </p>
      </div>
      {view.at === "form" && canManage && first ? (
        <EntryWriter
          unanswered={unanswered}
          writing={view.writing}
          chart={chart}
          entries={first}
          heading={heading}
          onPosted={({ entryId, outcome }) =>
            setView({
              at: "entry",
              entryId,
              posted:
                outcome === "exact_replay"
                  ? "The entry was already posted"
                  : "The entry was posted",
            })
          }
          onCancel={() => {
            const { original } = view.writing;

            if (original) {
              open(original.entryId);
            } else {
              show(LIST);
            }
          }}
          onOpen={open}
        />
      ) : null}
      {view.at === "named" && canManage && first ? (
        <NamedWriter
          unanswered={unsureNamed}
          writing={view.writing}
          chart={chart}
          canDecide={canDecide}
          entries={first}
          heading={heading}
          onPosted={({ entryId, outcome }) =>
            setView({
              at: "entry",
              entryId,
              posted:
                outcome === "exact_replay"
                  ? "The entry was already posted"
                  : "The entry was posted",
            })
          }
          onCancel={() => {
            if ("entryId" in view.writing) {
              open(view.writing.entryId);
            } else {
              show(LIST);
            }
          }}
          onOpen={open}
        />
      ) : null}
      {importing && canManage && first ? (
        <div hidden={view.at !== "import"}>
          <JournalImport
            attempts={unsureImports}
            entries={first}
            chart={chart}
            heading={heading}
            onCancel={() => show(LIST)}
            onOpen={open}
          />
        </div>
      ) : null}
      {view.at === "move" && canManage && first ? (
        <TransferWriter
          repayment={view.repayment}
          unanswered={unsureMoves}
          chart={chart}
          heading={heading}
          onPosted={({ entryId, outcome }) =>
            setView({
              at: "entry",
              entryId,
              posted:
                outcome === "exact_replay"
                  ? "The money was already moved"
                  : "The money was moved",
            })
          }
          onCancel={() => show(LIST)}
        />
      ) : null}
      {view.at === "takeBack" && canManage ? (
        <PayoutTakingBack
          unanswered={view.tries}
          key={view.step.entryId}
          legalEntityId={legalEntityId}
          step={view.step}
          heading={heading}
          onPosted={async ({ outcome }) => {
            const scope = { legalEntityId };
            const key = entryQueryKey(scope, view.step.entryId);

            try {
              await queryClient.query({
                queryKey: key,
                queryFn: ({ signal }) =>
                  loadEntry(scope, view.step.entryId, signal),
              });
            } catch {
              queryClient.removeQueries({ queryKey: key });
            }

            setView({
              at: "entry",
              entryId: view.step.entryId,
              posted:
                outcome === "exact_replay"
                  ? "The payout step was already taken back"
                  : "The payout step was taken back",
            });
          }}
          onCancel={() => open(view.step.entryId)}
        />
      ) : null}
      {view.at === "entry" ? (
        <EntryPage
          key={view.entryId}
          legalEntityId={legalEntityId}
          entryId={view.entryId}
          posted={view.posted}
          canManage={canManage}
          onOpen={open}
          onCorrect={write}
          onWrite={(writing) => setView({ at: "named", writing })}
          onTakeBack={(step) => {
            const tries =
              unsureReturns.get(step.entryId) ??
              unansweredPostings<PayoutToPost>();

            unsureReturns.set(step.entryId, tries);
            setView({ at: "takeBack", step, tries });
          }}
          backLabel={importing ? "Back to import" : undefined}
          onBack={() => show(importing ? { at: "import" } : LIST)}
        />
      ) : null}
      {view.at === "list" ? list : null}
    </section>
  );
}
