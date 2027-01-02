import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { PUT as PAIR } from "../../../../../packages/api/src/admin/accounting/fund-transfers";
import { POST as START } from "../../../../../packages/api/src/admin/accounting";
import { IMPORT as IMPORT_JOURNALS } from "../../../../../packages/api/src/admin/accounting/entries";
import { POST as CLOSE } from "../../../../../packages/api/src/admin/accounting/close";
import { POST as CONFIRM_CORRECTIONS } from "../../../../../packages/api/src/admin/accounting/corrections";
import { ACCEPTANCE } from "../../../../../packages/api/src/admin/accounting/reconciliation";
import { POST as RELEASE_COSTS } from "../../../../../packages/api/src/admin/accounting/cost-releases";
import { POST as LINK_DESTINATION } from "../../../../../packages/api/src/admin/accounting/payout-destinations";
import { POST as RELEASE_PAYOUTS } from "../../../../../packages/api/src/admin/accounting/payout-releases";
import { POST as SETTLE_PAYOUT } from "../../../../../packages/api/src/admin/accounting/payouts-by-hand";
import { POST as CONFIRM } from "../../../../../packages/api/src/admin/accounting/policy";
import { POST as RELEASE_REFUNDS } from "../../../../../packages/api/src/admin/accounting/refund-releases";
import { POST as RELEASE } from "../../../../../packages/api/src/admin/accounting/releases";
import { POST as SETTLE_MONEY } from "../../../../../packages/api/src/admin/accounting/settle-money";
import { staffRequests, staffRpc } from "../admin/staff-requests";

const TENANT = randomUUID();

const USER = randomUUID();

const RELEASED = {
  postedGiftIds: [randomUUID()],
  reviewSha256: "a".repeat(64),
  reason: "All checked.",
};

const RELEASED_REFUNDS = {
  refunds: [{ refundId: randomUUID(), treatment: null }],
  reviewSha256: RELEASED.reviewSha256,
  reason: RELEASED.reason,
};

const RELEASED_COSTS = {
  costIds: [randomUUID()],
  treatment: null,
  reviewSha256: RELEASED.reviewSha256,
  reason: RELEASED.reason,
};

const RELEASED_PAYOUTS = {
  factIds: [randomUUID()],
  treatment: null,
  reviewSha256: RELEASED.reviewSha256,
  reason: RELEASED.reason,
};

const LINKED_DESTINATION = {
  settlementAccountId: randomUUID(),
  destinationId: "ba_checking",
  bankAccountId: randomUUID(),
  reason: "The last four digits are the same.",
  expectedRevision: 0,
};

const CLOSED = {
  periodStart: "2026-01-01",
  expectedRevision: 1,
  viewSha256: RELEASED.reviewSha256,
  confirmed: [],
  cards: [],
  cardsText: "We have no organization cards.",
  exceptions: [],
  reason: "The bank agrees.",
};

const ACCEPTED = {
  reconciliationId: "eeeeeeee-0000-4000-8000-000000000001",
  expectedRevision: 1,
  changesSha256: RELEASED.reviewSha256,
  reason: "The bank only corrected the wording.",
};

const CONFIRMED = {
  choices: {
    refunds: "within_contribution_income",
    lostDisputes: "within_contribution_income",
  },
  contentSha256: "a".repeat(64),
  expectedVersion: 0,
  accepted: true,
  reason: null,
};

const SETTLED = {
  payout: {
    factId: randomUUID(),
    treatment: null,
    shares: [{ fundId: randomUUID(), amount: 11_700 }],
  },
  previewSha256: "a".repeat(64),
  reason: "The bank's letter names the fund.",
};

const IMPORTED = {
  request: {
    action: "post",
    source: "Payroll",
    preview: "a".repeat(64),
    file: {
      size: 50,
      sha256: "a".repeat(64),
      version: 0,
      mapping: {
        columns: { date: "Date" },
        accounts: {},
        funds: {},
        functions: {},
      },
      journals: [
        {
          date: "2026-01-01",
          reference: "Run",
          reverse: false,
          reason: "",
          lines: [
            {
              row: 2,
              account: "A",
              fund: "B",
              cents: 500,
              purpose: "",
              region: "",
            },
          ],
        },
      ],
    },
  },
};

const SETTLED_MONEY = {
  money: {
    moneyId: randomUUID(),
    treatment: null,
    role: "other_asset",
    accountId: randomUUID(),
    fundId: randomUUID(),
    expenseFunction: null,
    activityRegion: null,
  },
  previewSha256: "a".repeat(64),
  reason: "The missionary pays it back.",
};

