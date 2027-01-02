import { describe, expect, it } from "vitest";

import type { AuditorExportFault } from "../../../../../packages/api/src/admin/accounting/auditor-export-answer";
import { readBack, wholeOf } from "./auditor-export-reader";
import {
  GENERAL,
  NASTY,
  OTHER,
  exportOf,
  withMorePages,
  yearOf,
} from "./auditor-export-year";
import type { Asked, HeldYear } from "./auditor-export-year";

async function madeOf(held: HeldYear, onAsked?: (asked: Asked) => void) {
  const answer = await exportOf(held, onAsked);

  if (answer.outcome !== "made") {
    throw new Error(`Expected an auditor export, got ${answer.outcome}`);
  }

  return answer;
}

const first = <Row>(rows: readonly Row[]): Row => {
  const [row] = rows;

  if (row === undefined) {
    throw new Error("Expected a row");
  }

  return row;
};

describe("the auditor's file of a closed year", () => {
  it("has the bytes it had when this format was agreed on", async () => {
    const { sha256, size, fileName } = await madeOf(yearOf());

    expect({ sha256, size, fileName }).toStrictEqual({
      sha256:
        "0bb854e75ff4ecde3e7c1c8921446f45781b9150e845b87f54b4b03ae3d78819",
      size: 26_343,
      fileName: "auditor-export-2031-01-01-to-2031-12-31-close-24.zip",
    });
  });

  it("names the separate regional download without putting its amounts in the ZIP", async () => {
    const { files, manifest } = readBack(
      await wholeOf((await madeOf(yearOf())).bytes()),
    );

    expect(files["regions.csv"]).toBeUndefined();
    const regionalName = "regions-2031-01-01-to-2031-12-31-close-24.csv";
    expect(manifest).toMatchObject({ separate_file: { name: regionalName } });
    expect(files[regionalName]).toBeUndefined();
    expect(manifest.files.map((file) => file.name)).not.toContain(regionalName);
    expect(JSON.stringify(manifest.separate_file)).toContain(
      "where a worker lives",
    );
    expect(manifest.files.map(({ name }) => name)).not.toContain("regions.csv");
  });

  it("is the same in whatever order the database answers its lists", async () => {
    const usual = await madeOf(yearOf());
    const held = yearOf();
    held.lists.accounts.reverse();
    held.lists.funds.reverse();
    held.lists.figures.reverse();
    held.year.roles.reverse();
    held.lists.next_year.reverse();

    const turned = await madeOf(held);

    expect(turned.sha256).toBe(usual.sha256);
  });

  it("is the same however many rows the database gives at a time", async () => {
    const usual = await madeOf(yearOf());
    const asked: (readonly [string, number | null])[] = [];

    const cut = await madeOf(
      { ...yearOf(), rowsInAPage: 2 },
      ({ p_part: part, p_after_ordinal: after }) => {
        asked.push([part, after]);
      },
    );

    expect(cut.sha256).toBe(usual.sha256);
    expect(asked.filter(([part]) => part === "accounts")).toStrictEqual([
      ["accounts", 0],
      ["accounts", 2],
      ["accounts", 4],
    ]);
  });

  it("holds text that a spreadsheet would run as text, and every other character as it was", async () => {
    const { files, manifest } = readBack(
      await wholeOf((await madeOf(yearOf())).bytes()),
    );

    const cellsIn = (name: string, column: string) =>
      (files[name] ?? []).map((row) => row[column]);

    expect(cellsIn("entries.csv", "reason")).toStrictEqual([
      NASTY.giftReason,
      "'-2+3",
    ]);
    expect(first(cellsIn("accounts.csv", "account_name"))).toBe("'+Bank, main");
    expect(first(cellsIn("funds.csv", "fund_name"))).toBe('\'@General "A"');
    expect(cellsIn("periods.csv", "changed_by_name")).toStrictEqual([
      "'\tRuth",
    ]);
    expect(cellsIn("evidence-files.csv", "label")).toStrictEqual(["'\r\n=1+1"]);
    expect(new Set(cellsIn("policy.csv", "reason"))).toStrictEqual(
      new Set(["' =1+1"]),
    );
    expect(manifest.legal_entity).toStrictEqual({
      id: "00000001-0000-4000-8000-000000000001",
      name: NASTY.entity,
      legal_name: null,
    });
    expect(cellsIn("entries.csv", "posted_at")).toStrictEqual([
      "2031-03-04T09:00:00.000000Z",
      "2031-05-06T09:00:00.000000Z",
    ]);
  });

  it("says each choice of the policy in a row of its own", async () => {
    const { files } = readBack(await wholeOf((await madeOf(yearOf())).bytes()));

    expect(
      (files["policy.csv"] ?? []).map(({ choice, answer }) => [choice, answer]),
    ).toStrictEqual([
      ["above_cents", "5000"],
      ["asks_two", "no"],
      ["method", "accrual"],
      ["months[1]", "january"],
      ["months[2].extra", "yes"],
      ["none_said", ""],
    ]);
  });

  it("reads a page of lines only when the one before was taken", async () => {
    const asked: string[] = [];
    const linesAsked = () => asked.filter((part) => part === "lines").length;

    const answer = await madeOf(
      withMorePages(yearOf(), 20),
      ({ p_part: part }) => {
        asked.push(part);
      },
    );

    expect(linesAsked()).toBe(44);

    const chunks = answer.bytes();
    let taken = 0;

    while (linesAsked() === 44) {
      await chunks.next();
      taken += 1;
    }

    expect(taken).toBeGreaterThan(22);
    expect(linesAsked()).toBe(45);
    await chunks.next();
    await chunks.next();
    expect(linesAsked()).toBeLessThanOrEqual(47);
  });

  it("never ends as a whole file when what is read changes while it is sent", async () => {
    const held = yearOf();
    const answer = await madeOf(held);
    const line = first(first(held.lines));
    const sent: Uint8Array[] = [];
    line.debit = 999;

    const take = async () => {
      for await (const chunk of answer.bytes()) {
        sent.push(chunk);
      }
    };

    await expect(take()).rejects.toThrow(
      "lines.csv changed while it was written",
    );
    expect(sent.length).toBeGreaterThan(1);
    expect(() => readBack(Buffer.concat(sent))).toThrow("BadZipFile");
  });

  describe("isn't made when the books don't add up:", () => {
    const FAULTS: Record<AuditorExportFault, (held: HeldYear) => void> = {
      entries_differ: ({ entries }) => {
        first(first(entries)).amount += 1;
      },
      lines_differ: ({ lists }) => {
        const bank = first(lists.figures);
        bank.debits += 1;
        bank.credits += 1;
      },
      funds_unbalanced: ({ lists, lines }) => {
        for (const one of [...lists.figures, ...lists.next_year]) {
          if (one.account_id === "00000002-0000-4000-8000-000000000003") {
            one.fund_id = OTHER;
          }
        }

        for (const one of lines.flat()) {
          if (one.account_id === "00000002-0000-4000-8000-000000000003") {
            one.fund_id = OTHER;
          }
        }

        const held = first(lists.restrictions);
        lists.restrictions = [
          { ...held, added: 0 },
          { ...held, fund_id: OTHER, before: 0, released: 0 },
        ];
      },
      next_year_differs: ({ lists }) => {
        first(lists.next_year).before += 1;
      },
      restrictions_differ: ({ lists }) => {
        first(lists.restrictions).added -= 1;
      },
      regions_differ: ({ lists }) => {
        first(lists.regions).debits += 1;
      },
    };

    it.each(Object.entries(FAULTS))("%s", async (fault, plant) => {
      const held = yearOf();
      plant(held);

      await expect(exportOf(held)).resolves.toStrictEqual({
        outcome: "unproven",
        faults: [fault],
      });
    });

    it("refuses two entries that cancel each other's seven dollar differences between Funds", async () => {
      const held = yearOf();
      const bank = first(held.lists.figures);
      const sample = first(first(held.lines));

      for (const flip of [false, true]) {
        const id = crypto.randomUUID();
        held.entries.push([{ ...first(first(held.entries)), id, amount: 700 }]);
        held.lines.push(
          [GENERAL, OTHER].map((fund, index) => {
            const debit = flip === (index === 1);

            return {
              ...sample,
              entry_id: id,
              ordinal: index + 1,
              fund_id: fund,
              debit: debit ? 700 : null,
              credit: debit ? null : 700,
            };
          }),
        );
      }

      bank.debits += 700;
      bank.credits += 700;
      held.lists.figures.push({
        ...bank,
        fund_id: OTHER,
        before: 0,
        debits: 700,
        credits: 700,
      });
      await expect(exportOf(held)).resolves.toStrictEqual({
        outcome: "unproven",
        faults: ["funds_unbalanced"],
      });
    });

    it("detects a move of three dollars from Europe to South Asia with the same grand total", async () => {
      const held = yearOf();

      const placed = first(
        held.lines.flat().filter(({ region }) => region === "europe"),
      );

      placed.region = "south_asia";
      await expect(exportOf(held)).resolves.toStrictEqual({
        outcome: "unproven",
        faults: ["regions_differ"],
      });
    });

    it("an entry whose own sides differ", async () => {
      const held = yearOf();
      const line = first(first(held.lines));
      line.debit = 999;
      const bank = first(held.lists.figures);
      bank.debits = 999;
      first(held.lists.next_year).before = 1199;

      await expect(exportOf(held)).resolves.toStrictEqual({
        outcome: "unproven",
        faults: ["entries_differ", "funds_unbalanced"],
      });
      expect(line.fund_id).toBe(GENERAL);
    });
  });
});
