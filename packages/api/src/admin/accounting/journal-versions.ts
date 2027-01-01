import type {
  JournalReading,
  ObservedJournal,
  UnreadableJournal,
} from "./journal-entry";

export type JournalCopy = Exclude<
  JournalReading,
  { readonly state: "deleted" }
>;

export interface EntryReadings {
  readonly id: string | null;
  readonly copies: readonly JournalCopy[];
  readonly isDeleted: boolean;
  readonly journal: ObservedJournal | null;
}

const COUNTER = /^\d{1,15}$/u;

const MICROSOFT_TIME = /^\/Date\((?<since>\d{1,15})(?:[+-]\d{4})?\)\/$/u;

const PLAIN_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?$/u;

const placeOfRevision = (revision: string | null): number => {
  if (revision === null) {
    return Number.NaN;
  }

  if (COUNTER.test(revision)) {
    return Number(revision);
  }

  return PLAIN_TIME.test(revision)
    ? Date.parse(`${revision}Z`)
    : Number(MICROSOFT_TIME.exec(revision)?.groups?.since ?? Number.NaN);
};

const factsOf = (copy: JournalCopy): ObservedJournal | UnreadableJournal =>
  copy.state === "read" ? copy.journal : copy;

const contentOf = (journal: ObservedJournal) =>
  JSON.stringify({
    ...journal,
    lines: journal.lines.map((line) => JSON.stringify(line)).sort(),
  });

const journalsIn = (copies: readonly JournalCopy[]) =>
  copies.flatMap((copy) => (copy.state === "read" ? [copy.journal] : []));

const newestVersion = (copies: readonly JournalCopy[]) => {
  const revisions = copies.map((copy) => factsOf(copy).revision);
  const places = revisions.map((revision) => placeOfRevision(revision));
  const last = Math.max(...places);

  if (Number.isNaN(last)) {
    return new Set(revisions).size === 1 ? copies : null;
  }

  return copies.filter((_, index) => places[index] === last);
};

const newestJournal = (
  copies: readonly JournalCopy[],
): ObservedJournal | null => {
  const journals = journalsIn(newestVersion(copies) ?? []);

  const fullest = journals.filter(
    ({ lines, status }) =>
      lines.length > 0 ||
      journals.every(
        (other) => other.status !== status || other.lines.length === 0,
      ),
  );

  return new Set(fullest.map((journal) => contentOf(journal))).size === 1
    ? (fullest[0] ?? null)
    : null;
};

const idOf = (reading: JournalReading) =>
  reading.state === "read" ? reading.journal.id : reading.id;

const readingsOfOne = (readings: readonly JournalReading[]): EntryReadings => {
  const copies = readings.filter((reading) => reading.state !== "deleted");
  const isDeleted = copies.length < readings.length;
  const [first] = readings;

  return {
    id: first === undefined ? null : idOf(first),
    copies,
    isDeleted,
    journal: newestJournal(copies),
  };
};

export const byEntry = (
  readings: readonly JournalReading[],
): EntryReadings[] => {
  const groups = new Map<string, JournalReading[]>();

  for (const [index, reading] of readings.entries()) {
    const key = idOf(reading) ?? `without an ID ${index}`;

    groups.set(key, [...(groups.get(key) ?? []), reading]);
  }

  return [...groups.values()].map((same) => readingsOfOne(same));
};
