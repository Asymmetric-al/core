import type { ImportFileAccepted } from "@asym/lib/import/profiles";
import type { ImportRowGroup } from "@asym/lib/import/text";

import { createHeaderReads } from "./header-reads";
import type { HeaderRead } from "./header-reads";

export type Read<Value, Code extends string> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly code: Code };

export interface RowFacts {
  readonly rowCount: number;
  readonly columnEnds: readonly number[];
  readonly headerReads: readonly HeaderRead[];
}

interface Reading {
  readonly accepted: ImportFileAccepted;
  readonly uploadId?: string | undefined;
  readonly keep?: (() => Promise<void>) | undefined;
  readonly seen?: (cell: string) => void;
}

export async function readRowFacts<
  Group extends ImportRowGroup,
  Code extends string,
>(
  groups: AsyncIterable<Read<Group, Code>>,
  { accepted, keep, seen, uploadId }: Reading,
): Promise<
  Read<
    RowFacts & {
      readonly end: Extract<Group, { readonly kind: "end" }>["text"];
      readonly offered: readonly (readonly string[])[];
    },
    Code | "columns_unresolved" | "first_rows_too_large" | "rows_exceeded"
  >
> {
  const columnEnds: number[] = [];
  const headers = createHeaderReads(accepted, uploadId);

  const isEnd = (
    group: Group,
  ): group is Extract<Group, { readonly kind: "end" }> => group.kind === "end";

  for await (const read of groups) {
    if (!read.ok) {
      return read;
    }

    const group = read.value;

    if (isEnd(group)) {
      const { rowCount } = group.text;
      const foundHeaders = await headers.found(rowCount, columnEnds, keep);

      if (!foundHeaders.ok) {
        return foundHeaders;
      }

      const headerReads = foundHeaders.value;

      if (
        headerReads.some(
          (header) => "code" in header && header.code === "file_over_limits",
        ) &&
        !headerReads.some(
          (header) => "rowCount" in header && header.rowCount > 0,
        )
      ) {
        return { ok: false, code: "rows_exceeded" };
      }

      return {
        ok: true,
        value: {
          end: group.text,
          rowCount,
          columnEnds,
          headerReads,
          offered: headers.offered(),
        },
      };
    }

    const rows = group.kind === "rows" ? group.rows : [];

    headers.add(rows);

    for (const { ordinal, cells } of rows) {
      for (const [index, cell] of cells.entries()) {
        if (cell.trim() === "") {
          continue;
        }

        while (columnEnds.length <= index) {
          columnEnds.push(0);
        }

        columnEnds[index] = ordinal;
        seen?.(cell);
      }
    }
  }

  return { ok: false, code: "columns_unresolved" };
}
