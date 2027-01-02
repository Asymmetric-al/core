"use client";

import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type { EntryDetail } from "@asym/api/admin/accounting/entries-answer";
import { BOOKED_PAYOUT_EVENTS } from "@asym/api/admin/accounting/processor-payouts";
import type { PayoutOfEntry } from "@asym/api/admin/accounting/processor-payouts";
import { MONEY_EVENTS } from "@asym/api/admin/accounting/settle-money-facts";
import type { MoneyEvent } from "@asym/api/admin/accounting/settle-money-facts";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Alert, AlertTitle } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { CircleCheck } from "lucide-react";
import { useId } from "react";

import { inDollars } from "./amounts";
import { WaitsForCheck } from "./book-check";
import { costName, revisedInWords } from "./cost-words";
import { CORRECTION_WORDS, KIND_WORDS, SOURCE_WORDS } from "./entries-words";
import { EntryLines } from "./entry-lines";
import { Fact } from "./fact";
import { GiftActions } from "./gift-actions";
import { Day, Moment } from "./moment";
import { UNDONE } from "./named-entries-words";
import { NamedFacts } from "./named-facts";
import { payoutName } from "./payout-release-words";
import { TAKE_BACK_WORDS, settledBecause } from "./payouts-by-hand-words";
import { useBookHold } from "./use-book-check";
import {
  DECIDED_TITLE,
  WAITING_TITLE,
  moneySize,
  settledName,
} from "./settle-money-words";
import { payoutsHref } from "./settlements/payout-address";
import { ReadingStatus, useEntry } from "./use-entries";

import type { Writing } from "./entry-form";
import type { NamedWriting } from "./named-writer";
import type { BookedStep } from "./payouts-by-hand";

const TITLES = {
  loading: "Loading this entry",
  failed: "This entry couldn’t load",
  old: "This may be out of date",
};

type SourceEvent = NonNullable<EntryDetail["source"]>["event"];

const payoutEventOf = (event: SourceEvent) =>
  BOOKED_PAYOUT_EVENTS.find((one) => one === event);

const isMoneyEvent = (event: SourceEvent): event is MoneyEvent =>
  MONEY_EVENTS.some((one) => one === event);

function Source({
  source: { event, contributionId, cost, payout, money, releaseSequence },
  legalEntityId,
}: {
  source: NonNullable<EntryDetail["source"]>;
  legalEntityId: string;
}) {
  const release = `release ${releaseSequence}`;

  const what = cost
    ? costName({ class: cost.class, event })
    : `A ${SOURCE_WORDS[event]}`;

  if (payout) {
    const booked = payoutEventOf(event);

    const label =
      payout.amount < 0 &&
      booked !== undefined &&
      booked !== "payout_taken_back"
        ? `${payoutName({ event: booked, amount: payout.amount })}, ${inDollars(payout.amount)}`
        : `${what}${event === "payout_taken_back" ? ", " : " of "}${inDollars(payout.amount)}`;

    return (
      <>
        <Link
          href={payoutsHref({
            entity: legalEntityId,
            payout: payout.payoutId,
          })}
          className="underline underline-offset-4"
        >
          {label}
        </Link>
        , posted by {release}
      </>
    );
  }

  if (isMoneyEvent(event) && money) {
    const says = `${settledName({ ...money, event })}, ${moneySize(money)}`;

    return (
      <>
        {contributionId ? (
          <Link
            href={`/contributions/${contributionId}`}
            className="underline underline-offset-4"
          >
            {says}
          </Link>
        ) : (
          says
        )}
        , posted by {release}
      </>
    );
  }

  return contributionId ? (
    <>
      <Link
        href={`/contributions/${contributionId}`}
        className="underline underline-offset-4"
      >
        {event === "gift_posted" ? what : `${what} of a gift`} in Contributions
      </Link>
      , posted by {release}
    </>
  ) : (
    `${what}, posted by ${release}`
  );
}

const DAY_OF: Partial<Record<SourceEvent, string>> = {
  processor_cost: "Date of the fee",
  processor_cost_returned: "Date of the fee",
  dispute_opened: "Date in the dispute",
  dispute_won: "Date in the dispute",
  dispute_called_off: "Date in the dispute",
  dispute_lost: "Date in the dispute",
  dispute_won_after_loss: "Date in the dispute",
  payout_left: "Left your payment processor",
  payout_arrived: "Arrived, says your payment processor",
  payout_returned: "Came back",
  payout_taken_back: "Day of the step it takes back",
  money_settled: "It happened",
  money_taken_back: "Day of the entry it takes back",
  money_returned: "The money moved back",
};

