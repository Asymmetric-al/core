import type { Caller } from "../file-route-fixture";
import type { AuthenticatedContext } from "@asym/auth/context";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { patchProfile, PATCH } from "../../../../../packages/api/src/profile";
import { toErrorResponse } from "../../../../../packages/api/src/shared/http-errors";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  assignment,
  callerTransport,
  checkTransport,
} from "../file-route-fixture";

type Row = Record<string, Json | undefined>;

type Role = "staff" | "missionary" | "donor";

const ORIGIN = "https://proj.supabase.co";
const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "cccccccc-0000-4000-8000-00000000000c";
const OTHER_T = "bbbbbbbb-0000-4000-8000-00000000000b";
const OTHER_U = "dddddddd-0000-4000-8000-00000000000d";
const ASSET = "11111111-1111-4111-8111-111111111111";
const CUSTODY = `/api/media/${ASSET}`;

const NOT_OWN_AVATAR =
  "Image URL must be an uploaded avatar in your own profile folder";

const folder = (purpose: string, tenantId: string, userId: string) =>
  `${ORIGIN}/storage/v1/object/public/profiles/${purpose}/${tenantId}/${userId}/x.webp`;

const own = (purpose: string) => folder(purpose, T, U);

const STORED_AVATAR = "https://images.unsplash.com/photo-1?w=400";
const STORED_COVER = `${ORIGIN}/storage/v1/object/public/profiles/covers/${U}-1.webp`;

const caller: Caller = {
  userId: U,
  profileId: "p-1",
  role: "missionary",
  tenantId: T,
  token: "test-token",
};

const m = {
  sessionRpc: vi.fn<(name: string, args: unknown) => void>(),
  writes: new Array<{ table: string; values: Row }>(),
};

const profiles = { id: caller.profileId, avatar_url: STORED_AVATAR };
const missionaries = { profile_id: caller.profileId, cover_url: STORED_COVER };

const fields = new Map<string, readonly string[]>([
  ["profiles", ["email", "first_name", "last_name", "avatar_url"]],
  [
    "missionaries",
    ["phone", "location", "tagline", "bio", "cover_url", "social_links"],
  ],
]);

const record = z.record(z.string(), z.json());

const database = vi.fn<typeof fetch>(async (input, init) => {
  const req = new Request(input, init);
  const { origin, pathname, searchParams } = new URL(req.url);

  if (origin !== (process.env.NEXT_PUBLIC_SUPABASE_URL ?? FAKE_SUPABASE_URL)) {
    throw new Error("Unexpected profile destination");
  }

  if (
    req.method === "GET" &&
    pathname === "/rest/v1/profiles" &&
    searchParams.get("id") === `eq.${caller.profileId}`
  ) {
    if (searchParams.get("select") === "avatar_url") {
      return Response.json([{ avatar_url: profiles.avatar_url }]);
    }

    if (
      searchParams.get("select") === "id,email,first_name,last_name,avatar_url"
    ) {
      return Response.json(profiles);
    }
  }

  if (
    req.method === "GET" &&
    pathname === "/rest/v1/field_policies" &&
    searchParams.get("tenant_id") === "is.null"
  ) {
    const recordType = searchParams.get("record_type")?.slice(3) ?? "";
    const surface = searchParams.get("surface")?.slice(3);
    const keys = fields.get(recordType);

    if (!keys || !surface) {
      throw new Error("Invalid policy scope");
    }

    return Response.json(
      keys.map((fieldKey) => ({
        record_type: recordType,
        field_key: fieldKey,
        surface,
        tenant_id: null,
        visible: true,
        editable: true,
        exportable: false,
        sensitivity_category: "contact",
      })),
    );
  }

  if (req.method === "POST" && pathname.startsWith("/rest/v1/rpc/")) {
    const command = pathname.slice("/rest/v1/rpc/".length);
    const args: unknown = await req.json();

    switch (command) {
      case "missionary_own_workspace_record": {
        assert.strictEqual(caller.role, "missionary");
        assert.strictEqual(
          searchParams.get("select"),
          "id,bio,tagline,location,phone,cover_url,social_links",
        );

        return Response.json([missionaries]);
      }

      case "donor_own_avatar_state": {
        assert.strictEqual(caller.role, "donor");

        return Response.json([{ state: "none", asset_id: null }]);
      }

      case "set_donor_avatar": {
        assert.strictEqual(caller.role, "donor");
        m.sessionRpc(command, args);

        return Response.json({ avatar_url: CUSTODY });
      }

      case "update_own_profile": {
        const { p_profile_patch: profile, p_missionary_patch: missionary } = z
          .strictObject({
            p_tenant_id: z.literal(T),
            p_profile_patch: record,
            p_missionary_patch: record,
          })
          .parse(args);

        if (Object.keys(profile).length > 0) {
          m.writes.push({ table: "profiles", values: profile });
        }

        if (Object.keys(missionary).length > 0) {
          m.writes.push({ table: "missionaries", values: missionary });
        }

        return Response.json({ profile: profiles, missionary: missionaries });
      }

      default: {
        throw new Error(`Unexpected command ${command}`);
      }
    }
  }

  throw new Error(`Unexpected profile request ${req.method} ${pathname}`);
});

