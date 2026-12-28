import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET as GET_POLICIES } from "../../../../../packages/api/src/admin/publication-policies";
import {
  GET as GET_REACH_DEFAULT,
  PUT as PUT_REACH_DEFAULT,
} from "../../../../../packages/api/src/admin/publication-reach-default";
import { GET as LIST_USERS } from "../../../../../packages/api/src/admin/users";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000b2";
const ASSIGNMENT = "00000000-0000-4000-8000-00000000a0a1";
const USER = "00000000-0000-4000-9000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000001";
const MISSIONARY = "00000000-0000-4000-8000-00000000c0c1";

const AUTHORIZATION = "Bearer read-boundary-fixture";

type Who = "admin" | "staff" | "missionary";

interface Answer {
  data: unknown;
  error: { code?: string; message: string } | null;
}

interface Call {
  method: string;
  path: string;
  query: [string, string][];
  body: unknown;
}

const outOfScope: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();

  if (outOfScope.length > 0) {
    throw new Error(
      `Unexpected client or assignment for ${outOfScope.splice(0).join(", ")}`,
    );
  }
});

function recordingSession(who: Who, answer: Answer) {
  const calls: Call[] = [];
  const staff = who !== "missionary";

  const assignment = {
    id: ASSIGNMENT,
    user_id: USER,
    tenant_id: TENANT,
    role: staff ? "staff" : "missionary",
    staff_role: staff ? "member_care" : null,
    is_tenant_admin: who === "admin",
    updated_at: "2026-11-01T00:00:00Z",
  };

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const sent = new Request(input, init);
      const url = new URL(sent.url);
      const path = url.pathname;

      if (sent.headers.get("authorization") !== AUTHORIZATION) {
        outOfScope.push(path);

        return Response.json({ message: "Wrong client" }, { status: 403 });
      }

      if (path === "/auth/v1/user") {
        return Response.json({
          id: USER,
          aud: "authenticated",
          email: "member@example.org",
        });
      }

      if (path === "/rest/v1/profiles") {
        return Response.json({ id: PROFILE });
      }

      if (path === "/rest/v1/rpc/current_user_assignments") {
        return Response.json([assignment]);
      }

      if (
        sent.headers.get("x-asym-tenant") !== TENANT ||
        sent.headers.get("x-asym-assignment") !== ASSIGNMENT
      ) {
        outOfScope.push(path);

        return Response.json({ message: "Wrong assignment" }, { status: 403 });
      }

      calls.push({
        method: sent.method,
        path,
        query: [...url.searchParams],
        body: sent.body === null ? null : await sent.json(),
      });

      if (answer.error) {
        return Response.json(answer.error, { status: 400 });
      }

      if (path === "/rest/v1/publication_reach_defaults") {
        return Response.json(answer.data === null ? [] : [answer.data]);
      }

      if (
        path === "/rest/v1/publication_policies" &&
        url.searchParams.has("id")
      ) {
        return Response.json([]);
      }

      return Response.json(answer.data);
    },
  );

  return calls;
}

interface RequestOptions {
  roleClass?: "staff" | "missionary";
  tenant?: string;
  body?: { defaultReach: string; reason: string };
}

function request(
  path: string,
  { roleClass = "staff", tenant, body }: RequestOptions = {},
) {
  const headers = new Headers({
    authorization: AUTHORIZATION,
    "content-type": "application/json",
    "x-asym-role-class": roleClass,
  });

  if (tenant !== undefined) {
    headers.set("x-asym-tenant", tenant);
  }

  return new NextRequest(`http://localhost:3030${path}`, {
    method: body === undefined ? "GET" : "PUT",
    headers,
    body: JSON.stringify(body),
  });
}

const directoryRow = {
  membership_id: "00000000-0000-4000-8000-00000000d0d1",
  user_id: "00000000-0000-4000-9000-000000000002",
  profile_id: "00000000-0000-4000-8000-000000000002",
  display_name: "Avery Finance",
  email: "avery@example.org",
  role: "staff",
  staff_role: "finance",
  is_tenant_admin: false,
  updated_at: "2026-12-01T00:00:00.000Z",
};

