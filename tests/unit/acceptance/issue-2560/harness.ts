import type { Json } from "@asym/database/types";

import type { PeopleField } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { ColumnView } from "../../../../packages/api/src/admin/imports-migration/column-views";
import {
  checkRows,
  saved,
  stage,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";

const personField = (
  key: string,
  label: string,
  kind: PeopleField["kind"],
  required = false,
): PeopleField => ({ key, label, kind, required, cardinality: "single" });

export const PERSON: readonly PeopleField[] = [
  personField("first_name", "First name", "text", true),
  personField("last_name", "Last name", "text", true),
  personField("email", "Email", "email"),
  personField("mobile", "Mobile phone", "phone"),
  personField("birth_date", "Date of birth", "date"),
  personField("source_id", "Source ID", "source_id"),
  personField("cf_blood_type", "Blood type", "text"),
  personField("no_mail", "No mail", "restriction"),
];

export const TEMPLATE = [
  "first_name,last_name,email,birth_date,cf_blood_type",
  "Ana,Reyes,ana@example.org,1999-12-25,A",
  "Ben,Okoro,ben@example.org,1988-03-04,O",
].join("\n");

export const OTHER_FILE = [
  "First name,Surname,E-mail Address,Blod type,Shoe size,Notes,",
  "Ana,Reyes,ana@example.org,A,38,,",
  "Ben,Okoro,,O,41,Sings,",
  "Cy,Lindqvist,cy@example.org,B,,,",
  "Di,Moss,di@example.org,AB,44,,",
].join("\n");

export const LEAVE_OUT = { field: null, reason: "not_needed" } as const;

export const OTHER_COLUMNS: readonly Json[] = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
  { column: 4, field: "cf_blood_type" },
  { column: 5, ...LEAVE_OUT },
  { column: 6, ...LEAVE_OUT },
];

export async function columnsStage(world: World = memoryWorld()) {
  await turnOn(world);

  const staged = stage(world);
  staged.offer(PERSON);

  return staged;
}

export const named = async (world: Stage, content: string = OTHER_FILE) =>
  await toColumns(world, content, 1);

export async function preparedOf(
  world: Pick<Stage, "caller" | "queries">,
  importId: string,
) {
  const view = await world.queries.readImport(world.caller(), importId);

  if (view.outcome === "refused" || view.prepared?.mapping === undefined) {
    throw new Error("The import isn't shown");
  }

  return { ...view.prepared, view, columns: view.prepared.mapping.columns };
}

export const labelsOf = (columns: readonly ColumnView[]) =>
  columns.map(({ proposed, proposedAs }) =>
    proposed === null ? null : [proposed, proposedAs],
  );

export const confirmWith = async (
  world: Stage,
  record: Awaited<ReturnType<typeof named>>,
  columns: readonly Json[] = OTHER_COLUMNS,
) =>
  await world.commands.confirmColumns(world.caller(), {
    ...target(record),
    columns: [...columns],
  });

export const checked = async (
  world: Stage,
  content: string = OTHER_FILE,
  columns: readonly Json[] = OTHER_COLUMNS,
) =>
  await checkRows(
    world,
    target(
      saved(await confirmWith(world, await named(world, content), columns)),
    ),
  );

export const OMIT_DATE = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, ...LEAVE_OUT },
];

export const DATE_FILE =
  "First name,Last name,Date of birth\nAna,Reyes,03/04/2019";
