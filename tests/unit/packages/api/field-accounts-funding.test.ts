import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as doorway } from "../../../../packages/api/src/field-accounts";
import {
  GET as assignments,
  POST as create,
} from "../../../../packages/api/src/field-accounts/support-assignments";
import { administrator } from "./admin/organization-funds-fixture";
import { staffRequests, staffRpc } from "./admin/staff-requests";

const URL = "https://admin.example.test/api/admin/field-accounts";
const ENTITY = "aaaaaaaa-0000-4000-8000-000000000001";
const WHEN = "2026-12-23T10:05:00Z";

const fundraising = {
  current_funding: 93_157,
  current_amount: 62_843,
  donations: [{ amount: 2051 }, { amount: 3783 }],
  raisedCents: 5834,
  analytics: { last12Cents: 74_319 },
};

const rpc = vi.fn<(name: string) => Promise<JsonObject>>();

const staff = staffRequests(
  "caller-token",
  async (url, request) =>
    await staffRpc(
      url,
      request,
      administrator.userId,
      administrator.tenantId,
      async (name) => ({ data: await rpc(name), error: null }),
    ),
);

function createAssignment(extra: JsonObject) {
  return create(
    new NextRequest(`${URL}/support-assignments`, {
      method: "POST",
      headers: { ...staff.headers(), "content-type": "application/json" },
      body: JSON.stringify({
        legalEntityId: ENTITY,
        label: "North",
        currency: "usd",
        currencyVersion: 0,
        confirmCurrency: true,
        commandId: "aaaaaaaa-0000-4000-8000-000000000002",
        ...extra,
      }),
    }),
  );
}

describe("AL-1135: Field Account operations have no legacy funding authority", () => {
  beforeEach(() => {
    rpc.mockReset();
    staff.select(administrator);
  });

  it("returns only the not-started doorway even alongside fundraising figures", async () => {
    rpc.mockResolvedValue({
      outcome: "found",
      status: "not_started",
      legal_entity_id: ENTITY,
      legal_entity_name: "Quiet Org",
      observed_at: WHEN,
      ...fundraising,
    });

    const response = await doorway(
      new NextRequest(URL, { headers: staff.headers() }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toStrictEqual({
      state: "found",
      doorway: {
        status: "not_started",
        legalEntity: { id: ENTITY, name: "Quiet Org" },
        observedAt: WHEN,
      },
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("read_field_accounts_doorway");
  });

  it("lists an account and its currency without turning gift history into a balance", async () => {
    rpc.mockResolvedValue({
      outcome: "found",
      legal_entities: [],
      support_assignments: [
        {
          support_assignment_id: "assignment",
          label: "North",
          legal_entity_id: ENTITY,
          legal_entity_name: "Quiet Org",
          created_at: WHEN,
          field_accounts: [
            { field_account_id: "account", currency: "usd", ...fundraising },
          ],
          ...fundraising,
        },
      ],
      has_more: false,
      observed_at: WHEN,
      ...fundraising,
    });

    const response = await assignments(
      new NextRequest(`${URL}/support-assignments`, {
        headers: staff.headers(),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({
      legalEntities: [],
      supportAssignments: [
        {
          supportAssignmentId: "assignment",
          label: "North",
          legalEntity: { id: ENTITY, name: "Quiet Org" },
          createdAt: WHEN,
          fieldAccounts: [{ fieldAccountId: "account", currency: "usd" }],
        },
      ],
      hasMore: false,
      observedAt: WHEN,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "read_field_support_assignments",
    );
  });

  it.each(["applied", "exact_replay"])(
    "reports assignment creation (%s) without claiming a starting balance",
    async (outcome) => {
      rpc.mockResolvedValue({
        outcome,
        legal_entity_id: ENTITY,
        support_assignment_id: "assignment",
        field_account_id: "account",
        currency: "usd",
        currency_version: 1,
        created_at: WHEN,
        ...fundraising,
      });

      const response = await createAssignment({});

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toStrictEqual({
        outcome,
        legalEntityId: ENTITY,
        supportAssignmentId: "assignment",
        fieldAccountId: "account",
        currency: "usd",
        currencyVersion: 1,
        createdAt: WHEN,
      });
      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        "create_field_support_assignment",
      );
    },
  );

  it.each(Object.entries(fundraising))(
    "refuses a caller's %s before reading or creating an account",
    async (key, value) => {
      const responses = [
        await doorway(
          new NextRequest(`${URL}?${key}=1`, { headers: staff.headers() }),
        ),
        await assignments(
          new NextRequest(`${URL}/support-assignments?${key}=1`, {
            headers: staff.headers(),
          }),
        ),
        await createAssignment({ [key]: value }),
      ];

      for (const response of responses) {
        expect(response.status).toBe(404);
        await expect(response.json()).resolves.toMatchObject({
          code: "not_permitted_or_not_found",
        });
      }

      expect(rpc).not.toHaveBeenCalled();
    },
  );
});
