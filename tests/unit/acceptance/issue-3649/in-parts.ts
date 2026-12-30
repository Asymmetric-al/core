import { expect } from "vitest";

import {
  proposeSeparator,
  proposeSeparatorInParts,
  readText,
  readTextInParts,
} from "@asym/lib/import/text";
import type {
  ImportTargetProfile,
  ImportText,
  ImportTextOptions,
  ImportTextResult,
  ImportTextRow,
  ImportTextSource,
} from "@asym/lib/import/text";

export const BLOCK = 65_536;

const LARGER_THAN_THE_FILE = Number.MAX_SAFE_INTEGER;

export const PART_SIZES = [1, 2, 3, 7, 64, LARGER_THAN_THE_FILE];

const SMALL_FILE = 200;

export interface Source {
  readonly parts: AsyncIterable<Uint8Array>;
  readonly taken: () => number;
  readonly closed: () => number;
}

export function sourceOfParts(nextPart: () => Uint8Array | undefined): Source {
  let taken = 0;
  let closed = 0;

  return {
    parts: {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const value = nextPart();

          if (value === undefined) {
            return Promise.resolve({ done: true, value });
          }

          taken += value.length;

          return Promise.resolve({ done: false, value });
        },
        return: () => {
          closed += 1;

          return Promise.resolve({ done: true, value: undefined });
        },
      }),
    },
    taken: () => taken,
    closed: () => closed,
  };
}

export function split(bytes: Uint8Array, size: number): Source {
  let offset = 0;

  return sourceOfParts(() => {
    const part = bytes.slice(offset, offset + size);

    offset += part.length;

    return part.length === 0 ? undefined : part;
  });
}

export async function collect(
  { bytes, ...source }: ImportTextSource,
  options: ImportTextOptions,
  profile: ImportTargetProfile,
  size: number,
): Promise<ImportTextResult<ImportText>> {
  const { parts } = split(bytes, size);
  const rows: ImportTextRow[] = [];

  for await (const result of readTextInParts(
    { ...source, parts },
    options,
    profile,
  )) {
    if (!result.ok) {
      return result;
    }

    if (result.value.kind === "end") {
      const { rowCount, ...text } = result.value.text;

      expect(rowCount).toBe(rows.length);

      return { ok: true, value: { ...text, rows } };
    }

    expect(result.value.rows.length).toBeGreaterThan(0);
    rows.push(...result.value.rows);
  }

  throw new Error("The reader stopped without an end or a refusal");
}

function markLength([first, second]: Uint8Array): number {
  if (first === 0xef && second === 0xbb) {
    return 3;
  }

  return (first === 0xff && second === 0xfe) ||
    (first === 0xfe && second === 0xff)
    ? 2
    : 0;
}

function lineEndOf(bytes: Uint8Array): readonly number[] {
  if (markLength(bytes) !== 2) {
    return [0x0a];
  }

  return bytes[0] === 0xff ? [0x0a, 0] : [0, 0x0a];
}

function withBlankLines(bytes: Uint8Array, count: number): Uint8Array {
  const mark = markLength(bytes);
  const lineEnd = lineEndOf(bytes);
  const padded = new Uint8Array(bytes.length + count * lineEnd.length);

  padded.set(bytes.subarray(0, mark));

  for (let index = 0; index < count * lineEnd.length; index += 1) {
    padded[mark + index] = lineEnd[index % lineEnd.length] ?? 0;
  }

  padded.set(bytes.subarray(mark), mark + count * lineEnd.length);

  return padded;
}

function movedDown(
  result: ImportTextResult<ImportText>,
  lines: number,
): ImportTextResult<ImportText> {
  if (!result.ok) {
    return result;
  }

  const { value } = result;

  return {
    ok: true,
    value: {
      ...value,
      headerRow: value.headerRow === 0 ? 0 : value.headerRow + lines,
      rows: value.rows.map((row) => ({ ...row, ordinal: row.ordinal + lines })),
    },
  };
}

function expectSameAcrossEveryBlockEdge(
  source: ImportTextSource,
  options: ImportTextOptions,
  profile: ImportTargetProfile,
  whole: ImportTextResult<ImportText>,
) {
  const { bytes } = source;
  const mark = markLength(bytes);
  const width = lineEndOf(bytes).length;

  for (let before = 0; before <= bytes.length - mark; before += width) {
    const lines = (BLOCK - mark - before) / width;

    const moved = readText(
      { ...source, bytes: withBlankLines(bytes, lines) },
      {
        ...options,
        headerRow: options.headerRow === 0 ? 0 : options.headerRow + lines,
      },
      profile,
    );

    expect(moved, `edge after byte ${mark + before}`).toEqual(
      movedDown(whole, lines),
    );
  }
}

export function recordedReader() {
  const reads: Parameters<typeof readText>[] = [];
  const proposals: Parameters<typeof proposeSeparator>[] = [];

  return {
    readText: (...given: Parameters<typeof readText>) => {
      const result = readText(...given);

      reads.push(given);

      return result;
    },
    proposeSeparator: (...given: Parameters<typeof proposeSeparator>) => {
      proposals.push(given);

      return proposeSeparator(...given);
    },
    expectSameInParts: async () => {
      for (const [source, options, profile] of reads.splice(0)) {
        const whole = readText(source, options, profile);

        for (const size of PART_SIZES) {
          const inParts = await collect(source, options, profile, size);

          expect(inParts, `parts of ${size}`).toEqual(whole);
        }

        if (source.bytes.length <= SMALL_FILE) {
          expectSameAcrossEveryBlockEdge(source, options, profile, whole);
        }
      }

      for (const [source, options] of proposals.splice(0)) {
        const whole = proposeSeparator(source, options);

        for (const size of PART_SIZES) {
          const { parts } = split(source.bytes, size);

          expect(
            await proposeSeparatorInParts({ parts }, options),
            `parts of ${size}`,
          ).toEqual(whole);
        }
      }
    },
  };
}