const TAKEN_DAY_OF: Partial<Record<SourceEvent, string>> = {
  payout_left: "Started at your payment processor",
  payout_arrived: "Paid, says your payment processor",
  payout_returned: "Didn’t go through",
};

function dayLabelOf(source: EntryDetail["source"]) {
  if (!source) {
    return "Money moved";
  }

  if (source.payout && source.payout.amount < 0) {
    const taken = TAKEN_DAY_OF[source.event];

    if (taken) {
      return taken;
    }
  }

  return DAY_OF[source.event] ?? "Money moved";
}

const DECIDED: Record<MoneyEvent, string> = {
  money_settled: `Your team decided what this money was. To change it, take it back under “Refunds and disputes”, in “${DECIDED_TITLE}”.`,
  money_taken_back: `This took a decision back. The money waits again, under “${WAITING_TITLE}”, unless your team decided again.`,
  money_returned:
    "The money moved back, so this undoes what your team had decided about it.",
};

function EntryFacts({
  entry,
  legalEntityId,
  canManage,
}: {
  entry: EntryDetail;
  legalEntityId: string;
  canManage: boolean;
}) {
  const dates = entry.source?.dates;
  const cost = entry.source?.cost;
  const revised = cost ? revisedInWords(cost) : null;

  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      <Fact term="Total">
        <span className="tabular-nums">{inDollars(entry.amountCents)}</span>
      </Fact>
      <Fact term="Kind">{KIND_WORDS[entry.entryKind]}</Fact>
      {entry.source ? (
        <Fact term="Comes from">
          <Source source={entry.source} legalEntityId={legalEntityId} />
        </Fact>
      ) : null}
      {dates ? (
        <>
          <Fact term={dayLabelOf(entry.source)}>
            <Day on={dates.happenedOn} />
          </Fact>
          <Fact term="Recorded in Asym">
            <Day on={dates.recordedOn} />
          </Fact>
          <Fact term="Date in your books">
            <Day on={dates.accountingDate} />
          </Fact>
          <Fact term="Date in outside accounting software">
            None, because Asym keeps these books
          </Fact>
        </>
      ) : null}
      {entry.named ? (
        <NamedFacts
          named={entry.named}
          takesBack={entry.correction === "reversal"}
          mayOpenFile={canManage}
        />
      ) : null}
      {revised ? <Fact term="What changed">{revised}</Fact> : null}
      {entry.reason ? <Fact term="Why">{entry.reason}</Fact> : null}
      {entry.reference ? <Fact term="Reference">{entry.reference}</Fact> : null}
      {entry.journalImport ? (
        <Fact term="Imported">
          <span>
            {entry.journalImport.source} · mapping version{" "}
            {entry.journalImport.version}
          </span>{" "}
          <Moment at={entry.journalImport.importedAt} />
          {entry.journalImport.importedByName
            ? ` by ${entry.journalImport.importedByName}`
            : null}
        </Fact>
      ) : null}
      <Fact term="Posted">
        <Moment at={entry.postedAt} />
        {entry.postedByName ? ` by ${entry.postedByName}` : null}
      </Fact>
    </dl>
  );
}

function sourceInWords(source: EntryDetail["source"]) {
  if (source?.event === "payout_taken_back") {
    return "This took back a step of a payout. The step waits again under “Payouts to your bank”, until a person posts it another way or Asym can work it out.";
  }

  if (source && isMoneyEvent(source.event)) {
    return source.money?.undoneEntryId
      ? "Your team decided what this money was. Another entry undid it since."
      : DECIDED[source.event];
  }

  if (source?.payout?.because) {
    return settledBecause(source.payout.because);
  }

  if (
    source?.payout &&
    (source.payout.takeBack !== null ||
      source.payout.takeBackProblem !== null ||
      source.payout.takenBackEntryId !== null)
  ) {
    return "This step rests on a payout step that someone on your team booked by hand.";
  }

  return ENTRY_REFUSED.entry_from_source;
}

type TakingBack = Pick<EntryDetail, "entryId"> & {
  source: NonNullable<EntryDetail["source"]>;
  payout: PayoutOfEntry;
};

