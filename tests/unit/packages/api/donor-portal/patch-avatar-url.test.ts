import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "../../../../../packages/api/src/donor-portal";
import { checkProfileImageUrl } from "../../../../../packages/api/src/profile/image-url";
import type * as ImageUrl from "../../../../../packages/api/src/profile/image-url";

type Row = Record<string, Json>;

const m = vi.hoisted(() => ({
  ctx: {} as Row,
  stored: { profile: null as string | null, donor: null as string | null },
  writes: [] as { table: string; values: Row }[],
  writeErrors: {} as Record<string, { message: string } | null>,
  sessionRpc: vi.fn(),
}));

type WriteAnswer = { data: null; error: { message: string } | null };

type UpdateQuery = {
  eq: () => UpdateQuery;
  update: (values: Row) => UpdateQuery;
  then: <T>(ok: (answer: WriteAnswer) => T) => Promise<T>;
};

/** Only updates reach the admin client; reads go through the mocked service. */
function fakeAdmin() {
  return {
    from(table: string) {
      const q: UpdateQuery = {
        eq: () => q,
        update: (values) => {
          m.writes.push({ table, values });

          return q;
        },
        then: (ok) =>
          Promise.resolve({
            data: null,
            error: m.writeErrors[table] ?? null,
          }).then(ok),
      };

      return q;
    },
  };
}

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: fakeAdmin(), error: null }),
}));

vi.mock("@asym/auth/context", () => ({
  getAuthContext: async () => m.ctx,
  requestScopeOf: (ctx: Row) => ({
    tenantId: ctx.tenantId,
    userId: ctx.userId,
  }),
  requireAuth: () => undefined,
  requireRole: () => undefined,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: () => undefined,
  requireTenantAdministrator: () => undefined,
  requireRoleClass: () => undefined,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: async () => ({ rpc: m.sessionRpc }),
  }),
);

vi.mock("../../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: async () => ({
    profile: { id: "p-1", avatar_url: m.stored.profile },
    donor: { id: "d-1", avatar_url: m.stored.donor },
    loginId: U,
  }),
  readCurrentDonorAvatarUrl: async () => null,
  readCurrentDonorAvatarState: async () => ({ state: "none", url: null }),
  getDonorPortalSnapshot: async () => ({}),
}));

vi.mock(
  "../../../../../packages/api/src/profile/image-url",
  async (importOriginal) => {
    const actual = await importOriginal<typeof ImageUrl>();

    return {
      ...actual,
      checkProfileImageUrl: vi.fn(actual.checkProfileImageUrl),
    };
  },
);

const ORIGIN = "https://proj.supabase.co";
const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "dddddddd-0000-4000-8000-00000000000d";
const ASSET = "11111111-1111-4111-8111-111111111111";
const CUSTODY = `/api/media/${ASSET}`;
const P = `${ORIGIN}/storage/v1/object/public/profiles`;
const OWN = `${P}/avatars/${T}/${U}/x.webp`;

async function patch(body: Row) {
  m.ctx = { userId: U, tenantId: T, profileId: "p-1", role: "donor" };

  const res = await PATCH(
    new NextRequest("https://app.test/api/donor/portal", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
      },
      body: JSON.stringify(body),
    }),
  );

  const payload: unknown = await res.json();

  return { status: res.status, body: payload };
}

const avatarWrites = () =>
  m.writes.filter((w) => "avatar_url" in w.values).map((w) => w.table);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN);
  vi.mocked(checkProfileImageUrl).mockClear();
  m.sessionRpc.mockReset();
  m.sessionRpc.mockImplementation(
    async (
      name: string,
      args?: { p_profile_patch?: Row | null; p_donor_patch?: Row | null },
    ) => {
      if (name === "admit_donor_avatar_finalize") {
        return { data: null, error: null };
      }

      if (name === "resolve_signed_in_media_access") {
        return { data: true, error: null };
      }

      if (name === "update_donor_portal_profile") {
        const pPatch = args?.p_profile_patch ?? {};
        const dPatch = args?.p_donor_patch ?? {};

        if (Object.keys(pPatch).length > 0) {
          m.writes.push({ table: "profiles", values: pPatch });
        }

        if (Object.keys(dPatch).length > 0) {
          m.writes.push({ table: "donors", values: dPatch });
        }

        if (m.writeErrors.profiles || m.writeErrors.donors) {
          return {
            data: null,
            error: m.writeErrors.profiles ?? m.writeErrors.donors,
          };
        }

        return {
          data: { tenant_id: T, donor_id: "d-1", profile_id: "p-1" },
          error: null,
        };
      }

      return {
        data: { avatar_url: CUSTODY },
        error: null,
      };
    },
  );
  m.writes = [];
  m.writeErrors = {};
  m.stored = { profile: `${P}/avatars/${U}-123.webp`, donor: null };
});

