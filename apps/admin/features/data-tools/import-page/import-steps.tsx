"use client";

import type {
  ConfirmedAnswer,
  ImportAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  ARRIVED_BEFORE_CANCEL,
  CANCEL_TOO_LATE,
  COLUMN_WORDS,
  CORRECTION_WORDS,
  FILE_WORDS,
  PAGE_WORDS,
  REVIEW_WORDS,
  SECOND_STOPPED,
  SENDING_STOPPED,
  VALUE_WORDS,
  STATUS_WORDS,
  STEP_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Stepper } from "@asym/ui/components/primitives/stepper";
import type { StepperStep } from "@asym/ui/components/primitives/stepper";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient, QueryFunctionContext } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";

import { LIST_WORDS } from "@asym/api/admin/imports-migration/import-list-words";
import { DiscardDate } from "../components/discard-date";
import { DiscardDraft, DiscardedDraft } from "./discard-draft";
import { RequestAccess } from "../components/request-access";
import { GroupCounts } from "./group-counts";
import { DownloadRows } from "./download-rows";
import { ImportReversal, ReversalAlone } from "./reversal";
import { useReversal } from "./use-reversal";
import { EndedBanner } from "./ended-banner";
import { ApartChoicesList } from "./apart-choices";
import { CheckStatus } from "./check-status";
import { ChooseFile } from "./choose-file";
import {
  CHOICE_STEPS,
  hasApart,
  hasOpenWork,
  settled,
  useChoiceSaves,
} from "./choice-saves";
import type {
  ChoiceSaves,
  ChoiceStep,
  EarlierChoices,
  LeftChoices,
  News,
  UnsavedChoices,
} from "./choice-saves";
import { decideColumn } from "./column-decisions";
import type { DecidedColumn } from "./column-decisions";
import { ValuesStep } from "./values-step";
import { ColumnsStep } from "./columns-step";
import { FileStep } from "./file-step";
import type { FileUploads } from "./file-uploads";
import { UnsavedCorrection, useCorrectionDraft } from "./correction-draft";
import type { CorrectionDraft } from "./correction-draft";

import {
  checkRows,
  importKey,
  importScope,
  isOutOfDate,
  refusalOf,
} from "./import-api";
import { ApartFileChoice } from "./header-row";
import { ImportHistory } from "./import-history";
import { nextTurn, readInTurn } from "./import-turns";
import type { ImportRead } from "./import-turns";
import {
  canMatchValues,
  checkOf,
  isReady,
  useKeptStep,
  optionColumns,
} from "./kept-step";
import type { KeptColumns, KeptStep, OwnPick, Place } from "./kept-step";
import {
  forgetLost,
  keepAccess,
  showsOwnChanges,
  useOwnChanges,
} from "./own-changes";
import { useOwnPicks } from "./own-picks";
import type { OwnPicks } from "./own-picks";
import { latestShown, Notice, Problem, TryAgain } from "./parts";
import {
  askForImportAgain,
  isSignedOut,
  isWithdrawn,
  pollEvery,
  readOnReturn,
} from "./polling";
import { FieldsNotWritten } from "./not-taken";
import { RefusedNames } from "./refused-names";
import { Results } from "./results";
import { useReviewAddress } from "./review-address";
import { ReadingChanged } from "./reading-changed";
import { ReviewStep } from "./review-step";
import { ReversalBadge, StatusBadge } from "./status-badge";
import { useDecisions } from "./use-decisions";
import { useSayPhase } from "./use-say-phase";
import type { Prepared, StepAnswer, StepProps } from "./step-props";
import {
  closedSteps,
  stuckSteps,
  unsavedChoices,
  useEarlierChoices,
} from "./unsaved-choices";
import {
  SavedStatus,
  UnsavedElsewhere,
  unsavedOn,
  UnsavedNotice,
} from "./unsaved-notice";
import { useColumnClears } from "./use-column-clear";
import { changeProblem, isConfirm, useImportChange } from "./use-import-change";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

interface Sending {
  readonly at: number;
  readonly uploads: FileUploads;
  readonly uploadId: string | undefined;
}

const STEP_OF = {
  choose: "file",
  file: "file",
  values: "values",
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
  values: VALUE_WORDS.heading,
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

function valuesStep(view: ImportAnswer): StepperStep[] {
  if (optionColumns(view).length === 0) {
    return [];
  }

  if (!canMatchValues(view)) {
    return [notYet("values", STEP_WORDS.values, VALUE_WORDS.first)];
  }

  return [
    view.plan?.needsFixing === 0
      ? finished("values", STEP_WORDS.values)
      : toDo("values", STEP_WORDS.values),
  ];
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
    plan === null && checkOf(view) === null && !canMatchValues(view)
      ? toDo("columns", columns)
      : finished("columns", columns),
    ...valuesStep(view),
    reviewStep(
      view,
      canMatchValues(view) ? VALUE_WORDS.changed : STEP_WORDS.columnsFirst,
    ),
  ];
}