function UndoPayout({
  taking: { entryId, source, payout },
  canManage,
  onTakeBack,
}: {
  taking: TakingBack;
  canManage: boolean;
  onTakeBack: ((step: BookedStep) => void) | undefined;
}) {
  const waitsId = useId();
  const held = useBookHold() !== null;
  const { amount, takeBack, takeBackProblem, takenBackEntryId } = payout;
  const { event } = source;

  if (takenBackEntryId) {
    return <p>This step was taken back.</p>;
  }

  if (takeBackProblem) {
    return (
      <p className="text-muted-foreground">
        {TAKE_BACK_WORDS[takeBackProblem]}
      </p>
    );
  }

  if (takeBack === null || !canManage) {
    return null;
  }

  return onTakeBack ? (
    <>
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        disabled={held}
        focusableWhenDisabled
        aria-describedby={held ? waitsId : undefined}
        onClick={() => {
          const booked = payoutEventOf(event);

          onTakeBack({
            entryId,
            factId: takeBack,
            name: `${booked ? payoutName({ event: booked, amount }) : SOURCE_WORDS[event]}, ${inDollars(amount)}`,
          });
        }}
      >
        Take it back
      </Button>
      <WaitsForCheck id={waitsId} />
    </>
  ) : (
    <p className="text-muted-foreground">
      To take it back, open it under Entries.
    </p>
  );
}

function FromSource({
  entry: { entryId, source },
  canManage,
  onOpen,
  onTakeBack,
}: {
  entry: Pick<EntryDetail, "entryId" | "source">;
  canManage: boolean;
  onOpen: (entryId: string) => void;
  onTakeBack: ((step: BookedStep) => void) | undefined;
}) {
  const giftEntryId = source?.giftEntryId;
  const returnsEntryId = source?.returnsEntryId;
  const payout = source?.payout;
  const leftEntryId = payout?.leftEntryId;
  const undoesEntryId = payout?.undoesEntryId;
  const takenBackEntryId = payout?.takenBackEntryId;
  const settledEntryId = source?.money?.settledEntryId;
  const undoneEntryId = source?.money?.undoneEntryId;

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">{sourceInWords(source)}</p>
      {payout ? (
        <UndoPayout
          taking={{ entryId, source, payout }}
          canManage={canManage}
          onTakeBack={onTakeBack}
        />
      ) : null}
      {source?.dispute && source.dispute.aboveTheGift > 0 ? (
        <p className="text-muted-foreground">
          {inDollars(source.dispute.disputed)} was disputed.{" "}
          {inDollars(source.dispute.aboveTheGift)} of it was above what was left
          of this gift, so it isn’t in this entry.
        </p>
      ) : null}
      {source?.dates &&
      !source.cost &&
      !source.payout &&
      !source.money &&
      !giftEntryId ? (
        <p className="text-muted-foreground">
          Its gift is from before your books opened, so it has no entry here.
        </p>
      ) : null}
      {giftEntryId ||
      returnsEntryId ||
      leftEntryId ||
      undoesEntryId ||
      takenBackEntryId ||
      settledEntryId ||
      undoneEntryId ? (
        <div className="flex flex-wrap gap-2">
          {giftEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(giftEntryId)}
            >
              Open the entry of the gift
            </Button>
          ) : null}
          {returnsEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(returnsEntryId)}
            >
              {source.event === "refund_returned"
                ? "Open the entry of the refund that failed"
                : "Open the entry before this one in the dispute"}
            </Button>
          ) : null}
          {leftEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(leftEntryId)}
            >
              Open the entry of when it left
            </Button>
          ) : null}
          {undoesEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(undoesEntryId)}
            >
              Open the entry it took back
            </Button>
          ) : null}
          {takenBackEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(takenBackEntryId)}
            >
              Open the entry that took it back
            </Button>
          ) : null}
          {settledEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(settledEntryId)}
            >
              Open the entry it undoes
            </Button>
          ) : null}
          {undoneEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(undoneEntryId)}
            >
              Open the entry that undid it
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const ONLY_REVERSED: Partial<
  Record<EntryDetail["origin"], { before: string; once: string; after: string }>
> = {
  restriction_release: {
    before: "A release can’t be changed.",
    once: "Then the restriction holds the money again.",
    after:
      "This took a release back, so the restriction holds the money again.",
  },
  fund_transfer: {
    before: "A move between funds can’t be changed.",
    once: "Then the first fund has the money again.",
    after: "This took a move back, so the first fund has the money again.",
  },
};