describe("users list: tenant_member_directory read on the caller's token", () => {
  it("pages Teams over staff and missionary memberships, including administrators, on the staff caller's assignment", async () => {
    const calls = recordingSession("staff", {
      data: [
        directoryRow,
        { ...directoryRow, membership_id: "admin", is_tenant_admin: true },
        {
          ...directoryRow,
          membership_id: "missionary",
          role: "missionary",
          staff_role: null,
        },
      ],
      error: null,
    });

    const response = await LIST_USERS(
      request("/api/admin/users?directory=teams&limit=100&offset=100"),
    );

    expect(response.status).toBe(200);
    expect(calls).toStrictEqual([
      {
        method: "POST",
        path: "/rest/v1/rpc/tenant_member_directory",
        query: [
          ["role", "in.(staff,missionary)"],
          ["order", "display_name.asc.nullslast,membership_id.asc"],
          ["offset", "100"],
          ["limit", "100"],
        ],
        body: { p_tenant_id: TENANT },
      },
    ]);
    await expect(response.json()).resolves.toMatchObject({
      users: [
        { membership_id: directoryRow.membership_id, role: "staff" },
        { membership_id: "admin", role: "admin" },
        { membership_id: "missionary", role: "missionary" },
      ],
    });
  });

  it("projects each directory row exactly, keeps nulls, and lists a login without a profile under its login id", async () => {
    const donorWithoutProfile = {
      membership_id: "00000000-0000-4000-8000-00000000d0d2",
      user_id: "00000000-0000-4000-9000-000000000003",
      profile_id: null,
      display_name: null,
      email: null,
      role: "donor",
      staff_role: null,
      is_tenant_admin: false,
      updated_at: "2026-12-02T00:00:00.000Z",
    };

    const flaggedAdmin = {
      ...directoryRow,
      membership_id: "00000000-0000-4000-8000-00000000d0d3",
      is_tenant_admin: true,
      staff_role: "development",
    };

    const calls = recordingSession("admin", {
      data: [directoryRow, donorWithoutProfile, flaggedAdmin],
      error: null,
    });

    const response = await LIST_USERS(request("/api/admin/users?limit=3"));

    expect(response.status).toBe(200);
    expect(calls).toStrictEqual([
      {
        method: "POST",
        path: "/rest/v1/rpc/tenant_member_directory",
        query: [
          ["order", "display_name.asc.nullslast,membership_id.asc"],
          ["offset", "0"],
          ["limit", "3"],
        ],
        body: { p_tenant_id: TENANT },
      },
    ]);
    await expect(response.json()).resolves.toStrictEqual({
      users: [
        {
          id: directoryRow.profile_id,
          user_id: directoryRow.user_id,
          membership_id: directoryRow.membership_id,
          display_name: "Avery Finance",
          email: "avery@example.org",
          tenant_id: TENANT,
          role: "staff",
          staff_role: "finance",
          is_tenant_admin: false,
          updated_at: directoryRow.updated_at,
        },
        {
          id: donorWithoutProfile.user_id,
          user_id: donorWithoutProfile.user_id,
          membership_id: donorWithoutProfile.membership_id,
          display_name: null,
          email: null,
          tenant_id: TENANT,
          role: "donor",
          staff_role: null,
          is_tenant_admin: false,
          updated_at: donorWithoutProfile.updated_at,
        },
        {
          id: flaggedAdmin.profile_id,
          user_id: flaggedAdmin.user_id,
          membership_id: flaggedAdmin.membership_id,
          display_name: "Avery Finance",
          email: "avery@example.org",
          tenant_id: TENANT,
          role: "admin",
          staff_role: "development",
          is_tenant_admin: true,
          updated_at: flaggedAdmin.updated_at,
        },
      ],
    });
  });

  it("answers an empty list for a directory answer without rows", async () => {
    recordingSession("staff", { data: null, error: null });

    const response = await LIST_USERS(request("/api/admin/users"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toStrictEqual({ users: [] });
  });

  it("refuses a caller outside the staff class before any read, and answers the directory's refusal as 403 and its failure as 500", async () => {
    const refusedCalls = recordingSession("missionary", {
      data: [directoryRow],
      error: null,
    });

    expect(
      (
        await LIST_USERS(
          request("/api/admin/users", { roleClass: "missionary" }),
        )
      ).status,
    ).toBe(403);
    expect(refusedCalls).toEqual([]);

    recordingSession("staff", {
      data: null,
      error: { code: "42501", message: "Forbidden" },
    });

    const forbidden = await LIST_USERS(request("/api/admin/users"));

    expect(forbidden.status).toBe(403);
    await expect(forbidden.json()).resolves.toMatchObject({
      error: "You do not have permission to view the member directory.",
    });

    recordingSession("staff", {
      data: null,
      error: { code: "57014", message: "canceling statement" },
    });

    const failed = await LIST_USERS(request("/api/admin/users"));

    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({
      error: "Failed to load users.",
    });
  });

  it.each([
    ["a membership class the directory cannot hold", { role: "owner" }],
    ["a staff role outside the staff roles", { staff_role: "janitor" }],
    ["a profile id that is not text", { profile_id: 42 }],
    [
      "an administrator flag that is not a boolean",
      { is_tenant_admin: "true" },
    ],
    ["a missing membership id", { membership_id: undefined }],
    ["a missing login id", { user_id: null }],
  ])(
    "refuses the whole page as 500 for a row with %s, without passing it on",
    async (_label, override) => {
      recordingSession("staff", {
        data: [directoryRow, { ...directoryRow, ...override }],
        error: null,
      });

      const response = await LIST_USERS(request("/api/admin/users"));

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: "Failed to load users.",
      });
    },
  );

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "teams"])(
    "lists nobody for the label %j, which names no class or staff role, without a query",
    async (label) => {
      const calls = recordingSession("staff", {
        data: [directoryRow],
        error: null,
      });

      for (const directory of ["", "&directory=teams"]) {
        const response = await LIST_USERS(
          request(
            `/api/admin/users?role=${encodeURIComponent(label)}${directory}`,
          ),
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toStrictEqual({ users: [] });
      }

      expect(calls).toEqual([]);
    },
  );

  it("refuses a different tenant before querying the directory", async () => {
    const calls = recordingSession("admin", {
      data: [directoryRow],
      error: null,
    });

    const response = await LIST_USERS(
      request("/api/admin/users", { tenant: OTHER_TENANT }),
    );

    expect(response.status).toBe(401);
    expect(calls).toStrictEqual([]);
  });

  it.each([
    [
      "member_care",
      [
        ["role", "eq.staff"],
        ["staff_role", "eq.member_care"],
      ],
    ],
    [
      "fundraising",
      [
        ["role", "eq.staff"],
        ["staff_role", "eq.development"],
      ],
    ],
    ["missionary", [["role", "eq.missionary"]]],
    ["donor", [["role", "eq.donor"]]],
    [
      "admin",
      [
        ["role", "eq.staff"],
        ["is_tenant_admin", "eq.true"],
      ],
    ],
    [
      "staff",
      [
        ["role", "eq.staff"],
        ["is_tenant_admin", "eq.false"],
      ],
    ],
  ] as const)("filters the label %j in SQL", async (label, filters) => {
    const calls = recordingSession("staff", { data: [], error: null });

    const response = await LIST_USERS(
      request(`/api/admin/users?role=${label}&offset=7&limit=2`),
    );

    expect(response.status).toBe(200);
    expect(calls).toStrictEqual([
      {
        method: "POST",
        path: "/rest/v1/rpc/tenant_member_directory",
        query: [
          ...filters,
          ["order", "display_name.asc.nullslast,membership_id.asc"],
          ["offset", "7"],
          ["limit", "2"],
        ],
        body: { p_tenant_id: TENANT },
      },
    ]);

    const scoped = await LIST_USERS(
      request(`/api/admin/users?directory=teams&role=${label}`),
    );

    expect(scoped.status).toBe(200);
    expect(calls[1]?.query).toStrictEqual([
      ["role", "in.(staff,missionary)"],
      ...filters,
      ["order", "display_name.asc.nullslast,membership_id.asc"],
      ["offset", "0"],
      ["limit", "50"],
    ]);
  });
});

