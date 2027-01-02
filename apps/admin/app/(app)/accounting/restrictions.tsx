"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import type {
  BeyondEvidence,
  DonorRestrictions,
  DueRelease,
  Restriction,
  SetAside,
} from "@asym/api/admin/accounting/restrictions-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle, CircleCheck, CircleDashed } from "lucide-react";
import { useId, useRef, useState } from "react";

import { tellApart } from "../_lib/tell-apart";
import { inDollars } from "./amounts";
import { WaitsForCheck } from "./book-check";
import { EntryPage } from "./entry-page";
import { Day, Moment, useDayName } from "./moment";
import { ReadingFailed } from "./reading-failed";
import { ReleaseWriter } from "./release-writer";
import { RestrictionItem } from "./restriction-item";
import { RestrictionReview } from "./restriction-review";
import {
  NAMELESS_FUND,
  SET_ASIDE_WORDS,
  accountWords,
  beyondWords,
  canMove,
  canRelease,
  kindWords,
  restrictionId,
  restrictionLabel,
  sinceWords,
  setAsideId,
  wordsFor,
} from "./restrictions-words";
import { SECTIONS } from "./section-ids";
import { TransferWriter } from "./transfer-writer";
import { unansweredPostings } from "./unanswered-postings";
import { useBookHold } from "./use-book-check";
import { ReadingStatus } from "./use-entries";
import {
  useRestrictions,
  useReview,
  useSetAside,
  useTermsShown,
} from "./use-restrictions";

import type { ReviewAsked } from "./restriction-review";
import type { ReleaseToPost } from "./restrictions-api";
import type { TransferToPost } from "./transfers-api";

type View =
  | { at: "list" }
  | { at: "release"; restriction: Restriction }
  | { at: "move"; restriction: Restriction }
  | { at: "review"; asked: ReviewAsked }
  | { at: "entry"; entryId: string; posted: string | null };

const LIST: View = { at: "list" };

const TITLES = {
  loading: "Loading your donor restrictions",
  failed: "Your donor restrictions couldn’t load",
  old: "These restrictions may be old",
};

function StateBadge({
  dueCount,
  empty,
}: Pick<DonorRestrictions, "dueCount"> & { empty: boolean }) {
  return dueCount > 0 || !empty ? (
    <Badge variant="outline">
      <CircleDashed aria-hidden="true" />
      {dueCount > 0
        ? `${dueCount.toLocaleString("en-US")} to release`
        : "Nothing found to release"}
    </Badge>
  ) : (
    <Badge variant="success">
      <CircleCheck aria-hidden="true" />
      Nothing to release
    </Badge>
  );
}

