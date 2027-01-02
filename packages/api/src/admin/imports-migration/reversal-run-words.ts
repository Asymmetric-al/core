import type {
  ReversalCounts,
  ReversalResultCode,
  SecondLabelCode,
} from "./reversal-answers";
import type { ReversalReason } from "./reversal-families";
import type { ReversalBucket } from "./reversal-groups";
import {
  BUCKET_WORDS,
  happensWords,
  reasonWords,
  REVERSAL_WORDS,
} from "./reversal-words";
import type { ReversalAction } from "./reversal-words";

export const SECOND_LABELS: Readonly<Record<SecondLabelCode, string>> = {
  prepared: REVERSAL_WORDS.prepared,
  reversing: "Reversing",
  reversed: "Reversed",
  partly_reversed: "Partly reversed",
};

export const DONE_CODES = [
  "restored",
  "removed",
  "person_archived",
  "household_archived",
  "trashed",
  "revised",
] as const;

export type DoneCode = (typeof DONE_CODES)[number];

const HAPPENED: Readonly<Record<DoneCode, string>> = {
  restored: "Went back to what it was before the import",
  removed: "Was taken off this record again",
  person_archived: "This person was archived",
  household_archived: "This household was archived",
  trashed: "Went to Trash",
  revised: "Got its earlier content back as a private draft",
};

export const IS_EMPTY = "Is empty again";

const inEnglish = (count: number) => count.toLocaleString("en-US");
const inWords = new Intl.ListFormat("en-US");

const some = (count: number, one: string, more: string): readonly string[] =>
  count === 0 ? [] : [`${inEnglish(count)} ${count === 1 ? one : more}`];

