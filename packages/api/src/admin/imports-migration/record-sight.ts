import {
  decodedOnce,
  startsWithOrganizationId,
} from "@asym/auth/tenant-address";
import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type {
  DuplicateKind,
  ImportOwners,
  RecordSight,
  SeenLink,
} from "./import-owners";
import type {
  createReviewRecords,
  FiledDuplicate,
  OmittedIdentifiers,
  RecordsWanted,
  ReviewRecord,
  ReviewRow,
  RowsWanted,
} from "./review-records";
import { ROWS_AT_ONCE } from "./review-records";
import type { Refused } from "./source-binding-ports";

export type Sights = ReadonlyMap<string, RecordSight>;

type Peers = Pick<ReviewRow, "set_records" | "address">;

const peersOf = ({ set_records: records, address }: Peers) => [
  ...(records ?? []),
  ...(address?.records ?? []),
];

export async function readSights(
  owners: Pick<ImportOwners, "sightOf"> | undefined,
  viewer: AccessSubject,
  rows: readonly (Pick<ReviewRow, "record_id" | "match_options"> & Peers)[],
): Promise<Sights> {
  const ids = [
    ...new Set(
      rows.flatMap(({ record_id: id, match_options: options, ...peers }) => [
        ...peersOf(peers),
        ...(id === null ? [] : [id]),
        ...(options ?? []).map((option) => option.record_id),
      ]),
    ),
  ];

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

export const seesMatch = (
  { record_id: id }: Pick<ReviewRow, "record_id">,
  sights: Sights,
): boolean => id === null || sights.get(id)?.sight === "seen";

const LEADS_ELSEWHERE = /^\/[/~]|\/\.{1,2}(?:\/|$)|[\\\t\n\r]/;

function isPathInAsym(path: string): boolean {
  const [pathname = ""] = path.split(/[?#]/, 1);

  return (
    pathname.startsWith("/") &&
    [pathname, decodedOnce(pathname)].every(
      (form) => !LEADS_ELSEWHERE.test(form) && !startsWithOrganizationId(form),
    )
  );
}

export const linkSchema = z.discriminatedUnion("sight", [
  z.object({
    sight: z.literal("seen"),
    path: z.string().refine(isPathInAsym),
  }),
  z.object({ sight: z.literal("hidden") }),
]);

const linksSchema = z.array(linkSchema);

export async function readLinks(
  asked: readonly string[],
  ask: (ids: readonly string[]) => Promise<readonly SeenLink[]>,
): Promise<readonly SeenLink[]> {
  const links = linksSchema.parse(await ask(asked));

  if (links.length !== asked.length) {
    throw new Error("unexpected_failure");
  }

  return links;
}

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

  const links = await readLinks(
    seen.map(({ duplicate_id: id }) => id),
    async (ids) => await owners.duplicateLinks(viewer, ids),
  );

  return new Map(
    seen.flatMap(({ row, duplicate_kind: kind }, index) => {
      const link = links[index];

      return link?.sight === "seen"
        ? [[row, { kind, path: link.path }] as const]
        : [];
    }),
  );
}

export const seesPeers = (row: Peers, sights: Sights) =>
  peersOf(row).every((id) => sights.get(id)?.sight === "seen");

export const isListed = (
  row: Pick<ReviewRow, "reason_code" | "record_id" | "excluded"> &
    Peers & {
      readonly group?: ReviewRow["group"] | undefined;
      readonly expired?: boolean | undefined;
      readonly left_out_in_review?: boolean | undefined;
    },
  sights: Sights,
): boolean =>
  seesMatch(row, sights) &&
  seesPeers(row, sights) &&
  (row.group !== "left_out" ||
    row.reason_code !== null ||
    row.excluded === true ||
    row.expired === true ||
    row.left_out_in_review === true);

type Review = ReturnType<typeof createReviewRecords>;

export interface GroupSight {
  readonly outcome: "found";
  readonly visible: readonly ReviewRecord[];
  readonly unlisted: readonly ReviewRecord[];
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
  const unlisted: ReviewRecord[] = [];
  let lastRow = 0;
  let notListed = 0;

  for (const record of read.records) {
    if (isListed({ ...record, group: wanted.group }, sights)) {
      visible.push(record);
      lastRow = Math.max(lastRow, record.last_row);
    } else {
      unlisted.push(record);
      notListed += record.rows;
    }
  }

  return { outcome: "found", visible, unlisted, lastRow, notListed };
}

interface ReviewPage {
  readonly outcome: "found";
  readonly confirmed: boolean;
  readonly omittedIdentifiers: OmittedIdentifiers;
  readonly revision: number | undefined;
  readonly broughtIn: number;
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
      omittedIdentifiers: read.omitted_identifiers ?? {},
      revision: read.revision,
      broughtIn: read.brought_in_count,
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
