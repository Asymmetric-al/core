import type {
  JournalReading,
  ObservedJournal,
  UnreadableJournal,
} from "./journal-entry";

type Copy = Exclude<JournalReading, { readonly state: "deleted" }>;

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

const revisionOf = (copy: Copy) =>
  copy.state === "read" ? copy.journal.revision : copy.revision;

const contentOf = (copy: Copy) =>
  JSON.stringify(
    copy.state === "read"
      ? {
          ...copy.journal,
          lines: copy.journal.lines.map((line) => JSON.stringify(line)).sort(),
        }
      : copy,
  );

const newestCopy = (copies: readonly Copy[]): Copy | null => {
  const places = copies.map((copy) => placeOfRevision(revisionOf(copy)));
  const last = Math.max(...places);

  const newest = Number.isNaN(last)
    ? copies
    : copies.filter((_, index) => places[index] === last);

  return new Set(newest.map((copy) => contentOf(copy))).size === 1
    ? (newest[0] ?? null)
    : null;
};

const withoutNewest = (copy: Copy): UnreadableJournal =>
  copy.state === "read"
    ? {
        id: copy.journal.id,
        reference: copy.journal.reference ?? "",
        revision: copy.journal.revision,
        at: ["revision"],
      }
    : copy;

const idOf = (reading: JournalReading) =>
  reading.state === "read" ? reading.journal.id : reading.id;

export interface SortedReadings {
  readonly journals: readonly ObservedJournal[];
  readonly unreadable: readonly UnreadableJournal[];
  readonly deleted: readonly string[];
}

const sortCopies = (
  id: string | null,
  readings: readonly JournalReading[],
): SortedReadings => {
  const copies = readings.filter((reading) => reading.state !== "deleted");

  if (id !== null && copies.length < readings.length) {
    const before = newestCopy(copies.filter(({ state }) => state === "read"));

    return before?.state === "read"
      ? {
          journals: [{ ...before.journal, status: "deleted" }],
          unreadable: [],
          deleted: [],
        }
      : { journals: [], unreadable: [], deleted: [id] };
  }

  const newest = newestCopy(copies);

  if (newest?.state === "read") {
    return { journals: [newest.journal], unreadable: [], deleted: [] };
  }

  return {
    journals: [],
    unreadable:
      newest === null ? copies.map((copy) => withoutNewest(copy)) : [newest],
    deleted: [],
  };
};

export const sortReadings = (
  readings: readonly JournalReading[],
): SortedReadings => {
  const groups = new Map<string, JournalReading[]>();

  for (const [index, reading] of readings.entries()) {
    const key = idOf(reading) ?? `without an ID ${index}`;

    groups.set(key, [...(groups.get(key) ?? []), reading]);
  }

  const sorted = [...groups.values()].map((same) =>
    sortCopies(same[0] === undefined ? null : idOf(same[0]), same),
  );

  return {
    journals: sorted.flatMap(({ journals }) => journals),
    unreadable: sorted.flatMap(({ unreadable }) => unreadable),
    deleted: sorted.flatMap(({ deleted }) => deleted),
  };
};
