import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  GROUP_WORDS,
  RESULT_WORDS,
  REVIEW_WORDS,
  rowsFinished,
  reversalUntil,
} from "@asym/api/admin/imports-migration/import-words";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Progress } from "@asym/ui/components/shadcn/progress";
import { useEffect, useId, useRef, useState } from "react";

import { Counts } from "./counts";
import { EndImport } from "./end-import";
import { importKey, readOutcomes } from "./import-api";
import type { RowOutcome } from "./import-api";
import { TryAgain } from "./parts";
import { RowList, useRowPages } from "./row-list";
import type { StepProps } from "./step-props";

const SPOKEN_PARTS = 4;

const ENDED: ReadonlySet<ImportAnswer["status"]["code"]> = new Set([
  "done",
  "needs_attention",
  "stopped",
  "failed",
]);

function OutcomeList({
  view,
  outcome,
  title,
  count,
}: {
  view: ImportAnswer;
  outcome: RowOutcome;
  title: string;
  count: number;
}) {
  const id = useId();

  const pages = useRowPages({
    queryKey: [
      ...importKey(view.id, view.hidden),
      "outcomes",
      outcome,
      count,
      view.filing === true,
    ],
    hidden: view.hidden,
    read: async (afterRow, signal) =>
      await readOutcomes(view.id, outcome, afterRow, signal),
  });

  return (
    <RowList
      label={title}
      pages={pages}
      rows={pages.data?.pages.flatMap(({ rows }) => rows) ?? []}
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
                className="rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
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

function OutcomeRows({
  view,
  outcome,
  title,
  count,
}: {
  view: ImportAnswer;
  outcome: RowOutcome;
  title: string;
  count: number;
}) {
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
        />
      ) : null}
    </section>
  );
}

function OtherRows({
  title,
  groups,
}: {
  title: string;
  groups: NonNullable<ImportAnswer["summary"]>;
}) {
  const id = useId();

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
          <li key={code} className="flex justify-between gap-4 py-2">
            <span className="min-w-0 wrap-anywhere">{label}</span>
            <span className="tabular-nums">
              {count.toLocaleString("en-US")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Results({
  view,
  busy,
  change,
  readImportAgain,
}: StepProps & { readImportAgain: () => Promise<object> }) {
  const announce = useStatusAnnouncer();
  const { outcomes, plan, status, notice, end } = view;
  const updates = plan?.updates ?? 0;
  const rows = (plan?.new ?? 0) + updates;

  const summary = view.summary ?? [];

  const others = summary.filter(
    ({ code }) =>
      code === "no_change" ||
      code === "left_out" ||
      code === "held" ||
      (updates === 0 && code === "kept"),
  );

  const pending = summary.filter(
    ({ code }) =>
      code === "waiting" ||
      code === "not_reached" ||
      code === "partly_saved" ||
      code === "no_result",
  );

  const finished =
    outcomes.written +
    outcomes.notWritten +
    outcomes.filledIn +
    outcomes.notFilledIn +
    outcomes.kept;

  const progress = rowsFinished(finished, rows);

  const part = rows === 0 ? 0 : Math.floor((finished / rows) * SPOKEN_PARTS);
  const stage = `${status.code}/${part}`;
  const endedEarly = ENDED.has(status.code) && finished < rows;

  const spoken = endedEarly
    ? `${status.label}. ${notice ?? ""}`.trim()
    : `${status.label}. ${progress}.`;

  const announced = useRef("");

  useEffect(() => {
    if (announced.current !== stage) {
      announced.current = stage;
      announce(spoken);
    }
  }, [announce, spoken, stage]);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {notice === null ? null : <p>{notice}</p>}
      {view.reversalDeadline ? (
        <p>{reversalUntil(view.reversalDeadline)}</p>
      ) : null}
      {view.endUnchecked ? (
        <div className="text-sm">
          <p className="font-medium">{REVIEW_WORDS.endUnchecked}</p>
          <TryAgain query={{ refetch: readImportAgain }} />
        </div>
      ) : null}
      {end === null ? null : (
        <EndImport
          key={end.wish}
          importId={view.id}
          end={end}
          busy={busy}
          change={change}
        />
      )}
      {endedEarly && finished === 0 ? null : (
        <div className="flex flex-col gap-2">
          <Progress
            aria-label={RESULT_WORDS.progress}
            value={rows === 0 ? 0 : (finished / rows) * 100}
          />
          <p className="text-sm">{progress}</p>
        </div>
      )}
      <Counts
        label={RESULT_WORDS.results}
        counts={[
          [RESULT_WORDS.added, outcomes.written],
          [RESULT_WORDS.notAdded, outcomes.notWritten, "attention"],
          ...(updates === 0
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
      <OutcomeRows
        view={view}
        outcome="not_added"
        title={RESULT_WORDS.notAdded}
        count={outcomes.notWritten}
      />
      <OutcomeRows
        view={view}
        outcome="added"
        title={RESULT_WORDS.added}
        count={outcomes.written}
      />
      {updates === 0 ? null : (
        <>
          <OutcomeRows
            view={view}
            outcome="not_filled_in"
            title={RESULT_WORDS.notFilledIn}
            count={outcomes.notFilledIn}
          />
          <OutcomeRows
            view={view}
            outcome="filled_in"
            title={RESULT_WORDS.filledIn}
            count={outcomes.filledIn}
          />
          <OutcomeRows
            view={view}
            outcome="kept"
            title={GROUP_WORDS.kept}
            count={outcomes.allKept}
          />
        </>
      )}
      <OtherRows
        title={
          updates === 0 ? RESULT_WORDS.others : RESULT_WORDS.othersWithUpdates
        }
        groups={others}
      />
    </div>
  );
}
