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
    client: { from: mocks.adminFrom, rpc: mocks.adminRpc },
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
  const m = memberships[0]!;
  return {
    isAuthenticated: true,
    userId,
    tenantId,
    profileId: PROFILE_DONOR_A,
    email: "donor@example.test",
    role: "donor",
    memberships,
    assignment: {
      assignmentId: m.id,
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
        assignmentId: staffMemberships[0]!.id,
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

    const ownerReq = new NextRequest(
      `https://app.example/api/media/${ASSET_A}`,
      {
        headers: { cookie: COOKIE, "if-none-match": etag },
      },
    );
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

    const donorBReq = new NextRequest(
      `https://app.example/api/media/${ASSET_A}`,
      {
        headers: { cookie: COOKIE, "if-none-match": etag },
      },
    );
    const donorBRes = await GET(donorBReq, {
      params: Promise.resolve({ assetId: ASSET_A }),
    });
    expect(donorBRes.status).toBe(404);
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();

    mocks.sessionGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });
    const anonReq = new NextRequest(
      `https://app.example/api/media/${ASSET_A}`,
      {
        headers: { "if-none-match": etag },
      },
    );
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
});