const policyId = "00000000-0000-4000-8000-00000000d0d1";

const policyRow = {
  ministry_assignment_id: MISSIONARY,
  path: "profile",
  mode: "review",
  reason: "New writer",
  set_at: "2026-12-03T00:00:00.000Z",
};

describe("publication policies: publication_policies read on the reviewer's token", () => {
  it("lists the tenant's policies with every selected column, newest first, uncached", async () => {
    const automatic = {
      ...policyRow,
      path: "update",
      mode: "automatic",
      set_at: "2026-12-02T00:00:00.000Z",
    };

    const calls = recordingSession("staff", {
      data: [
        { id: "00000000-0000-4000-8000-00000000d0d0", ...automatic },
        { id: policyId, ...policyRow },
      ],
      error: null,
    });

    const response = await GET_POLICIES(
      request("/api/admin/publication-policies"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(calls).toStrictEqual(
      [[], [["id", `gt.${policyId}`]]].map((after) => ({
        method: "GET",
        path: "/rest/v1/publication_policies",
        query: [
          ["select", "id,ministry_assignment_id,path,mode,reason,set_at"],
          ["tenant_id", `eq.${TENANT}`],
          ["order", "id.asc"],
          ["limit", "500"],
          ...after,
        ],
        body: null,
      })),
    );
    await expect(response.json()).resolves.toStrictEqual({
      policies: [policyRow, automatic],
    });
  });

  it("answers an empty list for an answer without rows", async () => {
    recordingSession("staff", { data: null, error: null });

    const response = await GET_POLICIES(
      request("/api/admin/publication-policies"),
    );

    await expect(response.json()).resolves.toStrictEqual({ policies: [] });
  });

  it("refuses a caller without updates.review before any read, and answers a failed read as 500", async () => {
    const refusedCalls = recordingSession("missionary", {
      data: [policyRow],
      error: null,
    });

    expect(
      (
        await GET_POLICIES(
          request("/api/admin/publication-policies", {
            roleClass: "missionary",
          }),
        )
      ).status,
    ).toBe(403);
    expect(refusedCalls).toEqual([]);

    recordingSession("staff", { data: null, error: { message: "timeout" } });

    const failed = await GET_POLICIES(
      request("/api/admin/publication-policies"),
    );

    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({
      error: "Couldn’t load the publication policies.",
    });
  });

  it.each([
    ["a path outside the two paths", { path: "draft" }],
    ["a mode outside the two modes", { mode: "manual" }],
    ["a reason that is not text", { reason: null }],
    ["no set time", { set_at: undefined }],
    ["an assignment id that is not text", { ministry_assignment_id: 7 }],
  ])(
    "refuses the list as 500 for a row with %s, without passing it on",
    async (_label, override) => {
      recordingSession("staff", {
        data: [policyRow, { ...policyRow, ...override }],
        error: null,
      });

      const response = await GET_POLICIES(
        request("/api/admin/publication-policies"),
      );

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: "Couldn’t load the publication policies.",
      });
    },
  );
});

