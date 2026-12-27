import { createHash } from "node:crypto";

import { assert, describe, expect, it } from "vitest";

import { RECEIPT_DISCLOSURE_WORDING } from "../../../../../packages/api/src/receipt-files/disclosure-wording";
import type { ReceiptLineStatement } from "../../../../../packages/api/src/receipt-files/disclosure-wording";
import { receiptFileTemplate } from "../../../../../packages/api/src/receipt-files/template";
import type {
  ReceiptFileInput,
  ReceiptFileLine,
} from "../../../../../packages/api/src/receipt-files/template";

const NOTHING =
  "No goods or services were provided in exchange for your contribution.";

const EMPTY = {
  value_cents: null,
  received: null,
  item: null,
  is_confirmed: true,
};

const ANSWERS = {
  nothing: { ...EMPTY, source: "line", policy: "fully_deductible" },
  unanswered: {
    ...EMPTY,
    source: "built_in",
    policy: "fully_deductible",
    is_confirmed: false,
  },
  notDeductible: { ...EMPTY, source: "line", policy: "non_deductible" },
  dinner: {
    ...EMPTY,
    source: "line",
    policy: "has_goods_services",
    value_cents: 4000,
    received: "A dinner seat.",
  },
  laptop: {
    ...EMPTY,
    source: "line",
    policy: "in_kind",
    item: "A <used> laptop",
  },
} satisfies Record<string, Omit<ReceiptLineStatement, "holder">>;

type AnswerName = keyof typeof ANSWERS;

const NAMES = Object.keys(ANSWERS).filter(
  (name): name is AnswerName => name in ANSWERS,
);

const FUNDS = ["Clinic", "School", "Well"];
const AMOUNTS = [10_000, 20_000, 30_000];

function line(
  index: number,
  statement: Omit<ReceiptLineStatement, "holder"> & { holder?: string },
  change: Partial<ReceiptFileLine> = {},
): ReceiptFileLine {
  return {
    line_number: index + 1,
    amount_cents: AMOUNTS[index] ?? 0,
    kind: "organization",
    name: FUNDS[index] ?? null,
    restriction_class: null,
    statement: { holder: `line:${index + 1}`, ...statement },
    ...change,
  };
}

function input(
  lines: ReceiptFileLine[],
  facts: Partial<ReceiptFileInput["facts"]> = {},
  extra: Partial<ReceiptFileInput> = {},
): ReceiptFileInput {
  const total = lines.reduce((sum, item) => sum + item.amount_cents, 0);

  return {
    facts: {
      receipt_number: 41,
      facts_version: 1,
      fact_reason: "initial",
      donor_legal_name: "Ada Donor",
      donor_address: { line1: "1 Main Street", city: "Springfield" },
      issuer_legal_name: "Mission Org Inc.",
      issuer_country_code: "US",
      issuer_tax_id: "99-0011223",
      currency: "usd",
      gift_date: "2026-12-01",
      total_amount_cents: total,
      tax_deductible_amount_cents: total,
      issued_at: "2026-12-01T23:30:00-05:00",
      ...facts,
    },
    lines,
    ...extra,
  };
}

function render(version: number, value: ReceiptFileInput) {
  const template = receiptFileTemplate(version);
  assert.exists(template);

  return template(value).html;
}

const text = (html: string) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/, "")
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll(/\s+/g, " ");

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

const OLD_FACTS = {
  total_amount_cents: 30_000,
  tax_deductible_amount_cents: 24_000,
};

function oldInput(
  facts: Partial<ReceiptFileInput["facts"]> = {},
  replacesPrior?: boolean,
  statement?: ReceiptLineStatement,
) {
  return input(
    [
      {
        line_number: 1,
        amount_cents: 30_000,
        kind: "organization",
        name: "Building Fund",
        restriction_class: "purpose_restricted",
        ...(statement && { statement }),
      },
    ],
    { ...OLD_FACTS, ...facts },
    replacesPrior === undefined ? {} : { replacesPrior },
  );
}

const COMBINATIONS = [
  ...NAMES.map((one) => [one]),
  ...NAMES.flatMap((one) => NAMES.map((two) => [one, two])),
  ...NAMES.flatMap((one) =>
    NAMES.flatMap((two) => NAMES.map((three) => [one, two, three])),
  ),
];

