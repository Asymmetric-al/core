import type { AccessSubject } from "./data-tools-access";
import type { ImportOwners, RecordSight } from "./import-owners";
import type { ReviewRow } from "./import-records";

export async function readSights(
  { sightOf }: Pick<ImportOwners, "sightOf">,
  viewer: AccessSubject,
  rows: readonly Pick<ReviewRow, "record_id">[],
): Promise<ReadonlyMap<string, RecordSight>> {
  const ids = [
    ...new Set(rows.flatMap(({ record_id: id }) => (id === null ? [] : [id]))),
  ];

  if (ids.length === 0) {
    return new Map();
  }

  const sights = await sightOf(viewer, ids);

  if (sights.length !== ids.length) {
    throw new Error("unexpected_failure");
  }

  return new Map(
    ids.map((id, index) => [id, sights[index] ?? { sight: "hidden" }]),
  );
}

export async function seenRows<Row extends Pick<ReviewRow, "record_id">>(
  owners: Pick<ImportOwners, "sightOf">,
  viewer: AccessSubject,
  rows: readonly Row[],
): Promise<readonly Row[]> {
  const sights = await readSights(owners, viewer, rows);

  return rows.filter(
    ({ record_id: id }) => id === null || sights.get(id)?.sight === "seen",
  );
}