const transport = callerTransport(caller, database);

async function patch(body: Row, role: Role = "missionary") {
  caller.role = role;

  const request = new NextRequest("https://app.test/api/profile", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-token",
      "x-asym-role-class": role,
    },
    body: JSON.stringify(body),
  });

  const res = await PATCH(request);
  const payload: unknown = await res.json();

  return { status: res.status, body: payload };
}

async function patchWithExistingSession(body: Row, role: "donor" | "staff") {
  caller.role = role;

  const auth: AuthenticatedContext = {
    userId: U,
    tenantId: T,
    profileId: caller.profileId,
    email: null,
    role,
    assignment: {
      assignmentId: assignment,
      membershipRole: role,
      tenantId: T,
      userId: U,
      revision: "1",
      staffRole: role === "staff" ? "development" : null,
      isTenantAdmin: false,
    },
    isAuthenticated: true,
    memberships: membershipsForRole(role, T),
  };

  const request = new NextRequest("https://app.test/api/profile", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-token",
      "x-asym-role-class": role,
    },
    body: JSON.stringify(body),
  });

  return await patchProfile({
    auth,
    request,
    sessionClient: createFakeSupabaseClient(database),
  }).catch((error: unknown) => toErrorResponse(error));
}

const written = (table: string) =>
  m.writes.filter((w) => w.table === table).map((w) => w.values);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN);
  vi.stubGlobal("fetch", transport);
  m.writes = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  checkTransport(transport);
  checkTransport(database);
});

