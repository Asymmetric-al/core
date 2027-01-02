import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import {
  GAPS,
  GET,
} from "../../../../../packages/api/src/admin/accounting/reports";
import { REPORT_REFUSED } from "../../../../../packages/api/src/admin/accounting/reports-answer";
import {
  gapsAnswerOf,
  gapsResultOf,
  reportAnswerOf,
  reportResultOf,
} from "../../../../../packages/api/src/admin/accounting/reports-results";
import {
  reportGapsRow,
  reportLinesRow,
} from "../../../../../packages/api/src/admin/accounting/reports-rows";
import {
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "../../../../../packages/api/src/command-registry/accounting";
import { callerOf } from "../../../acceptance/issue-1041/accounting-doorway-harness";
import { staffRequests, staffRpc } from "./staff-requests";

const WHO = {
  user: "11111111-1111-4111-8111-111111111111",
  tenant: "22222222-2222-4222-8222-222222222222",
  assignment: "33333333-3333-4333-8333-333333333333",
} as const;

const ENTITY = "44444444-4444-4444-8444-444444444444";

type Said = {
  data: Json;
  error: { code: string; message: string; hint: string } | null;
};

const said = (data: Json): Said => ({ data, error: null });

const failure = (code: string, hint = ""): Said => ({
  data: null,
  error: { code, message: "from the database", hint },
});

const PLACE = {
  tenant_id: WHO.tenant,
  legal_entity_id: ENTITY,
  opening_date: "2026-01-01",
  months: [
    {
      period_start: "2026-01-01",
      period_end: "2026-01-31",
      fiscal_year_start: "2026-01-01",
      state: "open",
      out_of_date: false,
    },
  ],
};

const BOOKS =
  '{"legalEntityId":"44444444-4444-4444-8444-444444444444","openingDate":"2026-01-01","months":[{"periodStart":"2026-01-01","periodEnd":"2026-01-31","fiscalYearStart":"2026-01-01","state":"open","outOfDate":false}]';

const FOUND = {
  ...PLACE,
  outcome: "found",
  first_month: "2026-01-01",
  last_month: "2026-01-01",
  period_revision: 4,
  mark: { entry_id: "e", entries: 1 },
  cash_definition: "accepted",
  roles: [{ account_role: "bank", account_class: "asset" }],
  accounts: [
    {
      account_id: "a",
      account_role: "bank",
      number: "1000",
      name: "Bank",
      retired: false,
    },
  ],
  funds: [{ fund_id: "f", name: null, closed: true }],
  designations: [{ designation_id: "d", name: "Repairs", amount: 5 }],
  figures: [
    {
      account_id: "a",
      fund_id: "f",
      donor_restriction: "not_applicable",
      expense_function: null,
      before: -1,
      debits: 2,
      credits: 3,
    },
  ],
};

const GAPS_FOUND = {
  tenant_id: WHO.tenant,
  legal_entity_id: ENTITY,
  outcome: "found",
  entries: 1,
  opening_recorded: true,
  gifts_not_released: 2,
  gifts_changed: 3,
  terms_not_decided: 4,
  placed_gifts_not_decided: 9,
  gifts_without_terms: 5,
  shared_cost_months: 6,
  fees_not_released: 7,
  payouts_not_released: 8,
  activity_location: "not_decided",
};

const WITH_MONTHS = {
  ...GAPS_FOUND,
  currency: "usd",
  shared_cost_month_starts: ["2026-08-01", "2026-03-01"],
  more_shared_cost_months: true,
};

const MISSING =
  '{"code":"not_permitted_or_not_found","error":"Accounting wasn’t found."}';

const refusedAs = (code: keyof typeof REPORT_REFUSED) =>
  `{"code":"${code}","error":"${REPORT_REFUSED[code]}"}`;

const SHARED = [
  ["an unknown legal entity", said({ outcome: "not_found" }), 404, MISSING],
  ["no right", failure("42501"), 404, MISSING],
  [
    "a month the books don't have",
    said({ outcome: "refused", reason: "month_unknown" }),
    422,
    refusedAs("month_unknown"),
  ],
  [
    "a report that changed",
    said({ outcome: "refused", reason: "report_changed" }),
    409,
    refusedAs("report_changed"),
  ],
] as const;

const REPORT = [
  ...SHARED,
  [
    "a report",
    said(FOUND),
    200,
    `{"state":"found","report":${BOOKS},"firstMonth":"2026-01-01","lastMonth":"2026-01-01","periodRevision":4,"mark":{"entryId":"e","entries":1},"cashDefinition":"accepted","roles":[{"accountRole":"bank","accountClass":"asset"}],"accounts":[{"accountId":"a","accountRole":"bank","number":"1000","name":"Bank","retired":false}],"funds":[{"fundId":"f","name":null,"closed":true}],"designations":[{"designationId":"d","name":"Repairs","amountCents":5}],"figures":[{"accountId":"a","fundId":"f","donorRestriction":"not_applicable","expenseFunction":null,"beforeCents":-1,"debitCents":2,"creditCents":3}]}}`,
  ],
  [
    "a report with the currency of the books",
    said({ ...FOUND, currency: "usd", figures: [] }),
    200,
    `{"state":"found","report":${BOOKS},"currency":"usd","firstMonth":"2026-01-01","lastMonth":"2026-01-01","periodRevision":4,"mark":{"entryId":"e","entries":1},"cashDefinition":"accepted","roles":[{"accountRole":"bank","accountClass":"asset"}],"accounts":[{"accountId":"a","accountRole":"bank","number":"1000","name":"Bank","retired":false}],"funds":[{"fundId":"f","name":null,"closed":true}],"designations":[{"designationId":"d","name":"Repairs","amountCents":5}],"figures":[]}}`,
  ],
  [
    "months before the books",
    said({ ...PLACE, outcome: "before_opening" }),
    200,
    `{"state":"before_opening","books":${BOOKS}}}`,
  ],
  [
    "books that have not started",
    said({ outcome: "books_not_started" }),
    200,
    '{"state":"books_not_started"}',
  ],
  ...(
    [
      "setup_not_started",
      "legal_entity_missing",
      "multi_entity_not_ready",
    ] as const
  ).map(
    (outcome) =>
      [
        outcome,
        said({ outcome }),
        200,
        `{"state":"blocked","reason":"${outcome}"}`,
      ] as const,
  ),
  ...[said({ outcome: "surprise" }), failure("57014")].map(
    (answer) =>
      [
        "a database that fails",
        answer,
        503,
        '{"code":"unavailable","error":"Your report couldn’t be read. Try again."}',
      ] as const,
  ),
] as const;

const MISSING_FROM_IT = [
  ...SHARED,
  [
    "the counts",
    said(GAPS_FOUND),
    200,
    '{"gaps":{"legalEntityId":"44444444-4444-4444-8444-444444444444","entries":1,"openingRecorded":true,"giftsNotReleased":2,"giftsChanged":3,"termsNotDecided":4,"placedGiftsNotDecided":9,"giftsWithoutTerms":5,"sharedCostMonths":6,"feesNotReleased":7,"payoutsNotReleased":8,"activityLocation":"not_decided"}}',
  ],
  [
    "the counts with the currency and the undivided months",
    said(WITH_MONTHS),
    200,
    '{"gaps":{"legalEntityId":"44444444-4444-4444-8444-444444444444","currency":"usd","entries":1,"openingRecorded":true,"giftsNotReleased":2,"giftsChanged":3,"termsNotDecided":4,"placedGiftsNotDecided":9,"giftsWithoutTerms":5,"sharedCostMonths":6,"sharedCostMonthStarts":["2026-08-01","2026-03-01"],"moreSharedCostMonths":true,"feesNotReleased":7,"payoutsNotReleased":8,"activityLocation":"not_decided"}}',
  ],
  [
    "the day the books start, for a month before it",
    said({
      outcome: "refused",
      reason: "month_unknown",
      opening_date: "2025-05-01",
    }),
    422,
    '{"code":"before_opening","error":"Your books start on 1 May 2025. Choose that month or a later one."}',
  ],
  ...(
    [
      "books_not_started",
      "setup_not_started",
      "legal_entity_missing",
      "multi_entity_not_ready",
    ] as const
  ).map((outcome) => [outcome, said({ outcome }), 404, MISSING] as const),
  ...[said({ outcome: "surprise" }), failure("57014")].map(
    (answer) =>
      [
        "a database that fails",
        answer,
        503,
        '{"code":"unavailable","error":"What’s missing from this report couldn’t be read. Try again."}',
      ] as const,
  ),
] as const;

describe("the answers of the two report reads", () => {
  const rpc = vi.fn<() => Promise<Said>>();

  const caller = staffRequests(
    "caller-token",
    async (url, request) =>
      await staffRpc(url, request, WHO.user, WHO.tenant, rpc),
  );

  async function answerFrom(route: typeof GET, search: string, database: Said) {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    rpc.mockResolvedValue(database);
    caller.select(callerOf(WHO, "finance"));

    const response = await route(
      new NextRequest(`https://admin.example.test/reports${search}`, {
        headers: caller.headers(),
      }),
    );

    return {
      status: response.status,
      cache: response.headers.get("cache-control"),
      body: (await response.text()).replace(
        /,"requestId":"[0-9a-f-]{36}"/u,
        "",
      ),
    };
  }

  it("preserves the earlier report and its lines without a period revision", () => {
    const { period_revision: _revision, ...earlier } = FOUND;
    const given = reportAnswerOf(reportResultOf(said(earlier)));

    expect(given).toMatchObject({
      outcome: "answered",
      answer: { state: "found" },
    });
    expect(given).not.toHaveProperty("answer.report.periodRevision");

    const page = reportLinesRow.parse({
      outcome: "found",
      legal_entity_id: ENTITY,
      newer: 0,
      count: 0,
      debits: 0,
      credits: 0,
      more: false,
      lines: [],
    });

    expect(page).not.toHaveProperty("periodRevision");
  });

  it("keeps unreported counts distinct from zero through each upgrade", () => {
    const {
      fees_not_released: _fees,
      payouts_not_released: _payouts,
      placed_gifts_not_decided: _placed,
      ...first
    } = GAPS_FOUND;

    const fees = { ...first, fees_not_released: 0 };
    const payouts = { ...fees, payouts_not_released: 0 };

    expect(reportGapsRow.parse(first)).not.toHaveProperty("feesNotReleased");
    expect(reportGapsRow.parse(fees)).toMatchObject({ feesNotReleased: 0 });
    expect(reportGapsRow.parse(fees)).not.toHaveProperty("payoutsNotReleased");
    expect(reportGapsRow.parse(payouts)).toMatchObject({
      payoutsNotReleased: 0,
    });
    expect(reportGapsRow.parse(payouts)).not.toHaveProperty(
      "placedGiftsNotDecided",
    );
    expect(
      reportGapsRow.safeParse({ ...fees, placed_gifts_not_decided: 0 }).success,
    ).toBe(false);
    expect(
      reportGapsRow.safeParse({ ...first, payouts_not_released: 1 }).success,
    ).toBe(false);
  });

  it.each(REPORT)(
    "gives %s through the report route, byte for byte",
    async (_, database, status, body) => {
      await expect(answerFrom(GET, "", database)).resolves.toEqual({
        status,
        cache: "private, no-store",
        body,
      });
    },
  );

  it.each(MISSING_FROM_IT)(
    "gives %s through the route of what is missing, byte for byte",
    async (_, database, status, body) => {
      await expect(
        answerFrom(GAPS, "?lastMonth=2026-01-01", database),
      ).resolves.toEqual({ status, cache: "private, no-store", body });
    },
  );

  it.each(REPORT.filter((one) => one[2] === 200))(
    "gives %s without a route, as the registry's answer",
    (_, database, __, body) => {
      const given = reportAnswerOf(reportResultOf(database));

      if (given.outcome !== "answered") {
        throw new Error(`Expected an answer: ${given.outcome}`);
      }

      expect(JSON.stringify(given.answer)).toBe(body);
      expect(ACCOUNTING_REPORT_READ.answer.parse(given.answer)).toEqual(
        given.answer,
      );
    },
  );

  it("gives the counts without a route, as the registry's answer", () => {
    const given = gapsAnswerOf(gapsResultOf(said(GAPS_FOUND)));

    if (given.outcome !== "answered") {
      throw new Error(`Expected an answer: ${given.outcome}`);
    }

    expect(ACCOUNTING_REPORT_GAPS_READ.answer.parse(given.answer)).toEqual(
      given.answer,
    );
  });

  it.each(SHARED)("answers %s without a route as no answer", (_, database) => {
    for (const given of [
      reportAnswerOf(reportResultOf(database)),
      gapsAnswerOf(gapsResultOf(database)),
    ]) {
      expect(["not_permitted_or_not_found", "refused"]).toContain(
        given.outcome,
      );
      expect(given).not.toHaveProperty("answer");
    }
  });

  it("keeps the cause of a failure for the log of its caller", () => {
    const { error } = failure("57014");

    expect(gapsAnswerOf(gapsResultOf({ data: null, error }))).toEqual({
      outcome: "unavailable",
      cause: error,
    });
  });
});
