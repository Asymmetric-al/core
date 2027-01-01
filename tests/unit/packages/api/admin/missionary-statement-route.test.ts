import { serviceClient } from "./staff-clients";
import { staffRequests, staffRpc } from "./staff-requests";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "../../../../../packages/api/src/admin/payment-accounts/missionary-statement";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ENTITY = "00000000-0000-4000-8000-0000000000e1";

const rpc =
  vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >();

const staff = staffRequests(
  "caller-token",
  async (url, request) =>
    await staffRpc(url, request, USER, TENANT, async (name, args) => {
      if (name !== "set_missionary_gift_statement") {
        throw new Error(`Unexpected missionary statement RPC: ${name}`);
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
  legalEntityId: ENTITY,
  statement: " Your gift supports the missionary you chose.\r\nThank you. \n",
  version: 3,
  reason: " The board approved these words ",
};

const WORDS = "Your gift supports the missionary you chose.\nThank you.";

const save = (sent: unknown = body) =>
  PATCH(
    new NextRequest(
      "https://admin.example.test/api/admin/payment-accounts/missionary-statement",
      {
        method: "PATCH",
        headers: { "content-type": "application/json", ...staff.headers() },
        body: JSON.stringify(sent),
      },
    ),
  );

const saved = {
  tenant_id: TENANT,
  legal_entity_id: ENTITY,
  missionary_statement: WORDS,
  missionary_statement_version: 4,
  changed: true,
};

const refuse = (code: string, message: string, hint?: string) =>
  rpc.mockResolvedValueOnce({ data: null, error: { code, message, hint } });

beforeEach(() => {
  rpc.mockReset();
  signIn("finance", true);
});

describe("PATCH /api/admin/payment-accounts/missionary-statement (AL-695)", () => {
  it("saves the words on the caller's own session, against the version the person saw", async () => {
    rpc.mockResolvedValueOnce({ data: saved, error: null });
    const answer = await save();
    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toMatchObject({ result: saved });
    expect(rpc.mock.calls).toEqual([
      [
        "set_missionary_gift_statement",
        {
          p_tenant_id: TENANT,
          p_legal_entity_id: ENTITY,
          p_statement: WORDS,
          p_expected_version: 3,
          p_reason: "The board approved these words",
        },
      ],
    ]);
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it.each(["", " \n\t\u00A0", "\u200B", " \u2060\uFEFF\n\u2800 "])(
    "clears the words for a field with nothing that anybody can see (%j)",
    async (statement) => {
      rpc.mockResolvedValueOnce({
        data: { ...saved, missionary_statement: null },
        error: null,
      });
      const answer = await save({ ...body, statement });
      expect(answer.status).toBe(200);
      expect(rpc.mock.calls[0]?.[1]).toMatchObject({ p_statement: null });
    },
  );

  it("counts signs as a person does: 500 emoji fit", async () => {
    const statement = "😀".repeat(500);
    rpc.mockResolvedValueOnce({
      data: { ...saved, missionary_statement: statement },
      error: null,
    });
    const answer = await save({ ...body, statement });
    expect(answer.status).toBe(200);
  });

  it("refuses staff who can't manage the payment accounts before it asks the database", async () => {
    signIn("development", false);
    const answer = await save();
    expect(answer.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["501 characters", { statement: "é".repeat(501) }, /500 characters/],
    ["no words at all", { statement: undefined }, /500 characters/],
    ["words that aren't text", { statement: ["Hello"] }, /500 characters/],
    ["no legal entity", { legalEntityId: "main" }, /legal entity/],
    ["no version", { version: undefined }, /\w/],
    ["a version below zero", { version: -1 }, /\w/],
    ["part of a version", { version: 1.5 }, /\w/],
    ["no reason", { reason: undefined }, /reason of 3 to 500/],
    ["a reason of two letters", { reason: " ab " }, /reason of 3 to 500/],
    [
      "a reason of 501 letters",
      { reason: "a".repeat(501) },
      /reason of 3 to 500/,
    ],
  ])(
    "refuses %s before it asks the database",
    async (_what, change, message) => {
      const answer = await save({ ...body, ...change });
      const words: unknown = expect.stringMatching(message);
      expect(answer.status).toBe(400);
      await expect(answer.json()).resolves.toMatchObject({ error: words });
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it("says that somebody else saved first when the words the person saw are stale", async () => {
    refuse("40001", "missionary_statement_changed");
    const answer = await save();
    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toMatchObject({
      error: "Somebody else saved other words first. Yours were not saved.",
    });
  });

  it("says what to change when the text has signs that nobody can see", async () => {
    refuse("22023", "missionary_statement_invalid");
    const answer = await save();
    const words: unknown = expect.stringMatching(/can’t be seen/);
    expect(answer.status).toBe(400);
    await expect(answer.json()).resolves.toMatchObject({ error: words });
  });

  it("says that the text can't be used when it names a person who is withheld, and not whom or why", async () => {
    refuse("23514", "missionary_statement_names_person", "Taylor Example");
    const requestId: unknown = expect.any(String);
    const answer = await save();
    expect(answer.status).toBe(400);
    await expect(answer.json()).resolves.toStrictEqual({
      error: "These words can’t be used. Write them without a person’s name.",
      requestId,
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
    ["P0002", 404],
    ["22023", 400],
    ["XX000", 500],
  ])(
    "answers database error %s with %s and none of its words",
    async (code, status) => {
      refuse(code, "relation missionary_gift_statements is secret");
      const answer = await save();
      expect(answer.status).toBe(status);
      await expect(answer.text()).resolves.not.toContain("secret");
    },
  );

  it.each([
    ["another organization", { tenant_id: USER }],
    ["another legal entity", { legal_entity_id: USER }],
    ["other words than were sent", { missionary_statement: "Other words" }],
    ["no version", { missionary_statement_version: undefined }],
  ])("doesn't pass on an answer with %s as saved", async (_, change) => {
    rpc.mockResolvedValueOnce({ data: { ...saved, ...change }, error: null });
    const answer = await save();
    expect(answer.status).toBe(500);
  });
});
