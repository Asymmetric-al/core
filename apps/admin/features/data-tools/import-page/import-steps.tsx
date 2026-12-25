"use client";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  ARRIVED_BEFORE_CANCEL,
  COLUMN_WORDS,
  FILE_WORDS,
  PAGE_WORDS,
  REVIEW_WORDS,
  SECOND_STOPPED,
  SENDING_STOPPED,
  STATUS_WORDS,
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
import { FileStep } from "./file-step";
import type { FileUploads } from "./file-uploads";
import { checkRows, importKey, importScope, refusalOf } from "./import-api";
import { nextTurn, readInTurn } from "./import-turns";
import { Notice, Problem, TryAgain } from "./parts";
import { askAgain, isWithdrawn, pollEvery } from "./polling";
import { Results } from "./results";
import { useReviewAddress } from "./review-address";
import { ReviewStep } from "./review-step";
import { StatusBadge } from "./status-badge";
import { useDecisions } from "./use-decisions";
import type { Prepared, StepProps } from "./step-props";
import { changeProblem, useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

type Place = "choose" | "file" | "columns" | "review" | "results";

interface Sending {
  readonly at: number;
  readonly uploads: FileUploads;
  readonly uploadId: string | undefined;
}

interface News {
  readonly happened: string;
  readonly nextStep?: string;
}

const STEP_OF = {
  choose: "file",
  file: "file",
  columns: "columns",
  review: "review",
  results: "review",
} as const satisfies Record<Place, string>;

const STATE_OF: Partial<
  Record<ImportAnswer["status"]["code"], "complete" | "attention">
> = { done: "complete", needs_attention: "attention" };

const HEADINGS: Record<Place, string> = {
  choose: FILE_WORDS.choose,
  file: FILE_WORDS.nameRow,
  columns: COLUMN_WORDS.confirm,
  review: STEP_WORDS.review,
  results: STEP_WORDS.review,
};

const checkOf = ({ check, plan, prepared }: ImportAnswer) =>
  plan === null && prepared?.mapping?.confirmed === true ? check : null;

const isReady = ({ file }: Prepared) =>
  file?.state === "read" && file.letters === null;

const headingOf = (place: Place, { prepared }: ImportAnswer) =>
  place === "file" &&
  prepared !== null &&
  !isReady(prepared) &&
  prepared.file?.state !== "separator_needed"
    ? FILE_WORDS.yourFile
    : HEADINGS[place];

function furthestPlace(view: ImportAnswer): Place {
  const { confirmed, plan, prepared } = view;

  if (confirmed) {
    return "results";
  }

  if (plan !== null || checkOf(view) !== null) {
    return "review";
  }

  if (prepared?.mapping && isReady(prepared)) {
    return "columns";
  }

  return prepared?.file ? "file" : "choose";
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

function fileStep({ file }: Prepared): StepperStep {
  if (file === null || file.state === "read") {
    return toDo("file", STEP_WORDS.file);
  }

  if (file.state === "waiting" || file.state === "reading") {
    return {
      ...toDo("file", STEP_WORDS.file),
      stateText: STATUS_WORDS.checking_file,
    };
  }

  return {
    key: "file",
    title: STEP_WORDS.file,
    state: "attention",
    stateText: STEP_WORDS.needsFixing,
  };
}

function reasonOf({ file }: Prepared): string {
  if (file !== null && file.state !== "read") {
    return STEP_WORDS.fileFirst;
  }

  return file === null || file.letters === null
    ? STEP_WORDS.rowFirst
    : STEP_WORDS.lettersFirst;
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

  if (!prepared.mapping || !isReady(prepared)) {
    const reason = reasonOf(prepared);

    return [
      fileStep(prepared),
      notYet("columns", columns, reason),
      reviewStep(view, reason),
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
    return prepared?.file ? "file" : "choose";
  }

  return step === "columns" ? "columns" : "review";
}

function Section({
  heading,
  title,
  place,
  picked,
  built,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  title: string;
  place: Place;
  picked: boolean;
  built: string;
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

    const { activeElement, body } = document;

    const rebuilt =
      before.built !== built &&
      ((place !== "review" && place !== "file") || hasFocus.current) &&
      activeElement === body;

    const moved =
      before.place !== place &&
      (picked ||
        activeElement === body ||
        section.current?.contains(activeElement) === true);

    if (moved || rebuilt) {
      heading.current?.focus();
    }
  }, [built, heading, picked, place]);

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
        {title}
      </h3>
      {children}
    </section>
  );
}

function builtFrom(view: ImportAnswer, place: Place): string {
  if (view.confirmed) {
    return place;
  }

  if (place === "review") {
    return `${view.plan?.revision}/${view.hidden}`;
  }

  const file = view.prepared?.file;

  return place === "file"
    ? `${view.revision}/${file?.state}/${file?.letters === null}`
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

function OpenImport({
  view,
  turn,
  counted,
  hold,
  refresh,
  countAgain,
  readImportAgain,
}: {
  view: ImportAnswer;
  turn: number;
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

  const [sending, setSending] = useState<Sending>();
  const [news, setNews] = useState<News>();
  const [savedTurn, setSavedTurn] = useState(0);
  const isBehind = turn < savedTurn;

  const loadSaved = async () => {
    const next = nextTurn();
    await refresh();
    setSavedTurn(next);
  };

  if (
    sending?.uploadId !== undefined &&
    sending.uploadId === view.prepared?.file?.id
  ) {
    setSending(undefined);
  }

  const endSending = () => {
    setSending(undefined);
  };

  const forgetNews = () => {
    setNews(undefined);
    setSending((known) => (known?.at === view.revision ? known : undefined));
  };

  const change = useImportChange({
    onSaved: loadSaved,
    onOutOfDate: refresh,
  });

  const heading = useRef<HTMLHeadingElement>(null);
  const address = useReviewAddress();
  const { replaced, checkedAgain } = useNewPlan(view, address.clear);

  const decisions = useDecisions({
    view,
    hold: () => {
      forgetNews();
      hold();
    },
    refresh,
    countAgain,
  });

  const furthest = furthestPlace(view);

  const place =
    picked?.revision === view.revision && !view.confirmed
      ? picked.place
      : furthest;

  const pick = (next: Place) => {
    change.reset();
    forgetNews();
    decisions.leave();

    if (next !== place && sending?.uploads.isSending() === true) {
      sending.uploads.keepOnly(null);
      endSending();
      setNews({ happened: FILE_WORDS.cancelled });
    }

    setPicked({ place: next, revision: view.revision });
  };

  const { prepared, plan } = view;
  const outOfDate = refusalOf(change.error)?.code === "check_out_of_date";

  const step: StepProps = {
    view,
    busy: change.isPending,
    change: (asked) => {
      forgetNews();
      change.mutate(asked);
    },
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
  const file = prepared?.file ?? null;
  const shown = isBehind ? undefined : place;

  const wasStopped = sending !== undefined && sending.at !== view.revision;
  const shownNews = news ?? (wasStopped ? SENDING_STOPPED : undefined);

  return (
    <>
      {isBehind ? null : (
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
        title={headingOf(place, view)}
        place={place}
        picked={picked?.revision === view.revision}
        built={isBehind ? PAGE_WORDS.saved : builtFrom(view, place)}
      >
        {isBehind ? <p role="status">{PAGE_WORDS.saved}</p> : null}
        {shownNews === undefined ? null : (
          <Notice title={shownNews.happened} nextStep={shownNews.nextStep} />
        )}
        {shown === "choose" && prepared !== null ? (
          <ChooseFile
            key={view.revision}
            view={view}
            onSending={(uploads, uploadId) => {
              setSending({ at: view.revision, uploads, uploadId });
            }}
            onEnded={endSending}
            onArrived={() => {
              endSending();
              runDetached(loadSaved());
            }}
            onArrivedBeforeCancel={(isAnotherStopped) => {
              setNews(
                isAnotherStopped ? SECOND_STOPPED : ARRIVED_BEFORE_CANCEL,
              );
              runDetached(refresh());
            }}
            onRefused={(error) => {
              if (refusalOf(error)?.code === "changed_elsewhere") {
                runDetached(refresh());
              }
            }}
          />
        ) : null}
        {shown === "file" && prepared !== null && file !== null ? (
          <FileStep
            key={view.revision}
            {...step}
            prepared={prepared}
            file={file}
            onReplace={replace}
          />
        ) : null}
        {shown === "columns" && prepared?.mapping ? (
          <ColumnsStep
            key={view.revision}
            {...step}
            prepared={prepared}
            mapping={prepared.mapping}
          />
        ) : null}
        {shown === "review" && check !== null ? (
          <CheckStatus
            check={check}
            busy={step.busy}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {shown === "review" && plan !== null ? (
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
            outOfDate={outOfDate}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {shown === "results" && plan !== null ? <Results view={view} /> : null}
        <Problem
          error={change.error}
          otherwise={changeProblem(change.error)}
          nextStep={
            outOfDate && prepared === null ? REVIEW_WORDS.askToCheck : undefined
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
  const [needed, setNeeded] = useState(0);
  const page = useRef<HTMLDivElement>(null);
  const asked = useRef(false);

  const found = useQuery({
    queryKey: importKey(importId, hidden),
    queryFn: async ({ signal }) => await readInTurn(importId, signal),
    retry: askAgain,
    gcTime: 0,
    refetchInterval: ({ state }) => pollEvery(state.data?.view, state.error),
  });

  const isLoaded = found.data !== undefined && found.error === null;

  const askOnce = {
    refetch: async () => {
      asked.current = true;
      await found.refetch();
    },
  };

  useEffect(() => {
    if (isLoaded && asked.current) {
      asked.current = false;

      if (document.activeElement === document.body) {
        page.current?.querySelector<HTMLElement>("h3")?.focus();
      }
    }
  }, [isLoaded]);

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
        <TryAgain query={askOnce} />
      </Problem>
    );
  }

  const { turn, view } = found.data;

  const refresh = async () => {
    await client.invalidateQueries({ queryKey: importScope(importId) });
  };

  return (
    <div ref={page} className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2">
        <Badge variant="outline">{view.kind}</Badge>
        <StatusBadge status={view.status} />
      </div>
      {found.error === null ? null : (
        <Notice
          title={PAGE_WORDS.notRefreshed}
          nextStep={PAGE_WORDS.notRefreshedNote}
        >
          <TryAgain query={askOnce} />
        </Notice>
      )}
      {view.prepared === null && view.plan === null ? (
        <p>{PAGE_WORDS.beingPrepared}</p>
      ) : (
        <OpenImport
          view={view}
          turn={turn}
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
      )}
    </div>
  );
}
