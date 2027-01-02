import type { JsonObject } from "@asym/database/types";

export const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";

const COMMAND_ID = "cccccccc-0000-4000-8000-000000000001";

const PLACE = {
  legal_entity_id: ENTITY,
  opening_date: "2026-01-01",
  months: [
    {
      period_start: "2026-01-01",
      period_end: "2026-01-31",
      fiscal_year_start: "2026-01-01",
      state: "soft_closed",
      out_of_date: false,
    },
    {
      period_start: "2026-02-01",
      period_end: "2026-02-28",
      fiscal_year_start: "2026-01-01",
      state: "open",
      out_of_date: true,
    },
  ],
};

const REPORT = {
  outcome: "found",
  currency: "usd",
  ...PLACE,
  first_month: "2026-01-01",
  last_month: "2026-02-01",
  period_revision: 4,
  mark: { entry_id: "ffffffff-0000-4000-8000-000000000001", entries: 2 },
  cash_definition: "accepted",
  roles: [{ account_role: "bank", account_class: "asset" }],
  accounts: [
    {
      account_id: "bbbbbbbb-0000-4000-8000-000000001000",
      account_role: "bank",
      number: "1000",
      name: "Checking",
      retired: false,
    },
  ],
  funds: [
    {
      fund_id: "eeeeeeee-0000-4000-8000-000000000001",
      name: "General",
      closed: false,
    },
    {
      fund_id: "eeeeeeee-0000-4000-8000-000000000002",
      name: null,
      closed: true,
    },
  ],
  designations: [
    {
      designation_id: "dddddddd-0000-4000-8000-000000000001",
      name: "Building",
      amount: 150_050,
    },
  ],
  figures: [
    {
      account_id: "bbbbbbbb-0000-4000-8000-000000001000",
      fund_id: "eeeeeeee-0000-4000-8000-000000000001",
      donor_restriction: "not_applicable",
      expense_function: null,
      before: 1050,
      debits: 2075,
      credits: 310,
    },
  ],
};

const GAPS = {
  outcome: "found",
  currency: "usd",
  legal_entity_id: ENTITY,
  entries: 2,
  opening_recorded: true,
  gifts_not_released: 3,
  gifts_changed: 1,
  terms_not_decided: 4,
  placed_gifts_not_decided: 9,
  gifts_without_terms: 5,
  shared_cost_months: 6,
  shared_cost_month_starts: ["2026-02-01", "2026-01-01"],
  more_shared_cost_months: true,
  fees_not_released: 7,
  payouts_not_released: 8,
  activity_location: "not_decided",
};

const changed = (outcome: string) => ({
  outcome,
  legal_entity_id: ENTITY,
  period_start: "2026-01-01",
  revision: 7,
});

export const MONTHS = {
  legalEntityId: ENTITY,
  firstMonth: "2026-01-01",
  lastMonth: "2026-02-01",
};

export const LAST_MONTH = { legalEntityId: ENTITY, lastMonth: "2026-02-01" };

export const CLOSING = {
  legalEntityId: ENTITY,
  action: "soft_close",
  periodStart: "2026-01-01",
  expectedRevision: 6,
  reason: "The bank agrees.",
  commandId: COMMAND_ID,
};

export type Handler =
  | "accounting.report.read"
  | "accounting.report_gaps.read"
  | "accounting.month.change";

export interface Recorded {
  readonly handler: Handler;
  readonly outcome: string;
  readonly given: JsonObject;
  readonly database: { readonly data: unknown; readonly error: unknown };
  readonly status: number;
  readonly body: string;
}

const says = (data: unknown) => ({ data, error: null });

const fails = (code: string) => ({
  data: null,
  error: { code, message: "Stopped.", hint: null, details: null },
});

const outcomeOf =
  (handler: Handler, given: JsonObject) =>
  (
    outcome: string,
    database: Recorded["database"],
    status: number,
    body: string,
  ): Recorded => ({ handler, outcome, given, database, status, body });

const report = outcomeOf("accounting.report.read", MONTHS);

const gaps = outcomeOf("accounting.report_gaps.read", LAST_MONTH);

const month = outcomeOf("accounting.month.change", CLOSING);

const NOT_FOUND =
  '{"code":"not_permitted_or_not_found","error":"Accounting wasn’t found.","requestId":"<id>"}';

