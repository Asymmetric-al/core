export interface FoundRows {
  readonly count: number;
  readonly rows: readonly number[];
}

export interface IdFindings {
  readonly padded?: FoundRows | undefined;
  readonly scientific: FoundRows | null;
  readonly decimal: FoundRows | null;
  readonly lostZeros: (FoundRows & { readonly length: number }) | null;
}

const NAMED_ROWS = 5;

const LONGEST_ID = 60;

const SCIENTIFIC_NOTATION = /^[+-]?\d+(?:[.,]\d+e[+-]?|e[+-])\d+$/iu;

const DECIMAL_ID = /^\d+\.0+$/u;

const ONLY_DIGITS = /^\d+$/u;

export const isScientific = (cell: string): boolean =>
  SCIENTIFIC_NOTATION.test(cell.trim());

const USABLE_ID = /^(?!\s)[^\p{Cc}]{1,200}(?<!\s)$/u;

export const isUsableId = (id: string): boolean => USABLE_ID.test(id);

const startsWithZero = (typed: string) =>
  typed.startsWith("0") && /[1-9]/u.test(typed);

export const lostLeadingZeros = (cell: string, length: number): boolean => {
  const typed = cell.trim();

  return typed.length < length && ONLY_DIGITS.test(typed);
};

export function createRowNames() {
  const rows: number[] = [];
  let count = 0;

  return {
    add(row: number): void {
      count += 1;

      if (rows.length < NAMED_ROWS) {
        rows.push(row);
      }
    },
    found: (): FoundRows | null =>
      count === 0 ? null : { count, rows: [...rows] },
  };
}

export function createIdFindings() {
  const padded = createRowNames();
  const scientific = createRowNames();
  const decimal = createRowNames();
  const byLength = new Map<number, ReturnType<typeof createRowNames>>();
  const zeroLengths = new Set<number>();
  let isAllDecimal = true;

  return {
    add(cell: string, row: number, hasPadding = false): void {
      const typed = cell.trim();
      isAllDecimal &&= DECIMAL_ID.test(typed);

      if (isAllDecimal) {
        decimal.add(row);
      }

      if (hasPadding) {
        padded.add(row);

        return;
      }

      if (typed.length > LONGEST_ID) {
        return;
      }

      if (isScientific(typed)) {
        scientific.add(row);
      } else if (ONLY_DIGITS.test(typed)) {
        const names = byLength.get(typed.length) ?? createRowNames();
        names.add(row);
        byLength.set(typed.length, names);

        if (startsWithZero(typed)) {
          zeroLengths.add(typed.length);
        }
      }
    },

    found(): IdFindings {
      const paddedRows = padded.found();
      const [length = 0, ...others] = zeroLengths;

      const shorter = [...byLength].flatMap(([digits, names]) => {
        const found = names.found();

        return others.length > 0 || digits >= length || found === null
          ? []
          : [found];
      });

      const rows = shorter.flatMap(({ rows: named }) => named);
      let count = 0;

      for (const found of shorter) {
        count += found.count;
      }

      return {
        ...(paddedRows && { padded: paddedRows }),
        scientific: scientific.found(),
        decimal: isAllDecimal ? decimal.found() : null,
        lostZeros:
          shorter.length === 0
            ? null
            : {
                length,
                count,
                rows: rows
                  .sort((left, right) => left - right)
                  .slice(0, NAMED_ROWS),
              },
      };
    },
  };
}
