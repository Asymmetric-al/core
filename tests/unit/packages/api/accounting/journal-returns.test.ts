import { describe, expect, it } from "vitest";

import {
  QUICKBOOKS_LIMITS,
  XERO_LIMITS,
} from "../../../../../packages/api/src/admin/accounting/journal-limits";
import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  WATER,
  arrived,
  cameBack,
  classOf,
  compiled,
  credit,
  debit,
  effect,
  gift,
  only,
  quickBooks,
  release,
  xero,
} from "./journal-fixture";

import type { CompiledJournal } from "../../../../../packages/api/src/admin/accounting/journal-entry";
import type { JournalEffect } from "../../../../../packages/api/src/admin/accounting/journal-input";

const shown = ({ date, lines }: CompiledJournal) => [
  date,
  ...lines.map(({ cents, role, side }) => [side, role, cents]),
];

const inBoth = (effects: JournalEffect[]) => [
  only(compileQuickBooksJournals(release(effects), quickBooks())),
  only(compileXeroJournals(release(effects), xero())),
];

const taken = (
  event: "refund" | "processor_cost" | "dispute_lost",
  role: "refund" | "processor_fee" | "dispute",
  cents: number,
  date = "2027-12-05",
  fundId = WATER,
) =>
  effect(event, `${event}:${fundId}:${date}`, date, [
    debit(role, fundId, cents),
    credit("processor_clearing", fundId, cents),
  ]);

const given = (
  event:
    | "refund_returned"
    | "processor_cost_returned"
    | "dispute_won_after_loss",
  role: "refund" | "processor_fee" | "dispute",
  cents: number,
  date = "2027-12-09",
  fundId = WATER,
) =>
  effect(event, `${event}:${fundId}:${date}`, date, [
    debit("processor_clearing", fundId, cents),
    credit(role, fundId, cents),
  ]);

describe("money that came back in the same month", () => {
  it.each([
    [
      "a refund",
      "refund",
      taken("refund", "refund", 100),
      given("refund_returned", "refund", 30),
    ],
    [
      "a fee",
      "processor_fee",
      taken("processor_cost", "processor_fee", 100),
      given("processor_cost_returned", "processor_fee", 30),
    ],
    [
      "a lost dispute",
      "dispute",
      taken("dispute_lost", "dispute", 100),
      given("dispute_won_after_loss", "dispute", 30),
    ],
  ])("keeps both sides of %s", (_, role, out, back) => {
    for (const journal of inBoth([back, out])) {
      expect(shown(journal)).toEqual([
        "2027-12-09",
        ["debit", "processor_clearing", 30],
        ["debit", role, 100],
        ["credit", "processor_clearing", 100],
        ["credit", role, 30],
      ]);
    }
  });

  it("gives a dispute won after a loss its own entry in its own release", () => {
    for (const journal of inBoth([
      given("dispute_won_after_loss", "dispute", 10_050, "2028-01-20"),
    ])) {
      expect(shown(journal)).toEqual([
        "2028-01-20",
        ["debit", "processor_clearing", 10_050],
        ["credit", "dispute", 10_050],
      ]);
      expect(journal.kind).toBe("refunds");
    }
  });

  it("counts a returned fee as a fee", () => {
    for (const journal of inBoth([
      given("processor_cost_returned", "processor_fee", 30),
    ])) {
      expect(journal.kind).toBe("fees");
    }
  });

  it("keeps both lines of Stripe balance within the limit", () => {
    const ids = Array.from(
      { length: 99 },
      (_, index) => `fund-${String(index).padStart(3, "0")}`,
    );

    const { journals } = compiled(
      compileQuickBooksJournals(
        release(
          ids.map((id, index) =>
            index % 2 === 0
              ? taken("refund", "refund", 100 + index, "2027-12-05", id)
              : given(
                  "refund_returned",
                  "refund",
                  100 + index,
                  "2027-12-09",
                  id,
                ),
          ),
        ),
        quickBooks({
          funds: ids.map((id) => ({
            fundId: id,
            label: id,
            dimensions: [classOf(id)],
          })),
        }),
      ),
    );

    expect(journals.map(({ lines }) => lines.length)).toEqual([
      QUICKBOOKS_LIMITS.lines.max,
      2,
    ]);

    for (const { lines } of journals) {
      expect(
        lines.reduce(
          (sum, { cents, side }) => sum + (side === "debit" ? cents : -cents),
          0,
        ),
      ).toBe(0);
    }
  });
});

