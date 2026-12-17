import { callerFetch } from "../organization-funds-fixture";
import type { Caller } from "../organization-funds-fixture";
import {
  createE2EAuthCookieValue,
  E2E_AUTH_COOKIE_NAMES,
} from "@asym/auth/e2e-auth";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../../../fixtures/auth-memberships";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";

const state = vi.hoisted(() => ({
  hasSession: true,
  rpcMock: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),

  adminCalls: 0,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    state.adminCalls += 1;
    throw new Error("Member Care handler must not call getAdminClient");
  },
  createAdminClient: () => {
    state.adminCalls += 1;
    throw new Error("Member Care handler must not call createAdminClient");
  },
}));

let actor: Caller;
let sessionlessCookie: string;

const careRpcs = new Set([
  "create_care_thread_post",
  "create_care_private_note",
  "upsert_care_goal",
  "log_care_activity",
  "upsert_care_requirement",
  "set_manual_attention_flag",
  "member_care_directory_rows",
]);

const memberFetch = vi.fn<typeof fetch>(async (input, init) => {
  const url = postgrestRequestUrl(input);
  const call = new Request(input, init);

  if (
    call.method === "GET" &&
    url.origin === "https://example.supabase.co" &&
    [
      "/rest/v1/member_care_goals",
      "/rest/v1/member_care_requirements",
    ].includes(url.pathname) &&
    url.searchParams.get("tenant_id") === `eq.${TENANT_ID}`
  ) {
    return Response.json([]);
  }

  if (
    call.method !== "POST" ||
    !url.pathname.startsWith("/rest/v1/rpc/") ||
    !careRpcs.has(url.pathname.slice("/rest/v1/rpc/".length)) ||
    url.search
  ) {
    throw new Error(`Unexpected care request ${url}`);
  }

  const { data, error } = await state.rpcMock();

  return Response.json(error ?? data, { status: error === null ? 200 : 400 });
});

const transport = vi.fn<typeof fetch>();

const requestId: unknown = expect.any(String);

const TENANT_ID = "00000000-0000-0000-0000-000000000001";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const ASSIGNMENT_ID = "22222222-2222-4222-8222-222222222222";
const MISSIONARY_ID = "33333333-3333-4333-8333-333333333333";
const RETURNED_ID = "44444444-4444-4444-8444-444444444444";

function setStaffActor(staffRole: "member_care" | "development" | "finance") {
  actor = {
    tenantId: TENANT_ID,
    userId: USER_ID,
    email: "care@example.test",
    profileId: USER_ID,
    assignmentId: ASSIGNMENT_ID,
    role: "staff",
    staffRole,
    isTenantAdmin: staffRole === "development",
    revision: "2026-11-24T00:00:00Z",
  };
}

function makeReq(
  path: string,
  method: "GET" | "POST" | "PATCH",
  body?: BodyInit,
  contentType: string | null = "application/json",
) {
  const headers = new Headers({ "x-asym-role-class": actor.role });

  if (state.hasSession) {
    headers.set("authorization", "Bearer care-fixture");
  } else {
    headers.set("cookie", sessionlessCookie);
  }

  if (contentType) {
    headers.set("content-type", contentType);
  }

  return new NextRequest(`http://localhost${path}`, {
    method,
    headers,
    body,
  });
}

