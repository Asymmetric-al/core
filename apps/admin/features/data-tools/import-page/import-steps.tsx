"use client";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  COLUMN_WORDS,
  FILE_WORDS,
  PAGE_WORDS,
  STEP_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Stepper } from "@asym/ui/components/primitives/stepper";
import type { StepperStep } from "@asym/ui/components/primitives/stepper";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { CheckStatus } from "./check-status";
import { ChooseFile } from "./choose-file";
import { ColumnsStep } from "./columns-step";
import { HeaderRow } from "./header-row";
import { checkRows, importKey, readImport, refusalOf } from "./import-api";
import { Notice, Problem, TryAgain } from "./parts";
import { askAgain, isWithdrawn, pollEvery } from "./polling";
import { Results } from "./results";
import { ReviewStep } from "./review-step";
import { StatusBadge } from "./status-badge";
import { changeProblem, useImportChange } from "./use-import-change";

type Place = "choose" | "row" | "columns" | "review" | "results";

const STEP_OF = {
  choose: "file",
  row: "file",
  columns: "columns",
  review: "review",
  results: "review",
} as const satisfies Record<Place, string>;

const STATE_OF: Partial<
  Record<ImportAnswer["status"]["code"], "complete" | "attention">
> = { done: "complete", needs_attention: "attention" };

const HEADINGS: Record<Place, string> = {
  choose: FILE_WORDS.choose,
  row: FILE_WORDS.nameRow,
  columns: COLUMN_WORDS.confirm,
  review: STEP_WORDS.review,
  results: STEP_WORDS.review,
};

const checkOf = ({ check, plan, prepared }: ImportAnswer) =>
  plan === null && prepared?.mapping?.confirmed === true ? check : null;

function furthestPlace(view: ImportAnswer): Place {
  const { confirmed, plan, prepared } = view;

  if (confirmed) {
    return "results";
  }

  if (plan !== null || checkOf(view) !== null) {
    return "review";
  }

  if (prepared?.mapping) {
    return "columns";
  }

  return prepared?.file ? "row" : "choose";
}

const toDo = (key: string, title: string): StepperStep => ({
  key,
  title,
  state: "open",
  stateText: STEP_WORDS.toDo,
});

const finished = (key: string, title: string): StepperStep => ({
  key,
  title,
  state: "complete",
  stateText: STEP_WORDS.finished,
});

const notYet = (key: string, title: string, reason: string): StepperStep => ({
  key,
  title,
  state: "unavailable",
  stateText: STEP_WORDS.notYet,
  reason,
});

const closed = (key: string, title: string, reason: string): StepperStep => ({
  ...notYet(key, title, reason),
  stateText: STEP_WORDS.finished,
});

function startedSteps({ status }: ImportAnswer): StepperStep[] {
  return [
    closed("file", STEP_WORDS.file, STEP_WORDS.started),
    closed("columns", STEP_WORDS.columns, STEP_WORDS.started),
    {
      key: "review",
      title: STEP_WORDS.review,
      state: STATE_OF[status.code] ?? "open",
      stateText: status.label,
    },
  ];
}

function reviewStep(view: ImportAnswer, reason: string): StepperStep {
  const { plan } = view;

  if (plan === null && checkOf(view) === null) {
    return notYet("review", STEP_WORDS.review, reason);
  }

  return plan === null || plan.needsFixing === 0
    ? toDo("review", STEP_WORDS.review)
    : {
        key: "review",
        title: STEP_WORDS.review,
        state: "attention",
        stateText: STEP_WORDS.needsFixing,
      };
}

function preparingSteps(view: ImportAnswer): StepperStep[] {
  const { plan, prepared } = view;
  const { file, columns } = STEP_WORDS;

  if (prepared === null) {
    return [
      closed("file", file, STEP_WORDS.noPrepare),
      closed("columns", columns, STEP_WORDS.noPrepare),
      reviewStep(view, STEP_WORDS.columnsFirst),
    ];
  }

  if (!prepared.mapping) {
    return [
      toDo("file", file),
      notYet("columns", columns, STEP_WORDS.rowFirst),
      reviewStep(view, STEP_WORDS.rowFirst),
    ];
  }

  return [
    finished("file", file),
    plan === null && checkOf(view) === null
      ? toDo("columns", columns)
      : finished("columns", columns),
    reviewStep(view, STEP_WORDS.columnsFirst),
  ];
}

function placeOfStep(step: string, { prepared }: ImportAnswer): Place {
  if (step === "file") {
    return prepared?.file ? "row" : "choose";
  }

  return step === "columns" ? "columns" : "review";
}