describe("a fact that was moved to an open month", () => {
  const moved = (one: JournalEffect, happenedOn: string) => ({
    ...one,
    happenedOn,
  });

  it("names its true day in both providers", () => {
    const [inQuickBooks, inXero] = inBoth([
      moved(taken("refund", "refund", 100, "2028-01-01"), "2027-12-28"),
    ]);

    expect(inQuickBooks?.date).toBe("2028-01-01");
    expect(inQuickBooks?.body).toContain(
      '"PrivateNote":"Refunds and disputes, January 2028. Asym release 12. Happened on 28 December 2027. https://',
    );
    expect(inXero?.lookup).toBe(
      "QNV6-12-2801R1 Refunds and disputes, January 2028. Asym release 12. Happened on 28 December 2027",
    );
    expect(inXero?.body).toContain(inXero?.lookup);
  });

  it("names several days once each, in order", () => {
    const [, inXero] = inBoth([
      moved(gift("a", "2028-01-01"), "2027-12-30"),
      moved(gift("b", "2028-01-01"), "2027-12-03"),
      moved(gift("c", "2028-01-01"), "2027-12-30"),
      gift("d", "2028-01-05"),
    ]);

    expect(inXero?.lookup).toMatch(
      /Includes records of 3 December 2027 and 30 December 2027$/u,
    );
  });

  it("names the first and the last when there is no room for all", () => {
    const [inQuickBooks, inXero] = inBoth(
      Array.from({ length: 31 }, (_, index) =>
        moved(
          gift(`gift-${index}`, "2028-01-01"),
          `2027-12-${String(index + 1).padStart(2, "0")}`,
        ),
      ),
    );

    expect(inXero?.lookup).toMatch(
      /Happened on 31 days from 1 December 2027 to 31 December 2027$/u,
    );
    expect(inXero?.lookup.length).toBeLessThanOrEqual(
      XERO_LIMITS.narration.max,
    );
    expect(inQuickBooks?.body).toContain("17 December 2027, 18 December 2027");
  });

  it("says in the short form too that only some were moved", () => {
    const [, inXero] = inBoth([
      gift("not moved", "2028-01-05"),
      ...Array.from({ length: 31 }, (_, index) =>
        moved(
          gift(`gift-${index}`, "2028-01-01"),
          `2027-12-${String(index + 1).padStart(2, "0")}`,
        ),
      ),
    ]);

    expect(inXero?.lookup).toMatch(
      /Includes records of 31 days from 1 December 2027 to 31 December 2027$/u,
    );
  });

  it("says that only some records were moved, in both providers", () => {
    const [inQuickBooks, inXero] = inBoth([
      taken("refund", "refund", 5025, "2028-01-20"),
      moved(
        taken("dispute_lost", "dispute", 10_050, "2028-01-02"),
        "2027-12-28",
      ),
    ]);

    expect(inQuickBooks?.body).toContain(
      "Asym release 12. Includes records of 28 December 2027. https://",
    );
    expect(inXero?.lookup).toMatch(
      /Asym release 12\. Includes records of 28 December 2027$/u,
    );
  });

  it("names it only in the part that holds the moved record", () => {
    const ids = Array.from(
      { length: 150 },
      (_, index) => `fund-${String(index).padStart(3, "0")}`,
    );

    const { journals } = compiled(
      compileQuickBooksJournals(
        release(
          ids.map((id, index) => {
            const one = gift(id, "2028-01-05", id, 100 + index);

            return index === 149 ? moved(one, "2027-12-28") : one;
          }),
        ),
        quickBooks({
          funds: ids.map((id) => ({
            fundId: id,
            label: id,
            dimensions: [classOf(id)],
          })),
        }),
      ),
    );

    expect(journals.map(({ body }) => body.includes("28 December"))).toEqual([
      false,
      true,
    ]);
  });

  it("names it for a payout, each entry its own", () => {
    const { journals } = compiled(
      compileQuickBooksJournals(
        release(
          [
            moved(arrived(1050, "2028-01-01"), "2027-12-31"),
            cameBack(1050, "2028-01-04"),
          ],
          12,
          { onBankStatement: "yes" },
        ),
        quickBooks(),
      ),
    );

    expect(journals.map(({ body }) => body.includes("Happened on"))).toEqual([
      true,
      false,
    ]);
    expect(journals[0]?.body).toContain("Happened on 31 December 2027.");
  });

  it("says nothing when nothing was moved", () => {
    const plain = [gift("a", "2028-01-01")];

    expect(
      inBoth(plain.map((one) => moved(one, "2028-01-01"))).map(
        ({ body }) => body,
      ),
    ).toEqual(inBoth(plain).map(({ body }) => body));
  });
});
