import { doubtOf, inDoubtFor } from "./column";
import type { ColumnFindings, ColumnRules } from "./column";
import { refusedHeader } from "./headers";
import type { IdentifierHeader } from "./headers";
import type { NameNearby } from "./rows";
import { traitsOf, couldHold } from "./traits";

export interface Protection {
  readonly isOn: boolean;
  readonly columns: ReadonlyMap<number, readonly IdentifierHeader[]>;
}

export function protectionOf(
  {
    columns,
    nameOutside = false,
  }: {
    readonly columns: readonly {
      readonly ordinal: number;
      readonly header: string;
      readonly named?: NameNearby | undefined;
    }[];
    readonly nameOutside?: boolean | undefined;
  },
  foundIn: (column: number) => ColumnFindings,
  rulesOf: (column: number) => ColumnRules | undefined,
): Protection {
  const kept = new Map<number, readonly IdentifierHeader[]>();

  for (const { ordinal, header, named } of columns) {
    const refused = refusedHeader(header);

    const doubt = doubtOf(
      inDoubtFor(foundIn(ordinal), named),
      rulesOf(ordinal),
    );

    if (refused !== undefined) {
      kept.set(ordinal, [refused]);
    } else if (doubt !== undefined) {
      kept.set(
        ordinal,
        doubt.named === undefined
          ? []
          : [doubt.named.identifier, ...doubt.kinds],
      );
    }
  }

  return { isOn: nameOutside || kept.size > 0, columns: kept };
}

export const linesUp = (
  cells: readonly string[],
  width: number,
  { isOn, columns }: Protection,
): boolean =>
  !isOn ||
  (cells.length === width &&
    [...columns].every(([column, kinds]) =>
      couldHold(kinds, traitsOf(cells[column - 1] ?? "")),
    ));

export function createRowTraits() {
  const widths = new Set<number>();
  const traits = new Map<number, Set<number>>();
  let isMalformed = false;

  return {
    add(
      rows: readonly {
        readonly cells: readonly string[];
        readonly malformedColumns: readonly number[];
      }[],
    ): void {
      for (const { cells, malformedColumns } of rows) {
        isMalformed ||= malformedColumns.length > 0;
        widths.add(cells.length);

        for (const [index, cell] of cells.entries()) {
          const known = traits.get(index + 1) ?? new Set();
          known.add(traitsOf(cell));
          traits.set(index + 1, known);
        }
      }
    },

    lineUp: (width: number, { isOn, columns }: Protection): boolean =>
      !isOn ||
      (!isMalformed &&
        [...widths].every((found) => found === width) &&
        [...columns].every(([column, kinds]) =>
          [...(traits.get(column) ?? [])].every((found) =>
            couldHold(kinds, found),
          ),
        )),
  };
}
