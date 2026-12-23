import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { z } from "zod";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import {
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PATCH } from "../../../../../packages/api/src/donor-portal";
import { checkProfileImageUrl } from "../../../../../packages/api/src/profile/image-url";

type Row = Record<string, Json>;

interface AvatarUrls {
  profile: string | null;
  donor: string | null;
}

const initialUrls: AvatarUrls = { profile: null, donor: null };
const writeErrors: Record<string, { message: string } | null> = {};

const m = {
  stored: initialUrls,
  writes: new Array<{ table: string; values: Row }>(),
  writeErrors,
  sessionRpc: vi.fn<(name: string, args: Row) => void>(),
  refuseAvatar: false,
  storageUnset: false,
  getAdminClient: vi.fn(() => {
    throw new Error("Avatar changes must use the caller's session");
  }),
};

aroundEach(async (run) => {
  await runWithOperationResources(
    { createAuditLogger, getAdminClient: m.getAdminClient },
    run,
  );
});

const ORIGIN = "https://proj.supabase.co";
const T = "aaaaaaaa-0000-4000-8000-00000000000a";
const U = "dddddddd-0000-4000-8000-00000000000d";
const ASSET = "11111111-1111-4111-8111-111111111111";
const CUSTODY = `/api/media/${ASSET}`;
const P = `${ORIGIN}/storage/v1/object/public/profiles`;
const OWN = `${P}/avatars/${T}/${U}/x.webp`;

const caller = {
  ...administrator,
  userId: U,
  tenantId: T,
  profileId: "p-1",
  role: "donor",
  staffRole: null,
  isTenantAdmin: false,
} as const;

const failures: unknown[] = [];
const row = z.record(z.string(), z.json());

function readTable(url: URL) {
  const params = url.searchParams;

  if (url.pathname === "/rest/v1/profiles" && params.get("id") === "eq.p-1") {
    if (m.storageUnset) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    }

    return { id: "p-1", user_id: U, avatar_url: m.stored.profile };
  }

  if (
    url.pathname === "/rest/v1/account_links" &&
    params.get("tenant_id") === `eq.${T}` &&
    params.get("user_id") === `eq.${U}`
  ) {
    return [{ party_id: "party-1" }];
  }

  if (
    url.pathname === "/rest/v1/donors" &&
    params.get("tenant_id") === `eq.${T}` &&
    params.get("party_id") === "eq.party-1"
  ) {
    return [{ id: "d-1", tenant_id: T, avatar_url: m.stored.donor }];
  }

  if (
    url.pathname === "/rest/v1/field_policies" ||
    url.pathname === "/rest/v1/donor_feed_preferences"
  ) {
    return [];
  }

  throw new Error(`Unexpected avatar read ${url.pathname}`);
}

async function portalRequest(url: URL, request: Request) {
  if (request.method === "GET") {
    return Response.json(readTable(url));
  }

  if (
    request.method !== "POST" ||
    !url.pathname.startsWith("/rest/v1/rpc/") ||
    url.search
  ) {
    throw new Error(`Unexpected avatar request ${url.pathname}`);
  }

  const name = url.pathname.slice("/rest/v1/rpc/".length);
  const args = row.parse(await request.json());

  switch (name) {
    case "donor_own_avatar_state": {
      return Response.json([{ state: "none", asset_id: null }]);
    }

    case "donor_own_news_opt_out": {
      return Response.json(false);
    }

    case "donor_own_giving_years":
    case "donor_own_pledges":
    case "donor_own_gift_page": {
      return Response.json([]);
    }

    case "donor_own_lifetime": {
      return Response.json([{ given_cents: 0, gift_count: 0 }]);
    }

    default: {
      m.sessionRpc(name, args);
    }
  }

  if (name === "admit_donor_avatar_finalize") {
    return m.refuseAvatar
      ? Response.json({ code: "42501", message: "not owned" }, { status: 403 })
      : Response.json(null);
  }

  if (name === "resolve_signed_in_media_access") {
    return Response.json(true);
  }

  if (name !== "update_donor_portal_profile") {
    throw new Error(`Unexpected avatar command ${name}`);
  }

  for (const [table, values] of [
    ["profiles", args.p_profile_patch],
    ["donors", args.p_donor_patch],
  ] as const) {
    const patchValues = row.parse(values ?? {});

    if (Object.keys(patchValues).length > 0) {
      m.writes.push({ table, values: patchValues });
    }
  }

  const failure = m.writeErrors.profiles ?? m.writeErrors.donors;

  return failure
    ? Response.json(failure, { status: 400 })
    : Response.json({ tenant_id: T, donor_id: "d-1", profile_id: "p-1" });
}

async function patch(body: Row) {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN);

  const res = await PATCH(
    new NextRequest("https://app.test/api/donor/portal", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        ...callerHeaders(caller, "test-token"),
      },
      body: JSON.stringify(body),
    }),
  );

  const payload: unknown = await res.json();
  expect(m.getAdminClient).not.toHaveBeenCalled();
  expect(process.env.NEXT_PUBLIC_SUPABASE_URL).toBe(
    m.storageUnset ? undefined : ORIGIN,
  );

  return { status: res.status, body: payload };
}

