import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import type { Arguments } from "../issue-2552/harness";
import type { Plan, Reviewed } from "./memory-plan";

const LONGEST_CODE = 256;

const choiceSchema = z.object({
  column: z.number(),
  field: z.string(),
  group: z.string(),
  source: z.string().optional(),
  optionId: z.string().nullable(),
});

type Choice = z.output<typeof choiceSchema>;

const columnsSchema = z.array(
  z.object({
    column: z.number(),
    field: z.string().nullable(),
    empty: z.boolean().optional(),
    reason: z.string().optional(),
  }),
);

export interface RememberedVersion {
  readonly version: number;
  readonly parent: number;
  readonly importId: string;
  readonly mapping: number;
  readonly file: string | null;
  readonly fields: readonly (string | null)[];
  readonly choice?: Choice;
}

export interface RememberedMapping {
  readonly id: string;
  readonly name: string;
  readonly sequence: number;
  readonly sourceId: string;
  readonly tenantId: string;
  readonly usedBy: string;
  readonly usedAt: string;
  readonly versions: readonly RememberedVersion[];
}

type Mapped = Pick<Reviewed, "row" | "mappings">;

interface MappedImport extends Mapped {
  readonly row: Mapped["row"] & {
    readonly id: string;
    readonly source_namespace_id: string | null;
  };
}

const READ_AS = [
  "file_id",
  "header_row",
  "separator",
  "text_encoding",
  "sheet",
];

const isReadAs = (one: JsonObject, other: JsonObject) =>
  READ_AS.every((key) => (one[key] ?? null) === (other[key] ?? null));

export const currentMapping = ({ row, mappings }: Mapped) =>
  mappings[(row.mapping_version ?? 0) - 1];

const baseOf = (mapping: JsonObject) =>
  z.number().parse(mapping.base ?? mapping.version);

const isSameGroup = (one: Choice, other: Choice) =>
  one.column === other.column &&
  one.field === other.field &&
  one.group === other.group;

export const latestVersion = ({ versions }: RememberedMapping) =>
  versions.at(-1);

export const stillFits = (mapped: Mapped, version: number | null) => {
  const mapping = currentMapping(mapped);

  return (
    version !== null &&
    mapping !== undefined &&
    version >= baseOf(mapping) &&
    version <= (mapped.row.mapping_version ?? 0)
  );
};

function choicesOf(mapped: Mapped): Choice[] {
  const current = currentMapping(mapped);

  if (current === undefined) {
    return [];
  }

  const columns = columnsSchema.parse(current.columns);

  const taken =
    current.confirmed === true
      ? z
          .array(choiceSchema)
          .default([])
          .parse(mapped.mappings[baseOf(current) - 1]?.accepted)
      : [];

  const own = mapped.mappings
    .slice(0, mapped.row.mapping_version ?? 0)
    .flatMap((earlier) =>
      earlier.choice !== undefined && isReadAs(earlier, current)
        ? [choiceSchema.parse(earlier.choice)]
        : [],
    );

  const newest: Choice[] = [];

  for (const choice of [...taken, ...own].toReversed()) {
    const isMatched = columns.some(
      ({ column, field }) => column === choice.column && field === choice.field,
    );

    if (isMatched && !newest.some((known) => isSameGroup(known, choice))) {
      newest.push(choice);
    }
  }

  return newest.filter(({ source }) => source !== undefined);
}

const fileOf = ({ content }: Pick<Plan, "content">) =>
  z.object({ sourceRef: z.string() }).parse(JSON.parse(content)).sourceRef;

const withoutSpaces = (value: string) => value.replaceAll(/^ +| +$/gu, "");

function grouped(reviewed: Reviewed, column: number) {
  const { row, plans } = reviewed;
  const plan = plans.get(row.reviewed_plan_revision ?? 0);

  const groups = new Map<
    string,
    { field: string; cells: { row: number; value: string }[] }
  >();

  if (
    plan === undefined ||
    currentMapping(reviewed)?.confirmed !== true ||
    !stillFits(reviewed, plan.mapping) ||
    fileOf(plan) !== row.file_id
  ) {
    return [];
  }

  for (const { content } of plan.rows.values()) {
    const group = content.option_groups?.[column];

    const cell = (content.file_cells ?? content.cells)?.find(
      (item) => item.column === column,
    );

    if (group && cell?.field && cell.value !== "") {
      const known = groups.get(group) ?? { field: cell.field, cells: [] };

      known.cells.push({ row: content.ordinal, value: cell.value });
      groups.set(group, known);
    }
  }

  const choices = choicesOf(reviewed);

  return [...groups].flatMap(([group, { field, cells }]) => {
    const [first] = cells;

    const choice = choices.find(
      (item) => item.column === column && item.group === group,
    );

    return first === undefined
      ? []
      : [
          {
            field,
            group,
            cells,
            first,
            decided: choice !== undefined,
            optionId: choice?.optionId ?? null,
          },
        ];
  });
}

