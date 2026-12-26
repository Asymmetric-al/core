import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type { DuplicateKind, ImportOwners, RecordSight } from "./import-owners";
import type {
  createReviewRecords,
  FiledDuplicate,
  RecordsWanted,
  ReviewRecord,
  ReviewRow,
  RowsWanted,
} from "./review-records";
import { ROWS_AT_ONCE } from "./review-records";
import type { Refused } from "./source-binding-ports";

export type Sights = ReadonlyMap<string, RecordSight>;

type Fitted = Pick<ReviewRow, "record_id"> &
  Partial<Pick<ReviewRow, "fitted_record_ids">>;

const candidates = ({ record_id: id, fitted_record_ids: fitted }: Fitted) => [
  ...(id === null ? [] : [id]),
  ...(fitted ?? []),
];

export async function readSights(
  owners: Pick<ImportOwners, "sightOf"> | undefined,
  viewer: AccessSubject,
  rows: readonly Fitted[],
): Promise<Sights> {
  const ids = [...new Set(rows.flatMap(candidates))];

  if (ids.length === 0 || owners === undefined) {
    return new Map();
  }

  const known = new Map<string, RecordSight>();

  for (let first = 0; first < ids.length; first += ROWS_AT_ONCE) {
    const part = ids.slice(first, first + ROWS_AT_ONCE);
    const sights = await owners.sightOf(viewer, part);

    if (sights.length !== part.length) {
      throw new Error("unexpected_failure");
    }

    for (const [index, id] of part.entries()) {
      known.set(id, sights[index] ?? { sight: "hidden" });
    }
  }

  return known;
}

export const seesMatch = (row: Fitted, sights: Sights): boolean =>
  candidates(row).every((id) => sights.get(id)?.sight === "seen");

const linksSchema = z.array(
  z.discriminatedUnion("sight", [
    z.object({
      sight: z.literal("seen"),
      path: z.string().regex(/^\/(?![/\\])/),
    }),
    z.object({ sight: z.literal("hidden") }),
  ]),
);

export interface DuplicateSight {
  readonly kind: DuplicateKind;
  readonly path: string;
}

export async function readDuplicateSights(
  owners: Pick<ImportOwners, "duplicateLinks" | "sightOf"> | undefined,
  viewer: AccessSubject,
  filed: readonly FiledDuplicate[],
): Promise<ReadonlyMap<number, DuplicateSight>> {
  if (owners === undefined || filed.length === 0) {
    return new Map();
  }

  const sights = await readSights(
    owners,
    viewer,
    filed.flatMap(({ added_record_id: person, other_record_id: other }) => [
      { record_id: person },
      { record_id: other },
    ]),
  );

  const seen = filed.filter(
    ({ added_record_id: person, other_record_id: other }) =>
      seesMatch({ record_id: person }, sights) &&
      seesMatch({ record_id: other }, sights),
  );

  if (seen.length === 0) {
    return new Map();
  }

  const links = linksSchema.parse(
    await owners.duplicateLinks(
      viewer,
      seen.map(({ duplicate_id: id }) => id),
    ),
  );

  if (links.length !== seen.length) {
    throw new Error("unexpected_failure");
  }

  return new Map(
    seen.flatMap(({ row, duplicate_kind: kind }, index) => {
      const link = links[index];

      return link?.sight === "seen"
        ? [[row, { kind, path: link.path }] as const]
        : [];
    }),
  );
}

export const isListed = (
  row: Pick<ReviewRow, "reason_code" | "record_id"> & {
    readonly group?: ReviewRow["group"] | undefined;
  },
  sights: Sights,
): boolean =>
  seesMatch(row, sights) &&
  (row.group !== "left_out" || row.reason_code !== null);

type Review = ReturnType<typeof createReviewRecords>;

export interface GroupSight {
  readonly outcome: "found";
  readonly visible: readonly ReviewRecord[];
  readonly lastRow: number;
  readonly notListed: number;
}

export async function readGroupSight(
  { readRecords }: Pick<Review, "readRecords">,
  owners: Pick<ImportOwners, "sightOf"> | undefined,
  viewer: AccessSubject,
  wanted: RecordsWanted,
): Promise<GroupSight | Refused> {
  const read = await readRecords(wanted);

  if (read.outcome === "refused") {
    return read;
  }

  const sights = await readSights(owners, viewer, read.records);
  const visible: ReviewRecord[] = [];
  let lastRow = 0;
  let notListed = 0;

  for (const record of read.records) {
    if (isListed({ ...record, group: wanted.group }, sights)) {
      visible.push(record);
      lastRow = Math.max(lastRow, record.last_row);
    } else {
      notListed += record.rows;
    }
  }

  return { outcome: "found", visible, lastRow, notListed };
}

interface ReviewPage {
  readonly outcome: "found";
  readonly confirmed: boolean;
  readonly rows: readonly ReviewRow[];
  readonly sights: Sights;
  readonly isLast: boolean;
}

export async function* reviewPages(
  { readRows }: Pick<Review, "readRows">,
  owners: Pick<ImportOwners, "sightOf"> | undefined,
  viewer: AccessSubject,
  {
    limit = ROWS_AT_ONCE,
    ...wanted
  }: Omit<RowsWanted, "limit"> & {
    readonly limit?: number;
  },
): AsyncGenerator<ReviewPage | Refused> {
  let { afterRow } = wanted;
  let asked = limit;

  for (;;) {
    const read = await readRows({ ...wanted, afterRow, limit: asked });

    if (read.outcome === "refused") {
      yield read;

      return;
    }

    const last = read.rows.at(-1)?.row;
    const isLast = last === undefined || read.rows.length < asked;

    yield {
      outcome: "found",
      confirmed: read.confirmed,
      rows: read.rows,
      sights: await readSights(owners, viewer, read.rows),
      isLast,
    };

    if (isLast) {
      return;
    }

    afterRow = last;
    asked = ROWS_AT_ONCE;
  }
}
