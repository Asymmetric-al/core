/** #2406 spec r2 criteria 11-18 against the real PATCH /api/profile and
 * PATCH /api/donor/portal handlers (real zod, auth role helpers, error mapping).
 * Modules reload per test so a handler that reads
 * NEXT_PUBLIC_SUPABASE_URL at import time sees each test's value (OQ9).
 * Mutants: M7 "prefix" hosts, M8 "profiles-archive"/".." cases, M9 criterion
 * 14 (writes before validating), M11 "another user's folder", M12 "another
 * tenant's folder", M13 purpose swaps, M17 "super_admin with tenant T".
 */
import { z } from "zod";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { isObject, isString } from "../../helpers/workflow-values";
import { existsSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEMO } from "./harness";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import { requireRoleClass } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { Database, Json } from "@asym/database/types";

type Row = Record<string, Json | undefined>;

type Write = { table: string; op: string; values: unknown };

const CUSTODY_ASSET_D = "88888888-8888-4888-8888-888888888888";
const CUSTODY_URL_D = `/api/media/${CUSTODY_ASSET_D}`;

function avatarState(
  state: "none" | "current" | "cleared",
  assetId: string | null,
) {
  return { state, asset_id: assetId };
}

const m = (() => {
  const tables: Partial<Record<string, Row[]>> = {};
  const writes: Write[] = [];

  return {
    tables,
    writes,
    donorAvatarState: avatarState("none", null),
  };
})();

function profileId(actor: string) {
  const id = profileIds[actor];

  if (id === undefined) {
    throw new TypeError("Missing profile id");
  }

  return id;
}

function tableRows(table: string) {
  const rows = m.tables[table];

  if (!rows) {
    throw new TypeError(`Missing fixture table ${table}`);
  }

  return rows;
}

function sessionRpc(name: string, args: Row) {
  if (name === "resolve_signed_in_media_access") {
    return { data: true, error: null };
  }

  if (args.p_tenant_id !== A.D.tenantId) {
    return { data: null, error: new Error("Unexpected avatar tenant") };
  }

  if (name === "admit_donor_avatar_finalize") {
    return { data: null, error: null };
  }

  if (name !== "set_donor_avatar") {
    throw new Error("Unexpected avatar command");
  }

  const assetId = args.p_asset_id;

  if (assetId !== undefined && assetId !== null && !isString(assetId)) {
    throw new TypeError("Invalid avatar asset ID");
  }

  m.donorAvatarState = assetId
    ? avatarState("current", assetId)
    : avatarState("cleared", null);
  const nextUrl = assetId ? `/api/media/${assetId}` : null;

  const profileRow = tableRows("profiles").find((r) => r.id === profileId("D"));

  const donorRow = tableRows("donors").find(
    (r) => r.profile_id === profileId("D"),
  );

  if (profileRow) {
    profileRow.avatar_url = nextUrl;
  }

  if (donorRow) {
    donorRow.avatar_url = nextUrl;
  }

  m.writes.push({
    table: "set_donor_avatar",
    op: "rpc",
    values: { avatar_url: nextUrl },
  });

  return { data: { avatar_url: nextUrl }, error: null };
}

const rpcInput = z.looseObject({
  p_tenant_id: z.string().optional(),
  p_profile_patch: z.record(z.string(), z.json()).nullish(),
  p_donor_patch: z.record(z.string(), z.json()).nullish(),
  p_missionary_patch: z.record(z.string(), z.json()).nullish(),
});