function Section({
  heading,
  place,
  revision,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  place: Place;
  revision: number | null;
  children: ReactNode;
}) {
  const shown = useRef<{
    readonly place: Place;
    readonly revision: number | null;
  }>(null);

  useEffect(() => {
    const before = shown.current;
    shown.current = { place, revision };

    if (before === null) {
      return;
    }

    const rebuilt =
      before.revision !== revision && document.activeElement === document.body;

    if (before.place !== place || rebuilt) {
      heading.current?.focus();
    }
  }, [heading, place, revision]);

  return (
    <section className="flex flex-col gap-4">
      <h3
        ref={heading}
        tabIndex={-1}
        className="w-fit rounded-sm text-lg font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {HEADINGS[place]}
      </h3>
      {children}
    </section>
  );
}

function useEndOfCheck({ check, plan }: ImportAnswer) {
  const announce = useStatusAnnouncer();
  const state = check?.state;
  const ended = plan !== null;
  const before = useRef(state);

  useEffect(() => {
    if (before.current === "running" && ended) {
      announce(COLUMN_WORDS.finished);
    }

    before.current = state;
  }, [announce, ended, state]);
}

function OpenImport({
  view,
  refresh,
}: {
  view: ImportAnswer;
  refresh: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<{
    readonly place: Place;
    readonly revision: number;
  }>();

  const change = useImportChange({
    onSaved: refresh,
    onOutOfDate: refresh,
  });

  const heading = useRef<HTMLHeadingElement>(null);
  useEndOfCheck(view);

  const furthest = furthestPlace(view);

  const place =
    picked?.revision === view.revision && !view.confirmed
      ? picked.place
      : furthest;

  const pick = (next: Place) => {
    change.reset();
    setPicked({ place: next, revision: view.revision });
  };

  const { prepared, plan } = view;
  const code = refusalOf(change.error)?.code;

  const step = {
    view,
    busy: change.isPending,
    change: change.mutate,
  };

  const replace = () => {
    pick("choose");
  };

  const checkAgain = () => {
    if (!step.busy) {
      heading.current?.focus();
      step.change({
        same: `check/${view.revision}`,
        carryOut: async (operationId) =>
          await checkRows({
            importId: view.id,
            operationId: operationId(0),
            expectedRevision: view.revision,
          }),
      });
    }
  };

  const check = checkOf(view);

  return (
    <>
      <Stepper
        aria-label={STEP_WORDS.steps}
        steps={view.confirmed ? startedSteps(view) : preparingSteps(view)}
        value={STEP_OF[place]}
        onStepSelect={(key) => {
          pick(placeOfStep(key, view));
        }}
      />
      <Section
        heading={heading}
        place={place}
        revision={place === "review" || view.confirmed ? null : view.revision}
      >
        {place === "choose" && prepared !== null ? (
          <ChooseFile key={view.revision} {...step} />
        ) : null}
        {place === "row" && prepared !== null ? (
          <HeaderRow
            key={view.revision}
            {...step}
            prepared={prepared}
            onReplace={replace}
          />
        ) : null}
        {place === "columns" && prepared?.mapping ? (
          <ColumnsStep
            key={view.revision}
            {...step}
            prepared={prepared}
            mapping={prepared.mapping}
          />
        ) : null}
        {place === "review" && check !== null ? (
          <CheckStatus
            check={check}
            busy={step.busy}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {place === "review" && plan !== null ? (
          <ReviewStep
            {...step}
            plan={plan}
            refresh={refresh}
            outOfDate={code === "check_out_of_date"}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {place === "results" && plan !== null ? <Results view={view} /> : null}
        <Problem error={change.error} otherwise={changeProblem(change.error)} />
      </Section>
    </>
  );
}

export function ImportSteps({
  importId,
  hidden,
}: {
  importId: string;
  hidden: boolean;
}) {
  const client = useQueryClient();

  const found = useQuery({
    queryKey: importKey(importId, hidden),
    queryFn: async ({ signal }) => await readImport(importId, signal),
    retry: askAgain,
    gcTime: 0,
    refetchInterval: ({ state }) => pollEvery(state.data, state.error),
  });

  if (found.isPending) {
    return (
      <div role="status" aria-label={PAGE_WORDS.loading}>
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (found.data === undefined || isWithdrawn(found.error)) {
    return (
      <Problem error={found.error} otherwise={PAGE_WORDS.notLoaded}>
        <TryAgain query={found} />
      </Problem>
    );
  }

  const view = found.data;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2">
        <Badge variant="outline">{view.kind}</Badge>
        <StatusBadge status={view.status} />
      </div>
      {found.error === null ? null : (
        <Notice
          title={PAGE_WORDS.notRefreshed}
          nextStep={PAGE_WORDS.notRefreshedNote}
        >
          <TryAgain query={found} />
        </Notice>
      )}
      {view.prepared === null && view.plan === null ? (
        <p>{PAGE_WORDS.beingPrepared}</p>
      ) : (
        <OpenImport
          view={view}
          refresh={async () => {
            await client.invalidateQueries({
              queryKey: importKey(importId, hidden),
            });
          }}
        />
      )}
    </div>
  );
}
