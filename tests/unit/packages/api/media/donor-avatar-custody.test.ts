import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as AuthModule from "@asym/auth/context";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER_DONOR_A = "33333333-3333-4333-8333-333333333333";
const USER_DONOR_B = "44444444-4444-4444-8444-444444444444";
const PROFILE_DONOR_A = "55555555-5555-4555-8555-555555555555";
const DONOR_A = "66666666-6666-4666-8666-666666666666";
const PARTY_A = "77777777-7777-4777-8777-777777777777";
const ASSET_A = "88888888-8888-4888-8888-888888888888";
const ASSET_B = "99999999-9999-4999-8999-999999999999";
const ASSIGNMENT_DONOR_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ASSIGNMENT_STAFF_A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORIGIN = "https://proj.supabase.co";
const COOKIE = "sb-proj-auth-token=base64-e30";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  createRequestSessionClient: vi.fn(),
  issueSignedUpload: vi.fn(),
  finalizeMediaUpload: vi.fn(),
  readMediaVariant: vi.fn(),
  sessionGetUser: vi.fn(),
  sessionRpc: vi.fn(),
  storageFrom: vi.fn(),
  uploadToSignedUrl: vi.fn(),
  legacyUpload: vi.fn(),
  adminFrom: vi.fn(),
  adminRpc: vi.fn(),
  adminStorageFrom: vi.fn(),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));
vi.mock("@asym/lib/audit/logger", () => ({
  createAuditLogger: vi.fn(() => ({ logRequired: vi.fn(), log: vi.fn() })),
}));
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: mocks.getAuthContext,
}));
vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    createRequestSessionClient: mocks.createRequestSessionClient,
  }),
);
vi.mock(
  "../../../../../packages/api/src/storage/media-store",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("../../../../../packages/api/src/storage/media-store")
      >();
    return {
      ...original,
      issueSignedUpload: mocks.issueSignedUpload,
      finalizeMediaUpload: mocks.finalizeMediaUpload,
      readMediaVariant: mocks.readMediaVariant,
    };
  },
);
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    client: {
      from: mocks.adminFrom,
      rpc: mocks.adminRpc,
      storage: { from: mocks.adminStorageFrom },
    },
    error: null,
  }),
}));

function makeWebpFile(size = 512): File {
  const bytes = new Uint8Array(size);
  bytes.set(
    Buffer.from(
      "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
      "base64",
    ),
  );
  new DataView(bytes.buffer).setUint32(4, size - 8, true);
  return new File([bytes], "avatar.webp", { type: "image/webp" });
}

function makeDonorAuth(
  userId = USER_DONOR_A,
  tenantId = TENANT_A,
): AuthModule.AuthenticatedContext {
  const memberships = membershipsForRole("donor", tenantId);
  return {
    isAuthenticated: true,
    userId,
    tenantId,
    profileId: PROFILE_DONOR_A,
    email: "donor@example.test",
    role: "donor",
    memberships,
    assignment: {
      assignmentId: ASSIGNMENT_DONOR_A,
      userId,
      tenantId,
      membershipRole: "donor",
      staffRole: null,
      isTenantAdmin: false,
      revision: "2026-12-01T00:00:00Z",
    },
  };
}