function profileRpc(
  auth: AuthenticatedContext,
  name: string,
  args: z.infer<typeof rpcInput>,
) {
  if (name === "donor_own_gift_page" || name === "donor_portal_gift_page") {
    return { data: [], error: null };
  }

  if (
    name === "donor_own_lifetime" ||
    name === "donor_portal_lifetime" ||
    name === "donor_portal_login_lifetime"
  ) {
    return {
      data: [{ given_cents: 0, gift_count: 0 }],
      error: null,
    };
  }

  if (name === "donor_own_refund_entry_count") {
    return { data: 0, error: null };
  }

  if (name === "donor_own_pledges" || name === "donor_own_giving_years") {
    return { data: [], error: null };
  }

  if (
    name === "donor_own_receipt_file_states" ||
    name === "donor_own_receipt_file_projections"
  ) {
    return { data: [], error: null };
  }

  if (name === "donor_own_record") {
    return {
      data: tableRows("donors").filter(
        (record) =>
          record.profile_id === auth.profileId &&
          record.tenant_id === auth.tenantId,
      ),
      error: null,
    };
  }

  if (name === "donor_own_avatar_state") {
    return {
      data: [{ ...m.donorAvatarState }],
      error: null,
    };
  }

  if (
    name === "admit_donor_avatar_finalize" ||
    name === "resolve_signed_in_media_access" ||
    name === "set_donor_avatar"
  ) {
    return sessionRpc(name, z.record(z.string(), z.json()).parse(args));
  }

  if (name === "update_donor_portal_profile") {
    const pPatch = args.p_profile_patch ?? {};
    const dPatch = args.p_donor_patch ?? {};

    const profileRow = tableRows("profiles").find(
      (r) => r.id === auth.profileId,
    );

    const donorRow = tableRows("donors").find(
      (r) => r.profile_id === auth.profileId,
    );

    if (Object.keys(pPatch).length > 0 && profileRow) {
      m.writes.push({ table: "profiles", op: "update", values: pPatch });
      Object.assign(profileRow, pPatch);
    }

    const { avatar_asset_id: avatarAssetId, ...donorFields } = dPatch;

    if (Object.keys(donorFields).length > 0 && donorRow) {
      m.writes.push({ table: "donors", op: "update", values: donorFields });
      Object.assign(donorRow, donorFields);
    }

    const saved = {
      data: {
        tenant_id: args.p_tenant_id,
        donor_id: donorRow?.id ?? null,
        profile_id: profileRow?.id ?? null,
      },
      error: null,
    };

    if (!("avatar_asset_id" in dPatch)) {
      return saved;
    }

    const avatar = sessionRpc("set_donor_avatar", {
      p_tenant_id: args.p_tenant_id,
      p_asset_id: avatarAssetId ?? null,
    });

    return avatar.error ? { data: null, error: avatar.error } : saved;
  }

  if (name === "update_own_profile") {
    const pPatch = args.p_profile_patch ?? {};
    const mPatch = args.p_missionary_patch ?? {};

    const profileRow = tableRows("profiles").find(
      (r) => r.id === auth.profileId,
    );

    const missionaryRow = tableRows("missionaries").find(
      (r) =>
        r.profile_id === auth.profileId && r.tenant_id === args.p_tenant_id,
    );

    if (Object.keys(mPatch).length > 0 && missionaryRow) {
      m.writes.push({
        table: "missionaries",
        op: "update",
        values: mPatch,
      });
      Object.assign(missionaryRow, mPatch);
    }

    if (Object.keys(pPatch).length > 0 && profileRow) {
      m.writes.push({ table: "profiles", op: "update", values: pPatch });
      Object.assign(profileRow, pPatch);
    }

    return {
      data: {
        profile: profileRow ? { ...profileRow } : null,
        missionary: missionaryRow ? { ...missionaryRow } : null,
      },
      error: null,
    };
  }

  if (name === "missionary_own_workspace_record") {
    const record = tableRows("missionaries").find(
      (candidate) =>
        auth.assignment?.assignmentId === A.M.assignmentId &&
        candidate.profile_id === profileId("M") &&
        candidate.tenant_id === auth.tenantId,
    );

    return { data: record ? [{ ...record }] : [], error: null };
  }

  if (name === "posted_gift_effective_lines_for_tenant") {
    return { data: [], error: null };
  }

  if (name === "donor_own_news_opt_out") {
    return { data: false, error: null };
  }

  throw new Error(`Unexpected profile RPC: ${name}`);
}

const failures: unknown[] = [];