describe("PATCH /api/profile image URLs (#2406)", () => {
  it("attaches a donor's canonical custody avatar via set_donor_avatar and preserves non-donor URL validation", async () => {
    const donorRes = await patch({ avatarUrl: CUSTODY }, "donor");
    expect(donorRes.status).toBe(200);
    expect(m.sessionRpc).toHaveBeenCalledWith("set_donor_avatar", {
      p_tenant_id: T,
      p_asset_id: ASSET,
    });
    expect(written("profiles")[0] ?? {}).not.toHaveProperty("avatar_url");

    const staffRes = await patch({ avatarUrl: own("avatars") }, "staff");
    expect(staffRes.status).toBe(200);
    expect(written("profiles")[0]).toMatchObject({
      avatar_url: own("avatars"),
    });
  });

  it("checks a staff avatar against the caller's own avatar folder and stored photo", async () => {
    for (const avatarUrl of [
      own("covers"),
      folder("avatars", OTHER_T, U),
      folder("avatars", T, OTHER_U),
    ]) {
      const refused = await patch({ firstName: "Changed", avatarUrl }, "staff");
      expect(refused.status).toBe(400);
      expect(refused.body).toHaveProperty("error", NOT_OWN_AVATAR);
      expect(m.writes).toEqual([]);
    }

    const kept = await patch(
      { firstName: "Changed", avatarUrl: STORED_AVATAR },
      "staff",
    );

    expect(kept.status).toBe(200);
    expect(written("profiles")).toHaveLength(1);
    expect(written("profiles")[0]).not.toHaveProperty("avatar_url");
  });

  it("refuses a missionary public-bucket photo or cover without writing personal or public fields", async () => {
    for (const body of [
      { avatarUrl: own("avatars") },
      { coverUrl: own("covers") },
    ]) {
      expect((await patch({ ...body, firstName: "Changed" })).status).toBe(400);
      expect(m.writes).toEqual([]);
    }
  });

  it("rejects an invalid avatarUrl with 400 before writing other fields", async () => {
    const donorBad = await patch(
      {
        firstName: "Changed",
        bio: "New",
        avatarUrl: "https://evil.example/x.webp",
      },
      "donor",
    );

    expect(donorBad.status).toBe(400);
    expect(donorBad.body).toHaveProperty("error", expect.any(String));
    expect(m.sessionRpc).not.toHaveBeenCalled();
    expect(m.writes).toEqual([]);

    const staffBad = await patch(
      {
        firstName: "Changed",
        bio: "New",
        avatarUrl: "https://evil.example/x.webp",
      },
      "staff",
    );

    expect(staffBad.status).toBe(400);
    expect(staffBad.body).toHaveProperty("error", NOT_OWN_AVATAR);
    expect(m.writes).toEqual([]);
  });

  it("rejects an invalid coverUrl with 400 before the profile write and the role check", async () => {
    for (const role of ["missionary", "donor"] as const) {
      const r = await patch(
        { firstName: "Changed", coverUrl: own("avatars") },
        role,
      );

      expect(r.status).toBe(400);
    }

    expect(m.writes).toEqual([]);
  });

  it("does not rewrite the donor’s unchanged stored avatar (OQ2)", async () => {
    const r = await patch(
      {
        firstName: "Changed",
        avatarUrl: STORED_AVATAR,
      },
      "donor",
    );

    expect(r.status).toBe(200);
    expect(written("profiles")).toHaveLength(1);
    expect(written("profiles")[0]).not.toHaveProperty("avatar_url");
    expect(written("missionaries")).toEqual([]);
    expect(m.sessionRpc).not.toHaveBeenCalled();
  });

  it("returns 503 with no write for a staff public URL when NEXT_PUBLIC_SUPABASE_URL is unset; donor rejects public URL and clears via set_donor_avatar", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);

    const staffRes = await patchWithExistingSession(
      { firstName: "Changed", avatarUrl: own("avatars") },
      "staff",
    );

    expect(staffRes.status).toBe(503);
    expect(m.writes).toEqual([]);

    const donorLegacy = await patchWithExistingSession(
      { firstName: "Changed", avatarUrl: own("avatars") },
      "donor",
    );

    expect(donorLegacy.status).toBe(400);
    expect(m.writes).toEqual([]);
    expect(m.sessionRpc).not.toHaveBeenCalled();

    const cleared = await patchWithExistingSession(
      { avatarUrl: null },
      "donor",
    );

    expect(cleared.status).toBe(200);
    expect(m.sessionRpc).toHaveBeenCalledWith("set_donor_avatar", {
      p_tenant_id: T,
      p_asset_id: null,
    });
  });

  it("rejects unauthorized missionary fields on a donor payload before calling set_donor_avatar (T33)", async () => {
    const res = await patch(
      { avatarUrl: null, missionField: "Training" },
      "donor",
    );

    expect(res.status).toBe(403);
    expect(m.sessionRpc).not.toHaveBeenCalled();
    expect(m.writes).toEqual([]);
  });
});
