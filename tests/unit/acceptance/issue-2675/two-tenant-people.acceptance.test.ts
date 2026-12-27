/**
 * AL-2675 (WP2a sweep; plan 12 WP2, the WP2a paragraph; audit NR-68),
 * acceptance: "a person with memberships in both fixture tenants gets each
 * tenant's members, approvers and notification recipients from that tenant
 * only, on every query you moved". A profile holds one tenant at most, so
 * every fixture profile below names tenant A (or none) in its tenant column
 * and a stale role, and the moved queries must ignore both: membership alone
 * decides who belongs to which tenant.
 *
 * The real query code runs against an in-memory service client whose
 * `tenant_member_profiles` RPC answers as the SQL function does (the
 * function itself is proved on the real stack in membership-core). The users
 * list reads the member directory on the caller's token (council round 1 on
 * WP2a, F8); the same in-memory client stands in for that token's client and
 * answers the directory as the SQL function does.
 *
 * D-18 (AL-2671 N6 PR 1, invariant 2): the session cookie fixture is the
 * active project's name only, with __Host- over HTTPS, as a browser sends it.
 */
import { z } from "zod";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeServiceClient } from "../../../fixtures/fake-service-client";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { StrictTableQuery } from "../../../../packages/api/tests/fixtures/strict-table-client";

import type { FakeServiceData } from "../../../fixtures/fake-service-client";
import { getSupportTicket } from "../../../../packages/api/src/admin/support/service";
import { GET as usersGET } from "../../../../packages/api/src/admin/users";
import { listEveNotificationRecipients } from "../../../../packages/api/src/eve/notifications/store";
import { findFullProfileById } from "../../../../packages/api/src/profile/queries";
import { findProfileByUserId } from "../../../../packages/api/src/shared/queries";
import { tenantMemberProfileIds } from "../../../../packages/api/src/shared/tenant-members";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The directory route reads the administrator cookie through Next.js request storage, which Vitest lacks. The two tenants use the same login.
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ host: "admin.example.test", "x-forwarded-proto": "https" }),
  cookies: async () => ({
    getAll: () => [
      {
        name: "__Host-sb-127-auth-token",
        value: JSON.stringify({
          access_token: "directory-session",
          refresh_token: "unused",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        }),
      },
    ],
  }),
}));

const TA = "00000000-0000-4000-8000-0000000000a1";
const TB = "00000000-0000-4000-8000-0000000000b1";

/** [key, tenant column on the profile (stale), profile role (stale)] */
const PEOPLE = [
  ["admA", TA, "admin"],
  ["admB", TB, "admin"],
  ["finA", TA, "admin"], // a stale admin profile role on an unflagged row
  ["both", TA, "staff"], // the tenant administrator of A and of B
  ["riley", TA, "donor"], // a donor of A and of B
  ["rev", TA, "staff"], // a revoked staff row in A
] as const;

const index = (k: string) => PEOPLE.findIndex(([key]) => key === k) + 1;

const profileId = (k: string) =>
  `00000000-0000-4000-8000-${String(index(k)).padStart(12, "0")}`;

const userId = (k: string) =>
  `00000000-0000-4000-9000-${String(index(k)).padStart(12, "0")}`;

const P = {
  admA: profileId("admA"),
  admB: profileId("admB"),
  finA: profileId("finA"),
  both: profileId("both"),
  riley: profileId("riley"),
  rev: profileId("rev"),
} satisfies Record<(typeof PEOPLE)[number][0], string>;

const directoryUser = z.looseObject({
  id: z.string(),
  tenant_id: z.string(),
  role: z.string(),
});

function data(): FakeServiceData {
  const member = (
    id: string,
    k: string,
    tenant: string,
    role: "donor" | "staff",
    admin = false,
    live = true,
  ) => ({
    id,
    user_id: userId(k),
    tenant_id: tenant,
    role,
    staff_role: role === "staff" ? "development" : null,
    is_tenant_admin: admin,
    is_active: live,
  });

  return {
    logins: PEOPLE.map(([k]) => ({
      id: userId(k),
      email: `${k}@example.test`,
    })),
    tables: {
      profiles: PEOPLE.map(([k, tenant, role]) => ({
        id: profileId(k),
        user_id: userId(k),
        tenant_id: tenant,
        role,
        email: `${k}.before@example.test`,
        display_name: k,
        full_name: k,
        first_name: k,
        last_name: "Person",
        created_at: "2026-11-17T00:00:00Z",
      })),
      eve_notification_recipient_configs: [],
      support_tickets: [
        {
          tenant_id: TB,
          public_id: "SUP-B1",
          subject: "B",
          assigned_to_profile_id: P.both,
        },
        {
          tenant_id: TB,
          public_id: "SUP-B2",
          subject: "B",
          assigned_to_profile_id: P.finA,
        },
      ],
    },
    memberships: [
      member("m1", "admA", TA, "staff", true),
      member("m2", "admB", TB, "staff", true),
      member("m3", "finA", TA, "staff"),
      member("m4", "both", TA, "staff", true),
      member("m5", "both", TB, "staff", true),
      member("m6", "riley", TA, "donor"),
      member("m7", "riley", TB, "donor"),
      member("m8", "rev", TA, "staff", false, false),
    ],
  };
}

