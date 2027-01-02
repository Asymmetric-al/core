import { z } from "zod";

import type { DataToolsKey } from "./data-tools-levels";
import { changedWhen, LIST_WORDS, momentIn } from "./import-list-words";

const HISTORY_KINDS = [
  "draft_discarded",
  "draft_expired",
  "draft_started",
  "file_recorded",
  "file_read_again",
  "file_choice_saved",
  "letters_confirmed",
  "header_confirmed",
  "columns_saved",
  "columns_confirmed",
  "value_saved",
  "check_asked",
  "plan_built",
  "rows_decided",
  "rows_corrected",
  "import_confirmed",
  "import_cancelled",
  "import_stop_asked",
  "import_resumed",
  "clear_add",
  "clear_confirm",
  "clear_take_back",
  "held_rows_left_out",
  "held_rows_brought_in",
  "rows_downloaded",
  "results_downloaded",
  "reversal_prepare",
  "reversal_confirm",
  "reversal_stop",
  "reversal_resume",
  "reversal_finish",
  "changed",
] as const;

type HistoryKind = (typeof HISTORY_KINDS)[number];

export const DONE_WORDS: Readonly<Record<HistoryKind, string>> = {
  draft_discarded: "Discarded the draft",
  draft_expired: "Discarded the draft after 14 days without changes",
  draft_started: "Created this import",
  file_recorded: "Chose a file",
  file_read_again: "Had the file read in another way",
  file_choice_saved: "Picked how to read the file",
  letters_confirmed: "Confirmed the letters",
  header_confirmed: "Confirmed the header row",
  columns_saved: "Chose what the columns hold",
  value_saved: "Matched a value or left it out",
  columns_confirmed: "Confirmed the columns",
  check_asked: "Asked for a check of the rows",
  plan_built: "Checked the rows",
  rows_decided: "Decided about rows",
  rows_corrected: "Corrected cells",
  import_confirmed: "Confirmed the import",
  import_cancelled: "Canceled the import",
  import_stop_asked: "Stopped the import",
  import_resumed: "Continued the import",
  clear_add: "Added a Clear",
  clear_confirm: "Confirmed a Clear",
  clear_take_back: "Took a Clear back",
  held_rows_left_out: "Left out held rows",
  held_rows_brought_in: "Brought in held rows",
  rows_downloaded: "Downloaded rows of the file",
  results_downloaded: "Downloaded the results",
  reversal_prepare: "Started to prepare an import reversal",
  reversal_confirm: "Confirmed the import reversal",
  reversal_stop: "Stopped the import reversal",
  reversal_resume: "Resumed the import reversal",
  reversal_finish: "Finished the import reversal",
  changed: "Changed this import",
};

const doneWith = (what: string) =>
  ({
    import_confirmed: `${DONE_WORDS.import_confirmed} with ${what}`,
    import_resumed: `${DONE_WORDS.import_resumed} with ${what}`,
  }) satisfies Partial<Record<HistoryKind, string>>;

export const DONE_WITH_REPLACE = doneWith("Replace");
export const DONE_WITH_CLEAR = doneWith("Clear");
export const DONE_WITH_BOTH = doneWith("Replace and Clear");

function wordsWith(
  needs: readonly DataToolsKey[],
): Partial<Record<HistoryKind, string>> {
  const clears = needs.includes("imports.clear_values");

  if (!needs.includes("imports.replace_values")) {
    return clears ? DONE_WITH_CLEAR : {};
  }

  return clears ? DONE_WITH_BOTH : DONE_WITH_REPLACE;
}

const builtAgain = (because: string) =>
  `Asym built this review again because ${because}.`;

const COLUMNS_CHANGED = builtAgain("the columns changed");

export const REBUILT_WORDS = {
  file_recorded: builtAgain("another file was chosen"),
  file_read_again: builtAgain("the file was read in another way"),
  header_confirmed: builtAgain("another header row was chosen"),
  columns_saved: COLUMNS_CHANGED,
  value_saved: builtAgain("a value choice changed"),
  columns_confirmed: COLUMNS_CHANGED,
  clear_add: COLUMNS_CHANGED,
  clear_take_back: COLUMNS_CHANGED,
  rows_corrected: builtAgain("cells were corrected"),
} as const satisfies Partial<Record<HistoryKind, string>>;