describe("PATCH /api/donor/portal avatarUrl (#2406)", () => {
  it("attaches a canonical custody avatar inside the one update_donor_portal_profile call without direct table avatar writes", async () => {
    const r = await patch({ avatarUrl: CUSTODY });
    expect(r.status).toBe(200);
    expect(m.sessionRpc).toHaveBeenCalledWith("update_donor_portal_profile", {
      p_tenant_id: T,
      p_profile_patch: {},
      p_donor_patch: { avatar_asset_id: ASSET },
    });
    expect(m.sessionRpc).not.toHaveBeenCalledWith(
      "set_donor_avatar",
      expect.anything(),
    );
    expect(checkProfileImageUrl).not.toHaveBeenCalled();
    expect(avatarWrites()).toEqual([]);
  });

  it.each([
    ["a legacy public profiles URL", OWN],
    ["an external URL", "https://images.unsplash.com/photo-2?w=400"],
    ["another user's folder", `${P}/avatars/${T}/someone-else/x.webp`],
    ["the covers purpose", `${P}/covers/${T}/${U}/x.webp`],
    ["a variant-qualified custody URL", `${CUSTODY}?variant=w320`],
  ])("rejects %s with 400 before any write", async (_label, avatarUrl) => {
    const r = await patch({ firstName: "Changed", phone: "1", avatarUrl });
    expect(r.status).toBe(400);
    expect(r.body).toHaveProperty("error", expect.any(String));
    expect(m.writes).toEqual([]);
    expect(m.sessionRpc).not.toHaveBeenCalled();
  });

  const X = "https://images.unsplash.com/photo-1?w=400";

  it.each([
    ["donors X, profiles NULL", { profile: null, donor: X }],
    ["profiles X, donors NULL", { profile: X, donor: null }],
    ["both X", { profile: X, donor: X }],
  ] as const)(
    "%s, resend X: preserves unchanged legacy URL without calling set_donor_avatar or rewriting avatar_url",
    async (_label, stored) => {
      m.stored = { ...stored };
      const r = await patch({ phone: "555-0100", avatarUrl: X });
      expect(r.status).toBe(200);
      expect(m.writes.length).toBeGreaterThan(0);
      expect(avatarWrites()).toEqual([]);
      expect(m.sessionRpc).not.toHaveBeenCalledWith(
        "set_donor_avatar",
        expect.anything(),
      );
    },
  );

  it("rejects legacy public URL even when NEXT_PUBLIC_SUPABASE_URL is unset; null still clears inside update_donor_portal_profile", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    const r = await patch({ firstName: "Changed", avatarUrl: OWN });
    expect(r.status).toBe(400);
    expect(m.writes).toEqual([]);
    expect(m.sessionRpc).not.toHaveBeenCalled();
    expect((await patch({ avatarUrl: null })).status).toBe(200);
    expect(m.sessionRpc).toHaveBeenCalledWith("update_donor_portal_profile", {
      p_tenant_id: T,
      p_profile_patch: {},
      p_donor_patch: { avatar_asset_id: null },
    });
    expect(m.sessionRpc).not.toHaveBeenCalledWith(
      "set_donor_avatar",
      expect.anything(),
    );
    expect(avatarWrites()).toEqual([]);
  });

  it("returns 400 without mutating profiles or donors when avatar pre-verification refuses ownership or readiness", async () => {
    m.sessionRpc.mockImplementation(async (name: string) => {
      if (name === "admit_donor_avatar_finalize") {
        return { data: null, error: { code: "42501", message: "not owned" } };
      }

      return { data: null, error: null };
    });

    const r = await patch({
      firstName: "Changed",
      phone: "555-0199",
      avatarUrl: CUSTODY,
    });

    expect(r.status).toBe(400);
    expect(m.writes).toEqual([]);
    expect(m.sessionRpc).not.toHaveBeenCalledWith(
      "set_donor_avatar",
      expect.anything(),
    );
  });

  it("commits profiles, donors and the avatar in one call so a 500 write failure never mutates the avatar", async () => {
    m.writeErrors = { donors: { message: "db failure" } };

    const r = await patch({
      firstName: "Changed",
      phone: "555-0199",
      avatarUrl: CUSTODY,
    });

    expect(r.status).toBe(500);
    expect(m.writes.map((w) => w.table)).toEqual(["profiles", "donors"]);
    expect(m.sessionRpc).not.toHaveBeenCalledWith(
      "set_donor_avatar",
      expect.anything(),
    );
  });
});