let client: ReturnType<typeof fakeServiceClient>;

let selectedTenant = TA;
const unexpected: string[] = [];
const project = "http://127.0.0.1:54321";

const assignmentId = (tenant: string) =>
  tenant === TA
    ? "00000000-0000-4000-8000-000000000001"
    : "00000000-0000-4000-8000-000000000002";

function applyQuery<Row extends Record<string, unknown>>(
  query: StrictTableQuery<Row>,
  params: URLSearchParams,
) {
  for (const [key, value] of params) {
    if (key === "select") {
      query.select(value);
    } else if (key === "order") {
      for (const part of value.split(",")) {
        const [column, direction, nulls] = part.split(".");

        if (
          !column ||
          direction !== "asc" ||
          (nulls !== undefined && nulls !== "nullslast")
        ) {
          throw new Error("Unexpected order");
        }

        query.order(column, { ascending: true, nullsFirst: false });
      }
    } else if (key === "limit" || key === "offset") {
      if (!params.has("offset") || !params.has("limit")) {
        throw new Error("Expected an explicit page range");
      }

      const offset = z.coerce
        .number()
        .int()
        .nonnegative()
        .parse(params.get("offset"));

      const limit = z.coerce
        .number()
        .int()
        .positive()
        .parse(params.get("limit"));

      query.range(offset, offset + limit - 1);
    } else if (value.startsWith("eq.")) {
      const target = value.slice(3);

      if (key === "is_tenant_admin") {
        query.eq(key, z.enum(["true", "false"]).parse(target) === "true");
      } else {
        query.eq(key, target);
      }
    } else if (
      key === "id" &&
      value.startsWith("in.(") &&
      value.endsWith(")")
    ) {
      query.in(key, value.slice(4, -1).split(","));
    } else {
      throw new Error(`Unexpected filter ${key}`);
    }
  }
}

async function serve(request: Request) {
  const { origin, pathname, searchParams } = new URL(request.url);

  const session =
    request.headers.get("authorization") === "Bearer directory-session";

  const service =
    request.headers.get("authorization") === "Bearer directory-service";

  if (origin !== project || (!session && !service)) {
    throw new Error("Unexpected directory request");
  }

  if (session && request.method === "GET" && pathname === "/auth/v1/user") {
    return Response.json({ id: userId("admA"), email: null });
  }

  if (
    session &&
    request.method === "GET" &&
    pathname === "/rest/v1/profiles" &&
    searchParams.get("user_id") === `eq.${userId("admA")}` &&
    searchParams.get("select") === "id"
  ) {
    return Response.json({ id: P.admA });
  }

  if (
    session &&
    request.method === "POST" &&
    pathname === "/rest/v1/rpc/current_user_assignments"
  ) {
    return Response.json([
      {
        id: assignmentId(selectedTenant),
        user_id: userId("admA"),
        tenant_id: selectedTenant,
        role: "staff",
        staff_role: "development",
        is_tenant_admin: true,
        updated_at: "1",
      },
    ]);
  }

  if (request.method === "POST" && pathname.startsWith("/rest/v1/rpc/")) {
    const name = pathname.slice("/rest/v1/rpc/".length);

    const args = z
      .looseObject({ p_tenant_id: z.string() })
      .parse(await request.json());

    if (
      session &&
      name === "tenant_member_directory" &&
      request.headers.get("x-asym-tenant") === selectedTenant &&
      request.headers.get("x-asym-assignment") === assignmentId(selectedTenant)
    ) {
      const query = client.rpc(name, args);

      if (!(query instanceof StrictTableQuery)) {
        throw new TypeError("Expected the directory query");
      }

      applyQuery(query, searchParams);
      const result = await query;

      return Response.json(result.data);
    }

    if (
      service &&
      [
        "tenant_member_profiles",
        "tenant_login_emails",
        "support_member_names",
      ].includes(name)
    ) {
      const result = await client.rpc(name, args);

      if (result.error) {
        throw new Error(result.error.message);
      }

      return Response.json(result.data);
    }
  }

  const table = pathname.slice("/rest/v1/".length);

  if (
    service &&
    request.method === "GET" &&
    pathname.startsWith("/rest/v1/") &&
    [
      "profiles",
      "support_tickets",
      "eve_notification_recipient_configs",
    ].includes(table)
  ) {
    const query = client.from(table);
    applyQuery(query, searchParams);

    if (request.headers.get("accept") === "application/vnd.pgrst.object+json") {
      query.single();
    }

    const result = await query;

    if (result.error) {
      throw new Error(result.error.message);
    }

    return Response.json(result.data);
  }

  throw new Error(`Unexpected route ${pathname}`);
}

