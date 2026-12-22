import { describe, expect, it } from "vitest";

import { resolveDeductibility } from "../../../../../packages/api/src/receipts/deductibility";
import type {
  DeductibilityAnswer,
  DeductibilityLine,
} from "../../../../../packages/api/src/receipts/deductibility";

const FULL: DeductibilityAnswer = { deductibility_policy: "fully_deductible" };
const NOT: DeductibilityAnswer = { deductibility_policy: "non_deductible" };

const goods = (
  quid_pro_quo: string,
  goods_services_fmv: number,
): DeductibilityAnswer => ({
  deductibility_policy: "has_goods_services",
  goods_services_fmv,
  quid_pro_quo,
});

const LAPTOP: DeductibilityAnswer = {
  deductibility_policy: "in_kind",
  in_kind_description: "A used laptop",
};

const line = (
  line_id: string,
  amount: number,
  from: Partial<DeductibilityLine> = {},
): DeductibilityLine => ({
  line_id,
  amount,
  override: null,
  designation: null,
  fund: null,
  ...from,
});

const gift = (
  lines: DeductibilityLine[],
  legal_entity_default: "fully_deductible" | "non_deductible" | null = null,
  tenant_default: "fully_deductible" | "non_deductible" | null = null,
) => resolveDeductibility({ lines, legal_entity_default, tenant_default });

describe("which answer decides a gift line", () => {
  const everyLevel = {
    override: goods("A line gift", 100),
    designation: { id: "d1", answer: NOT },
    fund: { id: "f1", answer: goods("A fund gift", 300) },
  };

  it.each([
    ["line", everyLevel, 9900],
    ["designation", { ...everyLevel, override: null }, 0],
    ["fund", { fund: everyLevel.fund }, 9700],
    [
      "fund",
      {
        designation: { id: "d1", answer: null },
        fund: everyLevel.fund,
      },
      9700,
    ],
  ] as const)(
    "takes the %s before anything below it",
    (source, from, deductible) => {
      expect(
        gift([line("a", 10_000, from)], "non_deductible", "non_deductible")
          .lines[0],
      ).toMatchObject({
        source,
        deductible_amount: deductible,
        is_confirmed: true,
      });
    },
  );

  it("takes the issuer's default before the organization's, and the organization's before the built-in one", () => {
    const unanswered = [
      line("a", 10_000, { fund: { id: "f1", answer: null } }),
    ];

    expect(
      gift(unanswered, "non_deductible", "fully_deductible").lines[0],
    ).toMatchObject({
      source: "legal_entity",
      deductible_amount: 0,
      is_confirmed: true,
    });
    expect(gift(unanswered, null, "non_deductible").lines[0]).toMatchObject({
      source: "tenant",
      deductible_amount: 0,
      is_confirmed: true,
    });
  });

  it("counts a fund with no answer as fully deductible, and says that nobody confirmed it", () => {
    expect(
      gift([line("a", 10_000, { fund: { id: "f1", answer: null } })]),
    ).toEqual({
      lines: [
        {
          line_id: "a",
          deductibility_policy: "fully_deductible",
          deductible_amount: 10_000,
          goods_services_fmv: null,
          quid_pro_quo: null,
          in_kind_description: null,
          is_deductible: true,
          source: "built_in",
          is_confirmed: false,
        },
      ],
      deductible_total: 10_000,
      is_confirmed: false,
    });
  });

  it("confirms the gift only when every line is confirmed", () => {
    const answered = line("a", 5000, { fund: { id: "f1", answer: FULL } });
    expect(gift([answered]).is_confirmed).toBe(true);
    expect(gift([answered, line("b", 5000)]).is_confirmed).toBe(false);
    expect(gift([]).is_confirmed).toBe(false);
  });
});

describe("what each answer does to the amount", () => {
  it("adds only the deductible line of a split gift", () => {
    const result = gift([
      line("gift", 7500, { fund: { id: "f1", answer: FULL } }),
      line("raffle", 2500, { fund: { id: "f2", answer: NOT } }),
    ]);

    expect(
      result.lines.map((item) => [
        item.line_id,
        item.deductible_amount,
        item.is_deductible,
      ]),
    ).toEqual([
      ["gift", 7500, true],
      ["raffle", 0, false],
    ]);
    expect(result.deductible_total).toBe(7500);
  });

  it("describes a gift in kind, gives it no amount and leaves it out of the total", () => {
    const result = gift([
      line("laptop", 4000, { override: LAPTOP }),
      line("cash", 6000, { fund: { id: "f1", answer: FULL } }),
    ]);

    expect(result.lines[0]).toMatchObject({
      deductible_amount: null,
      goods_services_fmv: null,
      quid_pro_quo: null,
      in_kind_description: "A used laptop",
      is_deductible: false,
    });
    expect(result.deductible_total).toBe(6000);
  });

  it("takes the value received off the payment and keeps what was received", () => {
    expect(
      gift([line("a", 10_000, { override: goods("A dinner seat", 4000) })])
        .lines[0],
    ).toMatchObject({
      deductible_amount: 6000,
      goods_services_fmv: 4000,
      quid_pro_quo: "A dinner seat",
      is_deductible: true,
    });
  });

  it("never goes below nothing when the value is more than the payment", () => {
    const result = gift([
      line("a", 3000, { override: goods("A dinner seat", 4000) }),
    ]);

    expect(result.lines[0]).toMatchObject({
      deductible_amount: 0,
      goods_services_fmv: 4000,
      is_deductible: false,
    });
    expect(result.deductible_total).toBe(0);
  });

  it("counts what a fund gives once when two lines name the fund, whatever their sizes", () => {
    const dinner = { id: "f1", answer: goods("A dinner seat", 5000) };

    const result = gift([
      line("a", 4000, { fund: dinner }),
      line("b", 2000, { fund: dinner }),
      line("c", 1000, {
        fund: { id: "f2", answer: goods("A mug", 300) },
      }),
    ]);

    expect(
      result.lines.map((item) => [
        item.goods_services_fmv,
        item.deductible_amount,
      ]),
    ).toEqual([
      [4000, 0],
      [1000, 1000],
      [300, 700],
    ]);
    expect(result.deductible_total).toBe(1700);
  });

  it("keeps the whole value for the disclosure when it is more than all the fund's lines", () => {
    const dinner = { id: "f1", answer: goods("A dinner seat", 9000) };

    const result = gift([
      line("a", 4000, { fund: dinner }),
      line("b", 2000, { fund: dinner }),
    ]);

    expect(result.lines.map((item) => item.goods_services_fmv)).toEqual([
      4000, 5000,
    ]);
    expect(result.deductible_total).toBe(0);
  });
});
