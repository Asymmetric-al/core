import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import type { Arguments } from "../issue-2552/harness";
import type { Reviewed } from "./memory-plan";

const selected = z.object({
  column: z.number(),
  field: z.string(),
  group: z.string(),
  source: z.string(),
  optionId: z.string().nullable(),
});

const choices = z.array(selected).default([]);

function grouped({ row, plans, mappings }: Reviewed, column: number) {
  const plan = plans.get(row.reviewed_plan_revision ?? 0);
  const mapping = mappings[(row.mapping_version ?? 0) - 1];

  const groups = new Map<
    string,
    { field: string; row: number; source: string; variants: string[] }
  >();

  if (
    !plan ||
    plan.mapping === null ||
    !mapping ||
    (mapping.base ?? mapping.version) !== plan.mapping
  ) {
    return [];
  }

  for (const { content } of plan.rows.values()) {
    const group = content.option_groups?.[column];

    const cell = (content.file_cells ?? content.cells)?.find(
      (item) => item.column === column,
    );

    if (group && cell?.field && cell.value !== "") {
      const known = groups.get(group) ?? {
        field: cell.field,
        row: content.ordinal,
        source: cell.value,
        variants: [],
      };

      known.variants.push(cell.value);
      groups.set(group, known);
    }
  }

  const decisions = choices.parse(mapping.choices);

  return [...groups].map(([group, value]) => {
    const choice = decisions.find(
      (item) => item.column === column && item.group === group,
    );

    return {
      ...value,
      group,
      decided: choice !== undefined,
      optionId: choice?.optionId ?? null,
    };
  });
}

export function optionPage(reviewed: Reviewed, args: Arguments): Json {
  const search = z.string().nullish().parse(args.p_search)?.toLowerCase();
  const after = z.number().parse(args.p_after_row);

  return {
    outcome: "found",
    revision: reviewed.row.revision,
    tenant_id: reviewed.row.tenant_id,
    values: grouped(reviewed, z.number().parse(args.p_column))
      .filter(
        ({ row, variants }) =>
          row > after &&
          (!search || variants.some((v) => v.toLowerCase().includes(search))),
      )
      .slice(0, z.number().parse(args.p_limit))
      .map(({ row, source, field, variants, decided, optionId }) => ({
        row,
        source,
        field,
        rows: variants.length,
        decided,
        optionId,
      })),
  };
}

export function withChoice(
  reviewed: Reviewed,
  args: Arguments,
): JsonObject | undefined {
  const column = z.number().parse(args.p_column);
  const optionId = z.string().nullable().parse(args.p_option_id);
  const value = grouped(reviewed, column).find(({ row }) => row === args.p_row);
  const mapping = reviewed.mappings[(reviewed.row.mapping_version ?? 0) - 1];

  if (!value || !mapping) {
    return undefined;
  }

  if (value.decided && value.optionId === optionId) {
    return mapping;
  }

  const { field, group, source } = value;

  return {
    ...mapping,
    base: mapping.base ?? mapping.version,
    version: reviewed.mappings.length + 1,
    choices: [
      ...choices
        .parse(mapping.choices)
        .filter((item) => item.column !== column || item.group !== group),
      { column, field, group, source, optionId },
    ],
  };
}

export function optionChoices(mapping: JsonObject | undefined) {
  const groups = new Map<
    number,
    {
      column: number;
      field: string;
      choices: { source: string; optionId: string | null }[];
    }
  >();

  for (const { column, field, source, optionId } of choices.parse(
    mapping?.choices,
  )) {
    const group = groups.get(column) ?? { column, field, choices: [] };
    group.choices.push({ source, optionId });
    groups.set(column, group);
  }

  return [...groups.values()];
}
