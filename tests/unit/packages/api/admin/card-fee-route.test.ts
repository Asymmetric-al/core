import { serviceClient } from "./staff-clients";
import { staffRequests, staffRpc } from "./staff-requests";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "../../../../../packages/api/src/admin/payment-accounts/card-fee";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";

const rpc =
  vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >();

const staff = staffRequests(
  "caller-token",
  async (url, request) =>
    await staffRpc(url, request, USER, TENANT, async (name, args) => {
      if (name !== "set_card_fee_setting") {
        throw new Error(`Unexpected card fee RPC: ${name}`);
      }

      return await rpc(name, args);
    }),
);

const signIn = (staffRole: "finance" | "development", isTenantAdmin: boolean) =>
  staff.select({
    userId: USER,
    email: "staff@example.org",
    tenantId: TENANT,
    role: "staff",
    staffRole,
    isTenantAdmin,
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  });

const body = {
  choice: "optional_opt_in",
  rateBps: 220,
  revision: 3,
  reason: " Stripe gave us the nonprofit rate ",
};

const save = (sent: unknown = body) =>
  PATCH(
    new NextRequest(
      "https://admin.example.test/api/admin/payment-accounts/card-fee",
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...staff.headers() },
        body: JSON.stringify(sent),
      },
    ),
  );

const saved = {
  choice: "optional_opt_in",
  rate_bps: 220,
  revision: 4,
  changed: true,
  tenant_id: TENANT,
};

const refuse = (code: string, message: string, hint?: string) =>
  rpc.mockResolvedValueOnce({ data: null, error: { code, message, hint } });

beforeEach(() => {
  rpc.mockReset();
  signIn("finance", true);
});

describe("PATCH /api/admin/payment-accounts/card-fee (AL-705)", () => {
  it("saves the choice and the rate on the caller's own session, against the answer the person saw", async () => {
    rpc.mockResolvedValueOnce({ data: saved, error: null });
    const answer = await save();
    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toMatchObject({
      result: {
        choice: "optional_opt_in",
        rateBps: 220,
        revision: 4,
        changed: true,
      },
    });
    expect(rpc.mock.calls).toEqual([
      [
        "set_card_fee_setting",
        {
          p_tenant_id: TENANT,
          p_choice: "optional_opt_in",
          p_rate_bps: 220,
          p_expected_revision: 3,
          p_reason: "Stripe gave us the nonprofit rate",
        },
      ],
    ]);
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("refuses staff who can't manage the payment accounts before it asks the database", async () => {
    signIn("development", false);
    const answer = await save();
    expect(answer.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["a mandatory fee", { choice: "mandatory" }],
    ["no choice", { choice: undefined }],
    ["a rate of nothing", { rateBps: 0 }],
    ["a rate above 5 %", { rateBps: 501 }],
    ["part of a basis point", { rateBps: 220.5 }],
    ["a rate in words", { rateBps: "220" }],
    ["no revision", { revision: undefined }],
    ["a revision below zero", { revision: -1 }],
    ["a reason of two letters", { reason: " ab " }],
    ["a reason of 501 letters", { reason: "a".repeat(501) }],
  ])("refuses %s before it asks the database", async (_, change) => {
    const answer = await save({ ...body, ...change });
    const words: unknown = expect.stringMatching(/\w/);

    expect(answer.status).toBe(400);
    await expect(answer.json()).resolves.toMatchObject({ error: words });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says which reason it needs when none was sent", async () => {
    const answer = await save({ ...body, reason: undefined });
    await expect(answer.json()).resolves.toMatchObject({
      error: "A reason of 3 to 500 characters is required.",
    });
  });

  it("says that somebody else saved first when the answer the person saw is stale", async () => {
    refuse("40001", "card_fee_setting_changed");
    const answer = await save();
    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toMatchObject({
      error:
        "Somebody else saved another answer first. Nothing of yours was saved.",
    });
  });

  it("asks for the password when the database wants a fresh proof", async () => {
    refuse("42501", "Staff verification required.", "FRESH_PROOF_REQUIRED");
    const answer = await save();
    expect(answer.status).toBe(403);
    await expect(answer.json()).resolves.toMatchObject({
      code: "FRESH_PROOF_REQUIRED",
    });
  });

  it.each([
    ["42501", 403],
    ["22023", 400],
    ["XX000", 500],
  ])(
    "answers database error %s with %s and none of its words",
    async (code, status) => {
      refuse(code, "relation tenant_fee_cover_config is secret");
      const answer = await save();
      expect(answer.status).toBe(status);
      await expect(answer.text()).resolves.not.toContain("secret");
    },
  );

  it.each([
    ["another organization", { tenant_id: USER }],
    ["a choice nobody knows", { choice: "mandatory" }],
    ["another choice than was sent", { choice: "off" }],
    ["another rate than was sent", { rate_bps: 290 }],
    ["no revision", { revision: undefined }],
  ])("doesn't pass on an answer with %s as saved", async (_, change) => {
    rpc.mockResolvedValueOnce({ data: { ...saved, ...change }, error: null });
    const answer = await save();
    expect(answer.status).toBe(500);
  });
});