function profileTransport(
  auth: AuthenticatedContext,
  configured: boolean,
): typeof fetch {
  return async (input, init) => {
    try {
      const req = new Request(input, init);
      const { origin, pathname, searchParams } = new URL(req.url);
      const assignment = auth.assignment;

      if (
        !assignment ||
        origin !== (configured ? ORIGIN : FAKE_SUPABASE_URL) ||
        req.headers.get("authorization") !==
          (configured ? "Bearer acc2406-session" : "Bearer anon-key")
      ) {
        throw new Error("Unexpected profile origin or caller");
      }

      if (configured) {
        if (req.method === "GET" && pathname === "/auth/v1/user") {
          return Response.json({ id: auth.userId, email: auth.email });
        }

        if (
          req.method === "GET" &&
          pathname === "/rest/v1/profiles" &&
          searchParams.get("user_id") === `eq.${auth.userId}`
        ) {
          return Response.json({ id: auth.profileId });
        }

        if (
          req.method === "POST" &&
          pathname === "/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: assignment.assignmentId,
              user_id: assignment.userId,
              tenant_id: assignment.tenantId,
              role: assignment.membershipRole,
              staff_role: assignment.staffRole,
              is_tenant_admin: assignment.isTenantAdmin,
              updated_at: assignment.revision,
            },
          ]);
        }

        if (
          req.headers.get("x-asym-tenant") !== auth.tenantId ||
          req.headers.get("x-asym-assignment") !== assignment.assignmentId
        ) {
          throw new Error("Unexpected profile scope");
        }
      }

      const rpc = "/rest/v1/rpc/";

      if (req.method === "POST" && pathname.startsWith(rpc)) {
        const args = rpcInput.parse(await req.json());

        if (
          args.p_tenant_id !== undefined &&
          args.p_tenant_id !== auth.tenantId
        ) {
          throw new Error("Wrong profile tenant");
        }

        const { data, error } = profileRpc(
          auth,
          pathname.slice(rpc.length),
          args,
        );

        if (error) {
          failures.push(error);

          return Response.json({ message: error.message }, { status: 400 });
        }

        return Response.json(data);
      }

      if (req.method === "GET" && pathname.startsWith("/rest/v1/")) {
        const table = pathname.slice("/rest/v1/".length);

        const rows = ["donor_feed_preferences", "field_policies"].includes(
          table,
        )
          ? []
          : tableRows(table);

        const matches = rows.filter((record) =>
          [...searchParams].every(
            ([column, value]) =>
              ["select", "order", "limit", "offset"].includes(column) ||
              value === `eq.${z.string().parse(record[column])}`,
          ),
        );

        if (req.headers.get("accept") === "application/vnd.pgrst.object+json") {
          if (matches.length !== 1) {
            return Response.json(
              { code: "PGRST116", message: "no row" },
              { status: 406 },
            );
          }

          return Response.json(matches[0]);
        }

        return Response.json(matches);
      }

      throw new Error(`Unexpected profile request: ${req.method} ${pathname}`);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };
}

const ORIGIN = "https://acc2406.supabase.co";
const P = `${ORIGIN}/storage/v1/object/public/profiles`;

// Fixed ids with hex letters so the case-change cases really differ.
const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const T2 = "bbbbbbbb-0000-4000-8000-00000000000b";
const X = "eeeeeeee-0000-4000-8000-00000000000e";

const A = {
  M: {
    assignmentId: "40000000-0000-4000-8000-000000000001",
    userId: "cccccccc-0000-4000-8000-00000000000c",
    tenantId: T,
    role: "missionary",
  },
  D: {
    assignmentId: "40000000-0000-4000-8000-000000000002",
    userId: "dddddddd-0000-4000-8000-00000000000d",
    tenantId: T,
    role: "donor",
  },
  SA: {
    assignmentId: "40000000-0000-4000-8000-000000000003",
    userId: "fafafafa-0000-4000-8000-0000000000fa",
    tenantId: DEMO,
    role: "super_admin",
  },
  SAT: {
    assignmentId: "40000000-0000-4000-8000-000000000004",
    userId: "fbfbfbfb-0000-4000-8000-0000000000fb",
    tenantId: T,
    role: "super_admin",
  },
} as const;

type Actor = keyof typeof A;

const profileIds = Object.fromEntries(
  Object.keys(A).map((k, i) => [k, `10000000-0000-4000-8000-00000000000${i}`]),
);

const F = "0b0e6c3e-7d1a-4b55-9b52-6a3f1d2c4e5f.webp";
const UM = A.M.userId;
const UD = A.D.userId;
const PARTY_D = "50000000-0000-4000-8000-000000000001";

const own = (purpose: string, actor: Actor = "M", file = F) =>
  `${P}/${purpose}/${A[actor].tenantId}/${A[actor].userId}/${file}`;

const STORED = {
  external:
    "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=400",
  cover: `${P}/covers/${UM}-1.webp`,
  donor: `${P}/avatars/${UD}-123.webp`,
};

