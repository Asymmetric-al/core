import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { progressOf } from "@asym/api/admin/imports-migration/import-progress";
import {
  EXPIRED_ROW_WORDS,
  GROUP_WORDS,
  HELD_REVIEW_WORDS,
  RESULT_WORDS,
  REVIEW_WORDS,
  reviewEndedOn,
  reviewUntil,
} from "@asym/api/admin/imports-migration/import-words";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { Progress } from "@asym/ui/components/shadcn/progress";
import { useId, useState } from "react";
import type { ComponentProps } from "react";

import { Counts } from "./counts";
import { DownloadResults } from "./download-results";
import { isEnded } from "./ended-banner";
import { RunAction } from "./end-import";
import { HeldReview } from "./held-review";
import { sightOf, useSight } from "./hidden-values";
import { readOutcomes, resultRowsKey } from "./import-api";
import type { RowOutcome } from "./import-api";
import { TryAgain } from "./parts";
import { ReversalDeadline } from "./reversal-standing";
import { RowList, useRowPages } from "./row-list";
import type { StepProps } from "./step-props";
import { useReversal } from "./use-reversal";

const LINK =
  "rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

interface OutcomeProps {
  readonly view: ImportAnswer;
  readonly outcome: RowOutcome;
  readonly title: string;
  readonly count: number;
  readonly refresh: () => Promise<void>;
}

function OutcomeList({ view, outcome, title, count, refresh }: OutcomeProps) {
  const id = useId();

  const queryKey = [
    ...resultRowsKey(view.id, view.hidden),
    "outcomes",
    outcome,
    count,
    view.filing === true,
  ];

  const pages = useRowPages({
    queryKey,
    read: async (afterRow, signal) =>
      await readOutcomes(view.id, outcome, afterRow, signal),
  });

  const known = pages.data?.pages ?? [];
  const sight = sightOf(known);
  useSight({ importId: view.id, sight, hidden: view.hidden, refresh });

  return (
    <RowList
      label={title}
      pages={pages}
      rows={sight === "mixed" ? [] : known.flatMap(({ rows }) => rows)}
    >
      {({ row, happened, nextStep, notes, duplicate }) => (
        <>
          <p>
            {happened}
            {nextStep === null ? null : (
              <span className="text-muted-foreground"> {nextStep}</span>
            )}
          </p>
          {notes.map((note) => (
            <p key={note} className="text-muted-foreground">
              {note}
            </p>
          ))}
          {duplicate === undefined ? null : (
            <p>
              <span id={`${id}-${row}`}>{duplicate.happened}</span>{" "}
              <TenantLink
                href={duplicate.path}
                aria-describedby={`${id}-${row}`}
                className={LINK}
              >
                {duplicate.nextStep}
              </TenantLink>
            </p>
          )}
        </>
      )}
    </RowList>
  );
}

function OutcomeRows({ view, outcome, title, count, refresh }: OutcomeProps) {
  const id = useId();

  const [open, setOpen] = useState(
    outcome === "not_added" || outcome === "not_filled_in",
  );

  if (view.followOnly || count === 0) {
    return null;
  }

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 id={id} className="font-medium">
          {title}
        </h4>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-describedby={id}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? RESULT_WORDS.hideEach : RESULT_WORDS.showEach}
        </Button>
      </div>
      {open ? (
        <OutcomeList
          view={view}
          outcome={outcome}
          title={title}
          count={count}
          refresh={refresh}
        />
      ) : null}
    </section>
  );
}

