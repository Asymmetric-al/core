import { z } from "zod";

import type { Json } from "@asym/database/types";

import type { PeopleField } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { Backend } from "../issue-2552/harness";
import {
  saved,
  stage,
  target,
  toColumns,
  turnOn,
  checkRows,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";

const PERSON_FIELDS = [
  ["source_id", "Contact ID", "source_id"],
  ["name", "Name", "text"],
  ["born", "Birthday", "date"],
  ["phone", "Phone", "phone"],
  ["zip", "ZIP", "postal_code"],
  ["mail", "Gets mail", "yes_no"],
  ["reference", "Reference", "text"],
  ["ssn", "SSN", "text"],
] as const;

export const FIELDS: readonly PeopleField[] = PERSON_FIELDS.map(
  ([key, label, kind]) => ({
    key,
    label,
    kind,
    cardinality: "single",
    required: key === "name",
  }),
);

export const CARD = "4111 1111 1111 1111";
export const STAMPED = "2027-05-01T20:00:00.000Z";
export const STAMPED_DAY = "May 2, 2027";

export const withoutIds = (text: string) =>
  text.replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu, "");

export const FILE = [
  "Contact ID,Name,Birthday,Phone,ZIP,Gets mail,Reference",
  "00123,Ana Reyes,25/12/1999,555 010 0199,02134-1000,Yes,A-1",
  "00456,Ben Okoro,03/04/2019,+44 20 7946 0018,00501,No,A-2",
].join("\n");

export const FIELD_BY_COLUMN = PERSON_FIELDS.slice(0, 7).map(([key]) => key);

export type Rules = Readonly<Record<string, Json>>;

export const matchedWith = (
  rules: Readonly<Record<number, Rules>> = {},
  fields: readonly (string | null)[] = FIELD_BY_COLUMN,
): Json[] =>
  fields.map((field, index) => {
    const own = rules[index + 1];

    return {
      column: index + 1,
      field,
      ...(field === null && { reason: "not_needed" }),
      ...(own !== undefined && { rules: { ...own } }),
    };
  });

export const READY = {
  3: { dateFormat: "day_first" },
  4: { country: "US" },
} as const satisfies Readonly<Record<number, Rules>>;

const columnsSchema = z.array(
  z.looseObject({
    column: z.number(),
    rules: z
      .looseObject({
        override: z.looseObject({ reason: z.string() }).optional(),
      })
      .optional(),
  }),
);

const wrappedSchema = z.object({ columns: z.json() }).catchall(z.json());

function stamped(by: string, given: Json, before: Json | undefined): Json {
  const earlier = columnsSchema.safeParse(before).data ?? [];

  const columns = columnsSchema.parse(given).map((column) => {
    const reason = column.rules?.override?.reason;

    if (reason === undefined) {
      return column;
    }

    const kept = earlier.find((known) => known.column === column.column)?.rules
      ?.override;

    return {
      ...column,
      rules: {
        ...column.rules,
        override: kept?.reason === reason ? kept : { reason, by, at: STAMPED },
      },
    };
  });

  return z.json().parse(columns);
}

export function cellWorld(...given: Parameters<typeof memoryWorld>): World & {
  readonly sentColumns: readonly Json[];
  readonly reviewCommitted: ReturnType<typeof memoryWorld>["reviewCommitted"];
} {
  const world = memoryWorld(...given);
  const sentColumns: Json[] = [];
  const latest = new Map<string, Json>();

  const backend: Backend = async (caller, name, args) => {
    if (name !== "record_data_import_columns") {
      return await world.backend(caller, name, args);
    }

    const sent = args.p_columns ?? [];
    const wrapped = wrappedSchema.safeParse(sent).data;

    if (wrapped === undefined && !Array.isArray(sent)) {
      return await world.backend(caller, name, args);
    }

    const importId = z.string().parse(args.p_import_id);

    const columns = stamped(
      world.personOf(z.string().parse(args.p_tenant_id)),
      wrapped?.columns ?? sent,
      latest.get(importId),
    );

    sentColumns.push(sent);
    latest.set(importId, columns);

    return await world.backend(caller, name, {
      ...args,
      p_columns: wrapped === undefined ? columns : { ...wrapped, columns },
    });
  };

  return { ...world, backend, sentColumns };
}

export async function stagedImport(world = cellWorld()): Promise<Stage> {
  await turnOn(world);

  const staged = stage(world);
  staged.offer(FIELDS);

  return staged;
}

export async function columnsOf(world: Stage, content: string = FILE) {
  return await toColumns(world, content, 1);
}

const isFor = (field: string) => (column: Json) =>
  z.looseObject({ field: z.literal(field) }).safeParse(column).success;

export const sourceFor = (columns: readonly Json[]) => ({
  ...(columns.some(isFor("source_id")) && {
    source: { name: "Another system" },
  }),
  ...(columns.some(isFor("zip")) && { addressService: false }),
});

export async function confirmWith(
  world: Stage,
  record: Awaited<ReturnType<typeof columnsOf>>,
  columns: Json[] = matchedWith(READY),
) {
  return await world.commands.confirmColumns(world.caller(), {
    ...target(record),
    columns,
    ...sourceFor(columns),
  });
}

export async function checkedWith(
  world: Stage,
  content: string = FILE,
  columns: Json[] = matchedWith(READY),
) {
  const confirmed = saved(
    await confirmWith(world, await columnsOf(world, content), columns),
  );

  return await checkRows(world, target(confirmed));
}

export async function shownImport(world: Stage, importId: string) {
  const view = await world.queries.readImport(world.caller(), importId);

  if (view.outcome === "refused" || view.prepared?.mapping === undefined) {
    throw new Error("The import isn't shown");
  }

  return { ...view.prepared, mapping: view.prepared.mapping };
}

export async function problemsOf(world: Stage, importId: string) {
  const found = await world.queries.readProblems(world.caller(), { importId });

  if (found.outcome === "refused") {
    throw new Error(found.code);
  }

  return found.rows;
}
