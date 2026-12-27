"use client";

import { DataTableBody, DataTableBodyWithUrl } from "./data-table-body";

import type { DataTableBodyShellProps } from "./data-table-body";
import type { RowData } from "./tanstack";
import type { DataTableUrlStateConfig } from "./types";

type DataTableProps<TData extends RowData> = DataTableBodyShellProps<TData> & {
  urlState?: DataTableUrlStateConfig | boolean;
};

function resolveUrlState(
  urlState: DataTableUrlStateConfig | boolean | undefined,
): DataTableUrlStateConfig | undefined {
  if (urlState === true) {
    return {};
  }

  return urlState === false ? undefined : urlState;
}

export function DataTable<TData extends RowData>({
  urlState,
  ...rest
}: DataTableProps<TData>) {
  const resolvedUrlState = resolveUrlState(urlState);

  if (resolvedUrlState) {
    return <DataTableBodyWithUrl {...rest} urlState={resolvedUrlState} />;
  }

  return <DataTableBody {...rest} />;
}

export { DataTable as default };
