import { z } from "zod";

import { reversalOf } from "./import-list-words";
import { reversalMoment } from "./import-words";
import type {
  ReversalAnswer,
  SecondLabel,
  SecondLabelCode,
} from "./reversal-answers";
import { reasonsIn } from "./reversal-families";
import type { FamilyRoutes } from "./reversal-families";
import { RECORD_FAMILIES, REVERSAL_BUCKETS } from "./reversal-groups";
import type { RecordFamily, ReversalBucket } from "./reversal-groups";
import type { ReversedImport, StoredReversal } from "./reversal-records";
import {
  ASK_TO_RESUME,
  confirmLabel,
  NOT_FINISHED,
  PRESSED_STEPS,
  progressWords,
  RESULT_WORDS,
  RESUME_IT,
  SECOND_LABELS,
  stepWords,
  STOP_CAUSES,
  stoppedWords,
  waitingWords,
} from "./reversal-run-words";
import {
  BUCKET_WORDS,
  canPrepareAgain,
  closedWords,
  familyWords,
  nextStepPast,
  outcomeWords,
  reasonWords,
  REVERSAL_WORDS,
} from "./reversal-words";
import type { ClosedCode, ReversalBarrier } from "./reversal-words";

export const MADE_BY_PEOPLE_IMPORTS: ReadonlySet<RecordFamily> = new Set([
  "people",
  "protections",
]);

const knownCause = z.enum(STOP_CAUSES).nullable().catch(null);

export type ReversalStanding =
  | { readonly state: Exclude<ReversalAnswer["state"], "closed"> }
  | { readonly state: "closed"; readonly code: ClosedCode };

export function standingOf(
  stored: StoredReversal | undefined,
  isWindowOver: boolean,
): ReversalStanding {
  if (stored === undefined) {
    return isWindowOver
      ? { state: "closed", code: "window_closed" }
      : { state: "none" };
  }

  switch (stored.state) {
    case "preparing":
    case "prepared":
    case "expired": {
      const code =
        stored.abandon_code ??
        stored.closed ??
        (stored.state === "expired" ? "expired" : null);

      if (code === null) {
        return {
          state: stored.state === "prepared" ? "prepared" : "preparing",
        };
      }

      return { state: "closed", code: isWindowOver ? "window_closed" : code };
    }

    case "running":
    case "stopping":
    case "stopped":
    case "failed":
    case "finished":
    case "finished_left": {
      return { state: stored.state };
    }

    default: {
      return stored.state satisfies never;
    }
  }
}

function labelCodeOf(state: ReversalAnswer["state"]): SecondLabelCode | null {
  switch (state) {
    case "prepared": {
      return "prepared";
    }

    case "running":
    case "stopping": {
      return "reversing";
    }

    case "finished": {
      return "reversed";
    }

    case "stopped":
    case "failed":
    case "finished_left": {
      return "partly_reversed";
    }

    case "none":
    case "preparing":
    case "closed": {
      return null;
    }

    default: {
      return state satisfies never;
    }
  }
}

export function secondLabelOf({ state }: ReversalStanding): SecondLabel | null {
  const code = labelCodeOf(state);

  return code === null ? null : { code, label: SECOND_LABELS[code] };
}

export type ReversalPress = "prepare" | "confirm" | "resume";

export function nextPress(
  standing: ReversalStanding,
  { kind, deadline }: ReversedImport,
  stored: StoredReversal | undefined,
): ReversalPress | undefined {
  switch (standing.state) {
    case "none": {
      return kind === "people_import" && deadline !== null
        ? "prepare"
        : undefined;
    }

    case "closed": {
      return canPrepareAgain(standing.code) ? "prepare" : undefined;
    }

    case "prepared": {
      return (stored?.counts?.total ?? 0) > 0 ? "confirm" : undefined;
    }

    case "stopped":
    case "failed": {
      return "resume";
    }

    case "preparing":
    case "running":
    case "stopping":
    case "finished":
    case "finished_left": {
      return undefined;
    }

    default: {
      return standing satisfies never;
    }
  }
}

