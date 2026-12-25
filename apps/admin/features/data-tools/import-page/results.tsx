import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  RESULT_WORDS,
  rowsFinished,
} from "@asym/api/admin/imports-migration/import-words";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Progress } from "@asym/ui/components/shadcn/progress";
import { useEffect, useId, useRef, useState } from "react";

import { Counts } from "./counts";
import { importKey, readOutcomes } from "./import-api";
import type { RowOutcome } from "./import-api";
import { RowList, useRowPages } from "./row-list";

const SPOKEN_PARTS = 4;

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
    queryKey: [...importKey(view.id, view.hidden), "outcomes", outcome, count],
    read: async (afterRow, signal) =>
      await readOutcomes(view.id, outcome, afterRow, signal),
  });

  return (
    <RowList
      label={title}
      pages={pages}
      rows={pages.data?.pages.flatMap(({ rows }) => rows) ?? []}
    >
      {({ row, happened, nextStep, duplicate }) => (
        <>
          <p>
            {happened}
            {nextStep === null ? null : (
              <span className="text-muted-foreground"> {nextStep}</span>
            )}
          </p>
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
  const [open, setOpen] = useState(outcome === "not_added");

  if (count === 0) {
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

function OtherRows({ groups }: Pick<ImportAnswer, "groups">) {
  const id = useId();

  if (groups.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h4 id={id} className="font-medium">
        {RESULT_WORDS.others}
      </h4>
      <ul className="flex max-w-md flex-col divide-y text-sm">
        {groups.map(({ group, label, rows }) => (
          <li key={group} className="flex justify-between gap-4 py-2">
            <span className="min-w-0 wrap-anywhere">{label}</span>
            <span className="tabular-nums">{rows.toLocaleString("en-US")}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Results({ view }: { view: ImportAnswer }) {
  const announce = useStatusAnnouncer();
  const { outcomes, plan, status, notice } = view;
  const rows = plan?.new ?? 0;

  const others = view.groups.filter(
    ({ group, rows: count }) => group !== "new" && count > 0,
  );

  const finished = outcomes.written + outcomes.notWritten;
  const progress = rowsFinished(finished, rows);

  const part = rows === 0 ? 0 : Math.floor((finished / rows) * SPOKEN_PARTS);
  const stage = `${status.code}/${part}`;
  const spoken = `${status.label}. ${progress}.`;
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
      <div className="flex flex-col gap-2">
        <Progress
          aria-label={RESULT_WORDS.progress}
          value={rows === 0 ? 0 : (finished / rows) * 100}
        />
        <p className="text-sm">{progress}</p>
      </div>
      <Counts
        label={RESULT_WORDS.results}
        counts={[
          [RESULT_WORDS.added, outcomes.written],
          [RESULT_WORDS.notAdded, outcomes.notWritten, "attention"],
          [RESULT_WORDS.waiting, rows - finished],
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
      <OtherRows groups={others} />
    </div>
  );
}