describe("publication reach default: publication_reach_defaults read and set_publication_reach_default answer", () => {
  it("reads the tenant's one row on the administrator's token and answers nulls when none is set", async () => {
    const calls = recordingSession("admin", { data: null, error: null });

    const response = await GET_REACH_DEFAULT(
      request("/api/admin/publication-reach-default"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(calls).toStrictEqual([
      {
        method: "GET",
        path: "/rest/v1/publication_reach_defaults",
        query: [
          ["select", "default_reach,reason,set_at"],
          ["tenant_id", `eq.${TENANT}`],
        ],
        body: null,
      },
    ]);
    await expect(response.json()).resolves.toStrictEqual({
      defaultReach: null,
      reason: null,
      setAt: null,
    });
  });

  it.each(["listed", "link_only"])(
    "answers a stored %s default with its reason and time",
    async (reach) => {
      recordingSession("admin", {
        data: {
          default_reach: reach,
          reason: "Organization default",
          set_at: "2026-12-04T00:00:00.000Z",
        },
        error: null,
      });

      const response = await GET_REACH_DEFAULT(
        request("/api/admin/publication-reach-default"),
      );

      await expect(response.json()).resolves.toStrictEqual({
        defaultReach: reach,
        reason: "Organization default",
        setAt: "2026-12-04T00:00:00.000Z",
      });
    },
  );

  it.each([
    [
      { reason: 123, set_at: "kept" },
      { reason: null, setAt: "kept" },
    ],
    [
      { reason: "", set_at: false },
      { reason: "", setAt: null },
    ],
    [{}, { reason: null, setAt: null }],
  ])(
    "keeps only text for each stored reason and time in %j",
    async (stored, expected) => {
      recordingSession("admin", {
        data: { default_reach: "listed", ...stored },
        error: null,
      });

      const response = await GET_REACH_DEFAULT(
        request("/api/admin/publication-reach-default"),
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toStrictEqual({
        defaultReach: "listed",
        ...expected,
      });
    },
  );

  it.each(["public", "", "LISTED"])(
    "answers no default reach for the stored value %j, and still answers its reason and time",
    async (reach) => {
      recordingSession("admin", {
        data: {
          default_reach: reach,
          reason: "Organization default",
          set_at: "2026-12-04T00:00:00.000Z",
        },
        error: null,
      });

      const response = await GET_REACH_DEFAULT(
        request("/api/admin/publication-reach-default"),
      );

      await expect(response.json()).resolves.toStrictEqual({
        defaultReach: null,
        reason: "Organization default",
        setAt: "2026-12-04T00:00:00.000Z",
      });
    },
  );

  it("refuses staff without sites.manage before any read, and answers the database's refusal as 403 and its failure as 500", async () => {
    const refusedCalls = recordingSession("staff", { data: null, error: null });

    expect(
      (await GET_REACH_DEFAULT(request("/api/admin/publication-reach-default")))
        .status,
    ).toBe(403);
    expect(refusedCalls).toEqual([]);

    recordingSession("admin", {
      data: null,
      error: { code: "42501", message: "denied" },
    });

    const forbidden = await GET_REACH_DEFAULT(
      request("/api/admin/publication-reach-default"),
    );

    expect(forbidden.status).toBe(403);
    await expect(forbidden.json()).resolves.toMatchObject({
      error: "Forbidden",
    });

    recordingSession("admin", {
      data: null,
      error: { code: "XX000", message: "boom" },
    });

    const failed = await GET_REACH_DEFAULT(
      request("/api/admin/publication-reach-default"),
    );

    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({
      error: "Internal error",
    });
  });

  it("sets the default through set_publication_reach_default for the caller's tenant and answers only the saved reach and time", async () => {
    const calls = recordingSession("admin", {
      data: {
        tenant_id: TENANT,
        default_reach: "link_only",
        reason: "Sensitive region",
        set_at: "2026-12-05T00:00:00.000Z",
        set_by: USER,
      },
      error: null,
    });

    const response = await PUT_REACH_DEFAULT(
      request("/api/admin/publication-reach-default", {
        body: {
          defaultReach: "link_only",
          reason: "Sensitive region",
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(calls).toStrictEqual([
      {
        method: "POST",
        path: "/rest/v1/rpc/set_publication_reach_default",
        query: [],
        body: {
          p_tenant_id: TENANT,
          p_default_reach: "link_only",
          p_reason: "Sensitive region",
        },
      },
    ]);
    await expect(response.json()).resolves.toStrictEqual({
      defaultReach: "link_only",
      setAt: "2026-12-05T00:00:00.000Z",
    });
  });

  it.each([
    ["no answer", null],
    [
      "a list",
      [{ default_reach: "listed", set_at: "2026-12-05T00:00:00.000Z" }],
    ],
    ["a bare value", "listed"],
    [
      "a reach outside the two reaches",
      { default_reach: "public", set_at: "2026-12-05T00:00:00.000Z" },
    ],
    ["no set time", { default_reach: "listed" }],
    ["a set time that is not text", { default_reach: "listed", set_at: 0 }],
    ["an empty object", {}],
  ])("answers 500 for a saved answer with %s", async (_label, data) => {
    recordingSession("admin", { data, error: null });

    const response = await PUT_REACH_DEFAULT(
      request("/api/admin/publication-reach-default", {
        body: {
          defaultReach: "listed",
          reason: "Public default",
        },
      }),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: "Internal error",
    });
  });

  it.each([
    ["42501", "denied", 403, "Forbidden"],
    ["22023", "Give a reason.", 400, "Give a reason."],
    ["22004", "", 400, "Invalid request"],
    ["40001", "serialization failure", 500, "Internal error"],
    ["08006", "connection lost", 503, "Internal error"],
  ] as const)(
    "answers the command's %s refusal as %s",
    async (code, message, status, error) => {
      recordingSession("admin", { data: null, error: { code, message } });

      const response = await PUT_REACH_DEFAULT(
        request("/api/admin/publication-reach-default", {
          body: {
            defaultReach: "listed",
            reason: "Public default",
          },
        }),
      );

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ error });
    },
  );

  it("refuses staff without safety.restrict_publication before the command", async () => {
    const calls = recordingSession("staff", { data: null, error: null });

    const response = await PUT_REACH_DEFAULT(
      request("/api/admin/publication-reach-default", {
        body: {
          defaultReach: "listed",
          reason: "Public default",
        },
      }),
    );

    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });
});