function groupLabel(
  bucket: ReversalBucket,
  state: ReversalAnswer["state"],
): string {
  if (bucket !== "now" || state === "prepared") {
    return BUCKET_WORDS[bucket];
  }

  return state === "finished" || state === "finished_left"
    ? SECOND_LABELS.reversed
    : REVERSAL_WORDS.reversedOrToDo;
}

function groupsOf(
  counts: NonNullable<StoredReversal["counts"]>,
  skipped: number,
  state: ReversalAnswer["state"],
  routes: FamilyRoutes,
): NonNullable<ReversalAnswer["counts"]> {
  const { total, empties, ready, owner, stays } = counts;
  const shown = { now: ready - skipped, owner, stays: stays + skipped };

  return {
    total,
    empties,
    groups: REVERSAL_BUCKETS.map((bucket) => {
      const count = shown[bucket];

      const placed = RECORD_FAMILIES.filter((family) =>
        routes.get(family)?.buckets.includes(bucket),
      );

      const made = placed.filter((family) =>
        MADE_BY_PEOPLE_IMPORTS.has(family),
      );

      const countIn = (family: RecordFamily) => {
        if (count === 0 || !made.includes(family)) {
          return 0;
        }

        return made.length === 1 ? count : null;
      };

      return {
        bucket,
        label: groupLabel(bucket, state),
        count,
        families: placed.map((family) => ({
          family,
          label: familyWords(family),
          count: countIn(family),
          reasons: reasonsIn(family, bucket).map((reason) => ({
            reason,
            label: reasonWords(reason),
          })),
        })),
      };
    }),
  };
}

export interface ReversalViewer {
  readonly userId: string;
  readonly hidden: boolean;
}

const personIn = (
  {
    actor_id: actor,
    actor_name: name,
    actor_left: hasLeft,
  }: StoredReversal["steps"][number],
  { userId, hidden }: ReversalViewer,
): string => {
  if (actor === userId) {
    return REVERSAL_WORDS.byYou;
  }

  if (hidden) {
    return REVERSAL_WORDS.byColleague;
  }

  return hasLeft
    ? REVERSAL_WORDS.byFormer
    : (name ?? REVERSAL_WORDS.byColleague);
};

export interface ReversalView {
  readonly stored: StoredReversal | undefined;
  readonly opened: ReversedImport;
  readonly standing: ReversalStanding;
  readonly viewer: ReversalViewer;
  readonly isConnected: boolean;
  readonly mayFollow: boolean;
  readonly mayReverse: boolean;
  readonly press: ReversalPress | undefined;
  readonly barrier: ReversalBarrier | undefined;
  readonly timeZone: string;
  readonly now: Date;
  readonly routes: FamilyRoutes;
}

function problemOf(
  { stored, opened, standing, viewer, barrier, mayReverse }: ReversalView,
  deadline: string | null,
): ReversalAnswer["problem"] {
  const resumeIt = nextStepPast(barrier, RESUME_IT, ASK_TO_RESUME);

  switch (standing.state) {
    case "closed": {
      return closedWords(standing.code, {
        barrier,
        wasPreparing: stored?.state === "preparing",
        isWriting: opened.still_writes === true,
        deadline,
      });
    }

    case "failed": {
      return { happened: NOT_FINISHED, nextStep: resumeIt };
    }

    case "stopped": {
      const { userId, hidden } = viewer;

      return {
        happened: stoppedWords(knownCause.parse(stored?.cause ?? null), {
          isViewer: stored?.acting_user === userId,
          name: hidden ? null : (stored?.acting_user_name ?? null),
        }),
        nextStep: resumeIt,
      };
    }

    case "none":
    case "prepared": {
      return barrier === "import_reversal_off" && mayReverse
        ? outcomeWords(barrier)
        : null;
    }

    case "preparing":
    case "running":
    case "stopping":
    case "finished":
    case "finished_left": {
      return null;
    }

    default: {
      return standing satisfies never;
    }
  }
}

const ENDS_BY_ITSELF = new Map<ReversalBarrier | undefined, string>([
  ["reversal_still_writing", REVERSAL_WORDS.stillSaving],
  ["switch_unreadable", REVERSAL_WORDS.checksSwitch],
]);

const waitingFor = ({
  standing: { state },
  barrier,
  mayReverse,
}: ReversalView): string | null =>
  mayReverse || (state !== "none" && state !== "prepared")
    ? (ENDS_BY_ITSELF.get(barrier) ?? null)
    : null;