export function confirmLabel({
  total,
  restores,
  removals,
  people,
  households,
  trashes,
  revisions,
}: ReversalCounts): string {
  const archived = [
    ...some(people, "person", "people"),
    ...some(households, "household", "households"),
  ];

  const results = [
    ...some(restores, "value", "values").map((part) => `restore ${part}`),
    ...some(removals, "addition", "additions").map((part) => `remove ${part}`),
    ...(archived.length === 0 ? [] : [`archive ${inWords.format(archived)}`]),
    ...some(trashes, "item", "items").map((part) => `move ${part} to Trash`),
    ...some(revisions, "private draft", "private drafts").map(
      (part) => `make ${part}`,
    ),
  ];

  if (results.length === 0) {
    return total === 1
      ? "Finish and leave 1 item as it is"
      : `Finish and leave ${inEnglish(total)} items as they are`;
  }

  const sentence = inWords.format(results);

  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

export interface CheckedItems {
  readonly examined: number;
  readonly applied: number;
  readonly skipped: number;
  readonly ready: number;
}

export function progressWords({
  examined,
  applied,
  skipped,
  ready,
}: CheckedItems): string {
  const left =
    skipped === 1
      ? "1 left as it is."
      : `${inEnglish(skipped)} left as they are.`;

  return [
    `${inEnglish(examined)} of ${some(ready, "item", "items").join("")} checked.`,
    ...(applied === 0 ? [] : [`${inEnglish(applied)} changed.`]),
    ...(skipped === 0 ? [] : [left]),
  ].join(" ");
}

export const SCHEDULES = ["active", "waiting", "paused"] as const;

export type ReversalSchedule = (typeof SCHEDULES)[number];

const WAITING_FOR = new Map([
  ["import_reversal", "Waiting to start, after an import reversal."],
  ["people_import", "Waiting to start, after a People import."],
]);

export function waitingWords(
  schedule: ReversalSchedule | null,
  blocker: string | null,
): string | null {
  switch (schedule) {
    case "waiting": {
      return blocker === null
        ? "Waiting to start."
        : (WAITING_FOR.get(blocker) ?? "Waiting for another job to finish.");
    }

    case "paused": {
      return REVERSAL_WORDS.paused;
    }

    case "active":
    case null: {
      return null;
    }

    default: {
      return schedule satisfies never;
    }
  }
}

export const RESUME_IT = "Resume it to go on with the items that are left.";

export const ASK_TO_RESUME = "Ask a colleague who can resume it.";

export const NOT_FINISHED = `This import reversal couldn't be finished. ${REVERSAL_WORDS.staysReversed}`;

export const STOP_CAUSES = [
  "asked",
  "authority_lost",
  "organization_suspended",
  "import_reversal_off",
  "switch_unknown",
] as const;

export type StopCause = (typeof STOP_CAUSES)[number];

export interface ActingPerson {
  readonly isViewer: boolean;
  readonly name: string | null;
}

const lostBy = ({ isViewer, name }: ActingPerson): string =>
  isViewer
    ? "You no longer had permission."
    : `${name ?? "The person running this"} no longer had permission.`;

export function stoppedWords(
  cause: StopCause | null,
  person: ActingPerson,
): string {
  switch (cause) {
    case "asked":
    case null: {
      return `Stopped. ${REVERSAL_WORDS.staysReversed}`;
    }

    case "authority_lost": {
      return `Stopped. ${lostBy(person)}`;
    }

    case "organization_suspended": {
      return "Stopped. Your ministry's access was suspended.";
    }

    case "import_reversal_off": {
      return "Stopped. Import reversal was switched off.";
    }

    case "switch_unknown": {
      return "Stopped. We couldn't check whether import reversal is on.";
    }

    default: {
      return cause satisfies never;
    }
  }
}

export const RESULT_WORDS: Readonly<Record<ReversalResultCode, string>> = {
  restored: "Values restored",
  removed: "Additions removed",
  person_archived: "People archived",
  household_archived: "Households archived",
  trashed: "Moved to Trash",
  revised: "Private drafts made",
  skipped: "Left as they are because something changed",
  owner: BUCKET_WORDS.owner,
  stays: BUCKET_WORDS.stays,
};

const STOPPED_BECAUSE = new Map([
  ["authority_lost", "Stopped because somebody no longer had permission"],
  ["organization_suspended", "Stopped because access was suspended"],
  ["import_reversal_off", "Stopped because import reversal was switched off"],
  [
    "switch_unknown",
    "Stopped because we couldn't check whether import reversal is on",
  ],
]);

export const PRESSED_STEPS: ReadonlySet<string> = new Set([
  "prepare",
  "confirm",
  "stop",
  "resume",
]);

const STEP_WORDS = new Map([
  ["prepare", "Started to prepare"],
  ["prepared", REVERSAL_WORDS.prepared],
  ["abandoned", "Stopped before it was ready"],
  ["expired", "The prepared page expired"],
  ["confirm", "Confirmed the import reversal"],
  ["start", "Started to reverse items"],
  ["pause", "Paused"],
  ["resume", "Resumed the import reversal"],
  ["failed", "Failed"],
  ["finish", REVERSAL_WORDS.finished],
]);

export function stepWords(
  step: string,
  cause: string | null = null,
): string | undefined {
  const isAsked = cause === null || cause === "asked";

  if (step === "stop") {
    return isAsked ? "Stopped the import reversal" : undefined;
  }

  if (step === "stopped") {
    return isAsked ? undefined : (STOPPED_BECAUSE.get(cause) ?? "Stopped");
  }

  return step === "expired" && cause === "superseded"
    ? "The prepared page was out of date"
    : STEP_WORDS.get(step);
}

export interface ItemStanding {
  readonly isDone: boolean;
  readonly shown: {
    readonly bucket: ReversalBucket;
    readonly group: string;
    readonly happens: string;
    readonly reason: string;
  };
}

interface ItemRecord {
  readonly bucket: ReversalBucket;
  readonly action: ReversalAction | null;
  readonly empties: boolean;
  readonly reason: ReversalReason;
  readonly outcome_code?: DoneCode | ReversalReason | undefined;
}

const isDoneCode = (code: DoneCode | ReversalReason): code is DoneCode =>
  DONE_CODES.some((done) => done === code);

export function standingOfItem(
  { bucket, action, empties, reason, outcome_code: outcome }: ItemRecord,
  isConfirmed: boolean,
): ItemStanding {
  if (outcome === undefined) {
    return {
      isDone: false,
      shown: {
        bucket,
        group:
          isConfirmed && bucket === "now"
            ? REVERSAL_WORDS.stillToDo
            : BUCKET_WORDS[bucket],
        happens: happensWords(bucket, action, empties),
        reason: reasonWords(reason),
      },
    };
  }

  if (isDoneCode(outcome)) {
    return {
      isDone: true,
      shown: {
        bucket,
        group: SECOND_LABELS.reversed,
        happens: empties ? IS_EMPTY : HAPPENED[outcome],
        reason: reasonWords(reason),
      },
    };
  }

  return {
    isDone: false,
    shown: {
      bucket: "stays",
      group: BUCKET_WORDS.stays,
      happens: BUCKET_WORDS.stays,
      reason: reasonWords(outcome),
    },
  };
}

export const ALIAS_DONE = {
  happens: HAPPENED.restored,
  reason: "Nothing stood in the way.",
} as const;