export const RECORDED: readonly Recorded[] = [
  report(
    "found",
    says(REPORT),
    200,
    '{"state":"found","report":{"legalEntityId":"aaaaaaaa-0000-4000-8000-00000000000a","openingDate":"2026-01-01","months":[{"periodStart":"2026-01-01","periodEnd":"2026-01-31","fiscalYearStart":"2026-01-01","state":"soft_closed","outOfDate":false},{"periodStart":"2026-02-01","periodEnd":"2026-02-28","fiscalYearStart":"2026-01-01","state":"open","outOfDate":true}],"currency":"usd","firstMonth":"2026-01-01","lastMonth":"2026-02-01","periodRevision":4,"mark":{"entryId":"ffffffff-0000-4000-8000-000000000001","entries":2},"cashDefinition":"accepted","roles":[{"accountRole":"bank","accountClass":"asset"}],"accounts":[{"accountId":"bbbbbbbb-0000-4000-8000-000000001000","accountRole":"bank","number":"1000","name":"Checking","retired":false}],"funds":[{"fundId":"eeeeeeee-0000-4000-8000-000000000001","name":"General","closed":false},{"fundId":"eeeeeeee-0000-4000-8000-000000000002","name":null,"closed":true}],"designations":[{"designationId":"dddddddd-0000-4000-8000-000000000001","name":"Building","amountCents":150050}],"figures":[{"accountId":"bbbbbbbb-0000-4000-8000-000000001000","fundId":"eeeeeeee-0000-4000-8000-000000000001","donorRestriction":"not_applicable","expenseFunction":null,"beforeCents":1050,"debitCents":2075,"creditCents":310}]}}',
  ),
  report(
    "before opening",
    says({ outcome: "before_opening", ...PLACE }),
    200,
    '{"state":"before_opening","books":{"legalEntityId":"aaaaaaaa-0000-4000-8000-00000000000a","openingDate":"2026-01-01","months":[{"periodStart":"2026-01-01","periodEnd":"2026-01-31","fiscalYearStart":"2026-01-01","state":"soft_closed","outOfDate":false},{"periodStart":"2026-02-01","periodEnd":"2026-02-28","fiscalYearStart":"2026-01-01","state":"open","outOfDate":true}]}}',
  ),
  report(
    "books not started",
    says({ outcome: "books_not_started" }),
    200,
    '{"state":"books_not_started"}',
  ),
  report(
    "setup not started",
    says({ outcome: "setup_not_started" }),
    200,
    '{"state":"blocked","reason":"setup_not_started"}',
  ),
  report(
    "month unknown",
    says({ outcome: "refused", reason: "month_unknown" }),
    422,
    '{"code":"month_unknown","error":"Your books don’t have this month yet. Choose another one.","requestId":"<id>"}',
  ),
  report(
    "report changed",
    says({ outcome: "refused", reason: "report_changed" }),
    409,
    '{"code":"report_changed","error":"Your books changed since this report was read. Read the report again.","requestId":"<id>"}',
  ),
  report("not found", says({ outcome: "not_found" }), 404, NOT_FOUND),
  report("not permitted", fails("42501"), 404, NOT_FOUND),
  report(
    "unavailable",
    fails("57014"),
    503,
    '{"code":"unavailable","error":"Your report couldn’t be read. Try again.","requestId":"<id>"}',
  ),
  gaps(
    "found",
    says(GAPS),
    200,
    '{"gaps":{"legalEntityId":"aaaaaaaa-0000-4000-8000-00000000000a","currency":"usd","entries":2,"openingRecorded":true,"giftsNotReleased":3,"giftsChanged":1,"termsNotDecided":4,"placedGiftsNotDecided":9,"giftsWithoutTerms":5,"sharedCostMonths":6,"sharedCostMonthStarts":["2026-02-01","2026-01-01"],"moreSharedCostMonths":true,"feesNotReleased":7,"payoutsNotReleased":8,"activityLocation":"not_decided"}}',
  ),
  gaps(
    "books not started",
    says({ outcome: "books_not_started" }),
    404,
    NOT_FOUND,
  ),
  gaps(
    "setup not started",
    says({ outcome: "setup_not_started" }),
    404,
    NOT_FOUND,
  ),
  gaps(
    "month unknown",
    says({ outcome: "refused", reason: "month_unknown" }),
    422,
    '{"code":"month_unknown","error":"Your books don’t have this month yet. Choose another one.","requestId":"<id>"}',
  ),
  gaps(
    "before opening",
    says({
      outcome: "refused",
      reason: "month_unknown",
      opening_date: "2026-01-01",
    }),
    422,
    '{"code":"before_opening","error":"Your books start on 1 January 2026. Choose that month or a later one.","requestId":"<id>"}',
  ),
  gaps("not found", says({ outcome: "not_found" }), 404, NOT_FOUND),
  gaps(
    "unavailable",
    fails("57014"),
    503,
    '{"code":"unavailable","error":"What’s missing from this report couldn’t be read. Try again.","requestId":"<id>"}',
  ),
  month(
    "applied",
    says(changed("applied")),
    200,
    '{"outcome":"applied","legalEntityId":"aaaaaaaa-0000-4000-8000-00000000000a","periodStart":"2026-01-01","revision":7}',
  ),
  month(
    "exact replay",
    says(changed("exact_replay")),
    200,
    '{"outcome":"exact_replay","legalEntityId":"aaaaaaaa-0000-4000-8000-00000000000a","periodStart":"2026-01-01","revision":7}',
  ),
  month(
    "refused",
    says({ outcome: "refused", reason: "earlier_period_open" }),
    422,
    '{"code":"earlier_period_open","error":"Close the months before it first.","requestId":"<id>"}',
  ),
  month(
    "stale",
    says({ outcome: "stale" }),
    409,
    '{"code":"stale","error":"Somebody else closed or reopened a month first, so your request wasn’t used. Check what it says now.","requestId":"<id>"}',
  ),
  month(
    "semantic conflict",
    says({ outcome: "semantic_conflict" }),
    409,
    '{"code":"semantic_conflict","error":"This request was already used for something else. Reload the page and try again.","requestId":"<id>"}',
  ),
  month(
    "setup not started",
    says({ outcome: "setup_not_started" }),
    409,
    '{"code":"setup_not_started","error":"Start accounting setup before you close any months.","requestId":"<id>"}',
  ),
  month("not found", says({ outcome: "not_found" }), 404, NOT_FOUND),
  month(
    "not saved",
    fails("57014"),
    409,
    '{"code":"not_saved","error":"This try couldn’t be finished and saved nothing. Check the page, then try again.","requestId":"<id>"}',
  ),
  month(
    "unconfirmed",
    fails("08006"),
    503,
    '{"code":"unavailable","error":"We couldn’t tell whether this was saved. Check the page before you try again.","requestId":"<id>"}',
  ),
];