const canStillCome = ({ standing, barrier, isConnected }: ReversalView) =>
  isConnected &&
  barrier !== "import_reversal_off" &&
  (standing.state !== "closed" || canPrepareAgain(standing.code));

const progressOf = (
  { examined, applied, skipped }: StoredReversal,
  ready: number,
): ReversalAnswer["progress"] =>
  ready === 0
    ? null
    : {
        text: progressWords({ examined, applied, skipped, ready }),
        checked: examined,
        total: ready,
      };

function resultsOf({
  counts,
  final_counts: done,
}: StoredReversal): ReversalAnswer["results"] {
  if (done === null || counts === null) {
    return [];
  }

  const { owner, stays } = counts;

  return (
    [
      ["restored", done.restored],
      ["removed", done.removed],
      ["person_archived", done.person_archived],
      ["household_archived", done.household_archived],
      ["trashed", done.trashed],
      ["revised", done.revised],
      ["skipped", done.skipped],
      ["owner", owner],
      ["stays", stays],
    ] as const
  ).flatMap(([code, count]) =>
    count === 0 ? [] : [{ code, label: RESULT_WORDS[code], count }],
  );
}

function nextMomentOf(
  { stored, opened, standing, isConnected }: ReversalView,
  isDeadlineAhead: boolean,
): string | null {
  const isOver =
    standing.state === "closed" &&
    (standing.code === "expired" || standing.code === "window_closed");

  if (stored?.state === "prepared" && !isOver) {
    return stored.expires_at;
  }

  return isDeadlineAhead && (isConnected || standing.state !== "none")
    ? opened.deadline
    : null;
}

const IS_CONFIRMED: Readonly<Record<ReversalAnswer["state"], boolean>> = {
  none: false,
  preparing: false,
  prepared: false,
  closed: false,
  running: true,
  stopping: true,
  stopped: true,
  failed: true,
  finished: true,
  finished_left: true,
};

export function summaryOf(view: ReversalView): ReversalAnswer {
  const { stored, opened, standing, viewer, press, timeZone, now } = view;
  const { state } = standing;
  const isPrepared = state === "prepared";
  const isConfirmed = IS_CONFIRMED[state];
  const run = isConfirmed ? stored : undefined;

  const counts = isPrepared || isConfirmed ? (stored?.counts ?? null) : null;

  const { reversalDeadline: deadline, reversalHint } = reversalOf(
    opened.deadline,
    timeZone,
    now,
    isConfirmed,
  );

  const expiresAt = isPrepared ? (stored?.expires_at ?? null) : null;

  return {
    state,
    label: secondLabelOf(standing),
    problem: problemOf(view, deadline),
    waiting:
      (run && waitingWords(run.schedule, run.blocker)) ?? waitingFor(view),
    progress:
      run === undefined || counts === null
        ? null
        : progressOf(run, counts.ready),
    results: run === undefined ? [] : resultsOf(run),
    confirm:
      press === "confirm" && counts !== null
        ? { label: confirmLabel(counts), counts }
        : null,
    reversalId: stored?.reversal_id ?? null,
    version: stored?.version ?? null,
    stopVersion: run?.stop_version ?? null,
    revision: opened.revision,
    expires: expiresAt === null ? null : reversalMoment(expiresAt, timeZone),
    deadline: view.isConnected ? deadline : null,
    hint: canStillCome(view) ? reversalHint : null,
    changesAt: nextMomentOf(view, reversalHint !== null),
    counts:
      counts === null
        ? null
        : groupsOf(counts, run?.skipped ?? 0, state, view.routes),
    steps: (stored?.steps ?? []).flatMap((each) => {
      const label = stepWords(each.step, each.cause);

      return label === undefined
        ? []
        : [
            {
              label,
              when: reversalMoment(each.at, timeZone),
              at: each.at,
              by: PRESSED_STEPS.has(each.step) ? personIn(each, viewer) : null,
            },
          ];
    }),
    offers: {
      prepare: press === "prepare",
      items: view.mayFollow && (isPrepared || isConfirmed),
      confirm: press === "confirm",
      stop: view.mayReverse && state === "running",
      resume: press === "resume",
    },
  };
}
