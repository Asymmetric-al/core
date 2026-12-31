import type { DiscardNotice, ListedKind } from "./import-list-answer";
import {
  GROUP_WORDS,
  KIND_WORDS,
  NEW_IMPORT_WORDS,
  RESULT_WORDS,
  reversalMoment,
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
  reversalDeadline: "Import reversal deadline",
  neverCounted: "Not counted",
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

const DAY_MS = 86_400_000;

function localDay(instant: Date, zone: string): number {
  const calendar = new Intl.DateTimeFormat("en-GB", {
    timeZone: zoneOf(zone),
    day: "numeric",
    month: "numeric",
    year: "numeric",
  });

  const parts = calendar.formatToParts(instant);

  const part = (key: "day" | "month" | "year") =>
    Number(parts.find(({ type }) => type === key)?.value);

  return Date.UTC(part("year"), part("month") - 1, part("day")) / DAY_MS;
}

export function relativeDue(due: Date, now: Date, zone: string): string {
  if (due <= now) {
    return "due now";
  }

  const days = localDay(due, zone) - localDay(now, zone);

  if (days === 0) {
    return "today";
  }

  if (days === 1) {
    return "tomorrow";
  }

  const remaining = due.getTime() - now.getTime();

  return remaining <= DAY_MS
    ? `in ${Math.ceil(remaining / 3_600_000)} hours`
    : `in ${Math.ceil(remaining / DAY_MS)} days`;
}

export function discardOf(
  row: {
    readonly discard_at?: string | null;
    readonly discarded_at?: string | null;
    readonly expired?: boolean;
    readonly row_count?: number | null;
  },
  timeZone: string,
  now: Date,
): DiscardNotice {
  if (row.discarded_at) {
    return {
      state: row.expired ? "expired" : "manual",
      when: momentIn(row.discarded_at, timeZone),
      relative: null,
      rows: row.row_count ?? null,
    };
  }

  if (!row.discard_at) {
    return null;
  }

  const due = new Date(row.discard_at);

  if (
    !Number.isFinite(due.getTime()) ||
    due.getTime() - now.getTime() > 7 * DAY_MS
  ) {
    return null;
  }

  return {
    state: "due",
    when: momentIn(row.discard_at, timeZone),
    relative: relativeDue(due, now, timeZone),
    rows: null,
  };
}

export function discardDate(notice: NonNullable<DiscardNotice>): string {
  return notice.state === "due"
    ? `Discard date: ${notice.when} (${notice.relative})`
    : `Discarded on ${notice.when}`;
}

export const changedWhen = (
  moment: string,
  timeZone: string,
  now: string,
): string =>
  formatIn(moment, timeZone, DAY) === formatIn(now, timeZone, DAY)
    ? `at ${formatIn(moment, timeZone, CLOCK)}`
    : `on ${momentIn(moment, timeZone)}`;

export function reversalOf(
  deadline: string | null,
  timeZone: string,
  now: Date,
  isConfirmed: boolean,
) {
  if (deadline === null) {
    return { reversalDeadline: null, reversalHint: null };
  }

  const due = new Date(deadline);

  return {
    reversalDeadline: reversalMoment(deadline, timeZone),
    reversalHint:
      due > now && !isConfirmed ? relativeDue(due, now, timeZone) : null,
  };
}

export const resultOf = (
  {
    outcomes,
    finished_at: finished,
    reversal_deadline: deadline,
    reversal_confirmed: isReversed = false,
  }: {
    outcomes: Record<string, number> | null;
    finished_at?: string | null | undefined;
    reversal_deadline: string | null;
    reversal_confirmed?: boolean | undefined;
  },
  timeZone: string,
  now: Date,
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
  ...reversalOf(deadline, timeZone, now, isReversed),
});