export function optionPage(reviewed: Reviewed, args: Arguments): Json {
  const search = z.string().nullish().parse(args.p_search)?.toLowerCase();
  const trimmedSearch = search?.trim();
  const after = z.number().parse(args.p_after_row);

  const spellingAfter = Math.max(
    0,
    z.number().nullish().parse(args.p_spelling_after) ?? 0,
  );

  return {
    outcome: "found",
    revision: reviewed.row.revision,
    tenant_id: reviewed.row.tenant_id,
    values: grouped(reviewed, z.number().parse(args.p_column))
      .filter(
        ({ first, cells }) =>
          first.row > after &&
          (!search ||
            cells.some(({ value }) => value.toLowerCase().includes(search))),
      )
      .slice(0, z.number().parse(args.p_limit))
      .map(({ first, field, cells, decided, optionId }) => {
        const spellings = new Set(
          cells.map(({ value }) => withoutSpaces(value)),
        );

        spellings.delete(withoutSpaces(first.value));
        const all = [...spellings];

        const ordered = search
          ? [
              ...all.filter((value) => value.toLowerCase() === trimmedSearch),
              ...all.filter(
                (value) =>
                  value.toLowerCase() !== trimmedSearch &&
                  value.toLowerCase().includes(search),
              ),
              ...all.filter((value) => !value.toLowerCase().includes(search)),
            ]
          : all;

        return {
          row: first.row,
          source: first.value,
          field,
          rows: cells.length,
          decided,
          optionId,
          other_spellings: spellings.size,
          spellings: ordered.slice(spellingAfter, spellingAfter + 100),
        };
      }),
  };
}

export function withChoice(
  reviewed: Reviewed,
  args: Arguments,
): JsonObject | undefined {
  const column = z.number().parse(args.p_column);
  const optionId = z.string().nullable().parse(args.p_option_id);
  const mapping = currentMapping(reviewed);

  const known = grouped(reviewed, column).find(({ cells }) =>
    cells.some(({ row }) => row === args.p_row),
  );

  const source = known?.cells.find(({ row }) => row === args.p_row)?.value;

  if (known === undefined || source === undefined || mapping === undefined) {
    return undefined;
  }

  if (known.decided && known.optionId === optionId) {
    return mapping;
  }

  const { field, group } = known;

  return {
    ...mapping,
    base: baseOf(mapping),
    version: reviewed.mappings.length + 1,
    choice: { column, field, group, source, optionId },
  };
}

export function optionChoices(mapped: Mapped) {
  const groups = new Map<
    number,
    {
      column: number;
      field: string;
      choices: { source: string; optionId: string | null }[];
    }
  >();

  for (const { column, field, source, optionId } of choicesOf(mapped)) {
    const group = groups.get(column) ?? { column, field, choices: [] };

    if (source !== undefined) {
      group.choices.push({ source, optionId });
      groups.set(column, group);
    }
  }

  return [...groups.values()];
}

export function rememberedChoice(
  { versions }: RememberedMapping,
  mapped: MappedImport,
  next: JsonObject,
): RememberedVersion | undefined {
  const choice = choiceSchema.parse(next.choice);

  const from = versions.findLast(
    ({ importId, mapping }) =>
      importId === mapped.row.id && stillFits(mapped, mapping),
  );

  if (
    from === undefined ||
    (choice.source?.length ?? 0) > LONGEST_CODE ||
    (choice.optionId === null &&
      !versions.some(
        ({ choice: known }) =>
          known !== undefined &&
          known.optionId !== null &&
          isSameGroup(known, choice),
      ))
  ) {
    return undefined;
  }

  const { source, ...ended } = choice;

  return {
    ...from,
    version: versions.length + 1,
    parent: from.version,
    mapping: z.number().parse(next.version),
    choice: choice.optionId === null ? ended : { ...ended, source },
  };
}

export function rememberedColumns(
  known: RememberedMapping | undefined,
  { row, mappings }: MappedImport,
  given: Pick<RememberedVersion, "mapping"> & {
    readonly columns: Json;
    readonly offer?: { readonly id: string; readonly version: number };
  },
): RememberedVersion | undefined {
  const versions = known?.versions ?? [];
  const last = versions.at(-1);
  const columns = columnsSchema.parse(given.columns);
  const sent = columns.map(({ field }) => field);

  if (
    given.offer !== undefined &&
    (known === undefined ||
      known.sourceId !== row.source_namespace_id ||
      given.offer.id !== known.id ||
      given.offer.version !== last?.version ||
      sent.some(
        (field, index) => field !== null && field !== last.fields[index],
      ))
  ) {
    return undefined;
  }

  const current = currentMapping({ row, mappings });

  const before = versions.findLast(({ importId, file, mapping, choice }) => {
    const earlier = mappings[mapping - 1];

    return (
      importId === row.id &&
      file === row.file_id &&
      choice === undefined &&
      current !== undefined &&
      earlier !== undefined &&
      isReadAs(earlier, current)
    );
  });

  const unanswered = columns.map(({ field, empty, reason }, index) => {
    const earlier = last?.fields[index] ?? null;

    return field === null &&
      (empty === true || reason === "cannot_edit") &&
      !sent.includes(earlier)
      ? earlier
      : field;
  });

  return {
    version: versions.length + 1,
    parent: given.offer?.version ?? before?.parent ?? 0,
    importId: row.id,
    mapping: given.mapping,
    file: row.file_id,
    fields: unanswered,
  };
}

export const choicesUpTo = (
  { versions }: RememberedMapping,
  parent: number,
): Json =>
  versions
    .slice(0, parent)
    .flatMap(({ choice }) =>
      choice === undefined ? [] : [z.json().parse(choice)],
    );