function avatarUrl(key: string) {
  if (key === "M") {
    return STORED.external;
  }

  return key === "D" ? STORED.donor : null;
}

function seed() {
  m.writes = [];
  m.donorAvatarState = avatarState("none", null);
  m.tables = {
    profiles: Object.entries(A).map(([k, actor]) => ({
      id: profileId(k),
      user_id: actor.userId,
      // The route reads profiles by ctx.tenantId (DEMO for SA), so rows use it too.
      tenant_id: actor.tenantId,
      role: actor.role,
      email: `${k.toLowerCase()}@example.test`,
      first_name: "First",
      last_name: "Last",
      full_name: "First Last",
      display_name: "First Last",
      phone: null,
      avatar_url: avatarUrl(k),
    })),
    missionaries: [
      {
        id: "20000000-0000-4000-8000-000000000001",
        profile_id: profileId("M"),
        tenant_id: T,
        cover_url: STORED.cover,
        bio: null,
      },
    ],
    donors: [
      {
        id: "30000000-0000-4000-8000-000000000001",
        profile_id: profileId("D"),
        party_id: PARTY_D,
        tenant_id: T,
        name: "First Last",
        email: "d@example.test",
        avatar_url: STORED.donor,
      },
    ],
    account_links: [{ tenant_id: T, user_id: UD, party_id: PARTY_D }],
  };
}

function row(table: string, profileKey: string, id: string) {
  const entry = tableRows(table).find((r) => r[profileKey] === id);

  if (!entry) {
    throw new TypeError("Missing profile fixture row");
  }

  return entry;
}

const wrote = (column: string) =>
  m.writes.some((w) => isObject(w.values) && column in w.values);