async function offline(input: RequestInfo | URL, init?: RequestInit) {
  try {
    return await serve(new Request(input, init));
  } catch (error) {
    unexpected.push(String(error));
    throw error;
  }
}

const serviceClient = createClient<Database>(project, "directory-service", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: offline },
});

beforeEach(() => {
  vi.clearAllMocks();
  client = fakeServiceClient(data());
  unexpected.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", project);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "directory-anon");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal("fetch", offline);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (unexpected.length > 0) {
    throw new Error(unexpected.join(", "));
  }
});

const sorted = (ids: string[]) => [...ids].sort();

describe("AL-2675 sweep: each tenant's people come from that tenant's memberships", () => {
  it("assistant notification recipients: each tenant's administrators with an email", async () => {
    const recipients = async (t: string) =>
      sorted(
        (
          await listEveNotificationRecipients({
            supabaseAdmin: serviceClient,
            tenantId: t,
          })
        ).map((r) => r.profileId),
      );

    await expect(recipients(TA)).resolves.toEqual(sorted([P.admA, P.both]));
    await expect(recipients(TB)).resolves.toEqual(sorted([P.admB, P.both]));
  });

  it("the member list: each tenant's live members, the two-tenant donor and administrator in both", async () => {
    const list = async (t: string, role = "") => {
      selectedTenant = t;

      const response = await usersGET(
        new NextRequest(
          `https://admin.example.test/api/admin/users?limit=50${role}`,
          {
            headers: {
              cookie: "__Host-sb-127-auth-token=session",
              "x-asym-role-class": "staff",
            },
          },
        ),
      );

      expect(response.status).toBe(200);

      const body = z
        .object({ users: z.array(directoryUser) })
        .parse(await response.json());

      for (const user of body.users) {
        expect(user.tenant_id).toBe(t);
      }

      lastUsers = body.users;

      return sorted(body.users.map((u) => u.id));
    };

    let lastUsers: z.infer<typeof directoryUser>[] = [];
    await expect(list(TA)).resolves.toEqual(
      sorted([P.admA, P.finA, P.both, P.riley]),
    );
    await expect(list(TB)).resolves.toEqual(sorted([P.admB, P.both, P.riley]));
    await expect(list(TB, "&role=admin")).resolves.toEqual(
      sorted([P.admB, P.both]),
    );
    await expect(list(TA, "&role=staff")).resolves.toEqual([P.finA]);
    await expect(list(TB, "&role=super_admin")).resolves.toEqual([]);

    // Council round 1 on WP2a, F8: tenant B sees the two-tenant donor through
    // B's row and the directory's named columns only; nothing of the profile
    // that names tenant A (its tenant column, its stale role) comes back.
    await list(TB, "&role=donor");
    expect(lastUsers).toEqual([
      {
        id: P.riley,
        user_id: userId("riley"),
        membership_id: "m7",
        display_name: "riley",
        email: "riley@example.test",
        tenant_id: TB,
        role: "donor",
        staff_role: null,
        is_tenant_admin: false,
        updated_at: "2026-11-23T00:00:00.000Z",
      },
    ]);
    expect(client.calls).not.toContain("from:profiles");
  });

  it("an assignee is named in a tenant only when they belong to it", async () => {
    const named = await getSupportTicket(serviceClient, TB, "SUP-B1");
    expect(named?.assignedToName).toBe("both Person");
    const stranger = await getSupportTicket(serviceClient, TB, "SUP-B2");
    expect(stranger?.assignedToName).toBeUndefined();
  });

  // Council round 1 on WP2a, F12: the own-profile lookups read the signed-in
  // person's profile and no membership; the resolver has already admitted the
  // person in the request's tenant, which is where "in no other tenant" holds.
  it("own-profile lookups read the person's own profile, whichever tenants they belong to", async () => {
    expect(
      (await findProfileByUserId(serviceClient, userId("riley"))).data,
    ).toMatchObject({ id: P.riley });
    expect(
      (await findFullProfileById(serviceClient, P.both)).data,
    ).toMatchObject({ id: P.both });
  });

  it("history keeps revoked members only when asked", async () => {
    await expect(tenantMemberProfileIds(client, TA, [P.rev])).resolves.toEqual(
      [],
    );
    await expect(
      tenantMemberProfileIds(client, TA, [P.rev], {
        includeRevoked: true,
      }),
    ).resolves.toEqual([P.rev]);
  });
});
