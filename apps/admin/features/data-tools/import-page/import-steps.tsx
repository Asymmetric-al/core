"use client";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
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
import { Button } from "@asym/ui/components/shadcn/button";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";

import { CheckStatus } from "./check-status";
import { ChooseFile } from "./choose-file";
import { ColumnsNotice } from "./columns-notice";
import { ColumnsStep } from "./columns-step";
import { UnsavedCorrection, useCorrectionDraft } from "./correction-draft";
import type { CorrectionDraft } from "./correction-draft";
import { HeaderRow } from "./header-row";
import { checkRows, importKey, importScope, refusalOf } from "./import-api";
import { nextTurn, readInTurn } from "./import-turns";
import { checkOf, useKeptStep } from "./kept-step";
import type { KeptStep, Place } from "./kept-step";
import { Notice, Problem, TryAgain } from "./parts";
import { askAgain, isWithdrawn, pollEvery } from "./polling";
import { Results } from "./results";
import { useReviewAddress } from "./review-address";
import { ReviewStep } from "./review-step";
import { StatusBadge } from "./status-badge";
import { useDecisions } from "./use-decisions";
import { changeProblem, useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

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

const toDo = (key: string, title: string): StepperStep => ({
  key,
  title,
  state: "open",
  stateText: STEP_WORDS.toDo,
});

const toFix = (key: string, title: string): StepperStep => ({
  key,
  title,
  state: "attention",
  stateText: STEP_WORDS.needsFixing,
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
    : toFix("review", STEP_WORDS.review);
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
    (prepared.idReport ?? []).length === 0
      ? finished("file", file)
      : toFix("file", file),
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
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  place: Place;
  built: string;
  children: ReactNode;
}) {
  const hasFocus = useRef(false);

  const shown = useRef<{ readonly place: Place; readonly built: string }>(null);

  useEffect(() => {
    const before = shown.current;
    shown.current = { place, built };

    if (before === null) {
      return;
    }

    const rebuilt =
      before.built !== built &&
      (place !== "review" || hasFocus.current) &&
      document.activeElement === document.body;

    if (before.place !== place || rebuilt) {
      heading.current?.focus();
    }
  }, [built, heading, place]);

  return (
    <section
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

function builtFrom(view: ImportAnswer, { place, columns }: KeptStep): string {
  if (view.confirmed) {
    return place;
  }

  if (place === "columns" && columns !== undefined) {
    return `${columns.key}/${columns.partSavedIn}`;
  }

  return place === "review"
    ? `${view.plan?.revision}/${view.hidden}`
    : `${view.revision}`;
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

function LoadingImport() {
  return (
    <div role="status" aria-label={PAGE_WORDS.loading}>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function OpenImport({
  view,
  kept,
  correction,
  current,
  reading,
  revalidate,
  counted,
  hold,
  refresh,
  countAgain,
  onRowAccess,
}: {
  view: ImportAnswer;
  kept: KeptStep;
  correction: CorrectionDraft;
  current: boolean;
  reading: boolean;
  revalidate: (source: "step" | "preview" | "confirm") => void;
  counted: boolean;
  hold: () => void;
  refresh: () => Promise<void>;
  countAgain: () => Promise<void>;
  onRowAccess: (current: boolean) => void;
}) {
  const { place, columns } = kept;

  const change = useImportChange({
    importId: view.id,
    onRowAccess,
    onRunRefused: () => revalidate("confirm"),
    onSaved: async ({ revision }) => {
      kept.ownSave(revision);
      await refresh();
    },
    onOutOfDate: refresh,
  });

  const heading = useRef<HTMLHeadingElement>(null);
  const address = useReviewAddress();
  const { replaced, checkedAgain } = useNewPlan(view, address.clear);

  const decisions = useDecisions({
    view,
    hold,
    refresh,
    countAgain,
    onRowAccess,
  });

  const pick = (next: Place) => {
    change.reset();
    decisions.leave();
    kept.pick(next);
    revalidate("step");
  };

  const { plan } = view;
  const prepared = current ? view.prepared : null;
  const { draft } = correction;

  const inGrid =
    address.group === "needs_fixing" &&
    plan?.revision === draft?.planRevision &&
    (plan?.needsFixing ?? 0) > 0;

  const refused = refusalOf(change.error)?.code;
  const outOfDate = refused === "check_out_of_date";
  const keepsChoices = place === "columns" && refused === "changed_elsewhere";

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
      <Section heading={heading} place={place} built={builtFrom(view, kept)}>
        {!current && reading ? <LoadingImport /> : null}
        {place === "choose" && prepared !== null ? (
          <ChooseFile key={view.revision} {...step} />
        ) : null}
        {place === "row" && prepared !== null ? (
          <HeaderRow
            key={view.revision}
            {...step}
            prepared={prepared}
            reading={reading}
            revalidate={() => revalidate("preview")}
            kept={kept.row}
            onKeep={kept.keepRow}
            onReplace={replace}
            onRowAccess={onRowAccess}
          />
        ) : null}
        {place === "columns" && prepared !== null && columns !== undefined ? (
          <>
            <ColumnsNotice columns={columns} notSaved={keepsChoices} />
            <ColumnsStep
              key={columns.key}
              {...step}
              prepared={prepared}
              columns={columns}
            />
          </>
        ) : null}
        {current && place === "review" && draft && !inGrid ? (
          <UnsavedCorrection draft={draft} dismiss={correction.dismiss} />
        ) : null}
        {current && place === "review" && check !== null ? (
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
            current={current}
            address={address}
            replaced={replaced}
            checkedAgain={checkedAgain}
            counted={counted}
            decisions={decisions}
            correction={correction}
            refresh={refresh}
            onRowAccess={onRowAccess}
            outOfDate={outOfDate}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {place === "results" && plan !== null ? <Results view={view} /> : null}
        <Problem
          error={keepsChoices ? null : change.error}
          otherwise={changeProblem(change.error)}
          nextStep={
            outOfDate && prepared === null ? REVIEW_WORDS.askToCheck : undefined
          }
        />
      </Section>
    </>
  );
}

interface ImportProps {
  importId: string;
  hidden: boolean;
}

function clearImport(
  client: QueryClient,
  importId: string,
  action: "withdraw" | "recheck",
) {
  const scope = importScope(importId);
  const mutations = client.getMutationCache();

  client.removeQueries({
    queryKey: scope,
    predicate: (query) =>
      action === "withdraw" ||
      query.meta?.importSummary !== true ||
      !query.isActive(),
  });

  for (const mutation of mutations.findAll({ mutationKey: scope })) {
    mutations.remove(mutation);
  }

  if (action === "recheck") {
    runDetached(client.resetQueries({ queryKey: scope }));
  }
}

function CurrentImport({
  importId,
  hidden,
  onRowAccess,
}: ImportProps & { onRowAccess: (current: boolean) => void }) {
  const client = useQueryClient();
  const [needed, setNeeded] = useState(0);
  const [visibleFrom, setVisibleFrom] = useState(0);

  const found = useQuery({
    queryKey: importKey(importId, hidden),
    meta: { importSummary: true },
    queryFn: async ({ signal }) => await readInTurn(importId, signal),
    retry: askAgain,
    gcTime: 0,
    refetchInterval: ({ state }) => pollEvery(state.data?.view, state.error),
  });

  const kept = useKeptStep(found.data?.view);
  const refused = isWithdrawn(found.error);
  const withdrawn = refused && found.data !== undefined;
  const correction = useCorrectionDraft(found.data?.view, refused);

  useLayoutEffect(() => {
    if (withdrawn) {
      onRowAccess(false);
    }
  }, [onRowAccess, withdrawn]);

  if (found.isPending) {
    return <LoadingImport />;
  }

  if (found.data === undefined || kept === null || refused) {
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
          key={`${view.id}/${view.hidden}/${view.prepared !== null}`}
          view={view}
          kept={kept}
          correction={correction}
          current={
            turn >= visibleFrom && (kept.place !== "row" || found.isSuccess)
          }
          reading={found.fetchStatus !== "idle"}
          revalidate={(source) => {
            if (source === "confirm") {
              clearImport(client, importId, "recheck");

              return;
            }

            if (source === "step") {
              setVisibleFrom(nextTurn());
            }

            runDetached(found.refetch());
          }}
          counted={turn >= needed}
          hold={() => {
            setNeeded(Number.POSITIVE_INFINITY);
          }}
          refresh={refresh}
          countAgain={async () => {
            setNeeded(nextTurn());
            await refresh();
          }}
          onRowAccess={onRowAccess}
        />
      )}
    </div>
  );
}

export function ImportSteps({ importId, hidden }: ImportProps) {
  const client = useQueryClient();
  const [attempt, setAttempt] = useState<number | null>(0);
  const refreshing = useRef(false);

  const onRowAccess = useCallback(
    (current: boolean) => {
      if (current) {
        refreshing.current = false;

        return;
      }

      clearImport(client, importId, "withdraw");

      if (refreshing.current) {
        setAttempt(null);

        return;
      }

      refreshing.current = true;
      setAttempt((previous) => (previous === null ? null : previous + 1));
    },
    [client, importId],
  );

  if (attempt === null) {
    return (
      <Notice
        title="Your access to these rows changed."
        nextStep="Refresh to check your access."
      >
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            refreshing.current = false;
            setAttempt(0);
          }}
        >
          {PAGE_WORDS.tryAgain}
        </Button>
      </Notice>
    );
  }

  return (
    <CurrentImport
      key={`${importId}/${attempt}`}
      importId={importId}
      hidden={hidden}
      onRowAccess={onRowAccess}
    />
  );
}
