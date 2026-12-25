"use client";

import type {
  ConfirmedAnswer,
  ImportAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  COLUMN_WORDS,
  FILE_WORDS,
  PAGE_WORDS,
  REVIEW_WORDS,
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
import { checkRows, importKey, importScope, refusalOf } from "./import-api";
import { nextTurn, readInTurn } from "./import-turns";
import { latestShown, Notice, Problem, TryAgain } from "./parts";
import { askAgain, isWithdrawn, pollEvery } from "./polling";
import { Results } from "./results";
import { useReviewAddress } from "./review-address";
import { ReviewStep } from "./review-step";
import { StatusBadge } from "./status-badge";
import type { StepAnswer } from "./step-props";
import { useDecisions } from "./use-decisions";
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
> = { done: "complete", needs_attention: "attention", stopped: "attention" };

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

  if (plan !== null || prepared === null || checkOf(view) !== null) {
    return "review";
  }

  if (prepared.mapping) {
    return "columns";
  }

  return prepared.file ? "row" : "choose";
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
    closed("file", STEP_WORDS.file, STEP_WORDS.confirmed),
    closed("columns", STEP_WORDS.columns, STEP_WORDS.confirmed),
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
  built,
  chosen,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  place: Place;
  built: string;
  chosen: boolean;
  children: ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  const hasFocus = useRef(false);

  const shown = useRef<{ readonly place: Place; readonly built: string }>(null);

  useEffect(() => {
    const before = shown.current;
    shown.current = { place, built };

    if (before === null) {
      return;
    }

    const at = document.activeElement;

    const moved =
      before.place !== place &&
      (chosen ||
        at === document.body ||
        section.current?.contains(at) === true);

    const rebuilt =
      before.built !== built &&
      (place !== "review" || hasFocus.current) &&
      at === document.body;

    if (moved || rebuilt) {
      heading.current?.focus();
    }
  }, [built, chosen, heading, place]);

  return (
    <section
      ref={section}
      className="flex flex-col gap-4"
      onFocusCapture={() => {
        hasFocus.current = true;
      }}
      onBlurCapture={() => {
        hasFocus.current = false;
      }}
    >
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

const isBehind = (
  answer: StepAnswer | undefined,
  { revision }: ImportAnswer,
): boolean => answer !== undefined && revision < answer.revision;

const startedCheck = (
  answer: StepAnswer | undefined,
): answer is ConfirmedAnswer =>
  answer !== undefined && "started" in answer && !answer.started;

function waitsForNewCheck(
  answer: StepAnswer | undefined,
  view: ImportAnswer,
): boolean {
  if (!startedCheck(answer) || view.revision > answer.revision) {
    return false;
  }

  return view.plan === null || isBehind(answer, view);
}

function builtFrom(view: ImportAnswer, place: Place, behind: boolean): string {
  if (view.confirmed) {
    return place;
  }

  return place === "review"
    ? JSON.stringify([
        view.plan?.revision,
        view.hidden,
        view.confirm !== null && !behind,
        view.confirmUnchecked,
        view.prepared !== null,
      ])
    : `${view.revision}`;
}

function useSayStarted(started: boolean) {
  const announce = useStatusAnnouncer();

  useEffect(() => {
    if (started) {
      announce("");
      announce(STEP_WORDS.confirmed);
    }
  }, [announce, started]);
}

function useNewPlan({ check, plan }: ImportAnswer, onReplaced: () => void) {
  const announce = useStatusAnnouncer();
  const running = check?.state === "running";
  const revision = plan?.revision;
  const wasRunning = useRef(running);

  const [known, setKnown] = useState({ revision, unasked: false });

  const replaced =
    revision !== undefined &&
    known.revision !== undefined &&
    revision !== known.revision;

  useEffect(() => {
    if (running || revision === undefined) {
      wasRunning.current = running;

      return;
    }

    const ended = wasRunning.current;
    wasRunning.current = false;

    if (ended || replaced) {
      announce("");
      announce(ended ? COLUMN_WORDS.finished : REVIEW_WORDS.checkedAgain);
    }

    if (replaced) {
      onReplaced();
    }

    if (known.revision !== revision) {
      setKnown({ revision, unasked: replaced && !ended });
    }
  }, [announce, known.revision, onReplaced, replaced, revision, running]);

  return { replaced, checkedAgain: known.unasked };
}

function OpenImport({
  view,
  heading,
  isRefreshed,
  counted,
  hold,
  refresh,
  countAgain,
  readImportAgain,
}: {
  view: ImportAnswer;
  heading: RefObject<HTMLHeadingElement | null>;
  isRefreshed: boolean;
  counted: boolean;
  hold: () => void;
  refresh: () => Promise<void>;
  countAgain: () => Promise<void>;
  readImportAgain: () => Promise<object>;
}) {
  const [picked, setPicked] = useState<{
    readonly place: Place;
    readonly revision: number;
  }>();

  const announce = useStatusAnnouncer();

  const change = useImportChange<StepAnswer>({
    onSaved: async (answer) => {
      if (startedCheck(answer)) {
        announce("");
        announce(REVIEW_WORDS.newCheck);
      }

      await refresh();
    },
    onOutOfDate: refresh,
  });

  const address = useReviewAddress();
  const { replaced, checkedAgain } = useNewPlan(view, address.clear);

  const decisions = useDecisions({
    view,
    hold,
    refresh,
    countAgain,
    onDecide: () => {
      if (change.isError) {
        change.reset();
      }
    },
  });

  const { prepared, plan } = view;
  const behind = isBehind(change.data, view);

  const started =
    behind &&
    change.data !== undefined &&
    "started" in change.data &&
    change.data.started;

  useSayStarted(started);

  const chosen =
    picked?.revision === view.revision && !view.confirmed && prepared !== null
      ? picked.place
      : undefined;

  const place = chosen ?? furthestPlace(view);

  const pick = (next: Place) => {
    if (!behind) {
      change.reset();
    }

    decisions.leave();
    setPicked({ place: next, revision: view.revision });
  };

  const outOfDate = refusalOf(change.error)?.code === "check_out_of_date";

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

  const beingPrepared = prepared === null && plan === null;

  return (
    <>
      {beingPrepared ? null : (
        <Stepper
          aria-label={STEP_WORDS.steps}
          steps={view.confirmed ? startedSteps(view) : preparingSteps(view)}
          value={STEP_OF[place]}
          onStepSelect={(key) => {
            pick(placeOfStep(key, view));
          }}
        />
      )}
      <Section
        heading={heading}
        place={place}
        built={builtFrom(view, place, behind)}
        chosen={chosen !== undefined}
      >
        {beingPrepared ? <p>{PAGE_WORDS.beingPrepared}</p> : null}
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
        {place === "review" && waitsForNewCheck(change.data, view) ? (
          <p className="text-sm font-medium">{REVIEW_WORDS.newCheck}</p>
        ) : null}
        {place === "review" && started ? (
          <p className="text-sm font-medium">{STEP_WORDS.confirmed}</p>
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
            key={plan.revision}
            {...step}
            plan={plan}
            address={address}
            replaced={replaced}
            checkedAgain={checkedAgain}
            counted={counted}
            decisions={decisions}
            refresh={refresh}
            readImportAgain={readImportAgain}
            isRefreshed={isRefreshed}
            behind={behind}
            outOfDate={outOfDate}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {place === "results" && plan !== null ? <Results view={view} /> : null}
        <Problem
          error={change.error}
          otherwise={changeProblem(change.error)}
          nextStep={
            outOfDate && prepared === null
              ? REVIEW_WORDS.askToCheck
              : latestShown(change.error, isRefreshed)
          }
        />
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
  const heading = useRef<HTMLHeadingElement>(null);
  const [needed, setNeeded] = useState(0);

  const found = useQuery({
    queryKey: importKey(importId, hidden),
    queryFn: async ({ signal }) => await readInTurn(importId, signal),
    retry: askAgain,
    gcTime: 0,
    refetchInterval: ({ state }) => pollEvery(state.data?.view, state.error),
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

  const { turn, view } = found.data;

  const refresh = async () => {
    await client.invalidateQueries({ queryKey: importScope(importId) });
  };

  const readAgain = async () => {
    const asked = document.activeElement;
    const { error } = await found.refetch();
    const at = document.activeElement;

    if (error === null && (at === asked || at === document.body)) {
      heading.current?.focus();
    }
  };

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
          <TryAgain query={{ refetch: readAgain }} />
        </Notice>
      )}
      <OpenImport
        view={view}
        heading={heading}
        isRefreshed={found.error === null}
        counted={turn >= needed}
        hold={() => {
          setNeeded(Number.POSITIVE_INFINITY);
        }}
        refresh={refresh}
        countAgain={async () => {
          setNeeded(nextTurn());
          await refresh();
        }}
        readImportAgain={found.refetch}
      />
    </div>
  );
}
