import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "../../../../../packages/api/src/admin/members/member-care";

import { callerFetch, callerHeaders } from "./organization-funds-fixture";
import { staffRpc } from "./staff-requests";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const CARE_ROW = "00000000-0000-4000-8000-00000000a0a9";
const TOKEN = "own-member-care-fixture";

const administrator = {
  userId: "00000000-0000-4000-9000-000000000001",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-00000000a0a1",
  profileId: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.org",
  revision: "1",
  role: "staff" as const,
  staffRole: "development" as const,
  isTenantAdmin: true,
};

type Failure = { code: string; message: string; hint?: string };

const command =
  vi.fn<(args: unknown) => Promise<{ data: unknown; error: Failure | null }>>();

function serve(isTenantAdmin = true) {
  vi.stubGlobal(
    "fetch",
    callerFetch(
      { ...administrator, isTenantAdmin },
      (url, request) =>
        staffRpc(
          url,
          request,
          administrator.userId,
          TENANT,
          async (name, args) => {
            if (name !== "set_own_member_care") {
              throw new Error(`Unexpected RPC ${name}`);
            }

            return await command(args);
          },
        ),
      TOKEN,
    ),
  );
}

function ask(body: unknown, caller = administrator) {
  return POST(
    new NextRequest(
      "https://admin.asymmetric.al/api/admin/members/member-care",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...callerHeaders(caller, TOKEN),
          "x-asym-name-tenant": "core",
        },
        body: JSON.stringify(body),
      },
    ),
  );
}

beforeEach(() => {
  command.mockReset();
  serve();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/admin/members/member-care (AL-2899)", () => {
  it.each([true, false])(
    "sends the caller's own choice (%s) with a trimmed reason and never caches the answer",
    async (enabled) => {
      const result = {
        changed: true,
        enabled,
        tenant_id: TENANT,
        user_id: administrator.userId,
        membership_id: CARE_ROW,
      };

      command.mockResolvedValue({ data: result, error: null });

      const response = await ask({
        enabled,
        reason: "  I look after our families ",
        membershipId: CARE_ROW,
        userId: "someone-else",
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.json()).resolves.toEqual({ result });
      expect(command.mock.calls).toEqual([
        [
          {
            p_tenant_id: TENANT,
            p_enabled: enabled,
            p_reason: "I look after our families",
          },
        ],
      ]);
    },
  );

  it.each([
    [{ enabled: true }, 400],
    [{ enabled: true, reason: "   " }, 400],
    [{ enabled: true, reason: "x".repeat(501) }, 400],
    [{ enabled: "yes", reason: "Families" }, 400],
    [{ reason: "Families" }, 400],
  ])("refuses the input %j before the database", async (body, status) => {
    const response = await ask(body);
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(command).not.toHaveBeenCalled();
  });

  it("refuses staff who are not administrators before the database", async () => {
    serve(false);

    const response = await ask(
      { enabled: true, reason: "Families" },
      { ...administrator, isTenantAdmin: false },
    );

    expect(response.status).toBe(403);
    expect(command).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "another administrator exists",
      code: "42501",
      message:
        "Another administrator must give you the Member care role (internal)",
      status: 403,
      said: "Your organization has another administrator. Ask them to invite you with the Member care role.",
    },
    {
      name: "the Member care role is the administrator role",
      code: "42501",
      message:
        "This Member care role is also an administrator role and cannot be given up here (internal)",
      status: 403,
      said: "This Member care role is also your administrator role. Ask another administrator to change it.",
    },
    {
      name: "any other refusal",
      code: "42501",
      message: "row-level security (internal)",
      status: 403,
      said: "You do not have permission to change your Member Care access.",
    },
    {
      name: "a value the database refuses",
      code: "22023",
      message: "bad value (internal)",
      status: 400,
      said: "Invalid Member Care request.",
    },
    {
      name: "a database failure",
      code: "XX000",
      message: "relation crashed (internal)",
      status: 500,
      said: "Could not change your Member Care access",
    },
  ])("answers in plain words when $name", async (failure) => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    command.mockResolvedValue({
      data: null,
      error: { code: failure.code, message: failure.message },
    });

    const response = await ask({ enabled: true, reason: "Families" });

    expect(response.status).toBe(failure.status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({
      error: failure.said,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("(internal)");
    log.mockRestore();
  });

  it("asks for the password again when the database wants a fresh proof", async () => {
    command.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "Staff verification required.",
        hint: "FRESH_PROOF_REQUIRED",
      },
    });

    const response = await ask({ enabled: true, reason: "Families" });
    expect(response.status).toBe(403);
    expect(response.headers.get("x-asym-fresh-proof")).toBe("required");
  });

  it("does not report success for an answer it cannot read", async () => {
    command.mockResolvedValue({ data: { changed: true }, error: null });
    const response = await ask({ enabled: true, reason: "Families" });
    expect(response.status).toBe(500);
  });
});