async function send(route: "profile" | "donor", actor: Actor, body: Row) {
  const memberships = membershipsForRole(A[actor].role, A[actor].tenantId);
  const membership = memberships[0];

  if (membership === undefined) {
    throw new TypeError("Missing membership");
  }

  const auth: AuthenticatedContext = {
    isAuthenticated: true,
    email: null,
    // AL-2675: the role is read from the membership the request acts under.
    memberships,
    assignment: {
      assignmentId: A[actor].assignmentId,
      userId: A[actor].userId,
      tenantId: membership.tenantId,
      membershipRole: membership.role,
      staffRole: membership.staffRole,
      isTenantAdmin: membership.isTenantAdmin ?? false,
      revision: "2026-11-19T00:00:00Z",
    },
    userId: A[actor].userId,
    tenantId: A[actor].tenantId,
    profileId: profileId(actor),
    role: A[actor].role,
  };

  const path = route === "profile" ? "/api/profile" : "/api/donor/portal";

  const request = new NextRequest(`https://app.example.test${path}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      authorization: "Bearer acc2406-session",
      "x-asym-role-class": membership.role,
      "x-asym-tenant": auth.tenantId,
      "x-asym-assignment": A[actor].assignmentId,
    },
  });

  const configured = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const transport = profileTransport(auth, configured);
  vi.stubGlobal("fetch", transport);

  async function patch() {
    if (configured) {
      const mod =
        route === "profile"
          ? await import("../../../../packages/api/src/profile")
          : await import("../../../../packages/api/src/donor-portal");

      return await mod.PATCH(request);
    }

    const sessionClient = createFakeSupabaseClient(transport);
    const context = { sessionClient, request, auth };

    const { toErrorResponse } =
      await import("../../../../packages/api/src/shared/http-errors");

    try {
      if (route === "profile") {
        const { patchProfile } =
          await import("../../../../packages/api/src/profile");

        return await patchProfile(context);
      }

      requireRoleClass(auth, ["donor"]);

      const { donorPortalProfileWriter } =
        await import("../../../../packages/api/src/donor-portal");

      return await donorPortalProfileWriter()(context);
    } catch (error) {
      return toErrorResponse(error);
    }
  }

  const res = await patch();

  const result: unknown = await res.json();

  if (!isRecord(result)) {
    throw new TypeError("Expected a profile response");
  }

  return { status: res.status, body: result };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN);
  vi.stubGlobal("fetch", async () => {
    const error = new Error("Unexpected profile request");
    failures.push(error);
    throw error;
  });
  seed();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  if (failures.length > 0) {
    throw new AggregateError(failures.splice(0), "Unexpected profile requests");
  }
});

async function accepted(route: "profile" | "donor", actor: Actor, body: Row) {
  const r = await send(route, actor, body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

async function rejected(
  route: "profile" | "donor",
  actor: Actor,
  body: Row,
  status = 400,
) {
  const before = structuredClone(m.tables);
  const r = await send(route, actor, body);
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  expect(r.body.error).toBeTypeOf("string");
  expect(m.writes).toEqual([]);

  return before;
}

describe("#2406 PATCH /api/profile", () => {
  it("accepts a donor's custody avatar and refuses public-bucket donor and missionary photos and covers", async () => {
    await accepted("profile", "D", { avatarUrl: CUSTODY_URL_D });
    expect(row("profiles", "id", profileId("D")).avatar_url).toBe(
      CUSTODY_URL_D,
    );
    m.writes = [];

    const before = await rejected("profile", "D", {
      avatarUrl: own("avatars", "D"),
    });

    expect(m.tables).toEqual(before);
  });

  it.each(["avatars", "covers"])(
    "refuses a missionary's old %s bucket",
    async (purpose) => {
      const before = await rejected(
        "profile",
        "M",
        purpose === "avatars"
          ? { avatarUrl: own(purpose) }
          : { coverUrl: own(purpose) },
      );

      expect(m.tables).toEqual(before);
    },
  );

  // Follow-up: 'Profile API: super_admin with no tenant can't save PATCH /api/profile' (addendum 1: criterion 11 third bullet is validator-only).
  it("#2406 criterion 11: super_admin whose profile tenant_id is DEMO may use avatars/<DEMO_TENANT_ID>/U/", async () => {
    await accepted("profile", "SA", { avatarUrl: own("avatars", "SA") });
    expect(row("profiles", "id", profileId("SA")).avatar_url).toBe(
      own("avatars", "SA"),
    );
  });

  it("#2406 criterion 11: tenantless super_admin resubmitting the stored avatar is not rejected", async () => {
    const profile = row("profiles", "id", profileId("SA"));
    profile.tenant_id = null;
    profile.avatar_url = STORED.external;
    await accepted("profile", "SA", { avatarUrl: STORED.external });
    expect(profile.avatar_url).toBe(STORED.external);
    expect(wrote("avatar_url")).toBe(false);
  });

  // Rewritten by the WP2a sweep (AL-2675; plan 7.1, NR-68): the update was
  // filtered on the profile's tenant column, so a tenantless profile matched
  // no row and the avatar was silently not stored. The caller's own profile
  // is now updated by id, and the tenant is the resolved assignment's, so an
  // avatar in the caller's own folder for that tenant is stored exactly.
  it("#2406 criterion 11: a new avatar in the caller's own folder is stored when the profile's tenant column is null", async () => {
    const profile = row("profiles", "id", profileId("SA"));
    profile.tenant_id = null;
    profile.avatar_url = null;

    const response = await send("profile", "SA", {
      avatarUrl: own("avatars", "SA"),
    });

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(profile.avatar_url).toBe(own("avatars", "SA"));
  });

  it("#2406 criterion 11 (addendum 1, validator-only): isOwnProfileImageUrl accepts avatars/<DEMO_TENANT_ID>/U/ for a tenant-less super_admin resolved to DEMO", async () => {
    const { isOwnProfileImageUrl } =
      await import("../../../../packages/api/src/profile/image-url");

    const expected = {
      purpose: "avatars",
      tenantId: DEMO,
      userId: A.SA.userId,
      origin: ORIGIN,
    } as const;

    expect(isOwnProfileImageUrl(own("avatars", "SA"), expected)).toBe(true);
    expect(
      isOwnProfileImageUrl(own("avatars", "SA"), { ...expected, tenantId: T }),
    ).toBe(false);
  });

  it("withholds both legacy missionary image addresses before a profile write", async () => {
    const before = await rejected("profile", "M", {
      avatarUrl: own("avatars"),
      coverUrl: own("covers"),
    });

    expect(m.tables).toEqual(before);
  });

  it("#2406 criterion 11: donor profile PATCH refuses legacy public profiles URLs and accepts canonical custody paths", async () => {
    const route = "packages/api/src/upload/image.ts";
    expect(existsSync(route)).toBe(true);

    const { buildProfileImageKey } =
      await import("../../../../packages/api/src/upload/image");

    const key = buildProfileImageKey({
      purpose: "avatars",
      tenantId: T,
      userId: UD,
      type: "image/webp",
    });

    const url = createClient<Database>(ORIGIN, "anon-key")
      .storage.from("profiles")
      .getPublicUrl(key).data.publicUrl;

    const before = await rejected("profile", "D", { avatarUrl: url });
    expect(m.tables).toEqual(before);
    await accepted("profile", "D", { avatarUrl: CUSTODY_URL_D });
    expect(row("profiles", "id", profileId("D")).avatar_url).toBe(
      CUSTODY_URL_D,
    );
  });

  it("clears a donor login avatar", async () => {
    await accepted("profile", "D", { avatarUrl: null });
    expect(row("profiles", "id", profileId("D")).avatar_url).toBeNull();
  });

  const mine = (purpose = "avatars") => `${purpose}/${T}/${UD}`;

  const host = (h: string) =>
    `${h}/storage/v1/object/public/profiles/${mine()}/${F}`;

  const BAD: [string, Actor, "avatarUrl" | "coverUrl", string][] = [
    [
      "another user's folder (M11)",
      "D",
      "avatarUrl",
      `${P}/avatars/${T}/${X}/${F}`,
    ],
    [
      "another tenant's folder (M12)",
      "D",
      "avatarUrl",
      `${P}/avatars/${T2}/${UD}/${F}`,
    ],
    [
      "super_admin with tenant T into the demo folder (M17)",
      "SAT",
      "avatarUrl",
      own("avatars", "SA").replace(A.SA.userId, A.SAT.userId),
    ],
    [
      "avatarUrl with covers/ (M13)",
      "D",
      "avatarUrl",
      `${P}/${mine("covers")}/${F}`,
    ],
    ["coverUrl with avatars/ (M13)", "D", "coverUrl", `${P}/${mine()}/${F}`],
    [
      "unknown purpose documents/",
      "D",
      "avatarUrl",
      `${P}/${mine("documents")}/${F}`,
    ],
    [
      "legacy object avatars/U-456.webp",
      "D",
      "avatarUrl",
      `${P}/avatars/${UD}-456.webp`,
    ],
    ["legacy object at the bucket root", "D", "avatarUrl", `${P}/${UD}.webp`],
    ["folder with no file", "D", "avatarUrl", `${P}/${mine()}/`],
    [
      "upper-cased tenant segment",
      "D",
      "avatarUrl",
      `${P}/avatars/${T.toUpperCase()}/${UD}/${F}`,
    ],
    [
      "upper-cased uid segment",
      "D",
      "avatarUrl",
      `${P}/avatars/${T}/${UD.toUpperCase()}/${F}`,
    ],
    ["another origin", "D", "avatarUrl", host("https://evil.example.com")],
    [
      "host sharing a string prefix (M7)",
      "D",
      "avatarUrl",
      host(`${ORIGIN}.evil.example`),
    ],
    [
      "hostname extended by a prefix match (M7)",
      "D",
      "avatarUrl",
      host(`${ORIGIN}evil.example`),
    ],
    [
      "http when configured https",
      "D",
      "avatarUrl",
      host(ORIGIN.replace("https", "http")),
    ],
    ["a different port", "D", "avatarUrl", host(`${ORIGIN}:8443`)],
    [
      "credentials in the URL",
      "D",
      "avatarUrl",
      host(ORIGIN.replace("//", "//user:pass@")),
    ],
    [
      "username in the URL",
      "D",
      "avatarUrl",
      host(ORIGIN.replace("//", "//user@")),
    ],
    [
      "another bucket",
      "D",
      "avatarUrl",
      `${ORIGIN}/storage/v1/object/public/documents/${mine()}/${F}`,
    ],
    [
      "bucket name starting with profiles (M8)",
      "D",
      "avatarUrl",
      `${ORIGIN}/storage/v1/object/public/profiles-archive/${mine()}/${F}`,
    ],
    [
      "/object/sign/ endpoint",
      "D",
      "avatarUrl",
      `${ORIGIN}/storage/v1/object/sign/profiles/${mine()}/${F}`,
    ],
    [
      "/object/authenticated/ endpoint",
      "D",
      "avatarUrl",
      `${ORIGIN}/storage/v1/object/authenticated/profiles/${mine()}/${F}`,
    ],
    [
      "/render/image/public/ endpoint",
      "D",
      "avatarUrl",
      `${ORIGIN}/storage/v1/render/image/public/profiles/${mine()}/${F}`,
    ],
    ["a query string", "D", "avatarUrl", `${P}/${mine()}/${F}?width=64`],
    ["a fragment", "D", "avatarUrl", `${P}/${mine()}/${F}#top`],
    ["raw . segment", "D", "avatarUrl", `${P}/${mine()}/./${F}`],
    [
      "raw .. segment resolving into own folder (M8)",
      "D",
      "avatarUrl",
      `${P}/${mine()}/../${UD}/${F}`,
    ],
    [
      "raw .. segment from another user's folder",
      "D",
      "avatarUrl",
      `${P}/avatars/${T}/${X}/../${UD}/${F}`,
    ],
    [
      "percent-encoded .. segment",
      "D",
      "avatarUrl",
      `${P}/${mine()}/%2e%2e/${UD}/${F}`,
    ],
    ["percent-encoded . segment", "D", "avatarUrl", `${P}/${mine()}/%2E/${F}`],
    ["encoded / in the file name", "D", "avatarUrl", `${P}/${mine()}/a%2F${F}`],
    [
      "encoded / joining folder segments",
      "D",
      "avatarUrl",
      `${P}/avatars%2F${T}/${UD}/${F}`,
    ],
    ["empty object path", "D", "avatarUrl", `${P}/`],
    ["no object path", "D", "avatarUrl", P],
    ["ftp: scheme", "D", "avatarUrl", host(ORIGIN.replace("https", "ftp"))],
    // oxlint-disable-next-line no-script-url -- AL-2728: The literal javascript: avatar URL must return 400 and leave every row unchanged, even beside valid edits.
    ["javascript: scheme", "D", "avatarUrl", "javascript:alert(1)"],
    ["empty string", "D", "avatarUrl", ""],
    [
      "coverUrl: another user's folder",
      "D",
      "coverUrl",
      `${P}/covers/${T}/${X}/${F}`,
    ],
    [
      "coverUrl: another origin",
      "D",
      "coverUrl",
      `https://evil.example.com/storage/v1/object/public/profiles/${mine("covers")}/${F}`,
    ],
  ];

  it.each(BAD)(
    "#2406 criterion 13: %s returns 400 { error }",
    async (_l, actor, field, value) => {
      const before = await rejected("profile", actor, { [field]: value });
      expect(m.tables).toEqual(before);
    },
  );

  it.each(BAD)(
    "#2406 criterion 14: %s alongside valid other fields changes no row and makes no write (M9)",
    async (_l, actor, field, value) => {
      const before = await rejected("profile", actor, {
        firstName: "Changed",
        phone: "555-0100",
        [field]: value,
      });

      expect(m.tables).toEqual(before);
    },
  );

  it("withholds a previously stored missionary URL even on an unrelated edit", async () => {
    const before = await rejected("profile", "M", {
      firstName: "Changed",
      avatarUrl: STORED.external,
      coverUrl: STORED.cover,
    });

    expect(m.tables).toEqual(before);
  });

  it("#2406 criterion 15: resending a stored legacy-object avatar in this bucket unchanged returns 200 without rewrite", async () => {
    await accepted("profile", "D", { avatarUrl: STORED.donor });
    expect(row("profiles", "id", profileId("D")).avatar_url).toBe(STORED.donor);
    expect(wrote("avatar_url")).toBe(false);
  });

  it.each([
    ["a different external URL", "https://images.unsplash.com/photo-2?w=400"],
    ["a different legacy-object URL", `${P}/avatars/${UD}-999.webp`],
    ["another user's folder URL", `${P}/avatars/${T}/${X}/${F}`],
  ])("#2406 criterion 15: changing to %s returns 400", async (_l, value) => {
    const before = await rejected("profile", "D", { avatarUrl: value });
    expect(m.tables).toEqual(before);
  });

  it("#2406 criterion 16: NEXT_PUBLIC_SUPABASE_URL unset: a changed non-donor URL returns 503 { error } with no write (OQ9)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);

    const before = await rejected(
      "profile",
      "SA",
      { firstName: "Changed", avatarUrl: own("avatars", "SA") },
      503,
    );

    expect(m.tables).toEqual(before);
  });

  it("#2406 criterion 16: NEXT_PUBLIC_SUPABASE_URL unset: null still returns 200", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    await accepted("profile", "D", { avatarUrl: null });
    expect(row("profiles", "id", profileId("D")).avatar_url).toBeNull();
  });

  it("#2406 criterion 17: a donor with a coverUrl gets 400 before any write", async () => {
    const before = await rejected(
      "profile",
      "D",
      { coverUrl: own("covers", "D") },
      400,
    );

    expect(m.tables).toEqual(before);
  });

  it("#2406 criterion 17: a non-missionary with an invalid coverUrl gets 400 (validated before the role check)", async () => {
    const before = await rejected("profile", "D", {
      coverUrl: "https://evil.example.com/cover.webp",
    });

    expect(m.tables).toEqual(before);
  });
});