function OtherRows({
  title,
  groups,
  view: {
    reviewDeadline,
    reviewEnded,
    leftOutInReview = 0,
    notReviewedInTime = 0,
  },
}: {
  title: string;
  groups: NonNullable<ImportAnswer["summary"]>;
  view: ImportAnswer;
}) {
  const id = useId();

  const leftOut = [
    { label: HELD_REVIEW_WORDS.leftOut, count: leftOutInReview },
    { label: EXPIRED_ROW_WORDS, count: notReviewedInTime },
  ].filter(({ count }) => count > 0);

  if (groups.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h4 id={id} className="font-medium">
        {title}
      </h4>
      <ul className="flex max-w-md flex-col divide-y text-sm">
        {groups.map(({ code, label, count }) => (
          <li key={code} className="flex flex-col gap-1 py-2">
            <div className="flex justify-between gap-4">
              <span className="min-w-0 wrap-anywhere">{label}</span>
              <span className="tabular-nums">
                {count.toLocaleString("en-US")}
              </span>
            </div>
            {code === "held" && reviewDeadline ? (
              <p className="text-muted-foreground">
                {reviewEnded
                  ? reviewEndedOn(reviewDeadline)
                  : reviewUntil(reviewDeadline)}
              </p>
            ) : null}
            {code === "left_out" && leftOut.length > 0 ? (
              <ul className="pl-4 text-muted-foreground">
                {leftOut.map((reason) => (
                  <li key={reason.label} className="flex justify-between gap-4">
                    <span className="min-w-0 wrap-anywhere">
                      {reason.label}
                    </span>
                    <span className="tabular-nums">
                      {reason.count.toLocaleString("en-US")}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ImportDeadline({
  view: { id, hidden, reversalDeadline, reversalHint },
}: Pick<StepProps, "view">) {
  const { shown } = useReversal(id, hidden, true);

  const { deadline, hint } = shown ?? {
    deadline: reversalDeadline,
    hint: reversalHint,
  };

  return <ReversalDeadline deadline={deadline} hint={hint} />;
}

export function Results({
  turn,
  view,
  busy,
  change,
  readImportAgain,
  heading,
  refresh,
  onRowAccess,
}: StepProps &
  Pick<
    ComponentProps<typeof HeldReview>,
    "heading" | "onRowAccess" | "refresh" | "turn"
  > & { readImportAgain: () => Promise<object> }) {
  const { outcomes, plan, status, notice, end } = view;

  const addsOnly =
    (plan?.updates ?? 0) === 0 &&
    outcomes.filledIn + outcomes.notFilledIn + outcomes.allKept === 0;

  const ended = isEnded(status.code);
  const { done, rows, words } = progressOf(view);
  const summary = view.summary ?? [];

  const others = summary.filter(
    ({ code }) =>
      code === "no_change" ||
      code === "left_out" ||
      code === "held" ||
      (addsOnly && code === "kept"),
  );

  const pending = summary.filter(
    ({ code }) =>
      code === "waiting" ||
      code === "not_reached" ||
      code === "partly_saved" ||
      code === "no_result",
  );

  return (
    <>
      <div className="flex max-w-2xl flex-col gap-6">
        {notice === null || ended ? null : <p>{notice}</p>}
        {view.reversal ? <ImportDeadline view={view} /> : null}
        {view.endUnchecked ? (
          <div className="text-sm">
            <p className="font-medium">{REVIEW_WORDS.endUnchecked}</p>
            <TryAgain query={{ refetch: readImportAgain }} />
          </div>
        ) : null}
        <RunAction
          key={end?.wish ?? "resume"}
          view={view}
          busy={busy}
          change={change}
        />
        {words === undefined || (ended && done === 0) ? null : (
          <div className="flex flex-col gap-2">
            <Progress
              aria-label={RESULT_WORDS.progress}
              value={(done / rows) * 100}
            />
            <p className="text-sm">{words}</p>
          </div>
        )}
        <Counts
          label={RESULT_WORDS.results}
          counts={[
            [RESULT_WORDS.added, outcomes.written],
            [RESULT_WORDS.notAdded, outcomes.notWritten, "attention"],
            ...(addsOnly
              ? []
              : ([
                  [RESULT_WORDS.filledIn, outcomes.filledIn],
                  [RESULT_WORDS.notFilledIn, outcomes.notFilledIn, "attention"],
                  [GROUP_WORDS.kept, outcomes.allKept],
                ] as const)),
            ...pending.map(({ code, label, count }) =>
              code === "no_result" || code === "partly_saved"
                ? ([label, count, "attention"] as const)
                : ([label, count] as const),
            ),
          ]}
        />
        {view.peopleLink === undefined ? null : (
          <TenantLink
            href={view.peopleLink.path}
            className={`self-start ${LINK}`}
          >
            {RESULT_WORDS.viewPeople}
          </TenantLink>
        )}
        <OutcomeRows
          view={view}
          outcome="not_added"
          title={RESULT_WORDS.notAdded}
          count={outcomes.notWritten}
          refresh={refresh}
        />
        <OutcomeRows
          view={view}
          outcome="added"
          title={RESULT_WORDS.added}
          count={outcomes.written}
          refresh={refresh}
        />
        {addsOnly ? null : (
          <>
            <OutcomeRows
              view={view}
              outcome="not_filled_in"
              title={RESULT_WORDS.notFilledIn}
              count={outcomes.notFilledIn}
              refresh={refresh}
            />
            <OutcomeRows
              view={view}
              outcome="filled_in"
              title={RESULT_WORDS.filledIn}
              count={outcomes.filledIn}
              refresh={refresh}
            />
            <OutcomeRows
              view={view}
              outcome="kept"
              title={GROUP_WORDS.kept}
              count={outcomes.allKept}
              refresh={refresh}
            />
          </>
        )}
        <DownloadResults key={plan?.revision} view={view} />
        <OtherRows
          title={
            addsOnly ? RESULT_WORDS.others : RESULT_WORDS.othersWithUpdates
          }
          groups={others}
          view={view}
        />
      </div>
      <HeldReview
        turn={turn}
        view={view}
        busy={busy}
        heading={heading}
        refresh={refresh}
        onRowAccess={onRowAccess}
      />
    </>
  );
}
