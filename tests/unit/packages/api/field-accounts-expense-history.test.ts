import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ownExpensesRow } from "../../../../packages/api/src/field-accounts/expenses/claim-rows";
import { GET } from "../../../../packages/api/src/field-accounts/expenses/own-expenses";
import { administrator } from "./admin/organization-funds-fixture";
import { staffRequests, staffRpc } from "./admin/staff-requests";

import type { JsonObject } from "@asym/database/types";

const when = "2026-12-23T10:05:00Z";

const claim = {
  claim_id: "expense",
  version: 3,
  support_assignment_id: "current",
  label: "Current assignment",
  legal_entity_id: "entity",
  legal_entity_name: "Sending organization",
  incurred_on: "2026-12-21",
  merchant: "Rail",
  business_purpose: "Travel to field office",
  currency: "usd",
  amount_minor: 13_742,
  day_is_covered: true,
  sent_version: 2,
  sent_at: null,
  sent_details_hidden: true,
  sent_amount_minor: null,
  sent_currency: null,
  previous_submission: null,
  decision: null,
};

const history = {
  outcome: "found",
  choices: [],
  expenses: [],
  has_more: false,
  observed_at: when,
};

function read(expense: unknown) {
  return ownExpensesRow.safeParse({ ...history, expenses: [expense] });
}

describe("the expense history response during a rolling deployment", () => {
  const route = "https://missionary.example.test/api/missionary/expenses";

  const rpc =
    vi.fn<
      (
        name: string,
        args: JsonObject,
        list: string | null,
      ) => Promise<JsonObject>
    >();

  const session = staffRequests(
    "expense-session",
    async (url, request) =>
      await staffRpc(
        url,
        request,
        administrator.userId,
        administrator.tenantId,
        async (name, args) => ({
          data: await rpc(
            name,
            args,
            request.headers.get("x-asym-expense-list"),
          ),
          error: null,
        }),
      ),
  );

  beforeEach(() => {
    session.select({
      ...administrator,
      role: "missionary",
      staffRole: null,
      isTenantAdmin: false,
    });
  });

  it.each([
    ["entry", "history", "offered", "history", true],
    ["entry", "history", "not_found", "history", true],
    ["history", null, "found", "history", null],
    ["history", null, "not_found", "history", null],
    ["entry", null, "offered", null, true],
    ["entry", "unknown", "not_found", null, true],
    [null, "history", "not_found", null, false],
    [null, null, "not_found", null, false],
  ] as const)(
    "maps view %s, list %s and outcome %s to list acknowledgement %s",
    async (view, list, outcome, expected, entryOnly) => {
      rpc.mockResolvedValue(
        outcome === "found" ? { ...history, expenses: [claim] } : { outcome },
      );
      const headers = new Headers(session.headers());

      if (view) {
        headers.set("x-asym-expense-view", view);
      }

      if (list) {
        headers.set("x-asym-expense-list", list);
      }

      const response = await GET(new NextRequest(route, { headers }));

      expect(response.status).toBe(200);
      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        "read_own_expenses",
        expect.objectContaining({ p_entry_only: entryOnly }),
        view === "entry" ? expected : null,
      );
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      await expect(response.json()).resolves.toMatchObject({ state: outcome });
      expect(response.headers.get("x-asym-expense-list")).toBe(expected);
    },
  );

  it("projects only the opaque assignment revision from the claimant's eligibility data", async () => {
    const revision = "0123456789abcdef0123456789abcdef";

    rpc.mockResolvedValue({
      ...history,
      assignment_revision: revision,
      eligible_assignment_ids: ["private"],
    });

    const response = await GET(
      new NextRequest(route, {
        headers: { ...session.headers(), "x-asym-expense-view": "history" },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      state: "found",
      choices: [],
      expenses: [],
      hasMore: false,
      observedAt: when,
      assignmentRevision: revision,
    });
  });
});

describe("expense submission details after reassignment", () => {
  it("leaves the assignment revision absent on an older history row", () => {
    expect(ownExpensesRow.parse(history)).not.toHaveProperty(
      "assignmentRevision",
    );
  });

  it.each([
    null,
    "",
    "a".repeat(31),
    "A".repeat(32),
    "g".repeat(32),
    "a".repeat(33),
  ])("rejects a malformed assignment revision %j", (revision) => {
    expect(
      ownExpensesRow.safeParse({ ...history, assignment_revision: revision })
        .success,
    ).toBe(false);
  });

  it("keeps the newer draft distinct from a previous submission the writer can no longer read", () => {
    expect(read(claim)).toMatchObject({
      success: true,
      data: {
        expenses: [
          {
            version: 3,
            amountMinor: 13_742,
            sent: {
              version: 2,
              sentAt: null,
              amountMinor: null,
              currency: null,
              exponent: null,
              previousSubmission: null,
              decision: null,
            },
          },
        ],
      },
    });
  });

  it.each([
    { sent_details_hidden: false },
    { sent_details_hidden: undefined },
    { sent_version: null },
    { sent_version: 3 },
    { sent_at: when },
    { sent_amount_minor: 17_342, sent_currency: "usd" },
    { sent_at: when, sent_amount_minor: 17_342, sent_currency: "usd" },
    {
      previous_submission: {
        version: 1,
        amount_minor: 10_000,
        currency: "usd",
      },
    },
    {
      decision: {
        disposition: "rejected",
        note: "Mileage",
        decided_at: when,
        owed_minor: null,
      },
    },
  ])("rejects an inconsistent hidden submission %j", (override) => {
    expect(read({ ...claim, ...override }).success).toBe(false);
  });

  it("rejects a visible submission newer than the writer's current version", () => {
    expect(
      read({
        ...claim,
        sent_details_hidden: false,
        sent_version: 4,
        sent_at: when,
        sent_amount_minor: 17_342,
        sent_currency: "usd",
      }).success,
    ).toBe(false);
  });

  it("rejects the older reader's submission when it lacks the original amount", () => {
    const {
      sent_amount_minor: _amount,
      sent_currency: _currency,
      previous_submission: _previous,
      sent_details_hidden: _hidden,
      ...base
    } = claim;

    expect(read({ ...base, sent_at: when }).success).toBe(false);
  });

  it("accepts a complete visible submission when the redaction flag is absent", () => {
    expect(
      read({
        ...claim,
        sent_details_hidden: undefined,
        sent_at: when,
        sent_amount_minor: 17_342,
        sent_currency: "usd",
      }),
    ).toMatchObject({
      success: true,
      data: {
        expenses: [{ sent: { version: 2, amountMinor: 17_342, exponent: 2 } }],
      },
    });
  });
});