function makeUploadRequest(overrides?: {
  file?: File | null;
  path?: string;
  bucket?: string;
  cookie?: string;
}) {
  const form = new FormData();
  if (overrides?.file !== null) {
    form.set("file", overrides?.file ?? makeWebpFile());
  }
  form.set("path", overrides?.path ?? "avatars");
  form.set("bucket", overrides?.bucket ?? "profiles");
  return new Request("http://localhost:3000/api/upload/image", {
    method: "POST",
    headers:
      overrides?.cookie === "" ? {} : { cookie: overrides?.cookie ?? COOKIE },
    body: form,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  mocks.getAuthContext.mockResolvedValue(makeDonorAuth());
  mocks.sessionGetUser.mockResolvedValue({
    data: { user: { id: USER_DONOR_A } },
    error: null,
  });
  mocks.uploadToSignedUrl.mockResolvedValue({
    data: { path: "tmp" },
    error: null,
  });
  mocks.storageFrom.mockImplementation((bucket: string) => ({
    upload: mocks.legacyUpload,
    uploadToSignedUrl: mocks.uploadToSignedUrl,
    getPublicUrl: (p: string) => ({
      data: { publicUrl: `${ORIGIN}/${bucket}/${p}` },
    }),
  }));
  mocks.createRequestSessionClient.mockResolvedValue({
    auth: { getUser: mocks.sessionGetUser },
    rpc: mocks.sessionRpc,
    storage: { from: mocks.storageFrom },
  });
  mocks.sessionRpc.mockImplementation(async (fn: string) => {
    if (fn === "start_donor_avatar_upload") {
      return {
        data: { asset_id: ASSET_A, tenant_id: TENANT_A, status: "uploading" },
        error: null,
      };
    }
    if (fn === "admit_donor_avatar_finalize") {
      return { data: null, error: null };
    }
    if (fn === "set_donor_avatar") {
      return { data: { avatar_url: `/api/media/${ASSET_A}` }, error: null };
    }
    return { data: null, error: null };
  });
  mocks.issueSignedUpload.mockResolvedValue({
    assetId: ASSET_A,
    stagingPath: `tmp/${TENANT_A}/${ASSET_A}`,
    token: "signed-tok",
    signedUrl: `${ORIGIN}/storage/v1/object/upload/sign/media/tmp/${TENANT_A}/${ASSET_A}?token=signed-tok`,
  });
  mocks.finalizeMediaUpload.mockResolvedValue({
    id: ASSET_A,
    tenantId: TENANT_A,
    status: "ready",
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2678 Media Purge PR 2a: donor avatar custody", () => {
  it("uploads donor avatars through media custody without writing to the profiles bucket", async () => {
    const { POST } =
      await import("../../../../../packages/api/src/upload/image");
    const response = await POST(makeUploadRequest());
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      url: `/api/media/${ASSET_A}`,
      path: `/api/media/${ASSET_A}`,
      assetId: ASSET_A,
    });
    expect(mocks.sessionRpc).toHaveBeenCalledWith("start_donor_avatar_upload", {
      p_tenant_id: TENANT_A,
      p_byte_size: 512,
      p_mime_type: "image/webp",
    });
    expect(mocks.issueSignedUpload).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_A, userId: USER_DONOR_A }),
      { assetId: ASSET_A },
    );
    expect(mocks.storageFrom).toHaveBeenCalledWith("cms-media");
    expect(mocks.storageFrom).not.toHaveBeenCalledWith("profiles");
    expect(mocks.legacyUpload).not.toHaveBeenCalled();
    expect(mocks.uploadToSignedUrl).toHaveBeenCalledWith(
      `tmp/${TENANT_A}/${ASSET_A}`,
      "signed-tok",
      expect.any(File),
      { contentType: "image/webp" },
    );
    expect(mocks.sessionRpc).toHaveBeenCalledWith(
      "admit_donor_avatar_finalize",
      {
        p_tenant_id: TENANT_A,
        p_asset_id: ASSET_A,
      },
    );
    expect(mocks.finalizeMediaUpload).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT_A, userId: USER_DONOR_A }),
      expect.objectContaining({ assetId: ASSET_A, lane: "donor_avatar" }),
    );
  });

  it("refuses non-donor callers, covers, and GIFs on POST /api/upload/image", async () => {
    const { POST } =
      await import("../../../../../packages/api/src/upload/image");

    const coverRes = await POST(makeUploadRequest({ path: "covers" }));
    expect(coverRes.status).toBe(403);

    const gif = new File([Buffer.from("GIF89a\x01\x00\x01\x00")], "a.gif", {
      type: "image/gif",
    });
    const gifRes = await POST(makeUploadRequest({ file: gif }));
    expect(gifRes.status).toBe(415);

    const staffMemberships = membershipsForRole("staff", TENANT_A);
    mocks.getAuthContext.mockResolvedValue({
      ...makeDonorAuth(),
      role: "admin",
      memberships: staffMemberships,
      assignment: {
        assignmentId: ASSIGNMENT_STAFF_A,
        userId: USER_DONOR_A,
        tenantId: TENANT_A,
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
        revision: "2026-12-01T00:00:00Z",
      },
    });
    const staffRes = await POST(makeUploadRequest());
    expect(staffRes.status).toBe(403);
    expect(mocks.legacyUpload).not.toHaveBeenCalled();
  });

  it("serves conditional 304 only after donor owner admission and returns 404/401 otherwise even with matching If-None-Match", async () => {
    const { GET } = await import("../../../../../packages/api/src/media/route");
    const etag = '"abc-w320"';
    mocks.readMediaVariant.mockResolvedValue({
      notModified: true,
      etag,
      mimeType: "image/webp",
      variant: "w320",
    });

    mocks.sessionRpc.mockImplementation(async (fn: string) => {
      if (fn === "resolve_staff_media_access") return { data: [], error: null };
      if (fn === "resolve_signed_in_media_tenant") {
        return {
          data: [{ tenant_id: TENANT_A, reviewer_assignment_id: null }],
          error: null,
        };
      }
      if (fn === "resolve_signed_in_media_access")
        return { data: true, error: null };
      return { data: null, error: null };
    });

    const ownerReq = new NextRequest(`http://localhost/api/media/${ASSET_A}`, {
      headers: { cookie: COOKIE, "if-none-match": etag },
    });
    const ownerRes = await GET(ownerReq, {
      params: Promise.resolve({ assetId: ASSET_A }),
    });
    expect(ownerRes.status).toBe(304);
    expect(ownerRes.headers.get("etag")).toBe(etag);
    expect(mocks.readMediaVariant).toHaveBeenCalledTimes(1);

    mocks.readMediaVariant.mockClear();
    mocks.sessionRpc.mockImplementation(async (fn: string) => {
      if (fn === "resolve_staff_media_access") return { data: [], error: null };
      if (fn === "resolve_signed_in_media_tenant") {
        return {
          data: [{ tenant_id: TENANT_A, reviewer_assignment_id: null }],
          error: null,
        };
      }
      if (fn === "resolve_signed_in_media_access")
        return { data: false, error: null };
      return { data: null, error: null };
    });

    const donorBReq = new NextRequest(`http://localhost/api/media/${ASSET_A}`, {
      headers: { cookie: COOKIE, "if-none-match": etag },
    });
    const donorBRes = await GET(donorBReq, {
      params: Promise.resolve({ assetId: ASSET_A }),
    });
    expect(donorBRes.status).toBe(404);
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();

    mocks.sessionGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });
    const anonReq = new NextRequest(`http://localhost/api/media/${ASSET_A}`, {
      headers: { "if-none-match": etag },
    });
    const anonRes = await GET(anonReq, {
      params: Promise.resolve({ assetId: ASSET_A }),
    });
    expect(anonRes.status).toBe(401);
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it("accepts canonical custody paths in donor settings patch schema and rejects non-custody arbitrary URLs on write", async () => {
    const { donorPortalPatchSchema } =
      await import("../../../../../packages/api/src/donor-portal/settings-patch");
    expect(
      donorPortalPatchSchema.safeParse({ avatarUrl: `/api/media/${ASSET_A}` })
        .success,
    ).toBe(true);
    expect(
      donorPortalPatchSchema.safeParse({
        avatarUrl: `/api/media/${ASSET_A}?variant=w320`,
      }).success,
    ).toBe(false);
    expect(donorPortalPatchSchema.safeParse({ avatarUrl: null }).success).toBe(
      true,
    );
  });

  it("excludes donor_avatar_uploads from CMS readMediaCustody", async () => {
    const { readMediaCustody } =
      await import("../../../../../apps/admin/src/cms/tenancy/core-session");
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const chain = {
      select: (...args: unknown[]) => {
        calls.push({ method: "select", args });
        return chain;
      },
      is: (...args: unknown[]) => {
        calls.push({ method: "is", args });
        return chain;
      },
      eq: (...args: unknown[]) => {
        calls.push({ method: "eq", args });
        return chain;
      },
      maybeSingle: async () => ({ data: null, error: null }),
    };
    const res = await readMediaCustody(
      {
        tenantId: TENANT_A,
        client: {
          auth: {} as never,
          from: () => chain as never,
          rpc: vi.fn() as never,
        },
      },
      ASSET_A,
    );
    expect(res).toEqual({ kind: "missing" });
    expect(
      String(calls.find((c) => c.method === "select")?.args[0] ?? ""),
    ).toContain("donor_avatar_uploads()");
    expect(
      calls.some(
        (c) =>
          c.method === "is" &&
          c.args[0] === "donor_avatar_uploads" &&
          c.args[1] === null,
      ),
    ).toBe(true);
  });

  it("suppresses custody donor avatar URLs on other-reader surfaces so they fall back to initials", async () => {
    const { donorOfRequest } =
      await import("../../../../../packages/api/src/follower-requests/requester");
    const { buildCrmGridRow } =
      await import("../../../../../packages/api/src/admin/crm/model");
    const { mapMissionaryTask } =
      await import("../../../../../packages/api/src/missionary-portal/model");

    const reqDonor = donorOfRequest({
      id: randomUUID(),
      donor_id: DONOR_A,
      status: "pending",
      access_level: "view",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: null,
      donor_name: "Drew Donor",
      donor_avatar_url: `/api/media/${ASSET_A}`,
      donor_total_given: 1000,
      donor_giving_preferences: null,
      donor_is_restricted_party: false,
    });
    expect(reqDonor.avatar_url).toBeNull();

    const crmRow = buildCrmGridRow(
      {
        id: DONOR_A,
        profile_id: PROFILE_DONOR_A,
        missionary_id: null,
        ministry_assignment_id: null,
        name: "Drew Donor",
        email: "donor@example.test",
        phone: null,
        avatar_url: `/api/media/${ASSET_A}`,
        location: null,
        organization: null,
        title: null,
        type: "individual",
        status: "active",
        total_given: 0,
        last_gift_date: null,
        tags: [],
        notes: null,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      null,
      null,
    );
    expect(crmRow.avatarUrl).toBeNull();

    const task = mapMissionaryTask({
      id: randomUUID(),
      title: "Call",
      description: null,
      type: "call",
      priority: "medium",
      status: "pending",
      due_date: null,
      completed_at: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      donor: {
        id: DONOR_A,
        name: "Drew Donor",
        email: "donor@example.test",
        avatar_url: `/api/media/${ASSET_A}`,
        giving_preferences: null,
        donor_is_restricted_party: false,
      },
    });
    expect(task.donor?.avatar_url).toBeNull();
  });

  it("parses and verifies legacy profiles donor avatar keys strictly by tenant and user", async () => {
    const mod =
      await import("../../../../../packages/api/src/storage/media-store");
    expect(typeof mod.parseLegacyDonorAvatarObjectKey).toBe("function");
    expect(typeof mod.backfillLegacyDonorAvatars).toBe("function");

    const ownLegacy = `${ORIGIN}/storage/v1/object/public/profiles/avatars/${TENANT_A}/${USER_DONOR_A}/photo.webp`;
    expect(
      mod.parseLegacyDonorAvatarObjectKey(ownLegacy, {
        origin: ORIGIN,
        tenantId: TENANT_A,
        userId: USER_DONOR_A,
      }),
    ).toBe(`avatars/${TENANT_A}/${USER_DONOR_A}/photo.webp`);

    expect(
      mod.parseLegacyDonorAvatarObjectKey(ownLegacy, {
        origin: ORIGIN,
        tenantId: TENANT_A,
        userId: USER_DONOR_B,
      }),
    ).toBeNull();

    expect(
      mod.parseLegacyDonorAvatarObjectKey(ownLegacy, {
        origin: ORIGIN,
        tenantId: TENANT_B,
        userId: USER_DONOR_A,
      }),
    ).toBeNull();

    expect(
      mod.parseLegacyDonorAvatarObjectKey(
        `${ORIGIN}/storage/v1/object/public/profiles/covers/${TENANT_A}/${USER_DONOR_A}/photo.webp`,
        { origin: ORIGIN, tenantId: TENANT_A, userId: USER_DONOR_A },
      ),
    ).toBeNull();

    expect(
      mod.parseLegacyDonorAvatarObjectKey(`/api/media/${ASSET_B}`, {
        origin: ORIGIN,
        tenantId: TENANT_A,
        userId: USER_DONOR_A,
      }),
    ).toBeNull();
    expect(PARTY_A).toBeTruthy();
  });

  it("pages backfillLegacyDonorAvatars deterministically by id with afterId/nextAfterId, prefers tenant donor.avatar_url across tenants, and discards orphans on attach error", async () => {
    const sharp = (await import("sharp")).default;
    const pngBytes = await sharp({
      create: {
        width: 8,
        height: 8,
        channels: 4,
        background: { r: 20, g: 120, b: 220, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const donor1 = "00000000-0000-4000-8000-000000000001";
    const donor2 = "00000000-0000-4000-8000-000000000002";
    const donor3 = "00000000-0000-4000-8000-000000000003";
    const party2 = "77777777-7777-4777-8777-777777777702";
    const party3 = "77777777-7777-4777-8777-777777777703";
    const legacyB = `${ORIGIN}/storage/v1/object/public/profiles/avatars/${TENANT_B}/${USER_DONOR_A}/tenant-b.png`;
    const legacyC = `${ORIGIN}/storage/v1/object/public/profiles/avatars/${TENANT_A}/${USER_DONOR_B}/donor-3.png`;

    const allDonors = [
      {
        id: donor1,
        tenant_id: TENANT_A,
        party_id: PARTY_A,
        profile_id: PROFILE_DONOR_A,
        avatar_url: `/api/media/${ASSET_A}`,
      },
      {
        id: donor2,
        tenant_id: TENANT_B,
        party_id: party2,
        profile_id: PROFILE_DONOR_A,
        avatar_url: legacyB,
      },
      {
        id: donor3,
        tenant_id: TENANT_A,
        party_id: party3,
        profile_id: USER_DONOR_B,
        avatar_url: legacyC,
      },
    ];

    const storedBlobs = new Map<string, { bytes: Buffer; mime: string }>();
    const orderCalls: Array<[string, { ascending: boolean }]> = [];
    const gtCalls: Array<[string, string]> = [];
    const discardedAssets: Array<Record<string, unknown>> = [];
    let attachCalls = 0;

    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === "donors") {
        let rows = [...allDonors];
        let limitVal = 500;
        const q: Record<string, unknown> = {
          select: () => q,
          not: () => q,
          eq: (col: string, val: unknown) => {
            rows = rows.filter(
              (r) => (r as Record<string, unknown>)[col] === val,
            );
            return q;
          },
          order: (col: string, opts: { ascending: boolean }) => {
            orderCalls.push([col, opts]);
            rows.sort((a, b) =>
              opts.ascending
                ? a.id.localeCompare(b.id)
                : b.id.localeCompare(a.id),
            );
            return q;
          },
          gt: (col: string, val: string) => {
            gtCalls.push([col, val]);
            rows = rows.filter(
              (r) => String((r as Record<string, unknown>)[col]) > val,
            );
            return q;
          },
          limit: (n: number) => {
            limitVal = n;
            return q;
          },
          then: (resolve: (v: unknown) => unknown) =>
            Promise.resolve({
              data: rows.slice(0, limitVal),
              error: null,
            }).then(resolve),
        };
        return q;
      }
      if (table === "account_links") {
        const filters: Record<string, unknown> = {};
        const q: Record<string, unknown> = {
          select: () => q,
          eq: (col: string, val: unknown) => {
            filters[col] = val;
            return q;
          },
          limit: () =>
            Promise.resolve({
              data: [
                {
                  user_id:
                    filters.party_id === party3 ? USER_DONOR_B : USER_DONOR_A,
                },
              ],
              error: null,
            }),
        };
        return q;
      }
      if (table === "profiles") {
        const filters: Record<string, unknown> = {};
        const q: Record<string, unknown> = {
          select: () => q,
          eq: (col: string, val: unknown) => {
            filters[col] = val;
            return q;
          },
          maybeSingle: async () => ({
            data: {
              id:
                filters.user_id === USER_DONOR_B
                  ? USER_DONOR_B
                  : PROFILE_DONOR_A,
              avatar_url:
                filters.user_id === USER_DONOR_B
                  ? null
                  : `/api/media/${ASSET_A}`,
            },
            error: null,
          }),
        };
        return q;
      }
      throw new Error(`Unexpected admin table: ${table}`);
    });

    mocks.adminStorageFrom.mockImplementation((bucket: string) => ({
      download: async (key: string) => {
        if (bucket === "profiles") {
          return {
            data: new Blob([new Uint8Array(pngBytes)], { type: "image/png" }),
            error: null,
          };
        }
        const entry = storedBlobs.get(key);
        if (!entry) return { data: null, error: { message: "not found" } };
        return {
          data: new Blob([new Uint8Array(entry.bytes)], { type: entry.mime }),
          error: null,
        };
      },
      upload: async (
        key: string,
        bytes: Buffer | Uint8Array,
        opts: { contentType: string },
      ) => {
        storedBlobs.set(key, {
          bytes: Buffer.from(bytes),
          mime: opts.contentType,
        });
        return { data: { path: key }, error: null };
      },
      info: async (key: string) => {
        const entry = storedBlobs.get(key);
        if (!entry) return { data: null, error: { message: "not found" } };
        return {
          data: { size: entry.bytes.byteLength, contentType: entry.mime },
          error: null,
        };
      },
    }));

    mocks.adminRpc.mockImplementation(
      async (fn: string, args: Record<string, unknown>) => {
        if (fn === "start_backfill_donor_avatar") {
          return {
            data: {
              asset_id: args.p_donor_id === donor2 ? ASSET_B : randomUUID(),
            },
            error: null,
          };
        }
        if (fn === "declare_media_finalize") {
          return { data: { outcome: "declared" }, error: null };
        }
        if (fn === "publish_media_finalize") {
          return { data: { outcome: "published" }, error: null };
        }
        if (fn === "attach_backfilled_donor_avatar") {
          attachCalls += 1;
          if (attachCalls === 2) {
            return { data: null, error: { message: "transient failure" } };
          }
          return {
            data: { outcome: "migrated", avatar_url: `/api/media/${ASSET_B}` },
            error: null,
          };
        }
        if (fn === "discard_backfilled_donor_avatar") {
          discardedAssets.push(args);
          return { data: { outcome: "discarded" }, error: null };
        }
        return { data: null, error: null };
      },
    );

    const mod =
      await import("../../../../../packages/api/src/storage/media-store");
    const page1 = await mod.backfillLegacyDonorAvatars({
      origin: ORIGIN,
      limit: 2,
    });
    expect(orderCalls).toContainEqual(["id", { ascending: true }]);
    expect(page1).toEqual({
      scanned: 2,
      migrated: 1,
      skippedAlreadyCustody: 1,
      skippedUnownedOrInvalid: 0,
      skippedChanged: 0,
      failed: 0,
      nextAfterId: donor2,
    });

    const page2 = await mod.backfillLegacyDonorAvatars({
      origin: ORIGIN,
      limit: 2,
      afterId: page1.nextAfterId!,
    });
    expect(gtCalls).toContainEqual(["id", donor2]);
    expect(page2).toEqual({
      scanned: 1,
      migrated: 0,
      skippedAlreadyCustody: 0,
      skippedUnownedOrInvalid: 0,
      skippedChanged: 0,
      failed: 1,
      nextAfterId: null,
    });
    expect(discardedAssets).toHaveLength(1);
    expect(discardedAssets[0]).toMatchObject({
      p_tenant_id: TENANT_A,
      p_donor_id: donor3,
      p_user_id: USER_DONOR_B,
    });

    const cli =
      await import("../../../../../scripts/db/import-donor-avatars.mjs");
    const seenAfterIds: Array<string | undefined> = [];
    const totals = await cli.runDonorAvatarImport({
      limit: 2,
      backfill: async (opts: { afterId?: string }) => {
        seenAfterIds.push(opts.afterId);
        if (!opts.afterId) {
          return {
            scanned: 2,
            migrated: 1,
            skippedAlreadyCustody: 1,
            skippedUnownedOrInvalid: 0,
            skippedChanged: 0,
            failed: 0,
            nextAfterId: donor2,
          };
        }
        return {
          scanned: 1,
          migrated: 1,
          skippedAlreadyCustody: 0,
          skippedUnownedOrInvalid: 0,
          skippedChanged: 0,
          failed: 0,
          nextAfterId: null,
        };
      },
    });
    expect(seenAfterIds).toEqual([undefined, donor2]);
    expect(totals).toEqual({
      pages: 2,
      scanned: 3,
      migrated: 2,
      skippedAlreadyCustody: 1,
      skippedUnownedOrInvalid: 0,
      skippedChanged: 0,
      failed: 0,
    });
  });

  it("resolves active-tenant donor avatar in buildDonorPortalSnapshot without leaking another tenant or login custody URL", async () => {
    const { buildDonorPortalSnapshot } =
      await import("../../../../../packages/api/src/donor-portal/model");
    const baseInput = {
      profile: {
        id: PROFILE_DONOR_A,
        email: "donor@example.test",
        first_name: "Drew",
        last_name: "Donor",
        full_name: "Drew Donor",
        display_name: "Drew Donor",
        phone: null,
        avatar_url: `/api/media/${ASSET_A}`,
      },
      donor: {
        id: DONOR_A,
        tenant_id: TENANT_B,
        profile_id: PROFILE_DONOR_A,
        missionary_id: null,
        name: "Drew Donor",
        email: "donor@example.test",
        phone: null,
        mobile: null,
        preferred_contact: "email",
        avatar_url: `/api/media/${ASSET_A}`,
        location: null,
        status: "active",
        giving_preferences: {},
        total_given: 0,
        first_gift_date: null,
        last_gift_date: null,
        last_gift_amount: null,
        gift_count: 0,
        frequency: null,
        joined_date: null,
        receipt_email_frequency: "monthly",
        default_update_frequency: null,
        preferred_language: "en",
        do_not_contact: false,
        do_not_email: false,
        has_active_pledge: false,
        stripe_customer_id: null,
        address: null,
      },
      donations: [],
      pledges: [],
      feedPreferences: null,
    };

    const withOwnUpload = buildDonorPortalSnapshot({
      ...baseInput,
      currentAvatarUrl: `/api/media/${ASSET_B}`,
    });
    expect(withOwnUpload.profile.avatarUrl).toBe(`/api/media/${ASSET_B}`);

    const withoutOwnUpload = buildDonorPortalSnapshot({
      ...baseInput,
      currentAvatarUrl: null,
    });
    expect(withoutOwnUpload.profile.avatarUrl).toBeNull();

    const clearedOverridesLegacy = buildDonorPortalSnapshot({
      ...baseInput,
      profile: {
        ...baseInput.profile,
        avatar_url: `${ORIGIN}/storage/v1/object/public/profiles/avatars/${TENANT_A}/${USER_DONOR_A}/legacy.webp`,
      },
      donor: {
        ...baseInput.donor,
        avatar_url: null,
      },
      currentAvatarUrl: null,
      currentAvatarCleared: true,
    });
    expect(clearedOverridesLegacy.profile.avatarUrl).toBeNull();
  });

  it("suppresses global profiles.avatar_url fallback in cleared tenant A across donor-portal, profile, and GraphQL while preserving tenant B legacy fallback (T2)", async () => {
    const legacyUrl = `${ORIGIN}/storage/v1/object/public/profiles/avatars/${TENANT_B}/${USER_DONOR_A}/legacy.webp`;
    const clearedTenants = new Set([TENANT_A]);
    const makeTableFake = () => (table: string) => {
      if (table === "donor_avatar_uploads") {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          range: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: null, error: null }),
        };
        return chain;
      }
      if (table === "donor_avatar_clears") {
        let tenantFilter: string | null = null;
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: (col: string, val: string) => {
            if (col === "tenant_id") tenantFilter = val;
            return chain;
          },
          range: async () => ({
            data:
              tenantFilter && clearedTenants.has(tenantFilter)
                ? [{ cleared_at: "2026-12-08T00:00:00Z" }]
                : [],
            error: null,
          }),
          maybeSingle: async () => ({
            data:
              tenantFilter && clearedTenants.has(tenantFilter)
                ? { cleared_at: "2026-12-08T00:00:00Z" }
                : null,
            error: null,
          }),
        };
        return chain;
      }
      if (table === "profiles") {
        const row = {
          id: PROFILE_DONOR_A,
          user_id: USER_DONOR_A,
          first_name: "Drew",
          last_name: "Donor",
          email: "donor@example.test",
          avatar_url: legacyUrl,
          display_name: "Drew Donor",
          phone: null,
          role: "donor",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        };
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          single: async () => ({ data: row, error: null }),
          maybeSingle: async () => ({ data: row, error: null }),
        };
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    };
    mocks.adminFrom.mockImplementation(makeTableFake());

    const profilePolicyRows = [
      {
        record_type: "profiles",
        field_key: "email",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: false,
        exportable: false,
        sensitivity_category: "contact",
      },
      {
        record_type: "profiles",
        field_key: "first_name",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: true,
        exportable: false,
        sensitivity_category: "public",
      },
      {
        record_type: "profiles",
        field_key: "last_name",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: true,
        exportable: false,
        sensitivity_category: "public",
      },
      {
        record_type: "profiles",
        field_key: "avatar_url",
        surface: "donor",
        tenant_id: null,
        visible: true,
        editable: true,
        exportable: false,
        sensitivity_category: "public",
      },
    ];
    const makeSessionClientForTenant = (tenantId: string) => {
      const tableFake = makeTableFake();
      return {
        auth: { getUser: mocks.sessionGetUser },
        storage: { from: mocks.storageFrom },
        rpc: async (fn: string) => {
          if (fn === "donor_own_avatar_state") {
            return {
              data: [
                {
                  state: clearedTenants.has(tenantId) ? "cleared" : "none",
                  asset_id: null,
                },
              ],
              error: null,
            };
          }
          return { data: null, error: null };
        },
        from: (table: string) => {
          if (table === "field_policies") {
            const chain: Record<string, unknown> = {
              select: () => chain,
              eq: () => chain,
              is: async () => ({ data: profilePolicyRows, error: null }),
            };
            return chain;
          }
          return tableFake(table);
        },
      };
    };
    mocks.createRequestSessionClient.mockImplementation(
      async (_req: Request, scope: { tenantId?: string } | null) =>
        makeSessionClientForTenant(scope?.tenantId ?? TENANT_A),
    );

    const { readCurrentDonorAvatarState } =
      await import("../../../../../packages/api/src/donor-portal/service");
    const serviceMod =
      (await import("../../../../../packages/api/src/donor-portal/service")) as Record<
        string,
        unknown
      >;
    expect(typeof serviceMod.readCurrentDonorAvatarState).toBe("function");
    const stateA = await readCurrentDonorAvatarState(
      makeSessionClientForTenant(TENANT_A) as never,
      { tenantId: TENANT_A, donorId: DONOR_A, loginId: USER_DONOR_A },
    );
    const stateB = await readCurrentDonorAvatarState(
      makeSessionClientForTenant(TENANT_B) as never,
      { tenantId: TENANT_B, donorId: DONOR_A, loginId: USER_DONOR_A },
    );
    expect(stateA).toEqual({ state: "cleared", url: null });
    expect(stateB).toEqual({ state: "none", url: null });

    const { GET: getProfile } =
      await import("../../../../../packages/api/src/profile/index");
    mocks.getAuthContext.mockResolvedValue(
      makeDonorAuth(USER_DONOR_A, TENANT_A),
    );
    const profA = (await (
      await getProfile(
        new NextRequest("http://localhost/api/profile", {
          headers: { cookie: COOKIE },
        }),
      )
    ).json()) as { profile: { avatar_url: string | null } };
    expect(profA.profile.avatar_url).toBeNull();

    mocks.getAuthContext.mockResolvedValue(
      makeDonorAuth(USER_DONOR_A, TENANT_B),
    );
    const profB = (await (
      await getProfile(
        new NextRequest("http://localhost/api/profile", {
          headers: { cookie: COOKIE },
        }),
      )
    ).json()) as { profile: { avatar_url: string | null } };
    expect(profB.profile.avatar_url).toBe(legacyUrl);

    const { createGraphQLHandler } =
      await import("../../../../../packages/graphql/handler");
    const gql = createGraphQLHandler();
    const query = JSON.stringify({ query: "{ me { avatarUrl } }" });
    mocks.getAuthContext.mockResolvedValue(
      makeDonorAuth(USER_DONOR_A, TENANT_A),
    );
    const gqlA = (await (
      await gql.POST(
        new NextRequest("http://localhost/api/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: query,
        }),
      )
    ).json()) as { data?: { me?: { avatarUrl?: string | null } } };
    expect(gqlA.data?.me?.avatarUrl).toBeNull();

    mocks.getAuthContext.mockResolvedValue(
      makeDonorAuth(USER_DONOR_A, TENANT_B),
    );
    const gqlB = (await (
      await gql.POST(
        new NextRequest("http://localhost/api/graphql", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: query,
        }),
      )
    ).json()) as { data?: { me?: { avatarUrl?: string | null } } };
    expect(gqlB.data?.me?.avatarUrl).toBe(legacyUrl);
  });

  it("counts account_links query errors as failed rather than skippedUnownedOrInvalid (T7)", async () => {
    const donor1 = "00000000-0000-4000-8000-000000000101";
    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === "donors") {
        const rows = [
          {
            id: donor1,
            tenant_id: TENANT_A,
            party_id: PARTY_A,
            profile_id: PROFILE_DONOR_A,
            avatar_url: null,
          },
        ];
        const chain: Record<string, unknown> = {
          select: () => chain,
          not: () => chain,
          order: () => chain,
          limit: () => chain,
          eq: () => chain,
          gt: () => chain,
          then: (resolve: (v: unknown) => unknown) =>
            Promise.resolve({ data: rows, error: null }).then(resolve),
        };
        return chain;
      }
      if (table === "account_links") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                limit: async () => ({
                  data: null,
                  error: { message: "connection timeout" },
                }),
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const mod =
      await import("../../../../../packages/api/src/storage/media-store");
    const summary = await mod.backfillLegacyDonorAvatars({
      origin: ORIGIN,
      limit: 10,
    });
    expect(summary).toEqual({
      scanned: 1,
      migrated: 0,
      skippedAlreadyCustody: 0,
      skippedUnownedOrInvalid: 0,
      skippedChanged: 0,
      failed: 1,
      nextAfterId: null,
    });
  });

  it("validates uploadDonorAvatar error bodies and canonical custody URLs (T4)", async () => {
    const origFetch = globalThis.fetch;
    const mod =
      await import("../../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client");
    const uploadFn = (
      mod as unknown as { uploadDonorAvatar?: (file: File) => Promise<string> }
    ).uploadDonorAvatar;
    expect(typeof uploadFn).toBe("function");
    try {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response("null", {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      );
      await expect(uploadFn!(makeWebpFile())).rejects.toThrow("Upload failed.");

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({ url: "https://evil.example/avatar.webp" }),
          {
            status: 201,
            headers: { "content-type": "application/json" },
          },
        ),
      );
      await expect(uploadFn!(makeWebpFile())).rejects.toThrow("Upload failed.");

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ url: `/api/media/${ASSET_A}` }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      );
      await expect(uploadFn!(makeWebpFile())).resolves.toBe(
        `/api/media/${ASSET_A}`,
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
