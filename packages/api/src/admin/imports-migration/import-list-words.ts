import type { ListedKind } from "./import-list-answer";
import {
  GROUP_WORDS,
  KIND_WORDS,
  NEW_IMPORT_WORDS,
  RESULT_WORDS,
  STATUS_WORDS,
} from "./import-words";

export const LISTED_KIND_WORDS: Readonly<Record<ListedKind, string>> = {
  ...KIND_WORDS,
  gift_file: "Gift file",
  switch_run: "Switch run",
};

export const OUTCOME_WORDS = [
  ["added", RESULT_WORDS.added],
  ["not_added", RESULT_WORDS.notAdded],
] as const;

export const OTHER_OUTCOME_WORDS = [
  ["filled_in", RESULT_WORDS.filledIn],
  ["not_filled_in", RESULT_WORDS.notFilledIn],
  ["no_change", GROUP_WORDS.no_change],
  ["kept", GROUP_WORDS.kept],
  ["left_out", GROUP_WORDS.left_out],
  ["held", GROUP_WORDS.held],
  ["waiting", RESULT_WORDS.waiting],
  ["partly_saved", RESULT_WORDS.partlySaved],
  ["no_result", RESULT_WORDS.noResult],
  ["not_reached", RESULT_WORDS.notReached],
] as const;

const asSentence = (kind: string, what: string) =>
  `A ${kind} ${what.charAt(0).toLowerCase()}${what.slice(1)}`;

export const LIST_WORDS = {
  filters: "Filter imports",
  needsAttention: STATUS_WORDS.needs_attention,
  kind: "Kind",
  everyKind: "All kinds",
  status: "Status",
  everyStatus: "All statuses",
  startedBy: "Started by",
  everyPerson: "Everyone",
  from: "Started on or after",
  to: "Started on or before",
  clear: "Clear filters",
  name: "Name",
  when: "When",
  rows: "Rows",
  outcomes: "Outcome counts",
  reversalDeadline: "Reversal deadline",
  notCounted: "Not counted yet",
  noOutcomes: "None yet",
  deadlineNotSet: "Not set yet",
  noDeadline: "Does not apply",
  noStarterName: "Name not available",
  renamedBy: "Renamed by",
  statusNotKnown: "Status not known",
  loading: "Loading your imports…",
  notLoaded: "We couldn't load your imports.",
  noListAccess:
    "You don't have access to the list of imports. Ask the person who manages access for your ministry.",
  noMatch: "No import matches these filters.",
  noMatchNextStep: "Clear the filters to see every import.",
  empty: "Your ministry has no imports yet.",
  peopleImport: asSentence(
    KIND_WORDS.people_import,
    NEW_IMPORT_WORDS.peopleImport,
  ),
  giftFile:
    "A Gift file prepares gifts your ministry received outside Asym, such as checks and cash, for review.",
} as const;

const inEnglish = (count: number) => count.toLocaleString("en-US");

export interface Renamed {
  readonly by: string;
  readonly when: string;
}

export const renamedOf = (
  change:
    | { readonly renamed_at: string; readonly renamed_by_name: string | null }
    | null
    | undefined,
  timeZone: string,
): Renamed | null =>
  change
    ? {
        by: change.renamed_by_name ?? LIST_WORDS.noStarterName,
        when: momentIn(change.renamed_at, timeZone),
      }
    : null;

export const importsFound = (total: number): string =>
  total === 1 ? "1 import" : `${inEnglish(total)} imports`;

export const startOf = (kind: string): string => `Start a ${kind}`;

export const statusLabel = (status: string): string => {
  const words: Readonly<Partial<Record<string, string>>> = STATUS_WORDS;

  return words[status] ?? LIST_WORDS.statusNotKnown;
};

function zoneOf(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
    }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

const DAY = { day: "numeric", month: "short", year: "numeric" } as const;

const CLOCK = {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
} as const;

const formatIn = (
  moment: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): string =>
  new Intl.DateTimeFormat("en-GB", {
    ...options,
    timeZone: zoneOf(timeZone),
  }).format(new Date(moment));

export const momentIn = (moment: string, timeZone: string): string =>
  formatIn(moment, timeZone, { ...DAY, ...CLOCK, timeZoneName: "long" });

export const changedWhen = (
  moment: string,
  timeZone: string,
  now: string,
): string =>
  formatIn(moment, timeZone, DAY) === formatIn(now, timeZone, DAY)
    ? `at ${formatIn(moment, timeZone, CLOCK)}`
    : `on ${momentIn(moment, timeZone)}`;

export const resultOf = (
  {
    outcomes,
    finished_at: finished,
    reversal_deadline: deadline,
  }: {
    outcomes: Record<string, number> | null;
    finished_at?: string | null | undefined;
    reversal_deadline: string | null;
  },
  timeZone: string,
) => ({
  finishedAt: finished ?? null,
  outcomes: [
    ...OUTCOME_WORDS.flatMap(([code, label]) => {
      const counted = outcomes?.[code];

      return counted === undefined ? [] : [{ code, label, count: counted }];
    }),
    ...OTHER_OUTCOME_WORDS.flatMap(([code, label]) => {
      const counted = outcomes?.[code] ?? 0;

      return counted === 0 ? [] : [{ code, label, count: counted }];
    }),
  ],
  reversalDeadline: deadline === null ? null : momentIn(deadline, timeZone),
});
