import { isDeepStrictEqual } from "node:util";

import { describe, expect, it } from "vitest";

import {
  codeOf,
  membersOf,
  profileWith,
  read,
  row,
  text,
  workbook,
} from "./harness";
import type { Fixture } from "./harness";
import { zip } from "./zip-fixture";

const SECONDS = 60_000;

const fixture: Fixture = {
  sheets: [
    {
      rows: `${row(1, text("A1", "Name"), text("B1", "Date"))}${row(2, '<c r="A2" t="s"><v>0</v></c>', '<c r="B2" s="1"><v>45322</v></c>')}${row(3, '<c r="A3" t="str"><f>A2</f><v>Ada</v></c>')}`,
      after: '<mergeCells><mergeCell ref="A4:B4"/></mergeCells>',
    },
    { name: "Other", state: "hidden", rows: row(1, text("A1", "x")) },
  ],
  strings: "<si><r><t>A</t></r><r><t>da</t></r></si>",
  styles: '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>',
};

function numbersFrom(seed: number) {
  let state = seed;

  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;

    return Math.floor((state / 2 ** 32) * below);
  };
}

function damaged(bytes: Buffer, pick: (below: number) => number): Buffer {
  const copy = Buffer.from(bytes);
  const at = pick(copy.length);
  const length = 1 + pick(16);
  const from = pick(copy.length);

  switch (pick(4)) {
    case 0: {
      copy[at] = (copy[at] ?? 0) ^ (1 << pick(8));

      return copy;
    }

    case 1: {
      return Buffer.concat([copy.subarray(0, at), copy.subarray(at + length)]);
    }

    case 2: {
      return Buffer.concat([
        copy.subarray(0, at),
        copy.subarray(from, from + length),
        copy.subarray(at),
      ]);
    }

    default: {
      copy.fill(pick(256), at, Math.min(copy.length, at + length));

      return copy;
    }
  }
}

describe("#2087 damaged files", () => {
  it(
    "reads a damaged archive exactly as the whole one, or refuses it",
    async () => {
      const bytes = workbook(fixture);
      const whole = await read(bytes);
      const pick = numbersFrom(2087);
      const codes = new Map<string, number>();
      const different: number[] = [];

      expect(whole.code).toBe("read");

      for (let round = 0; round < 3000; round += 1) {
        const reading = await read(damaged(bytes, pick));

        if (reading.code === "read" && !isDeepStrictEqual(reading, whole)) {
          different.push(round);
        }

        codes.set(reading.code, (codes.get(reading.code) ?? 0) + 1);
      }

      expect(different).toEqual([]);
      expect(codes.get("archive_damaged")).toBeGreaterThan(500);
      expect(codes.size).toBeGreaterThan(4);
    },
    SECONDS,
  );

  it(
    "reads or refuses damaged XML inside a sound archive, and never fails",
    async () => {
      const members = membersOf(fixture);
      const pick = numbersFrom(6000);
      const codes = new Set<string>();

      const profile = profileWith(
        { maxSlots: 50, maxCellBytes: 200 },
        { maxHeldBytes: 20_000 },
      );

      for (let round = 0; round < 3000; round += 1) {
        const hit = pick(members.length);

        codes.add(
          await codeOf(
            zip(
              members.map(({ path, content }, index) => ({
                path,
                content:
                  index === hit ? damaged(Buffer.from(content), pick) : content,
                stored: true,
              })),
            ),
            profile,
          ),
        );
      }

      expect([...codes]).toEqual(
        expect.arrayContaining([
          "read",
          "workbook_damaged",
          "encoding_unknown",
        ]),
      );
    },
    SECONDS,
  );
});