describe("#2406 criterion 18: PATCH /api/donor/portal avatarUrl (OQ3) (D-18, AL-2678 WP5 rest: the donor is found through the account link of the profile's login, whose id is not the profile's, and that link's Party; D-18, AL-2681 fix round F2: the fake answers the read of the login's gifts without a donor, none; issue 2857 item 8: and the settled lifetime read, zero; D-18, AL-2681 PR 2b, issue 2857 item 36: which is now read by the login, donor_portal_login_lifetime; D-18, AL-2677 audit C1: the photo is saved inside update_donor_portal_profile, which hands it to set_donor_avatar, and the fake does the same)", () => {
  it("#2406 criterion 18 (c11): canonical custody path writes profiles.avatar_url and donors.avatar_url through set_donor_avatar and refuses legacy public profiles URLs", async () => {
    const before = await rejected("donor", "D", {
      avatarUrl: own("avatars", "D"),
    });

    expect(m.tables).toEqual(before);
    await accepted("donor", "D", { avatarUrl: CUSTODY_URL_D });
    expect(row("profiles", "id", profileId("D")).avatar_url).toBe(
      CUSTODY_URL_D,
    );
    expect(row("donors", "profile_id", profileId("D")).avatar_url).toBe(
      CUSTODY_URL_D,
    );
  });

  it("#2406 criterion 18 (c12): null clears both columns", async () => {
    await accepted("donor", "D", { avatarUrl: null });
    expect(row("profiles", "id", profileId("D")).avatar_url).toBeNull();
    expect(row("donors", "profile_id", profileId("D")).avatar_url).toBeNull();
  });

  it("#2406 criterion 18 (c15): the stored legacy-object URL resent unchanged returns 200 without rewrite", async () => {
    await accepted("donor", "D", {
      phone: "555-0100",
      avatarUrl: STORED.donor,
    });
    expect(wrote("avatar_url")).toBe(false);
    expect(row("donors", "profile_id", profileId("D")).avatar_url).toBe(
      STORED.donor,
    );
  });

  const mineD = `avatars/${T}/${UD}`;

  it.each([
    ["a different external URL", "https://images.unsplash.com/photo-2?w=400"],
    ["another user's folder", `${P}/avatars/${T}/${UM}/${F}`],
    ["another tenant's folder", `${P}/avatars/${T2}/${UD}/${F}`],
    ["the covers/ purpose", `${P}/covers/${T}/${UD}/${F}`],
    ["a different legacy-object URL", `${P}/avatars/${UD}-999.webp`],
    [
      "a host sharing a string prefix",
      `${ORIGIN}.evil.example/storage/v1/object/public/profiles/${mineD}/${F}`,
    ],
    ["a raw .. segment", `${P}/${mineD}/../${UD}/${F}`],
    ["a query string", `${P}/${mineD}/${F}?x=1`],
  ])(
    "#2406 criterion 18 (c13/c14): %s returns 400 with no write",
    async (_l, value) => {
      const before = await rejected("donor", "D", {
        firstName: "Changed",
        avatarUrl: value,
      });

      expect(m.tables).toEqual(before);
    },
  );

  it("#2406 criterion 18 (c16): donor portal accepts custody attach and null clear without depending on public storage origin", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    const attached = await send("donor", "D", { avatarUrl: CUSTODY_URL_D });
    expect(attached.status, JSON.stringify(attached.body)).toBe(200);
    const cleared = await send("donor", "D", { avatarUrl: null });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
  });
});
