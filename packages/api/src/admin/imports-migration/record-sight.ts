import type { AccessSubject } from "./data-tools-access";
import type { ImportOwners, RecordSight } from "./import-owners";
import type {
  createReviewRecords,
  ReviewRow,
  RowsWanted,
} from "./review-records";
import { ROWS_AT_ONCE } from "./review-records";
import type { Refused } from "./source-binding-ports";

export type Sights = ReadonlyMap<string, RecordSight>;

export async function readSights(
  owners: Pick<ImportOwners, "sightOf"> | undefined,
  viewer: AccessSubject,
  rows: readonly Pick<ReviewRow, "record_id">[],
): Promise<Sights> {
  const ids = [
    ...new Set(rows.flatMap(({ record_id: id }) => (id === null ? [] : [id]))),
  ];

  if (ids.length === 0 || owners === undefined) {
    return new Map();
  }

  const sights = await owners.sightOf(viewer, ids);

  if (sights.length !== ids.length) {
    throw new Error("unexpected_failure");
  }

  return new Map(
    ids.map((id, index) => [id, sights[index] ?? { sight: "hidden" }]),
  );
}

export const seesMatch = (
  { record_id: id }: Pick<ReviewRow, "record_id">,
  sights: Sights,
): boolean => id === null || sights.get(id)?.sight === "seen";

export const isListed = (
  row: Pick<ReviewRow, "group" | "reason_code" | "record_id">,
  sights: Sights,
): boolean =>
  row.group === "new" ||
  (seesMatch(row, sights) &&
    (row.group !== "left_out" || row.reason_code !== null));

interface ReviewPage {
  readonly outcome: "found";
  readonly rows: readonly ReviewRow[];
  readonly sights: Sights;
  readonly isLast: boolean;
}

export async function* reviewPages(
  { readRows }: Pick<ReturnType<typeof createReviewRecords>, "readRows">,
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