function reachesLegacyValidator(route: "donor-portal" | "profile") {
  const source = fileURLToPath(
    new URL("../../../../../packages/api/src/", import.meta.url),
  );

  const entry = path.join(source, route, "index.ts");

  const program = ts.createProgram([entry], {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    types: [],
  });

  expect(program.getSourceFile(entry)).toBeDefined();

  return (
    program.getSourceFile(path.join(source, "profile/image-url.ts")) !==
    undefined
  );
}

const avatarWrites = () =>
  m.writes.filter((w) => "avatar_url" in w.values).map((w) => w.table);

beforeEach(() => {
  const serve = callerFetch(caller, portalRequest, "test-token");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);

        if (new URL(request.url).origin !== ORIGIN) {
          throw new Error("Unexpected avatar destination");
        }

        return await serve(request);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
  );
  m.sessionRpc.mockClear();
  m.refuseAvatar = false;
  m.storageUnset = false;
  m.writes = [];
  m.writeErrors = {};
  m.stored = { profile: `${P}/avatars/${U}-123.webp`, donor: null };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  const rejected = failures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("PATCH /api/donor/portal avatarUrl (#2406)", () => {
  it("attaches a canonical custody avatar inside the one update_donor_portal_profile call without direct table avatar writes", async () => {
    using urls = vi.spyOn(globalThis, "URL");
    const r = await patch({ avatarUrl: CUSTODY });
    expect(urls).not.toHaveBeenCalledWith(CUSTODY);
    expect(r.status).toBe(200);
    expect(r.body).toHaveProperty("saved", true);
    expect(r.body).toHaveProperty("portal", expect.any(Object));
    expect(m.sessionRpc.mock.calls.map(([name]) => name)).toEqual([
      "admit_donor_avatar_finalize",
      "resolve_signed_in_media_access",
      "update_donor_portal_profile",
    ]);
    expect(m.sessionRpc).toHaveBeenCalledWith("update_donor_portal_profile", {
      p_tenant_id: T,
      p_profile_patch: {},
      p_donor_patch: { avatar_asset_id: ASSET },
    });
    expect(m.sessionRpc).not.toHaveBeenCalledWith(
      "set_donor_avatar",
      expect.anything(),
    );

    const route = readFileSync(
      new URL(
        "../../../../../packages/api/src/donor-portal/index.ts",
        import.meta.url,
      ),
      "utf-8",
    );

    expect(route).not.toContain("checkProfileImageUrl");
    expect(route).not.toContain("profile/image-url");
    expect(() =>
      checkProfileImageUrl(CUSTODY, {
        purpose: "avatars",
        tenantId: T,
        userId: U,
        stored: [m.stored.profile, m.stored.donor],
      }),
    ).toThrow("Image URL must be an uploaded avatar");
    expect(urls).toHaveBeenCalledWith(CUSTODY);
    expect(avatarWrites()).toEqual([]);
    expect(reachesLegacyValidator("profile")).toBe(true);
    expect(reachesLegacyValidator("donor-portal")).toBe(false);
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
      expect(m.sessionRpc).toHaveBeenCalledExactlyOnceWith(
        "update_donor_portal_profile",
        {
          p_tenant_id: T,
          p_profile_patch: { phone: "555-0100" },
          p_donor_patch: { phone: "555-0100" },
        },
      );
      expect(avatarWrites()).toEqual([]);
      expect(m.sessionRpc).not.toHaveBeenCalledWith(
        "set_donor_avatar",
        expect.anything(),
      );
    },
  );

  it("rejects legacy public URL even when NEXT_PUBLIC_SUPABASE_URL is unset; null still clears inside update_donor_portal_profile", async () => {
    m.storageUnset = true;
    const r = await patch({ firstName: "Changed", avatarUrl: OWN });
    expect(r.status).toBe(400);
    expect(m.writes).toEqual([]);
    expect(m.sessionRpc).not.toHaveBeenCalled();
    expect((await patch({ avatarUrl: null })).status).toBe(200);
    expect(m.sessionRpc).toHaveBeenCalledExactlyOnceWith(
      "update_donor_portal_profile",
      {
        p_tenant_id: T,
        p_profile_patch: {},
        p_donor_patch: { avatar_asset_id: null },
      },
    );
    expect(m.sessionRpc).not.toHaveBeenCalledWith(
      "set_donor_avatar",
      expect.anything(),
    );
    expect(avatarWrites()).toEqual([]);
  });

  it("returns 400 without mutating profiles or donors when avatar pre-verification refuses ownership or readiness", async () => {
    m.refuseAvatar = true;

    const r = await patch({
      firstName: "Changed",
      phone: "555-0199",
      avatarUrl: CUSTODY,
    });

    expect(r.status).toBe(400);
    expect(m.sessionRpc.mock.calls).toEqual([
      ["admit_donor_avatar_finalize", { p_tenant_id: T, p_asset_id: ASSET }],
    ]);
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
