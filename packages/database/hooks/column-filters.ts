import { z } from "zod";

import type { ColumnFiltersState } from "@tanstack/react-table";

const textFilterSchema = z.string();

const listFilterSchema = z.array(z.coerce.string());

export function readTextFilter(
  columnFilters: ColumnFiltersState,
  id: string,
): string | undefined {
  const parsed = textFilterSchema.safeParse(
    columnFilters.find((filter) => filter.id === id)?.value,
  );

  return parsed.success ? parsed.data : undefined;
}

export function readListFilter(
  columnFilters: ColumnFiltersState,
  id: string,
): string[] {
  const parsed = listFilterSchema.safeParse(
    columnFilters.find((filter) => filter.id === id)?.value,
  );

  return parsed.success ? parsed.data : [];
}