describe("AL-578: what the donor received, on the receipt", () => {
  it.each([
    [
      1,
      {},
      undefined,
      "34fde1837eccdd008d1586bd97f7121c3672e3d5f3882631fe5cfe7faf81f3b1",
    ],
    [
      2,
      { facts_version: 2, fact_reason: "refund" },
      true,
      "24e2fb07be3660de3ab36307814631a0b7313e986b7a5b67475eca0cf80e6201",
    ],
    [
      2,
      { facts_version: 3, fact_reason: "correction" },
      undefined,
      "9aabcfb4a8a2d67fe4a887687c298e8ed819342d7379c38697df59e4f94cc57c",
    ],
  ])(
    "keeps the bytes of layout %i, also when the lines carry an answer",
    (version, facts, replaces, expected) => {
      expect(sha(render(version, oldInput(facts, replaces)))).toBe(expected);
      expect(
        sha(
          render(
            version,
            oldInput(facts, replaces, { ...ANSWERS.dinner, holder: "line:1" }),
          ),
        ),
      ).toBe(expected);
    },
  );

  it.each([
    ["nothing", NOTHING],
    [
      "dinner",
      "In exchange for your contribution, we gave you the following: A dinner seat. Our good faith estimate of its total fair market value is $40.00. The amount of your contribution that is deductible for federal income tax purposes is limited to the excess of the money you contributed over the value of the goods or services we provided.",
    ],
    ["notDeductible", "Your contribution is not tax-deductible."],
    [
      "laptop",
      "You gave the following: A &lt;used&gt; laptop. This receipt does not state its value.",
    ],
  ] as const)("says for a gift with one answer: %s", (name, sentence) => {
    const read = text(render(3, input([line(0, ANSWERS[name])])));
    expect(read).toContain(`Goods or services received ${sentence}`);
  });

  it("says nothing about what the donor received when nobody has answered", () => {
    const read = text(render(3, input([line(0, ANSWERS.unanswered)])));
    expect(read).not.toContain("Goods or services");
    expect(read).not.toContain("goods or services");
    expect(read).toContain("Tax-deductible amount $100.00");
  });

  it.each(COMBINATIONS.map((names) => [names.join(" + "), names] as const))(
    "says only what is answered, for %s",
    (_title, names) => {
      const lines = names.map((name, index) => line(index, ANSWERS[name]));
      const read = text(render(3, input(lines)));
      const has = (name: AnswerName) => names.includes(name);
      const all = (name: AnswerName) => names.every((item) => item === name);

      const parts = (name: AnswerName) =>
        names.flatMap((item, index) =>
          item === name
            ? [`$${(AMOUNTS[index] ?? 0) / 100}.00 to ${FUNDS[index]}`]
            : [],
        );

      expect(read.includes(NOTHING)).toBe(all("nothing"));
      expect(read.includes("No goods or services")).toBe(has("nothing"));
      expect(read.split("we gave you the following").length - 1).toBe(
        parts("dinner").length,
      );
      expect(read.split("is $40.00.").length - 1).toBe(parts("dinner").length);
      expect(read.split("is limited to the excess").length - 1).toBe(
        has("dinner") ? 1 : 0,
      );
      expect(read.includes("not tax-deductible")).toBe(has("notDeductible"));
      expect(read.split("does not state its value").length - 1).toBe(
        parts("laptop").length,
      );
      expect(read.split("Not valued").length - 1).toBe(
        parts("laptop").length + (all("laptop") ? 2 : 0),
      );

      const [, statement = ""] = read.split("Goods or services received");

      for (const [index, name] of names.entries()) {
        const fund = FUNDS[index] ?? "";

        const isNamed =
          name !== "unanswered" &&
          names.length > 1 &&
          !(all(name) && (name === "nothing" || name === "notDeductible"));

        expect(statement.includes(`to ${fund}`), fund).toBe(isNamed);
      }
    },
  );

  it("names each part of a gift with different answers", () => {
    const read = text(
      render(
        3,
        input([
          line(0, ANSWERS.nothing),
          line(1, ANSWERS.dinner),
          line(2, ANSWERS.nothing),
        ]),
      ),
    );

    expect(read).toContain(
      "No goods or services were provided in exchange for your contribution of $100.00 to Clinic and $300.00 to Well. In exchange for your contribution of $200.00 to School, we gave you the following: A dinner seat.",
    );
  });

  it("states one benefit of a fund once, with its whole value, over the lines that share it", () => {
    const share = (value: number) => ({
      ...ANSWERS.dinner,
      source: "fund" as const,
      holder: "fund:one",
      value_cents: value,
    });

    const read = text(
      render(3, input([line(0, share(1500)), line(1, share(2500))])),
    );

    expect(read.split("A dinner seat").length - 1).toBe(1);
    expect(read).toContain("fair market value is $40.00.");
  });

  it.each([
    [
      "once for the whole gift when its lines share it",
      ["shared", "shared"],
      "You gave the following: A &lt;used&gt; laptop.",
      1,
    ],
    [
      "for each line when the donor gave two",
      ["line:1", "line:2"],
      "You gave the following to Clinic: A &lt;used&gt; laptop. This receipt does not state its value. You gave the following to School: A &lt;used&gt; laptop.",
      2,
    ],
  ])("describes an item %s", (_name, holders, sentence, times) => {
    const read = text(
      render(
        3,
        input(
          holders.map((holder, index) =>
            line(index, { ...ANSWERS.laptop, holder }),
          ),
        ),
      ),
    );

    expect(read).toContain(sentence);
    expect(read.split("You gave the following").length - 1).toBe(times);
  });

  it("names the lines that share an item beside another answer", () => {
    const shared = { ...ANSWERS.laptop, holder: "shared" };

    const read = text(
      render(
        3,
        input([line(0, shared), line(1, shared), line(2, ANSWERS.nothing)]),
      ),
    );

    expect(read).toContain(
      "You gave the following to Clinic and School: A &lt;used&gt; laptop. This receipt does not state its value.",
    );
  });

  it("leaves a covered fee out of the statement", () => {
    const fee = line(
      1,
      { ...ANSWERS.nothing, source: "fee_cover", policy: null },
      { kind: "fee", name: null },
    );

    expect(text(render(3, input([line(0, ANSWERS.nothing), fee])))).toContain(
      NOTHING,
    );
  });

  it("keeps a benefit on the receipt when its line was refunded, and drops an empty line without one", () => {
    const read = text(
      render(
        4,
        input(
          [
            line(0, ANSWERS.dinner, { amount_cents: 0 }),
            line(1, ANSWERS.nothing),
            line(2, ANSWERS.notDeductible, { amount_cents: 0 }),
          ],
          { facts_version: 2, fact_reason: "refund" },
        ),
      ),
    );

    expect(read).toContain(
      "In exchange for your contribution to Clinic, we gave you the following: A dinner seat.",
    );
    expect(read).not.toContain(NOTHING);
    expect(read).not.toContain("not tax-deductible");
  });

  it("counts a gift in kind in no amount", () => {
    const read = text(
      render(
        3,
        input([line(0, ANSWERS.laptop), line(1, ANSWERS.nothing)], {
          tax_deductible_amount_cents: 20_000,
        }),
      ),
    );

    expect(read).toContain("Clinic Not valued");
    expect(read).toContain("Gift amount $200.00 Tax-deductible amount $200.00");
  });

  it("uses the public name of a hidden worker", () => {
    const read = text(
      render(
        3,
        input([
          line(0, ANSWERS.dinner, { kind: "worker", name: null }),
          line(1, ANSWERS.nothing),
        ]),
      ),
    );

    const [row = "", statement = ""] = read.split("Goods or services received");
    const name = /Amount (?<name>.+?) \$100\.00/.exec(row)?.groups?.name;
    assert.exists(name);
    expect(statement).toContain(`$100.00 to ${name}, we gave you`);
  });

  it("calls a first document a gift receipt, and a later one corrected or replaced only when it is", () => {
    const facts = { facts_version: 2, fact_reason: "correction" };
    const lines = [line(0, ANSWERS.nothing)];
    const first = render(4, input(lines, facts));
    expect(first).toContain("<h1>Gift receipt</h1>");
    expect(first).not.toContain("replaces any earlier receipt");

    const later = render(
      4,
      input(lines, facts, { followsReceipt: true, replacesPrior: true }),
    );

    expect(later).toContain("<h1>Corrected receipt</h1>");
    expect(later).toContain("replaces any earlier receipt");
    expect(
      render(4, input(lines, { ...facts, fact_reason: "refund" })),
    ).toContain("<h1>Receipt after a refund</h1>");
  });

  it.each([3, 4])("refuses layout %i without an answer to state", (version) => {
    expect(() => render(version, oldInput({ facts_version: 2 }))).toThrow(
      /answer of every line/,
    );
    expect(() =>
      render(
        version,
        input([line(0, { ...ANSWERS.dinner, value_cents: null })]),
      ),
    ).toThrow(/value of the benefit/);
    expect(() =>
      render(version, input([line(0, { ...ANSWERS.laptop, item: " " })])),
    ).toThrow(/description/);
  });

  it("never renders a void with layout 4", () => {
    expect(() =>
      render(4, input([line(0, ANSWERS.nothing)], { fact_reason: "void" })),
    ).toThrow(/void/);
  });

  it("offers no sentence about a religious benefit", () => {
    expect(Object.keys(RECEIPT_DISCLOSURE_WORDING).join(" ")).not.toMatch(
      /relig/i,
    );
  });
});