describe("Member Care handlers contract, Zod validation, and static 500 error isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transport.mockImplementation(async (input, init) => {
      const call = new Request(input, init);
      const url = new URL(call.url);

      const read =
        url.pathname === "/auth/v1/user" ||
        url.pathname === "/rest/v1/profiles";

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        call.method !== (read ? "GET" : "POST")
      ) {
        throw new Error(`Unexpected care destination ${url}`);
      }

      return await callerFetch(
        actor,
        (_url, req) => memberFetch(req),
        "care-fixture",
      )(call);
    });
    vi.stubGlobal("fetch", transport);
    state.adminCalls = 0;
    state.hasSession = true;
    setStaffActor("member_care");
    state.rpcMock.mockResolvedValue({
      data: [{ id: RETURNED_ID }],
      error: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    for (const result of [
      ...transport.mock.settledResults,
      ...memberFetch.mock.settledResults,
    ]) {
      if (result.type !== "fulfilled") {
        if (result.value instanceof Error) {
          throw result.value;
        }

        throw new Error("Unexpected member care request", {
          cause: result.value,
        });
      }
    }
  });

  it("contains zero use cache directives in reads/member-care.ts", () => {
    const src = readFileSync("packages/api/src/reads/member-care.ts", "utf-8");
    expect(src).not.toMatch(/["']use cache["']/);
    expect(src).not.toContain("getAdminClient");
    expect(src).not.toContain("actorIsSuperAdmin");
  });

  it("gates all 9 routes on care.access and SESSION_REQUIRED without touching getAdminClient", async () => {
    const routes = await Promise.all([
      import("../../../../../../apps/admin/app/api/admin/member-care/dashboard/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/directory/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/directory/[id]/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/thread/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/private-notes/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/goals/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/activity/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/requirements/route"),
      import("../../../../../../apps/admin/app/api/admin/member-care/attention/route"),
    ]);

    setStaffActor("development");

    const devResponses = await Promise.all([
      routes[0].GET(makeReq("/api/admin/member-care/dashboard", "GET")),
      routes[1].GET(makeReq("/api/admin/member-care/directory", "GET")),
      routes[2].GET(
        makeReq(`/api/admin/member-care/directory/${MISSIONARY_ID}`, "GET"),
        { params: Promise.resolve({ id: MISSIONARY_ID }) },
      ),
      routes[3].POST(
        makeReq(
          "/api/admin/member-care/thread",
          "POST",
          JSON.stringify({ personnelId: MISSIONARY_ID, content: "x" }),
        ),
      ),
      routes[4].POST(
        makeReq(
          "/api/admin/member-care/private-notes",
          "POST",
          JSON.stringify({ personnelId: MISSIONARY_ID, content: "x" }),
        ),
      ),
      routes[5].POST(
        makeReq(
          "/api/admin/member-care/goals",
          "POST",
          JSON.stringify({ personnelId: MISSIONARY_ID, title: "x" }),
        ),
      ),
      routes[6].POST(
        makeReq(
          "/api/admin/member-care/activity",
          "POST",
          JSON.stringify({
            personnelId: MISSIONARY_ID,
            type: "Check-in",
            content: "x",
          }),
        ),
      ),
      routes[7].POST(
        makeReq(
          "/api/admin/member-care/requirements",
          "POST",
          JSON.stringify({
            personnelId: MISSIONARY_ID,
            activityType: "Check-in",
            intervalDays: 30,
          }),
        ),
      ),
      routes[8].PATCH(
        makeReq(
          "/api/admin/member-care/attention",
          "PATCH",
          JSON.stringify({
            personnelId: MISSIONARY_ID,
            manualAttention: true,
          }),
        ),
      ),
    ]);

    for (const res of devResponses) {
      expect(res.status).toBe(403);
    }

    setStaffActor("member_care");
    state.hasSession = false;
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("ASYM_E2E_AUTH_SURFACE", "admin");

    const cookie = await createE2EAuthCookieValue({
      userId: USER_ID,
      profileId: USER_ID,
      tenantId: TENANT_ID,
      role: "staff",
      memberships: [
        {
          id: ASSIGNMENT_ID,
          tenantId: TENANT_ID,
          role: "staff",
          staffRole: "member_care",
          isTenantAdmin: false,
        },
      ],
    });

    sessionlessCookie = `${E2E_AUTH_COOKIE_NAMES.admin}=${cookie}`;

    const sessionlessResponses = await Promise.all([
      routes[0].GET(makeReq("/api/admin/member-care/dashboard", "GET")),
      routes[3].POST(
        makeReq(
          "/api/admin/member-care/thread",
          "POST",
          JSON.stringify({ personnelId: MISSIONARY_ID, content: "x" }),
        ),
      ),
      routes[4].POST(
        makeReq(
          "/api/admin/member-care/private-notes",
          "POST",
          JSON.stringify({ personnelId: MISSIONARY_ID, content: "x" }),
        ),
      ),
    ]);

    for (const res of sessionlessResponses) {
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toMatchObject({
        code: "SESSION_REQUIRED",
        requestId,
      });
    }

    expect(state.adminCalls).toBe(0);
  });

  it("maps P0002 to identical static 404, 22023 to plain 422, and 42501 to 403 without logging across all 6 write routes (W4b-R15)", async () => {
    const [thread, notes, goals, activity, reqs, attention] = await Promise.all(
      [
        import("../../../../../../apps/admin/app/api/admin/member-care/thread/route"),
        import("../../../../../../apps/admin/app/api/admin/member-care/private-notes/route"),
        import("../../../../../../apps/admin/app/api/admin/member-care/goals/route"),
        import("../../../../../../apps/admin/app/api/admin/member-care/activity/route"),
        import("../../../../../../apps/admin/app/api/admin/member-care/requirements/route"),
        import("../../../../../../apps/admin/app/api/admin/member-care/attention/route"),
      ],
    );

    const cases = [
      {
        name: "thread",
        call: () =>
          thread.POST(
            makeReq(
              "/api/admin/member-care/thread",
              "POST",
              JSON.stringify({
                personnelId: MISSIONARY_ID,
                content: "SENSITIVE_THREAD_TEXT",
              }),
            ),
          ),
        expected500: "Failed to create thread post.",
      },
      {
        name: "private-notes",
        call: () =>
          notes.POST(
            makeReq(
              "/api/admin/member-care/private-notes",
              "POST",
              JSON.stringify({
                personnelId: MISSIONARY_ID,
                content: "SENSITIVE_NOTE_TEXT",
              }),
            ),
          ),
        expected500: "Internal error",
      },
      {
        name: "goals",
        call: () =>
          goals.POST(
            makeReq(
              "/api/admin/member-care/goals",
              "POST",
              JSON.stringify({
                personnelId: MISSIONARY_ID,
                title: "SENSITIVE_GOAL_TEXT",
              }),
            ),
          ),
        expected500: "Failed to upsert care goal.",
      },
      {
        name: "activity",
        call: () =>
          activity.POST(
            makeReq(
              "/api/admin/member-care/activity",
              "POST",
              JSON.stringify({
                personnelId: MISSIONARY_ID,
                type: "Check-in",
                content: "SENSITIVE_ACTIVITY_TEXT",
              }),
            ),
          ),
        expected500: "Failed to log care activity.",
      },
      {
        name: "requirements",
        call: () =>
          reqs.POST(
            makeReq(
              "/api/admin/member-care/requirements",
              "POST",
              JSON.stringify({
                personnelId: MISSIONARY_ID,
                activityType: "Check-in",
                intervalDays: 30,
                notes: "SENSITIVE_REQ_TEXT",
              }),
            ),
          ),
        expected500: "Failed to upsert care requirement.",
      },
      {
        name: "attention",
        call: () =>
          attention.PATCH(
            makeReq(
              "/api/admin/member-care/attention",
              "PATCH",
              JSON.stringify({
                personnelId: MISSIONARY_ID,
                manualAttention: true,
              }),
            ),
          ),
        expected500: "Failed to set manual attention flag.",
      },
    ];

    const consoleSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      state.rpcMock.mockResolvedValue({
        data: null,
        error: { code: "P0002", message: "Missionary not found." },
      });

      for (const c of cases) {
        const res = await c.call();
        expect(res.status, `${c.name} P0002`).toBe(404);
        await expect(res.json()).resolves.toEqual({
          error: "Not found",
          requestId,
        });
      }

      expect(consoleSpy).not.toHaveBeenCalled();

      state.rpcMock.mockResolvedValue({
        data: null,
        error: { code: "22023", message: "SENSITIVE_FIELD_VALUE invalid" },
      });

      for (const c of cases) {
        const res = await c.call();
        expect(res.status, `${c.name} 22023`).toBe(422);
        const body: unknown = await res.json();
        expect(body, `${c.name} 22023 body`).toEqual({
          error: "Invalid request payload.",
          requestId,
        });
        expect(JSON.stringify(body)).not.toContain("SENSITIVE");
      }

      expect(consoleSpy).not.toHaveBeenCalled();

      state.rpcMock.mockResolvedValue({
        data: null,
        error: { code: "42501", message: "Forbidden" },
      });

      for (const c of cases) {
        const res = await c.call();
        expect(res.status, `${c.name} 42501`).toBe(403);
      }
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it("rejects malformed RPC rows via Zod in directory reader and care mutations", async () => {
    const { readMemberCareDirectorySnapshot } =
      await import("../../../../../../packages/api/src/reads/member-care");

    const { createCareThreadPost } =
      await import("../../../../../../packages/api/src/admin/member-care/mutations");

    state.rpcMock.mockResolvedValueOnce({
      data: [{ id: 12_345, invalid: true }],
      error: null,
    });

    const fakeSession = createFakeSupabaseClient(memberFetch);
    await expect(
      readMemberCareDirectorySnapshot(fakeSession, TENANT_ID),
    ).rejects.toMatchObject({ name: "ZodError" });

    state.rpcMock.mockResolvedValueOnce({
      data: [{ not_id: "bad" }],
      error: null,
    });
    await expect(
      createCareThreadPost(fakeSession, TENANT_ID, {
        personnelId: MISSIONARY_ID,
        content: "Hello",
      }),
    ).rejects.toMatchObject({ name: "ZodError" });
  });

  it("rejects donor caller with 403", async () => {
    const memberships = membershipsForRole("donor", TENANT_ID);

    const donor = memberships[0];

    if (!donor) {
      throw new Error("Missing donor membership");
    }

    actor = {
      userId: USER_ID,
      tenantId: TENANT_ID,
      profileId: USER_ID,
      email: "donor@example.test",
      assignmentId: ASSIGNMENT_ID,
      role: donor.role,
      staffRole: donor.staffRole,
      isTenantAdmin: donor.isTenantAdmin === true,
      revision: "2026-11-24T00:00:00Z",
    };

    const { GET } =
      await import("../../../../../../apps/admin/app/api/admin/member-care/dashboard/route");

    const res = await GET(makeReq("/api/admin/member-care/dashboard", "GET"));
    expect(res.status).toBe(403);
  });
});
