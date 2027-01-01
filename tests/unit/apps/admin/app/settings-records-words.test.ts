// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  copyWords,
  familyName,
  kindName,
  recordTitle,
  standingOf,
  startName,
} from "../../../../../apps/admin/app/(app)/settings/records/records-words";
import { OBSERVED, kindOf, recordOf } from "./settings-records-harness";

import { integrityCauseSchema } from "@asym/api/field-accounts/checks/answer";
import { recordFamilySchema } from "@asym/api/field-accounts/records/answer";

const MIGRATIONS = "supabase/migrations";
const FIRST = "20270357366921";

const NAMES = {
  support_assignment: ["Support assignments", "Support assignment"],
  support_participant: ["People who take part", "Person who takes part"],
  support_source: ["Choices of what counts", "Choice of what counts"],
  support_rule: ["Currencies and assessments", "Currency or assessment"],
  opening_correction: ["Opening corrections", "Opening correction"],
  opening_manifest: ["Openings", "Opening"],
  support_cadence: [
    "Choices of how often a cycle ends",
    "Choice of how often a cycle ends",
  ],
  support_cycle: ["Support cycles", "Support cycle"],
  integrity_case: [
    "Problems from account checks",
    "Problem from an account check",
  ],
  expense_program: ["Expense settings", "Expense settings"],
  expense_claim: ["Expenses", "Expense"],
  reimbursement_payment: ["Recorded payments", "Recorded payment"],
  reimbursement_package: ["Payment packages", "Payment package"],
  support_access: ["Access of people", "Access of a person"],
  support_publication: [
    "Choices of what missionaries see",
    "Choice of what missionaries see",
  ],
  support_notice_choice: [
    "Choices of who gets updates",
    "Choice of who gets updates",
  ],
  opening_shadow: ["Comparisons with Giving", "Comparison with Giving"],
  field_account_start: ["Field Account starts", "Field Account start"],
  readiness_review: ["First start reviews", "First start review"],
  records_decision: ["Records decisions", "Records decision"],
  records_hold: ["Legal holds", "Legal hold"],
  gift_retry: ["Gifts to try again", "Gift to try again"],
  opening_shadow_work: ["Work on comparisons", "Work on a comparison"],
  integrity_work: ["Notes from account checks", "Notes from an account check"],
};

const STARTS = {
  assignment_ended: [
    "The end of the support assignment",
    "This support assignment hasn’t ended.",
  ],
  association_ended: [
    "The day the person stopped taking part",
    "This person still takes part.",
  ],
  replaced: [
    "The day a newer version replaced it",
    "No newer version has replaced this one.",
  ],
  cycle_closed: [
    "The close of the support cycle",
    "This support cycle isn’t closed.",
  ],
  case_cleared: [
    "The day a check confirmed that the problem was solved",
    "This problem isn’t solved yet.",
  ],
  claim_ended: [
    "The day the expense was approved or put away",
    "This expense isn’t approved or put away.",
  ],
  recorded: ["The day it was recorded", "This isn’t recorded yet."],
  handed_over: [
    "The day it was handed over",
    "This package isn’t handed over.",
  ],
  access_ended: ["The day the access ended", "This access hasn’t ended."],
  choice_ended: [
    "The day a newer choice replaced it, or the access ended",
    "This choice still counts.",
  ],
  hold_released: ["The day the hold was released", "This hold isn’t released."],
  finished: ["The day the work was finished", "This work isn’t finished."],
};

const inserted = readdirSync(MIGRATIONS)
  .filter((file) => /^\d+_.+\.sql$/u.test(file) && file >= FIRST)
  .map((file) => readFileSync(`${MIGRATIONS}/${file}`, "utf-8"))
  .join("\n");

const ADDED =
  /INSERT INTO private\.field_records_purposes\s+\(purpose, family, starts_from, read_capability, tables, refers_to\)\s+VALUES(?<rows>[^;]+);/gu;