function Beyond({
  lines,
  count,
  onOpen,
}: {
  lines: readonly BeyondEvidence[];
  count: number;
  onOpen: (entryId: string) => void;
}) {
  const dayName = useDayName();

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>More released than spent</AlertTitle>
      <AlertDescription>
        <p>
          An expense became smaller after a release used it.
          {lines.every(({ inMissionaryFund }) => inMissionaryFund)
            ? null
            : " Open the release under Entries and reverse it. Then release what is left."}
        </p>
        <ul className="flex w-full flex-col gap-3">
          {lines.map((line) => (
            <li
              key={`${line.entryId}/${line.ordinal}`}
              className="flex flex-col items-start gap-1"
            >
              <p className="wrap-anywhere">
                <Day on={line.entryDate} /> · {accountWords(line)} ·{" "}
                {line.fundName ?? NAMELESS_FUND}. {beyondWords(line)}
                {line.inMissionaryFund
                  ? ` ${line.fundName === null ? "This fund is a missionary’s" : "A release of it is from a missionary’s fund"}, so this can’t be put right here yet.`
                  : null}
              </p>
              <div className="flex flex-wrap gap-2">
                {line.releaseEntryIds.map((entryId, index) => (
                  <Button
                    key={entryId}
                    variant="outline"
                    size="sm"
                    aria-label={`Open release ${index + 1} that rests on the expense of ${dayName(line.entryDate)}`}
                    onClick={() => onOpen(entryId)}
                  >
                    {line.releaseEntryIds.length === 1
                      ? "Open the release"
                      : `Open release ${index + 1}`}
                  </Button>
                ))}
              </div>
            </li>
          ))}
        </ul>
        {count > lines.length ? (
          <p>
            And {(count - lines.length).toLocaleString("en-US")} more. They show
            here once these are put right.
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function SetAsideList({
  reading: { items, count, more, failed, loading, loadMore },
  titleOf,
  canManage,
  onTakeBack,
}: {
  reading: ReturnType<typeof useSetAside>;
  titleOf: (item: SetAside) => string;
  canManage: boolean;
  onTakeBack: (item: SetAside) => void;
}) {
  const askMore = failed ? "Try again" : "Show more set aside";

  return (
    <details className="text-sm">
      <summary className="cursor-pointer">
        Set aside ({count.toLocaleString("en-US")})
      </summary>
      <ul className="flex flex-col divide-y divide-border pl-4">
        {items.map((item) => (
          <li
            key={setAsideId(item)}
            className="flex flex-col items-start gap-1 py-3"
          >
            <p className="font-medium wrap-anywhere">{titleOf(item)}</p>
            <p className="wrap-anywhere text-muted-foreground">
              {SET_ASIDE_WORDS[item.finding]}.
              {item.reason === null ? null : ` Why: ${item.reason}`}
            </p>
            <p className="wrap-anywhere text-muted-foreground">
              <Moment at={item.reviewedAt} />
              {item.reviewedByName ? ` by ${item.reviewedByName}` : null}
            </p>
            {canManage ? (
              <Button
                variant="outline"
                size="sm"
                aria-label={`Take back ${titleOf(item)}`}
                onClick={() => onTakeBack(item)}
              >
                Take back
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {failed ? <p role="alert">The next ones couldn’t load.</p> : null}
      {more ? (
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          focusableWhenDisabled
          onClick={loadMore}
        >
          {loading ? "Loading…" : askMore}
        </Button>
      ) : null}
    </details>
  );
}

export function Restrictions({
  chart,
  canManage,
}: {
  chart: AccountingChart;
  canManage: boolean;
}) {
  const headingId = SECTIONS.restrictions;
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<View>(LIST);
  const waitsId = useId();
  const [unanswered] = useState(unansweredPostings<ReleaseToPost>);
  const [unsureMoves] = useState(unansweredPostings<TransferToPost>);
  const held = useBookHold() !== null;
  const dayName = useDayName();
  const shownTerms = useTermsShown();
  const { terms } = shownTerms;
  const { legalEntityId } = chart;
  const reading = useRestrictions({ legalEntityId });
  const { first, restrictions } = reading;
  const apart = useSetAside({ legalEntityId }, first);

  const review = useReview({ legalEntityId }, first, heading, () =>
    setView(LIST),
  );

  const names = tellApart([
    ...new Map(
      restrictions.map(({ fundId, fundName }) => [
        fundId,
        { id: fundId, name: fundName ?? NAMELESS_FUND },
      ]),
    ).values(),
  ]);

  const show = (next: View) => {
    setView(next);
    heading.current?.focus();
  };

  const nameOf = (
    restriction: Pick<
      Restriction,
      "fundId" | "fundName" | "restrictionKey" | "purpose"
    > &
      Partial<Pick<Restriction, "firstOn">>,
  ) =>
    [
      names.get(restriction.fundId) ?? restriction.fundName ?? NAMELESS_FUND,
      restrictionLabel(restriction, terms, chart.funds),
      sinceWords(restriction, dayName),
    ]
      .filter(Boolean)
      .join(", ");

  const lineTitle = (
    line: Pick<DueRelease, "accountNumber" | "accountName" | "entryDate"> &
      Partial<Pick<DueRelease, "reference">>,
    amountCents: number | null,
  ) =>
    [
      line.entryDate && dayName(line.entryDate),
      accountWords(line),
      line.reference,
      amountCents === null ? null : inDollars(amountCents),
    ]
      .filter(Boolean)
      .join(" · ");

  const ask = (asked: ReviewAsked) => {
    const next: View = { at: "review", asked };
    review.reset();

    if (asked.open) {
      setView(next);
    } else {
      show(next);
    }
  };

  const setAside = (restriction: Restriction, due: DueRelease) =>
    ask({
      title:
        due.entryId === null
          ? nameOf(restriction)
          : lineTitle(due, due.amountCents),
      open: false,
      restriction: {
        fundId: restriction.fundId,
        restrictionKey: restriction.restrictionKey,
      },
      line:
        due.entryId === null || due.ordinal === null
          ? null
          : { entryId: due.entryId, ordinal: due.ordinal },
    });

  const titleOf = (item: SetAside) => {
    const { fundId, fundName, restrictionKey } = item;

    const restriction =
      fundId === null || restrictionKey === null
        ? null
        : nameOf(
            restrictions.find(
              (one) =>
                one.fundId === fundId && one.restrictionKey === restrictionKey,
            ) ?? { fundId, fundName, restrictionKey, purpose: null },
          );

    return [
      item.entryId === null ? null : lineTitle(item, item.evidenceCents),
      restriction,
    ]
      .filter((part) => part !== null)
      .join(" · ");
  };

  const takeBack = (item: SetAside) =>
    ask({
      title: titleOf(item),
      open: true,
      restriction:
        item.fundId === null || item.restrictionKey === null
          ? null
          : { fundId: item.fundId, restrictionKey: item.restrictionKey },
      line:
        item.entryId === null || item.ordinal === null
          ? null
          : { entryId: item.entryId, ordinal: item.ordinal },
    });

  const openEntry = (entryId: string) =>
    show({ at: "entry", entryId, posted: null });

  const goesElsewhere = (restriction: Restriction) =>
    canMove(restriction) &&
    chart.funds.some(
      ({ fundId, isActive }) => isActive && fundId !== restriction.fundId,
    );

  const askMore = reading.moreFailed ? "Try again" : "Show more restrictions";

  const list = first ? (
    <>
      {canManage &&
      restrictions.some(
        (one) => canRelease(one, first.today) || goesElsewhere(one),
      ) ? (
        <WaitsForCheck id={waitsId} />
      ) : null}
      {first.beyondEvidence.length > 0 ? (
        <Beyond
          lines={first.beyondEvidence}
          count={first.beyondEvidenceCount}
          onOpen={openEntry}
        />
      ) : null}
      {shownTerms.failed && restrictions.length > 0 ? (
        <ReadingFailed
          quiet
          title="The donors’ words couldn’t load."
          onRetry={shownTerms.retry}
        />
      ) : null}
      {restrictions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Your books hold no money with donor restrictions.
        </p>
      ) : (
        <ul aria-labelledby={headingId} className="flex flex-col gap-3">
          {restrictions.map((restriction) => (
            <RestrictionItem
              key={restrictionId(restriction)}
              restriction={restriction}
              name={nameOf(restriction)}
              fundName={names.get(restriction.fundId) ?? NAMELESS_FUND}
              kind={[
                kindWords(restriction.restrictionKey, terms, chart.funds),
                sinceWords(restriction, dayName),
              ]
                .filter(Boolean)
                .join(", ")}
              words={wordsFor(terms, restriction)}
              today={first.today}
              canManage={canManage}
              waitsId={held ? waitsId : null}
              onRelease={() => setView({ at: "release", restriction })}
              onMove={
                goesElsewhere(restriction)
                  ? () => setView({ at: "move", restriction })
                  : null
              }
              onSetAside={(due) => setAside(restriction, due)}
            />
          ))}
        </ul>
      )}
      {reading.moreFailed ? (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>More restrictions couldn’t load</AlertTitle>
        </Alert>
      ) : null}
      {reading.more ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={reading.loadingMore}
          focusableWhenDisabled
          onClick={reading.loadMore}
        >
          {reading.loadingMore ? "Loading…" : askMore}
        </Button>
      ) : null}
      {first.setAside.length > 0 ? (
        <SetAsideList
          reading={apart}
          titleOf={titleOf}
          canManage={canManage}
          onTakeBack={takeBack}
        />
      ) : null}
    </>
  ) : null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            Donor restrictions
          </h2>
          {first && restrictions.length > 0 ? (
            <StateBadge
              dueCount={first.dueCount}
              empty={
                !reading.more &&
                restrictions.every(({ heldCents }) => heldCents <= 0)
              }
            />
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          What donors gave for a purpose or a time, and how much of it is left.
          Once you did what they asked, release it here.
          {canManage
            ? null
            : " Finance staff and administrators of this organization can release it."}
        </p>
      </div>
      {view.at === "entry" ? null : (
        <ReadingStatus
          titles={TITLES}
          shown={first !== null}
          failed={reading.failed}
          retry={reading.retry}
        />
      )}
      {review.saved}
      {view.at === "list" ? list : null}
      {view.at === "release" && canManage && first ? (
        <ReleaseWriter
          unanswered={unanswered}
          key={restrictionId(view.restriction)}
          name={nameOf(view.restriction)}
          legalEntityId={legalEntityId}
          restriction={view.restriction}
          funds={chart.funds}
          today={first.today}
          heading={heading}
          onPosted={({ entryId, outcome }) =>
            setView({
              at: "entry",
              entryId,
              posted:
                outcome === "exact_replay"
                  ? "The release was already posted"
                  : "The release was posted",
            })
          }
          onCancel={() => show(LIST)}
        />
      ) : null}
      {view.at === "move" && canManage && first ? (
        <TransferWriter
          unanswered={unsureMoves}
          key={restrictionId(view.restriction)}
          chart={chart}
          held={{
            restriction: view.restriction,
            name: nameOf(view.restriction),
          }}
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
      {view.at === "review" && canManage && first ? (
        <RestrictionReview
          asked={view.asked}
          legalEntityId={legalEntityId}
          sending={review.sending}
          onCancel={() => show(LIST)}
        >
          {review.problem}
        </RestrictionReview>
      ) : null}
      {view.at === "entry" ? (
        <EntryPage
          key={view.entryId}
          legalEntityId={legalEntityId}
          entryId={view.entryId}
          posted={view.posted}
          canManage={canManage}
          onOpen={openEntry}
          onBack={() => show(LIST)}
          backLabel="Back to donor restrictions"
        />
      ) : null}
    </section>
  );
}