function placeOfStep(step: string, { prepared }: ImportAnswer): Place {
  if (step === "file") {
    return prepared?.file ? "file" : "choose";
  }

  if (step === "values") {
    return "values";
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

const fileKeyOf = ({ prepared }: ImportAnswer) =>
  JSON.stringify([
    prepared?.file?.id,
    prepared?.file?.readRevision,
    prepared?.mapping?.headerRow,
    prepared?.mapping?.separator,
    prepared?.mapping?.sheet,
  ]);

const READ_AGAIN_MS = 1000;

const PICKED_ON = {
  mode: "review",
  value: "values",
} as const satisfies Record<OwnPick["about"], ChoiceStep>;

const NEXT_PLACE: ReadonlyMap<string | undefined, Place> = new Map([
  ["row", "columns"],
  ["columns", "review"],
]);

const SAVED_STEP: ReadonlyMap<string | undefined, ChoiceStep> = new Map([
  ["row", "file"],
  ["columns", "columns"],
]);

const LEAVES: ReadonlyMap<string | undefined, readonly Place[]> = new Map([
  ["check", ["values", "review"]],
  ["columns", ["columns"]],
  ["letters", ["file"]],
  ["read", ["file"]],
  ["row", ["file"]],
  ["separator", ["file"]],
]);

function whyGone(
  step: ChoiceStep,
  { refusals }: ChoiceSaves,
  choices: UnsavedChoices,
): News | undefined {
  const error = refusals[step]?.error ?? null;
  const why = refusalOf(error);

  if (why === undefined || isSignedOut(error) || isOutOfDate(error)) {
    return {
      happened: COLUMN_WORDS.noLongerFits,
      nextStep: PAGE_WORDS.showsLatest,
    };
  }

  return choices[step].finished.length > 0
    ? undefined
    : { happened: why.error, nextStep: why.nextStep };
}

function builtFrom(
  view: ImportAnswer,
  { place, columns }: KeptStep,
  behind: boolean,
): string {
  if (view.confirmed) {
    return `${place}/${view.end?.wish}`;
  }

  if (place === "columns" && columns !== null) {
    return `${columns.key}/${columns.partSavedIn}`;
  }

  if (place === "values") {
    return JSON.stringify([
      fileKeyOf(view),
      optionColumns(view).map(({ column }) => column),
    ]);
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

  if (place === "file") {
    const file = view.prepared?.file;

    return `${fileKeyOf(view)}/${file?.state}/${file?.letters === null}`;
  }

  return `${view.revision}`;
}

function decidedIn(
  { hidden, prepared }: ImportAnswer,
  columns: KeptColumns | null,
): readonly DecidedColumn[] {
  if (prepared === null || columns === null) {
    return [];
  }

  const { country, fields } = prepared;
  const byKey = new Map(fields.map((field) => [field.key, field]));

  return columns.mapping.columns.flatMap((each) =>
    each.empty || each.refused !== undefined
      ? []
      : [decideColumn(each, columns.draft, byKey, country, hidden)],
  );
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

const isStillOffered = (
  same: string | undefined,
  view: ImportAnswer,
): boolean => {
  const [asked, wish] = same?.split("/") ?? [];

  return asked === "discard"
    ? view.mayDiscard === true
    : asked === "run" && wish !== "resume" && view.end !== null;
};

const messageAt = ({ view, turn }: ImportRead) => ({
  turn,
  status: view.status.code,
  wish: view.end?.wish,
});

function LoadingImport() {
  return (
    <div role="status" aria-label={PAGE_WORDS.loading}>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function OpenImport({
  view,
  turn,
  kept,
  picks,
  saves,
  isLost,
  bringsBack,
  heading,
  isRefreshed,
  correction,
  current,
  reading,
  revalidate,
  counted,
  hold,
  refresh,
  messageAfterRefresh,
  readImportAgain,
  countAgain,
  onRowAccess,
}: {
  view: ImportAnswer;
  turn: number;
  kept: KeptStep;
  picks: OwnPicks;
  saves: ChoiceSaves;
  isLost: boolean;
  bringsBack: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  isRefreshed: boolean;
  correction: CorrectionDraft;
  current: boolean;
  reading: boolean;
  revalidate: (source: "step" | "preview" | "confirm") => void;
  counted: boolean;
  hold: () => void;
  refresh: () => Promise<void>;
  readImportAgain: () => Promise<{ readonly data?: { readonly turn: number } }>;
  messageAfterRefresh: () => Promise<ReturnType<typeof messageAt>>;
  countAgain: () => Promise<void>;
  onRowAccess: (current: boolean) => void;
}) {
  const { place, columns, apart } = kept;
  const statusId = useId();

  const [sending, setSending] = useState<Sending>();
  const [savedTurn, setSavedTurn] = useState(0);
  const [waitedFor, setWaitedFor] = useState<Error | null>(null);

  const [news, setNews] = useState<News | undefined>(
    isLost
      ? { happened: COLUMN_WORDS.maybeLost, nextStep: COLUMN_WORDS.lookAgain }
      : undefined,
  );

  const isUnread = turn < savedTurn;

  const loadSaved = async () => {
    const next = nextTurn();
    const { data } = await readImportAgain();

    if (data === undefined || data.turn < next) {
      setSavedTurn(next);
    }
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
    saves.tell(undefined);
  };

  const announce = useStatusAnnouncer();

  const [message, setMessage] = useState<ReturnType<typeof messageAt>>();

  const change = useImportChange<StepAnswer>({
    importId: view.id,
    onRowAccess,
    isAnswered: (): boolean => change.error !== null && shownError === null,
    isPartly: startedCheck,
    onRunRefused: () => revalidate("confirm"),
    onSaved: async (answer, { same }) => {
      const [asked] = same.split("/", 1);
      const next = NEXT_PLACE.get(asked);
      kept.leave(LEAVES.get(asked) ?? [], answer.revision);

      if (answer.revision === view.revision && next !== undefined) {
        kept.pick(next);
      }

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

  const client = useQueryClient();
  const ownChanges = useOwnChanges(view);
  const isToldAbove = ownChanges.isLost && !bringsBack;

  const address = useReviewAddress();
  const { replaced, checkedAgain } = useNewPlan(view, address.clear);

  const decisions = useDecisions({
    onRowAccess,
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

  const { plan } = view;
  const prepared = current ? view.prepared : null;
  const { draft } = correction;

  const inGrid =
    address.group === "needs_fixing" &&
    plan?.revision === draft?.planRevision &&
    (plan?.needsFixing ?? 0) > 0;

  const behind = isBehind(change.data, view);

  const started =
    behind &&
    change.data !== undefined &&
    "started" in change.data &&
    change.data.started;

  useSayStarted(started);

  const pick = (next: Place) => {
    if (!behind && !change.isPending) {
      change.reset();
    }

    forgetNews();
    decisions.leave();

    if (sending?.uploads.isSending() === true) {
      sending.uploads.keepOnly(null);
      setNews({ happened: FILE_WORDS.cancelled });
    }

    kept.pick(next);
    revalidate("step");
  };

  const lastAsked = change.variables?.same;

  const applies =
    message !== undefined &&
    (isStillOffered(lastAsked, view) ||
      (message.status === view.status.code &&
        message.wish === view.end?.wish &&
        !(
          STATE_OF[view.status.code] !== undefined &&
          refusalOf(change.error)?.code === "import_has_started_saving"
        )));

  if (message && turn >= message.turn && !applies) {
    setMessage(undefined);
  }

  const savedStep = SAVED_STEP.get(lastAsked?.split("/", 1)[0]);

  const currentError = savedStep !== undefined || applies ? change.error : null;

  const reason = useRef<HTMLDivElement>(null);

  const resumeGone =
    change.isError &&
    lastAsked?.startsWith("run/resume/") === true &&
    !view.resume;

  useEffect(() => {
    if (resumeGone && document.activeElement === document.body) {
      (reason.current ?? heading.current)?.focus();
    }
  }, [heading, resumeGone]);

  const refused = refusalOf(currentError)?.code;
  const readingChanged = view.readingChanged === true;

  const outOfDate = refused === "check_out_of_date" && !readingChanged;

  const { row } = kept;
  const decided = decidedIn(view, columns);
  const resetsEdits = kept.resetsEdits;

  const readsValues =
    useIsFetching({
      queryKey: [...importKey(view.id, view.hidden), "values"],
    }) > 0;

  const hasUnsaved =
    place === "columns"
      ? columns?.hasDraft === true
      : row?.unsaved !== undefined;

  const lateStep = isOutOfDate(change.error) ? savedStep : undefined;
  const shut = closedSteps(view);

  const choices = unsavedChoices(
    view,
    kept,
    picks,
    decided,
    (step) => step === lateStep || saves.refusals[step]?.holds === true,
  );

  const waits =
    change.isPending ||
    decisions.busy ||
    !counted ||
    behind ||
    isUnread ||
    view.confirmed ||
    prepared === null;

  useLayoutEffect(() => {
    for (const own of picks.gone) {
      const why = whyGone(PICKED_ON[own.about], saves, choices);

      if (why !== undefined) {
        saves.tell(why);
      }
    }

    if (picks.gone.length > 0) {
      picks.drop(picks.gone);
    }

    saves.offer(
      view.revision,
      {
        draft: kept.state,
        picks: picks.left,
        staysBehind: kept.staysBehind || picks.staysBehind,
      },
      choices,
      waits,
    );
  });

  const isSaving =
    saves.isSaving ||
    (!waits && CHOICE_STEPS.some((step) => choices[step].due.length > 0));

  const isDraft = place === "columns" || place === "file";

  const chosenOn =
    place === "choose" || place === "results" ? undefined : STEP_OF[place];

  const keepsChoices =
    hasUnsaved &&
    refused === "changed_elsewhere" &&
    chosenOn !== undefined &&
    chosenOn === savedStep;

  if (keepsChoices && waitedFor !== change.error) {
    setWaitedFor(change.error);
  }

  const isOver =
    change.error !== null &&
    change.error === waitedFor &&
    !hasUnsaved &&
    !hasApart(choices);

  const { reset } = change;

  useLayoutEffect(() => {
    if (isOver) {
      reset();
    }
  }, [isOver, reset]);

  const refusalOn = (step: ChoiceStep) =>
    settled(saves.refusals[step], choices[step]);

  const hasOwn = isDraft
    ? hasUnsaved
    : chosenOn !== undefined &&
      shut[chosenOn] === undefined &&
      choices[chosenOn].finished.length > 0;

  const changedMeanwhile =
    chosenOn !== undefined &&
    (isDraft || hasOwn) &&
    choices[chosenOn].changedMeanwhile;

  const refusal =
    chosenOn && (isDraft || hasOwn) ? refusalOn(chosenOn) : undefined;

  const ownError = refusal?.holds === true ? refusal.error : null;
  const choiceError = keepsChoices ? change.error : ownError;

  const apartError =
    CHOICE_STEPS.map((step) =>
      choices[step].isApart ? refusalOn(step)?.error : undefined,
    ).find((error) => error !== undefined) ?? null;

  const isHeld = hasOwn && (choiceError !== null || changedMeanwhile);

  const stuck = stuckSteps(choices);

  const stuckElsewhere = stuck.filter(
    (step) => step !== chosenOn || shut[step] !== undefined,
  );

  const chosen = {
    file: row,
    columns,
    values: picks.values,
    review: picks.modes,
  };

  const letGo = (step: ChoiceStep) => {
    saves.letGo(step);

    if (step === lateStep) {
      change.reset();
    }
  };

  const onPicked = (step: "review" | "values", isOnlyOne: boolean) => {
    forgetNews();
    kept.stay(step);

    if (change.isError) {
      change.reset();
    }

    if (isOnlyOne) {
      letGo(step);
    }
  };

  const goToHeading = () => {
    heading.current?.focus();
  };

  const apartChoices =
    apart === undefined || prepared === null ? null : (
      <ApartChoicesList
        apart={apart}
        prepared={prepared}
        decided={decided}
        hidden={view.hidden}
        busy={change.isPending || reading}
        onTakeBack={
          place === "columns" && columns !== null
            ? (fitting) => {
                columns.takeBack(fitting);
                letGo("columns");
                goToHeading();
              }
            : undefined
        }
        onClose={() => {
          kept.closeApart();
          goToHeading();
        }}
      />
    );

  const takeBack = place === "file" ? row?.takeBack : undefined;

  const apartFile =
    row?.apart === undefined ? null : (
      <ApartFileChoice
        choice={row.apart}
        busy={change.isPending || reading || isSaving}
        onTakeBack={
          takeBack === undefined
            ? undefined
            : () => {
                takeBack();
                letGo("file");
                goToHeading();
              }
        }
        onClose={() => {
          row.closeApart();
          goToHeading();
        }}
      />
    );

  const unsavedNotice = (
    <>
      <UnsavedNotice
        error={isDraft ? (choiceError ?? apartError) : choiceError}
        changedMeanwhile={changedMeanwhile}
        apart={
          apartFile === null ? (
            apartChoices
          ) : (
            <>
              {apartFile}
              {apartChoices}
            </>
          )
        }
        picks={picks.named.filter(({ step: on }) => on === chosenOn)}
        hasUnsaved={isHeld}
        busy={change.isPending || reading || readsValues}
        onSave={() => {
          const save = async () => {
            if (choiceError !== null && !isOutOfDate(choiceError)) {
              await refresh();
            }

            if (chosenOn !== undefined) {
              chosen[chosenOn]?.takeNewest();
              letGo(chosenOn);
            }
          };

          goToHeading();
          runDetached(save());
        }}
        onShowSaved={() => {
          if (chosenOn !== undefined) {
            chosen[chosenOn]?.showSaved();
            letGo(chosenOn);
          }

          goToHeading();
        }}
      />
      <UnsavedElsewhere
        steps={stuckElsewhere}
        closed={shut}
        saveFirst={place === "review" ? REVIEW_WORDS.saveFirst : undefined}
        onGo={(step) => {
          pick(step);
        }}
        onShowSaved={
          place === "review"
            ? () => {
                for (const step of stuckElsewhere) {
                  for (const each of choices[step].finished) {
                    each.drop();
                  }

                  letGo(step);
                }

                goToHeading();
              }
            : undefined
        }
      />
    </>
  );

  const savedStatus = (
    <SavedStatus
      id={statusId}
      isSaving={isSaving}
      hasSaved={saves.hasSaved && !hasOpenWork(choices)}
      isHeld={
        isHeld ||
        stuck.some((step) => step === chosenOn) ||
        (place === "values" && !isSaving && choices.values.finished.length > 0)
      }
    />
  );

  const isWaiting = CHOICE_STEPS.some(
    (step) => choices[step].finished.length > 0,
  );

  const isUnseen = ownChanges.savedIn > view.revision;
  const waitsToShow = isUnseen ? PAGE_WORDS.saved : undefined;

  const unsavedOnReview =
    isSaving || isWaiting ? COLUMN_WORDS.saving : waitsToShow;

  const waitsForClosing = hasApart(choices)
    ? REVIEW_WORDS.closeFirst
    : undefined;

  const waitsForPerson = isToldAbove ? PAGE_WORDS.maybeLost : waitsForClosing;

  const heldOnReview =
    unsavedOnReview ??
    (draft === undefined ? waitsForPerson : CORRECTION_WORDS.finishFirst);

  const newestSaved = Math.max(view.revision, saves.savedIn);

  const isStale =
    isUnseen && isRefreshed && !reading && !change.isPending && !isSaving;

  useEffect(() => {
    const again = isStale
      ? setInterval(() => {
          runDetached(readImportAgain());
        }, READ_AGAIN_MS)
      : undefined;

    return () => {
      clearInterval(again);
    };
  }, [isStale, readImportAgain]);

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
    change.variables !== undefined &&
    isConfirm(change.variables) &&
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

  const newest = async () => await saves.newest(view.revision);

  const replace = () => {
    pick("choose");
  };

  const checkAgain = () => {
    if (!step.busy && !isSaving) {
      heading.current?.focus();
      step.change({
        same: `check/${newestSaved}`,
        carryOut: async (operationId) =>
          await checkRows({
            importId: view.id,
            operationId: operationId(0),
            expectedRevision: newestSaved,
          }),
      });
    }
  };

  const check = checkOf(view);
  const file = prepared?.file ?? null;
  const shown = isUnread ? undefined : place;
  const beingPrepared = prepared === null && plan === null;

  const isSaidAbove =
    shown === "review" &&
    view.cannotConfirm !== null &&
    view.cannotConfirm.happened === refusalOf(currentError)?.error;

  const shownError =
    keepsChoices ||
    isOver ||
    readRefreshed ||
    confirmedSince ||
    (readingChanged && refused === "check_out_of_date") ||
    isSaidAbove
      ? null
      : currentError;

  const clears = useColumnClears({
    view,
    waits: waits || ownChanges.isChanging || unsavedOnReview !== undefined,
    held: draft === undefined ? undefined : CORRECTION_WORDS.finishFirst,
    told: shownError === null ? undefined : lastAsked,
    save: async (asked, onSuccess) => {
      forgetNews();
      setMessage(messageAt({ view, turn }));

      return await change.mutateAsync(asked, { onSuccess });
    },
  });

  if (view.followOnly && !view.confirmed) {
    return plan === null ? (
      <p>{PAGE_WORDS.beingPrepared}</p>
    ) : (
      <GroupCounts
        groups={view.groups}
        rows={plan.rows}
        current={null}
        onOpen={undefined}
      />
    );
  }

  const showsResults = shown === "results" && plan !== null;

  const isForPreparer = view.prepared === null && !ownChanges.isOnlyConfirm;

  const beforeStart = isForPreparer
    ? PAGE_WORDS.askPreparer
    : PAGE_WORDS.lookAgain;

  const isTooLate =
    isUnknownOutcome(currentError) &&
    lastAsked?.startsWith("run/cancel/") === true &&
    view.end?.wish === "stop";

  const said: News = isTooLate
    ? CANCEL_TOO_LATE
    : {
        happened: changeProblem(currentError),
        nextStep:
          outOfDate && prepared === null
            ? REVIEW_WORDS.askToCheck
            : latestShown(currentError, isRefreshed),
      };

  const problem = (
    <Problem
      ref={reason}
      error={shownError}
      otherwise={said.happened}
      nextStep={said.nextStep}
    >
      <RefusedNames error={currentError} mapping={prepared?.mapping} />
    </Problem>
  );

  const wasStopped = sending !== undefined && sending.at !== view.revision;

  const saysHidden = kept.hidesValues && !stuckElsewhere.includes("values");

  const shownNews: readonly News[] = [
    news ?? (wasStopped ? SENDING_STOPPED : undefined),
    saves.told,
    saysHidden
      ? { happened: VALUE_WORDS.hidden, nextStep: VALUE_WORDS.showToMatch }
      : undefined,
  ].filter((each) => each !== undefined);

  return (
    <>
      <DiscardDate notice={view.discard} />
      {isUnread || beingPrepared || view.followOnly ? null : (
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
        {shownNews.map(({ happened, nextStep }) => (
          <Notice key={happened} title={happened} nextStep={nextStep} />
        ))}
        {isToldAbove ? (
          <Notice
            title={PAGE_WORDS.maybeLost}
            nextStep={view.confirmed ? PAGE_WORDS.afterStart : beforeStart}
          >
            <Button
              type="button"
              variant="outline"
              size="multiline"
              className="mt-2"
              onClick={() => {
                forgetLost(client, view.id);
                goToHeading();
              }}
            >
              {PAGE_WORDS.goOn}
            </Button>
          </Notice>
        ) : null}
        {shown === undefined || view.confirmed ? null : unsavedNotice}
        {readingChanged && (shown === "review" || shown === "columns") ? (
          <ReadingChanged
            {...step}
            change={(asked) => {
              goToHeading();
              step.change(asked);
            }}
            mapping={prepared?.mapping}
            onFinish={() => {
              pick("file");
            }}
          />
        ) : null}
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
              const code = refusalOf(error)?.code;

              if (code === "changed_elsewhere" || code === "import_not_found") {
                runDetached(refresh());
              }
            }}
          />
        ) : null}
        {!current && reading ? <LoadingImport /> : null}
        {shown === "file" &&
        prepared !== null &&
        file !== null &&
        row !== null ? (
          <FileStep
            key={fileKeyOf(view)}
            {...step}
            prepared={prepared}
            file={file}
            reading={reading}
            revalidate={() => revalidate("preview")}
            newest={newest}
            row={row}
            resetsEdits={resetsEdits}
            onReset={kept.chooseReset}
            onReplace={replace}
            onRowAccess={onRowAccess}
          >
            {savedStatus}
          </FileStep>
        ) : null}
        {shown === "columns" && prepared !== null && columns !== null ? (
          <ColumnsStep
            key={columns.key}
            {...step}
            prepared={prepared}
            columns={columns}
            decided={decided}
            isHeld={isHeld}
            resetEdits={resetsEdits}
            onReset={kept.chooseReset}
            newest={newest}
          >
            {savedStatus}
          </ColumnsStep>
        ) : null}
        {shown === "values" && canMatchValues(view) ? (
          <ValuesStep
            key={fileKeyOf(view)}
            view={view}
            busy={step.busy}
            picks={picks}
            isHeld={isHeld}
            upTo={isSaving || waits ? Number.POSITIVE_INFINITY : newestSaved}
            waits={
              isSaving ||
              choices.values.finished.length > 0 ||
              (isUnseen && isRefreshed)
            }
            statusId={statusId}
            onPicked={(isOnlyOne) => {
              onPicked("values", isOnlyOne);
            }}
            checkAgain={checkAgain}
            review={() => pick("review")}
            reload={() => revalidate("step")}
            reading={reading}
          >
            {savedStatus}
          </ValuesStep>
        ) : null}
        {shown === "review" && waitsForNewCheck(change.data, view) ? (
          <p className="text-sm font-medium">{REVIEW_WORDS.newCheck}</p>
        ) : null}
        {shown === "review" && started ? (
          <p className="text-sm font-medium">{STEP_WORDS.confirmed}</p>
        ) : null}
        {current && shown === "review" && draft && !inGrid ? (
          <UnsavedCorrection
            importId={view.id}
            draft={draft}
            isChanging={ownChanges.isChanging}
            dismiss={() => {
              correction.dismiss();
              goToHeading();
            }}
          />
        ) : null}
        {shown === "review" && check !== null ? (
          <CheckStatus
            check={check}
            busy={step.busy || isSaving}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {shown === "review" && view.rebuilt !== null ? (
          <p className="text-sm">{view.rebuilt}</p>
        ) : null}
        {shown === "review" && plan !== null ? (
          <ReviewStep
            key={plan.revision}
            {...step}
            busy={ownChanges.isChanging}
            change={(asked) => {
              if (showsOwnChanges(client, view)) {
                step.change(asked);
              }
            }}
            plan={plan}
            current={current}
            address={address}
            replaced={replaced}
            checkedAgain={checkedAgain}
            counted={counted}
            unsaved={stuck.length > 0 ? unsavedOn(stuck) : heldOnReview}
            modes={picks.modes.shown}
            onMode={(column, mode) => {
              onPicked("review", picks.modes.pick(column, mode));
            }}
            checkWaits={
              isSaving || isUnseen || choices.review.finished.length > 0
            }
            clears={clears}
            decisions={decisions}
            correction={correction}
            refresh={refresh}
            readImportAgain={readImportAgain}
            isRefreshed={isRefreshed}
            behind={behind}
            onRowAccess={onRowAccess}
            outOfDate={outOfDate}
            sending={change.isPending ? change.variables.same : undefined}
            onCheck={checkAgain}
            onReplace={replace}
          />
        ) : null}
        {current &&
        isRefreshed &&
        (shown === "review" || shown === "results") &&
        !view.hidden &&
        prepared !== null &&
        plan !== null ? (
          <DownloadRows
            key={`${view.revision}/${address.group}`}
            view={view}
            chosen={shown === "review" ? address.group : null}
            inResults={showsResults}
            onRowAccess={onRowAccess}
          />
        ) : null}
        {showsResults ? (
          <>
            {problem}
            <Results
              {...step}
              turn={turn}
              busy={step.busy || behind}
              readImportAgain={readImportAgain}
              heading={heading}
              refresh={refresh}
              onRowAccess={onRowAccess}
            />
            <FieldsNotWritten fields={view.notWritten} />
          </>
        ) : null}
        {showsResults ? null : problem}
      </Section>
      <DiscardDraft
        {...step}
        heading={heading}
        isOffered={current && isRefreshed && view.mayDiscard === true}
        busy={
          step.busy ||
          behind ||
          isUnread ||
          isSaving ||
          isUnseen ||
          isWaiting ||
          hasUnsaved ||
          sending !== undefined
        }
      />
    </>
  );
}

const showsReversal = ({ reversal, followOnly }: ImportAnswer) =>
  reversal === true && !followOnly;

interface ImportProps {
  importId: string;
  hidden: boolean;
  streamed?: ReactNode;
  onShown?: (read: ImportRead | undefined) => void;
  onHidden?: () => void;
}

function SecondLabel({
  importId,
  hidden,
  enabled,
}: {
  importId: string;
  hidden: boolean;
  enabled: boolean;
}) {
  const { shown } = useReversal(importId, hidden, enabled);

  return <ReversalBadge label={shown?.label} />;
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

  if (action === "recheck") {
    runDetached(client.resetQueries({ queryKey: scope }));
  }

  for (const mutation of mutations.findAll({ mutationKey: scope })) {
    if (mutation.state.status !== "pending") {
      mutations.remove(mutation);
    }
  }
}

async function readWithAccess(
  importId: string,
  { client, signal }: Pick<QueryFunctionContext, "client" | "signal">,
) {
  try {
    const read = await readInTurn(importId, signal);
    keepAccess(client, importId, null);

    return read;
  } catch (error) {
    if (error instanceof Error && isWithdrawn(error)) {
      keepAccess(client, importId, error);
    }

    throw error;
  }
}

function CurrentImport({
  importId,
  hidden,
  streamed,
  onShown,
  onHidden,
  onAnswered,
  earlier,
  isLost,
  onEarlierUsed,
  onRowAccess: onAccess,
}: ImportProps & {
  onAnswered: () => void;
  earlier: EarlierChoices | undefined;
  isLost: boolean;
  onEarlierUsed: () => void;
  onRowAccess: (
    current: boolean,
    error?: Error | null,
    left?: LeftChoices,
  ) => void;
}) {
  const client = useQueryClient();
  const [needed, setNeeded] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const asked = useRef(false);
  const [visibleFrom, setVisibleFrom] = useState(0);

  const found = useQuery({
    queryKey: importKey(importId, hidden),
    meta: { importSummary: true },
    refetchOnMount: "always",
    queryFn: async (context) => await readWithAccess(importId, context),
    retry: askForImportAgain,
    gcTime: 0,
    refetchInterval: ({ state }) => pollEvery(state.data?.view, state.error),
    refetchOnWindowFocus: ({ state }) =>
      readOnReturn(state.data?.view, state.error),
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

  const answered = !found.isPending;

  useEffect(() => {
    if (answered) {
      onAnswered();
    }
  }, [answered, onAnswered]);

  const saves = useChoiceSaves({
    importId,
    isOpen:
      found.data?.view.confirmed === false && found.data.view.prepared !== null,
    earlier,
    refresh: async () => {
      await found.refetch();
    },
    onRowAccess: onAccess,
  });

  const { back, end, onRowAccess, running } = saves;
  const kept = useKeptStep(found.data?.view, back?.draft, running);
  const picks = useOwnPicks(found.data?.view, back?.picks, running);
  const refused = isWithdrawn(found.error);
  const isUsed = kept !== null || (refused && !isSignedOut(found.error));

  useEffect(() => {
    if (isUsed) {
      onEarlierUsed();
    }
  }, [isUsed, onEarlierUsed]);

  const read = refused ? undefined : found.data;
  const shown = read?.view;
  const withdrawn = refused && found.data !== undefined;

  const correction = useCorrectionDraft({
    importId,
    view: found.data?.view,
  });

  useSayPhase(shown);

  const discarded = shown?.status.code === "discarded";
  const wasOpen = useRef(false);

  useEffect(() => {
    if (
      discarded &&
      wasOpen.current &&
      document.activeElement === document.body
    ) {
      heading.current?.focus();
    }

    wasOpen.current = shown !== undefined && !discarded;
  }, [discarded, shown]);

  useLayoutEffect(() => {
    if (discarded) {
      end();
    }
  }, [discarded, end]);

  useLayoutEffect(() => {
    if (withdrawn) {
      onRowAccess(false, found.error);
    }
  }, [found.error, onRowAccess, withdrawn]);

  useEffect(() => {
    onShown?.(read);
  }, [onShown, read]);

  if (found.isPending) {
    return (
      <div className="flex flex-col gap-6">
        {streamed}
        <LoadingImport />
      </div>
    );
  }

  if (found.data === undefined || kept === null || refused) {
    const problem = (
      <Problem error={found.error} otherwise={PAGE_WORDS.notLoaded}>
        <TryAgain query={askOnce} />
      </Problem>
    );

    return refusalOf(found.error)?.code === "access_refused" ? (
      <ReversalAlone importId={importId} hidden={hidden} onHidden={onHidden}>
        {problem}
      </ReversalAlone>
    ) : (
      problem
    );
  }

  if (discarded) {
    return <DiscardedDraft view={found.data.view} heading={heading} />;
  }

  const { turn, view } = found.data;

  const refresh = async () => {
    await client.invalidateQueries({ queryKey: importScope(importId) });
  };

  const readKept = () =>
    client.getQueryState<ImportRead>(importKey(importId, hidden));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2">
        <Badge variant="outline">{view.kind}</Badge>
        <StatusBadge status={view.status} />
        <SecondLabel
          importId={importId}
          hidden={hidden}
          enabled={showsReversal(view)}
        />
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {LIST_WORDS.startedBy} <bdi>{view.startedBy}</bdi>
        </p>
      </div>
      <EndedBanner
        view={view}
        lookAgain={async () => {
          await refresh();
          const state = readKept();

          return state?.error === null ? state.data?.view : undefined;
        }}
      />
      {view.followOnly ? (
        <div className="flex max-w-2xl flex-col items-start gap-3 text-sm">
          <p>{PAGE_WORDS.followOnly}</p>
          <RequestAccess onGranted={refresh} />
        </div>
      ) : null}
      {found.error === null ? null : (
        <Notice
          title={PAGE_WORDS.notRefreshed}
          nextStep={PAGE_WORDS.notRefreshedNote}
        >
          <TryAgain query={askOnce} />
        </Notice>
      )}
      <OpenImport
        correction={correction}
        current={
          turn >= visibleFrom && (kept.place !== "file" || found.isSuccess)
        }
        reading={found.fetchStatus !== "idle"}
        onRowAccess={onRowAccess}
        revalidate={(source) => {
          if (source === "confirm") {
            asked.current = true;
            clearImport(client, importId, "recheck");

            return;
          }

          if (source === "step") {
            setVisibleFrom(nextTurn());
          }

          runDetached(found.refetch());
        }}
        view={view}
        turn={turn}
        kept={kept}
        picks={picks}
        saves={saves}
        isLost={isLost}
        bringsBack={back !== undefined}
        heading={heading}
        isRefreshed={found.error === null}
        counted={turn >= needed}
        hold={() => {
          setNeeded(Number.POSITIVE_INFINITY);
        }}
        refresh={refresh}
        messageAfterRefresh={async () => {
          await refresh();

          return messageAt(readKept()?.data ?? { view, turn });
        }}
        countAgain={async () => {
          setNeeded(nextTurn());
          await refresh();
        }}
        readImportAgain={found.refetch}
      />
      {showsReversal(view) ? (
        <ImportReversal importId={importId} hidden={hidden} refresh={refresh} />
      ) : null}
      <ImportHistory entries={view.history} />
    </div>
  );
}

export function ImportSteps({
  importId,
  hidden,
  streamed,
  onShown,
  onHidden,
}: ImportProps) {
  const client = useQueryClient();
  const [answered, setAnswered] = useState(false);

  const onAnswered = useCallback(() => {
    setAnswered(true);
  }, []);

  const [attempt, setAttempt] = useState<number | null>(0);
  const refreshing = useRef(false);
  const present = useRef(importId);
  const { earlier, isLost, keep, forget } = useEarlierChoices(importId);

  useLayoutEffect(() => {
    present.current = importId;
  }, [importId]);

  const onRowAccess = useCallback(
    (current: boolean, error?: Error | null, left?: LeftChoices) => {
      if (current) {
        refreshing.current = false;

        return;
      }

      clearImport(client, importId, "withdraw");

      if (present.current !== importId) {
        return;
      }

      keep(error ?? null, left);

      if (refreshing.current) {
        setAttempt(null);

        return;
      }

      refreshing.current = true;
      setAttempt((previous) => (previous === null ? null : previous + 1));
    },
    [client, importId, keep],
  );

  if (attempt === null) {
    return (
      <Notice
        title={CORRECTION_WORDS.accessChanged}
        nextStep={CORRECTION_WORDS.checkAccess}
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
      streamed={answered ? null : streamed}
      onShown={onShown}
      onHidden={onHidden}
      onAnswered={onAnswered}
      earlier={earlier}
      isLost={isLost}
      onEarlierUsed={forget}
      onRowAccess={onRowAccess}
    />
  );
}