const WRITES = [
  ["a release", RELEASE, RELEASED, "create_accounting_release"],
  [
    "a release of refunds",
    RELEASE_REFUNDS,
    RELEASED_REFUNDS,
    "create_accounting_release",
  ],
  [
    "a release of the payment processor's fees",
    RELEASE_COSTS,
    RELEASED_COSTS,
    "create_accounting_release",
  ],
  [
    "a release of the payment processor's payouts",
    RELEASE_PAYOUTS,
    RELEASED_PAYOUTS,
    "create_accounting_release",
  ],
  [
    "an import of journals",
    IMPORT_JOURNALS,
    IMPORTED,
    "import_accounting_journals",
  ],
  [
    "a loan in the opening",
    PAIR,
    {
      openingEntryId: randomUUID(),
      lenderId: randomUUID(),
      borrowerId: randomUUID(),
      amountCents: 200,
    },
    "record_opening_fund_loan",
  ],
  ["a payout that a person settles", SETTLE_PAYOUT, SETTLED, "settle_payout"],
  [
    "money that no gift explains",
    SETTLE_MONEY,
    SETTLED_MONEY,
    "settle_processor_money",
  ],
  [
    "the bank account of the payouts",
    LINK_DESTINATION,
    LINKED_DESTINATION,
    "link_payout_destination",
  ],
  [
    "accepting changed bank evidence",
    ACCEPTANCE,
    ACCEPTED,
    "accept_bank_evidence_change",
  ],
  ["the final close of a month", CLOSE, CLOSED, "hard_close_accounting_period"],
  [
    "the start of the setup",
    START,
    { expectedRevision: 0 },
    "start_accounting_setup",
  ],
  ["the rules for gifts", CONFIRM, CONFIRMED, "confirm_accounting_policy"],
  [
    "the rules for corrections",
    CONFIRM_CORRECTIONS,
    {
      ...CONFIRMED,
      choices: {
        hardClosedMonth: "first_open_month",
        beforeOpening: "accountant_decides",
      },
    },
    "confirm_accounting_policy",
  ],
] as const;

describe("AL-3702: what a write that failed in the database says", () => {
  let code = "";
  let message = "cut off";
  let details: string | null = null;
  let called: string[] = [];

  const caller = staffRequests(
    "caller-token",
    async (url, request) =>
      await staffRpc(url, request, USER, TENANT, async (name) => {
        called.push(name);

        return await Promise.resolve({
          data: null,
          error: { code, message, details, hint: null },
        });
      }),
  );

  beforeEach(() => {
    called = [];
    message = "cut off";
    details = null;
    caller.select({
      tenantId: TENANT,
      userId: USER,
      profileId: randomUUID(),
      email: "staff@example.test",
      assignmentId: randomUUID(),
      role: "staff",
      staffRole: "finance",
      isTenantAdmin: true,
      revision: "1",
    });
  });

  const answerOf = async (post: typeof RELEASE, body: JsonObject) => {
    const response = await post(
      new NextRequest("https://admin.example.test/api/admin/accounting", {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify({ ...body, commandId: randomUUID() }),
      }),
    );

    const answer: unknown = await response.json();

    return { status: response.status, body: answer };
  };

  it.each(WRITES)(
    "says that this try saved nothing when %s ran out of time and was rolled back",
    async (_name, post, body, command) => {
      code = "57014";
      await expect(answerOf(post, body)).resolves.toMatchObject({
        status: 409,
        body: {
          code: "not_saved",
          error:
            "This try couldn’t be finished and saved nothing. Check the page, then try again.",
        },
      });
      expect(called).toStrictEqual([command]);
    },
  );

  it.each(WRITES)(
    "keeps the careful words when the answer to %s doesn’t prove a rollback",
    async (_name, post, body) => {
      code = "08006";
      await expect(answerOf(post, body)).resolves.toMatchObject({
        status: 503,
        body: { code: "unavailable" },
      });
    },
  );

  it("names the bank account and the day when a release would change a reconciled balance", async () => {
    code = "23R01";
    message = "accounting_entry_changes_reconciled_balance";
    details = JSON.stringify({
      account_id: randomUUID(),
      end_date: "2026-01-31",
      bank_account: "Main checking",
    });
    await expect(answerOf(RELEASE, RELEASED)).resolves.toMatchObject({
      status: 422,
      body: {
        code: "balance_is_reconciled",
        error:
          "“Main checking” is reconciled to January 31, 2026, so nothing dated on or before that day can change its balance. Reopen that reconciliation first, or use a later date.",
      },
    });
  });

  it.each([null, "not JSON", "{}"])(
    "says only that nothing was saved when the refusal names no account: %s",
    async (given) => {
      code = "23R01";
      details = given;
      await expect(answerOf(RELEASE, RELEASED)).resolves.toMatchObject({
        status: 409,
        body: { code: "not_saved" },
      });
    },
  );
});