const CAUSES = [
  "file_recorded",
  "file_read_again",
  "header_confirmed",
  "columns_saved",
  "columns_confirmed",
  "clear_add",
  "clear_take_back",
  "value_saved",
  "rows_corrected",
] as const satisfies readonly (keyof typeof REBUILT_WORDS)[];

export const HISTORY_WORDS = {
  title: "Who did what",
  earlier: "Earlier steps",
  seeTheirs: "Reload to see their changes.",
  seeYours: "Reload to see it.",
  expired: "Asym discarded this draft after 14 days without changes.",
  startNew: "Start a new import.",
} as const;

export const historySchema = z.array(
  z.object({
    kind: z.enum(HISTORY_KINDS).catch("changed"),
    name: z.string().nullable(),
    yours: z.boolean(),
    first_at: z.iso.datetime({ offset: true }),
    last_at: z.iso.datetime({ offset: true }),
    revision: z.int().positive(),
  }),
);

type HistoryRow = z.output<typeof historySchema>[number];

export interface HistoryEntry {
  readonly revision: number;
  readonly who: string;
  readonly did: string;
  readonly when: string;
  readonly at: string;
}

export interface LatestChange {
  readonly revision: number;
  readonly changedAt: string;
  readonly happened: string;
  readonly nextStep: string;
}

const newestFirst = (rows: readonly HistoryRow[]) => [...rows].reverse();

export function historyView(
  rows: readonly HistoryRow[],
  timeZone: string,
  needs: readonly DataToolsKey[],
): readonly HistoryEntry[] {
  const words = { ...DONE_WORDS, ...wordsWith(needs) };

  return newestFirst(rows).map(({ kind, name, last_at: at, revision }) => ({
    revision,
    who: kind === "draft_expired" ? "Asym" : (name ?? LIST_WORDS.noStarterName),
    did: words[kind],
    when: momentIn(at, timeZone),
    at,
  }));
}

const isReview = ({ kind }: HistoryRow) => kind === "plan_built";

export function whyBuiltAgain(rows: readonly HistoryRow[]): string | undefined {
  const newest = newestFirst(rows);
  const last = newest.findIndex(isReview);

  const before = newest.findIndex(
    (row, index) => index > last && isReview(row),
  );

  const review = newest[last];

  if (before === -1 || review?.first_at !== review?.last_at) {
    return undefined;
  }

  const done = new Set(newest.slice(last + 1, before).map(({ kind }) => kind));

  const cause = CAUSES.find((kind) => done.has(kind));

  return cause && REBUILT_WORDS[cause];
}

const KEEP_THE_REVISION: ReadonlySet<HistoryKind> = new Set([
  "check_asked",
  "held_rows_left_out",
  "held_rows_brought_in",
  "rows_downloaded",
  "results_downloaded",
  "reversal_prepare",
  "reversal_confirm",
  "reversal_stop",
  "reversal_resume",
  "reversal_finish",
]);

export function latestChangeIn(
  rows: readonly HistoryRow[],
  timeZone: string,
  now = new Date().toISOString(),
): LatestChange | undefined {
  const last = newestFirst(rows).find(
    ({ kind }) => !KEEP_THE_REVISION.has(kind),
  );

  if (last === undefined) {
    return undefined;
  }

  const { kind, name, yours, last_at: changedAt, revision } = last;

  if (kind === "draft_expired") {
    return {
      revision,
      changedAt,
      happened: HISTORY_WORDS.expired,
      nextStep: HISTORY_WORDS.startNew,
    };
  }

  const isDiscarded = kind === "draft_discarded";

  const when = `${isDiscarded ? "discarded this draft" : "changed this"} ${changedWhen(changedAt, timeZone, now)}.`;

  if (yours) {
    return {
      revision,
      changedAt,
      happened: `You ${when}`,
      nextStep: isDiscarded ? HISTORY_WORDS.startNew : HISTORY_WORDS.seeYours,
    };
  }

  return {
    revision,
    changedAt,
    happened:
      name === null
        ? `A colleague ${when} ${LIST_WORDS.noStarterName}.`
        : `${name} ${when}`,
    nextStep: isDiscarded ? HISTORY_WORDS.startNew : HISTORY_WORDS.seeTheirs,
  };
}
