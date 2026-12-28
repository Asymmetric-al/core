"use client";

import type {
  ConfirmedAnswer,
  ImportAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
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
import { ColumnsNotice } from "./columns-notice";
import { ColumnsStep } from "./columns-step";
import { FileStep } from "./file-step";
import type { FileUploads } from "./file-uploads";
import { checkRows, importKey, importScope, refusalOf } from "./import-api";
import { nextTurn, readInTurn } from "./import-turns";
import { checkOf, isReady, useKeptStep } from "./kept-step";
import type { KeptStep, Place } from "./kept-step";
import { latestShown, Notice, Problem, TryAgain } from "./parts";
import { askForImportAgain, isWithdrawn, pollEvery } from "./polling";
import { FieldsNotWritten } from "./not-taken";
import { RefusedNames } from "./refused-names";
import { Results } from "./results";
import { useReviewAddress } from "./review-address";
import { ReviewStep } from "./review-step";
import { StatusBadge } from "./status-badge";
import { useDecisions } from "./use-decisions";
import type { Prepared, StepAnswer, StepProps } from "./step-props";
import { changeProblem, useImportChange } from "./use-import-change";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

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
> = {
  done: "complete",
  needs_attention: "attention",
  stopped: "attention",
  failed: "attention",
};

const HEADINGS: Record<Place, string> = {
  choose: FILE_WORDS.choose,
  file: FILE_WORDS.nameRow,
  columns: COLUMN_WORDS.confirm,
  review: STEP_WORDS.review,
  results: STEP_WORDS.review,
};

const asksOnlyForRow = (prepared: Prepared) =>
  prepared.file?.state === "separator_needed" ||
  (isReady(prepared) && (prepared.file?.sheets.length ?? 0) < 2);

const headingOf = (place: Place, { prepared }: ImportAnswer) =>
  place === "file" && prepared !== null && !asksOnlyForRow(prepared)
    ? FILE_WORDS.yourFile
    : HEADINGS[place];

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
    : toFix("review", STEP_WORDS.review);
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
      (place === "choose" || place === "columns" || hasFocus.current) &&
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

function builtFrom(
  view: ImportAnswer,
  { place, columns }: KeptStep,
  behind: boolean,
): string {
  if (view.confirmed) {
    return `${place}/${view.end?.wish}`;
  }

  if (place === "columns" && columns !== undefined) {
    return `${columns.key}/${columns.partSavedIn}`;
  }

  if (place === "review") {
    return JSON.stringify([
      view.plan?.revision,
      view.hidden,
      view.confirm !== null && !behind,
      view.confirmUnchecked,
      view.prepared !== null,
    ]);
  }

  const file = view.prepared?.file;

  return place === "file"
    ? `${view.revision}/${file?.state}/${file?.letters === null}`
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

const messageAt = ({ view, turn }: Awaited<ReturnType<typeof readInTurn>>) => ({
  turn,
  status: view.status.code,
  wish: view.end?.wish,
});

function OpenImport({
  view,
  turn,
  kept,
  heading,
  isRefreshed,
  counted,
  hold,
  refresh,
  messageAfterRefresh,
  countAgain,
  readImportAgain,
}: {
  view: ImportAnswer;
  turn: number;
  kept: KeptStep;
  heading: RefObject<HTMLHeadingElement | null>;
  isRefreshed: boolean;
  counted: boolean;
  hold: () => void;
  refresh: () => Promise<void>;
  messageAfterRefresh: () => Promise<ReturnType<typeof messageAt>>;
  countAgain: () => Promise<void>;
  readImportAgain: () => Promise<object>;
}) {
  const { place, columns } = kept;

  const [sending, setSending] = useState<Sending>();
  const [news, setNews] = useState<News>();
  const [savedTurn, setSavedTurn] = useState(0);
  const isUnread = turn < savedTurn;

  const loadSaved = async () => {
    const next = nextTurn();
    await readImportAgain();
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
    setSending(undefined);
  };

  const announce = useStatusAnnouncer();

  const [message, setMessage] = useState<ReturnType<typeof messageAt>>();

  const change = useImportChange<StepAnswer>({
    onSaved: async (answer) => {
      kept.ownSave(answer.revision);

      if (startedCheck(answer)) {
        announce("");
        announce(REVIEW_WORDS.newCheck);
      }

      await (view.confirmed || "started" in answer ? refresh() : loadSaved());
    },
    onOutOfDate: async () => {
      setMessage(await messageAfterRefresh());
    },
  });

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

  const pick = (next: Place) => {
    if (!behind) {
      change.reset();
    }

    forgetNews();
    decisions.leave();

    if (sending?.uploads.isSending() === true) {
      sending.uploads.keepOnly(null);
      setNews({ happened: FILE_WORDS.cancelled });
    }

    kept.pick(next);
  };

  const applies =
    message?.status === view.status.code &&
    message.wish === view.end?.wish &&
    !(
      STATE_OF[view.status.code] !== undefined &&
      refusalOf(change.error)?.code === "import_has_started_saving"
    );

  if (message && turn >= message.turn && !applies) {
    setMessage(undefined);
  }

  const columnsAnswer = change.variables?.same.startsWith("columns/") === true;
  const currentError = columnsAnswer || applies ? change.error : null;
  const refused = refusalOf(currentError)?.code;
  const outOfDate = refused === "check_out_of_date";

  const keepsChoices =
    place === "columns" &&
    columns?.hasDraft === true &&
    refused === "changed_elsewhere" &&
    columnsAnswer;

  const requested = change.variables?.requestedRead;

  const readRefreshed =
    refused === "changed_elsewhere" &&
    requested !== undefined &&
    prepared?.file?.state === "read" &&
    prepared.file.id === requested.fileId &&
    (requested.separator === undefined ||
      prepared.file.separator === requested.separator) &&
    (requested.sheet === undefined || prepared.file.sheet === requested.sheet);

  const confirmedSince =
    view.confirmed &&
    change.variables?.same.startsWith("confirm/") === true &&
    isUnknownOutcome(change.error);

  const step: StepProps = {
    view,
    busy: change.isPending,
    change: (asked) => {
      forgetNews();
      setMessage(messageAt({ view, turn }));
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
  const shown = isUnread ? undefined : place;
  const beingPrepared = prepared === null && plan === null;

  const wasStopped = sending !== undefined && sending.at !== view.revision;
  const shownNews = news ?? (wasStopped ? SENDING_STOPPED : undefined);

  return (
    <>
      {isUnread || beingPrepared ? null : (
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
        picked={kept.isPicked}
        built={isUnread ? PAGE_WORDS.saved : builtFrom(view, kept, behind)}
      >
        {isUnread ? <p role="status">{PAGE_WORDS.saved}</p> : null}
        {beingPrepared ? <p>{PAGE_WORDS.beingPrepared}</p> : null}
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
            kept={kept.row}
            onKeep={kept.keepRow}
            onReplace={replace}
          />
        ) : null}
        {shown === "columns" && prepared !== null && columns !== undefined ? (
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
        {shown === "review" && waitsForNewCheck(change.data, view) ? (
          <p className="text-sm font-medium">{REVIEW_WORDS.newCheck}</p>
        ) : null}
        {shown === "review" && started ? (
          <p className="text-sm font-medium">{STEP_WORDS.confirmed}</p>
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
            isRefreshed={isRefreshed}
            behind={behind}
            outOfDate={outOfDate}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {shown === "results" && plan !== null ? (
          <>
            <Results
              {...step}
              busy={step.busy || behind}
              readImportAgain={readImportAgain}
            />
            <FieldsNotWritten fields={view.notWritten} />
          </>
        ) : null}
        <Problem
          error={
            keepsChoices || readRefreshed || confirmedSince
              ? null
              : currentError
          }
          otherwise={changeProblem(currentError)}
          nextStep={
            outOfDate && prepared === null
              ? REVIEW_WORDS.askToCheck
              : latestShown(currentError, isRefreshed)
          }
        >
          <RefusedNames error={currentError} mapping={prepared?.mapping} />
        </Problem>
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
  const heading = useRef<HTMLHeadingElement>(null);
  const asked = useRef(false);

  const found = useQuery({
    queryKey: importKey(importId, hidden),
    queryFn: async ({ signal }) => await readInTurn(importId, signal),
    retry: askForImportAgain,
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
        heading.current?.focus();
      }
    }
  }, [isLoaded]);

  const kept = useKeptStep(found.data?.view);

  if (found.isPending) {
    return (
      <div role="status" aria-label={PAGE_WORDS.loading}>
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (found.data === undefined || kept === null || isWithdrawn(found.error)) {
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
          <TryAgain query={askOnce} />
        </Notice>
      )}
      <OpenImport
        view={view}
        turn={turn}
        kept={kept}
        heading={heading}
        isRefreshed={found.error === null}
        counted={turn >= needed}
        hold={() => {
          setNeeded(Number.POSITIVE_INFINITY);
        }}
        refresh={refresh}
        messageAfterRefresh={async () => {
          await refresh();

          const current = client.getQueryData<
            Awaited<ReturnType<typeof readInTurn>>
          >(importKey(importId, hidden));

          return messageAt(current ?? { view, turn });
        }}
        countAgain={async () => {
          setNeeded(nextTurn());
          await refresh();
        }}
        readImportAgain={found.refetch}
      />
    </div>
  );
}