const ROW =
  /\('(?<purpose>[a-z_]+)', '(?<family>[a-z]+)', '(?<startsFrom>[a-z_]+)', '[a-z_.]+',\s+ARRAY\[[^\]]+\],\s+ARRAY\[(?<refersTo>[^\]]*)\]\)/gu;

const blocks = [...inserted.matchAll(ADDED)].map(({ groups }) => {
  const { rows } = groups ?? {};

  return rows ?? "";
});

const kinds = blocks.flatMap((rows) =>
  [...rows.matchAll(ROW)].map(({ groups }) => {
    const { purpose, family, startsFrom, refersTo } = groups ?? {};

    return {
      purpose: purpose ?? "",
      family: family ?? "",
      startsFrom: startsFrom ?? "",
      refersTo: [...(refersTo ?? "").matchAll(/[a-z_]+/gu)].map(
        ([code]) => code,
      ),
    };
  }),
);

describe("the words of Records & exports", () => {
  it("reads every kind that a migration adds", () => {
    expect(
      inserted.match(/INTO private\.field_records_purposes/gu),
    ).toHaveLength(blocks.length);
    expect(kinds).toHaveLength(
      blocks.reduce((sum, rows) => sum + rows.split("('").length - 1, 0),
    );
  });

  it("name every kind of record that Asym keeps, all of them and one", () => {
    expect(
      Object.fromEntries(
        kinds.map(({ purpose }) => [
          purpose,
          [
            kindName(purpose),
            recordTitle(
              purpose,
              recordOf({ labels: [], supportAssignments: 0 }),
            ),
          ],
        ]),
      ),
    ).toEqual(NAMES);
  });

  it("say from which day each kind counts, and why a record hasn’t started", () => {
    expect(
      Object.fromEntries(
        kinds.map(({ startsFrom }) => [
          startsFrom,
          [
            startName(startsFrom),
            standingOf(
              kindOf({ startsFrom }),
              recordOf(),
              OBSERVED,
              (at) => at,
            ).replace(" Its period hasn’t started.", ""),
          ],
        ]),
      ),
    ).toEqual(STARTS);
  });

  it("say where Asym keeps what it doesn’t count here", () => {
    const refersTo = [...new Set(kinds.flatMap((kind) => kind.refersTo))];

    expect(
      copyWords([kindOf({ refersTo })]).find(
        ({ term }) => term === "Kept elsewhere",
      )?.words,
    ).toBe(
      "The activity log, the gifts themselves, and the records of the payment company. A copy would only point there.",
    );
  });

  it("name every family", () => {
    expect(
      recordFamilySchema.options.map((family) => familyName(family)),
    ).toEqual([
      "Support",
      "Expenses",
      "Files",
      "Handoffs",
      "Decisions and access",
      "Temporary work",
    ]);
    expect(
      kinds.filter(
        ({ family }) => !recordFamilySchema.safeParse(family).success,
      ),
    ).toEqual([]);
  });

  it.each([
    ["support_source", { rule: "fund", number: 2 }, "A fund, version 2"],
    [
      "support_source",
      { rule: "missionary", number: 1 },
      "A missionary, version 1",
    ],
    [
      "support_rule",
      { rule: "currency", number: 1, currency: "usd" },
      "Currency, version 1, USD",
    ],
    [
      "support_rule",
      { rule: "assessment", number: 4 },
      "Assessment, version 4",
    ],
    [
      "support_cadence",
      { rule: "monthly", number: 2 },
      "Every month, version 2",
    ],
    [
      "support_cadence",
      { rule: "biweekly", number: 3 },
      "Every two weeks, version 3",
    ],
    [
      "support_cycle",
      { number: 3, currency: "usd", labels: ["North Field"] },
      "Support cycle 3, USD, North Field",
    ],
    ["support_cycle", { currency: "eur" }, "EUR"],
    ["expense_program", { number: 2, currency: "usd" }, "Version 2, USD"],
    [
      "reimbursement_payment",
      { rule: "payment", currency: "usd" },
      "Payment, USD",
    ],
    [
      "reimbursement_payment",
      { rule: "return", currency: "usd" },
      "Money that came back, USD",
    ],
    [
      "reimbursement_payment",
      { rule: "correction", currency: "usd" },
      "Corrected record, USD",
    ],
    [
      "reimbursement_package",
      { number: 7, currency: "usd", labels: ["Andes", "North Field"] },
      "Package 7, USD, Andes, North Field",
    ],
    ["support_publication", { number: 5 }, "Version 5"],
    [
      "integrity_case",
      {
        rule: "gift_not_counted",
        currency: "usd",
        labels: ["Andes"],
        supportAssignments: 1,
      },
      "Gift that wasn’t counted in full, USD, Andes",
    ],
    [
      "records_decision",
      { rule: "period_chosen", number: 1 },
      "A period was chosen, version 1",
    ],
    ["records_decision", { rule: "results_recorded" }, "Dates were recorded"],
    ["records_hold", { rule: "litigation" }, "Lawsuit or claim"],
    [
      "records_hold",
      { rule: "regulator", labels: ["Andes"] },
      "Question from an authority, Andes",
    ],
    ["records_hold", { rule: "audit" }, "Audit"],
    [
      "opening_manifest",
      {
        rule: "prepared",
        number: 2,
        currency: "usd",
        labels: ["Andes", "North Field"],
        supportAssignments: 2,
      },
      "Prepared, version 2, USD, Andes, North Field",
    ],
    [
      "opening_manifest",
      {
        rule: "prepared",
        number: 4,
        currency: "eur",
        supportAssignments: 1200,
      },
      "Prepared, version 4, EUR, 1,200 support assignments",
    ],
    [
      "opening_manifest",
      { rule: "withdrawn", number: 3, currency: "usd" },
      "Discarded, version 3, USD",
    ],
    [
      "opening_shadow",
      { rule: "matches", number: 1, currency: "usd", supportAssignments: 4 },
      "Agrees with Giving, comparison 1, USD, 4 support assignments",
    ],
    [
      "opening_shadow",
      { rule: "differs", number: 2, currency: "usd" },
      "Differs from Giving, comparison 2, USD",
    ],
    [
      "opening_shadow",
      { rule: "not_finished", number: 3, currency: "usd" },
      "Not finished, comparison 3, USD",
    ],
    [
      "support_notice_choice",
      { number: 2, labels: ["Andes"], supportAssignments: 1 },
      "Version 2, Andes",
    ],
  ])("know one record of %s with %o as “%s”", (purpose, known, title) => {
    expect(
      recordTitle(
        purpose,
        recordOf({ labels: [], supportAssignments: 0, ...known }),
      ),
    ).toBe(title);
  });

  it("name every problem that an account check can find", () => {
    const found = integrityCauseSchema.options.filter(
      (cause) => cause !== "unknown",
    );

    expect(
      found.map((rule) =>
        recordTitle(
          "integrity_case",
          recordOf({ rule, labels: [], supportAssignments: 0 }),
        ),
      ),
    ).toEqual([
      "Gift that wasn’t counted in full",
      "Difference between an item and its gift",
      "Difference in a closed support cycle",
      "Problem with the starting position",
      "Difference between the support balances and their items",
      "Items of an unknown kind",
      "Missing policy for the monthly assessment",
      "Items changed after a check",
      "Difference in Asym’s own notes",
    ]);
  });

  it("never say the names of a record whose names are withheld", () => {
    expect(
      recordTitle(
        "support_cycle",
        recordOf({
          number: 3,
          currency: "usd",
          labels: ["North Field"],
          withheld: "protected_person",
        }),
      ),
    ).toBe("Support cycle 3, USD, Name withheld");
    expect(
      recordTitle(
        "opening_manifest",
        recordOf({
          rule: "prepared",
          number: 2,
          currency: "usd",
          labels: ["Andes", "North Field"],
          supportAssignments: 2,
          withheld: "protected_person",
        }),
      ),
    ).toBe("Prepared, version 2, USD, 2 support assignments");
  });
});
