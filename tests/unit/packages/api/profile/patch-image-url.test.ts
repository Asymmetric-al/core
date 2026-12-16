import { SupabaseQuery } from "../../../../../packages/api/tests/fixtures/supabase-query";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import { PATCH } from "../../../../../packages/api/src/profile";
import { checkProfileImageUrl } from "../../../../../packages/api/src/profile/image-url";
import type * as ImageUrl from "../../../../../packages/api/src/profile/image-url";

type Row = Record<string, Json | undefined>;

const m = vi.hoisted(() => {
  const ctx: Partial<ReturnType<typeof profileContext>> = {};

  const rows: Record<string, Row | null> = {};
  const writes: { table: string; values: Row }[] = [];

  return {
    ctx,
    rows,
    writes,
    sessionRpc: vi.fn<
      (
        name: string,
        args: {
          p_profile_patch?: Row | null;
          p_missionary_patch?: Row | null;
        },
      ) => Promise<{ data: { avatar_url: string }; error: null }>
    >(),
  };
});

/** Reads return m.rows[table]; updates are recorded in m.writes. */
function fakeSession() {
  return {
    rpc(
      name: string,
      args: {
        p_profile_patch?: Row | null;
        p_missionary_patch?: Row | null;
      } = {},
    ) {
      if (name === "missionary_own_workspace_record") {
        return {
          select: () => ({
            maybeSingle: async () => ({
              data: m.rows.missionaries,
              error: null,
            }),
          }),
        };
      }

      if (name === "donor_own_avatar_state") {
        return Promise.resolve({
          data: [{ state: "none", asset_id: null }],
          error: null,
        });
      }

      if (name === "update_own_profile") {
        const profilePatch = args.p_profile_patch ?? {};
        const missionaryPatch = args.p_missionary_patch ?? {};

        if (Object.keys(profilePatch).length > 0) {
          m.writes.push({ table: "profiles", values: profilePatch });
        }

        if (Object.keys(missionaryPatch).length > 0) {
          m.writes.push({ table: "missionaries", values: missionaryPatch });
        }

        return Promise.resolve({
          data: {
            profile: m.rows.profiles,
            missionary: m.rows.missionaries,
          },
          error: null,
        });
      }

      return m.sessionRpc(name, args);
    },
    from(table: string) {
      if (table === "field_policies") {
        const filters: Record<string, string> = {};

        const byRecord = new Map<string, readonly string[]>([
          ["profiles", ["email", "first_name", "last_name", "avatar_url"]],
          [
            "missionaries",
            [
              "phone",
              "location",
              "tagline",
              "bio",
              "cover_url",
              "social_links",
            ],
          ],
        ]);

        const chain = {
          select: () => chain,
          eq: (col: string, val: string) => {
            filters[col] = val;

            return chain;
          },
          is: async () => ({
            data: (byRecord.get(filters.record_type ?? "") ?? []).map(
              (field_key) => ({
                record_type: filters.record_type ?? "",
                field_key,
                surface: filters.surface ?? "",
                tenant_id: null,
                visible: true,
                editable: true,
                exportable: false,
                sensitivity_category: "contact",
              }),
            ),
            error: null,
          }),
        };

        return chain;
      }

      let values: Row | null = null;

      const result = () => {
        if (values) {
          m.writes.push({ table, values });
        }

        return { data: values ? null : (m.rows[table] ?? null), error: null };
      };

      class ProfileQuery extends SupabaseQuery<ReturnType<typeof result>> {
        select() {
          return this;
        }
        eq() {
          return this;
        }
        update(changes: Row) {
          values = changes;

          return this;
        }
        async single() {
          return result();
        }
        async maybeSingle() {
          return result();
        }
        protected result() {
          return Promise.resolve(result());
        }
      }

      return new ProfileQuery();
    },
  };
}

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => m.ctx,
  requireAuth: () => undefined,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: async () => fakeSession(),
  }),
);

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
const U = "cccccccc-0000-4000-8000-00000000000c";
const ASSET = "11111111-1111-4111-8111-111111111111";
const CUSTODY = `/api/media/${ASSET}`;

const own = (purpose: string) =>
  `${ORIGIN}/storage/v1/object/public/profiles/${purpose}/${T}/${U}/x.webp`;

const STORED_AVATAR = "https://images.unsplash.com/photo-1?w=400";
const STORED_COVER = `${ORIGIN}/storage/v1/object/public/profiles/covers/${U}-1.webp`;

function profileContext(role: string) {
  // AL-2675: the class is read from the membership the request acts under.
  return {
    userId: U,
    tenantId: T,
    profileId: "p-1",
    role,
    assignment: {
      assignmentId: "assignment-1",
      membershipRole: role,
      tenantId: T,
      userId: U,
      revision: "1",
    },
    isAuthenticated: true,
    memberships: membershipsForRole(role, T),
  };
}

async function patch(body: Row, role = "missionary") {
  m.ctx = profileContext(role);

  const res = await PATCH(
    // Typed as the browser sends it: the shared JSON reader refuses an
    // untyped or text/plain body (AL-2677, fix check G1).
    new NextRequest("https://app.test/api/profile", {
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

const written = (table: string) =>
  m.writes.filter((w) => w.table === table).map((w) => w.values);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN);
  vi.mocked(checkProfileImageUrl).mockClear();
  m.sessionRpc.mockReset();
  m.sessionRpc.mockResolvedValue({
    data: { avatar_url: CUSTODY },
    error: null,
  });
  m.writes = [];
  m.rows = {
    profiles: { id: "p-1", avatar_url: STORED_AVATAR },
    missionaries: { profile_id: "p-1", cover_url: STORED_COVER },
  };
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
    expect(checkProfileImageUrl).toHaveBeenCalledWith(own("avatars"), {
      purpose: "avatars",
      tenantId: T,
      userId: U,
      stored: [STORED_AVATAR],
    });
    expect(written("profiles")[0]).toMatchObject({
      avatar_url: own("avatars"),
    });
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
    expect(staffBad.body).toHaveProperty("error", expect.any(String));
    expect(checkProfileImageUrl).toHaveBeenCalledWith(
      "https://evil.example/x.webp",
      {
        purpose: "avatars",
        tenantId: T,
        userId: U,
        stored: [STORED_AVATAR],
      },
    );
    expect(m.writes).toEqual([]);
  });

  it("rejects an invalid coverUrl with 400 before the profile write and the role check", async () => {
    for (const role of ["missionary", "donor"]) {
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

    const staffRes = await patch(
      { firstName: "Changed", avatarUrl: own("avatars") },
      "staff",
    );

    expect(staffRes.status).toBe(503);
    expect(m.writes).toEqual([]);

    const donorLegacy = await patch(
      { firstName: "Changed", avatarUrl: own("avatars") },
      "donor",
    );

    expect(donorLegacy.status).toBe(400);
    expect(m.writes).toEqual([]);
    expect(m.sessionRpc).not.toHaveBeenCalled();

    const cleared = await patch({ avatarUrl: null }, "donor");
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