function Corrections({
  entry,
  canManage,
  onOpen,
  onCorrect,
  onTakeBack,
}: {
  entry: EntryDetail;
  canManage: boolean;
  onOpen: (entryId: string) => void;
  onCorrect?: (writing: Writing) => void;
  onTakeBack?: (step: BookedStep) => void;
}) {
  const waitsId = useId();
  const held = useBookHold() !== null;
  const { correctsEntryId, correctedBy } = entry;
  const undone = entry.named ? UNDONE : ONLY_REVERSED[entry.origin];

  const reversedLoan =
    entry.loanId !== undefined && entry.correction === "reversal";

  const isUndo =
    reversedLoan || (entry.named !== undefined && correctsEntryId !== null);

  const after = reversedLoan
    ? ENTRY_REFUSED.loan_already_undone
    : undone?.after;

  const correctable = canManage && onCorrect && !correctedBy && !isUndo;

  const waiting = {
    disabled: held,
    focusableWhenDisabled: true,
    "aria-describedby": held ? waitsId : undefined,
  };

  if (entry.origin === "source_fact") {
    return (
      <FromSource
        entry={entry}
        canManage={canManage}
        onOpen={onOpen}
        onTakeBack={onTakeBack}
      />
    );
  }

  if (entry.origin === "opening") {
    return (
      <p className="text-sm text-muted-foreground">
        {ENTRY_REFUSED.entry_is_opening}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      {undone && !correctedBy ? (
        <p className="text-muted-foreground">
          {correctsEntryId
            ? after
            : `${undone.before} To undo it, reverse it${onCorrect ? "" : " under Entries"}. ${undone.once}`}
        </p>
      ) : null}
      {correctedBy ? (
        <p>
          {correctedBy.correction === "reversal"
            ? "This entry was reversed."
            : "Another entry corrects this one."}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {correctsEntryId ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpen(correctsEntryId)}
          >
            Open the entry it corrects
          </Button>
        ) : null}
        {correctedBy ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpen(correctedBy.entryId)}
          >
            {correctedBy.correction === "reversal"
              ? "Open the reversal"
              : "Open the correction"}
          </Button>
        ) : null}
        {correctable ? (
          <>
            <Button
              variant="outline"
              size="sm"
              {...waiting}
              onClick={() =>
                onCorrect({ correction: "reversal", original: entry })
              }
            >
              Reverse entry
            </Button>
            {undone ? null : (
              <Button
                variant="outline"
                size="sm"
                {...waiting}
                onClick={() =>
                  onCorrect({ correction: "adjustment", original: entry })
                }
              >
                Post a correction
              </Button>
            )}
          </>
        ) : null}
      </div>
      {correctable ? <WaitsForCheck id={waitsId} /> : null}
    </div>
  );
}

export function EntryPage({
  legalEntityId,
  entryId,
  posted = null,
  canManage,
  onOpen,
  onCorrect,
  onTakeBack,
  onWrite,
  onBack,
  backLabel = "Back to all entries",
}: {
  legalEntityId: string;
  entryId: string;
  posted?: string | null;
  canManage: boolean;
  onOpen: (entryId: string) => void;
  onCorrect?: (writing: Writing) => void;
  onTakeBack?: (step: BookedStep) => void;
  onWrite?: (writing: NamedWriting) => void;
  onBack: () => void;
  backLabel?: string;
}) {
  const headingId = useId();
  const { entry, failed, retry } = useEntry({ legalEntityId }, entryId);

  return (
    <div className="flex flex-col gap-4">
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={onBack}
      >
        {backLabel}
      </Button>
      {posted ? (
        <Alert role="status">
          <CircleCheck aria-hidden="true" />
          <AlertTitle>{posted}</AlertTitle>
        </Alert>
      ) : null}
      <ReadingStatus
        titles={TITLES}
        shown={entry !== null}
        failed={failed}
        retry={retry}
      />
      {entry ? (
        <section aria-labelledby={headingId} className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={headingId} className="text-sm font-medium">
              Entry of <Day on={entry.entryDate} />
            </h3>
            {entry.correction ? (
              <Badge variant="outline">
                {CORRECTION_WORDS[entry.correction]}
              </Badge>
            ) : null}
          </div>
          <EntryFacts
            entry={entry}
            legalEntityId={legalEntityId}
            canManage={canManage}
          />
          <EntryLines lines={entry.lines} funds={entry.funds} />
          {canManage && onWrite ? (
            <GiftActions
              legalEntityId={legalEntityId}
              entry={entry}
              onWrite={onWrite}
            />
          ) : null}
          <Corrections
            entry={entry}
            canManage={canManage}
            onOpen={onOpen}
            onCorrect={onCorrect}
            onTakeBack={onTakeBack}
          />
        </section>
      ) : null}
    </div>
  );
}
