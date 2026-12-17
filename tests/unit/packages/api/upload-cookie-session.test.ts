import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as AuthModule from "@asym/auth/context";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import { adminPOST } from "../../../../packages/api/src/upload/editor-image";
import { POST } from "../../../../packages/api/src/upload/image";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const SCOPE = { tenantId: TENANT, assignmentId: "a-1" };

const ASSET_ID = "88888888-8888-4888-8888-888888888888";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  bearer: vi.fn(),
  session: vi.fn(),
  from: vi.fn(),
  upload: vi.fn(),
  uploadToSignedUrl: vi.fn(),
  rpc: vi.fn(),
  issueSignedUpload: vi.fn(),
  finalizeMediaUpload: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
  createBearerSupabaseClient: h.bearer,
  requestScopeOf: () => SCOPE,
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: h.session,
  }),
);

vi.mock("../../../../packages/api/src/storage/media-store", () => ({
  issueSignedUpload: h.issueSignedUpload,
  finalizeMediaUpload: h.finalizeMediaUpload,
}));

function webp(size = 1024) {
  const bytes = new Uint8Array(size);
  bytes.set(
    Buffer.from(
      "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
      "base64",
    ),
  );
  new DataView(bytes.buffer).setUint32(4, size - 8, true);

  return new File([bytes], "photo.webp", { type: "image/webp" });
}

function cookieRequest(path: string, fields: Record<string, string>) {
  const form = new FormData();
  form.set("file", webp());

  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }

  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { cookie: "sb-127-auth-token=base64-e30" },
    body: form,
  });
}

beforeEach(() => {
  h.auth.mockReset().mockResolvedValue({
    isAuthenticated: true,
    userId: USER,
    tenantId: TENANT,
    role: "staff",
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole: "member_care",
        isActive: true,
        isTenantAdmin: false,
      },
    ],
  });
  h.bearer.mockReset();
  h.upload.mockReset().mockResolvedValue({ error: null });
  h.uploadToSignedUrl.mockReset().mockResolvedValue({ error: null });
  h.rpc.mockReset().mockImplementation(async (name: string) => {
    if (name === "start_donor_avatar_upload") {
      return { data: { asset_id: ASSET_ID }, error: null };
    }

    if (name === "start_care_media_upload") {
      return { data: USER, error: null };
    }

    return { data: null, error: null };
  });
  h.issueSignedUpload.mockReset().mockResolvedValue({
    assetId: ASSET_ID,
    stagingPath: `tmp/${TENANT}/${ASSET_ID}`,
    token: "tok",
    signedUrl: "https://storage.example/sign",
  });
  h.finalizeMediaUpload.mockReset().mockResolvedValue({
    id: ASSET_ID,
    tenantId: TENANT,
    status: "ready",
  });
  h.from.mockReset().mockReturnValue({
    upload: h.upload,
    uploadToSignedUrl: h.uploadToSignedUrl,
    getPublicUrl: (key: string) => ({
      data: { publicUrl: `https://storage.example/${key}` },
    }),
  });
  h.session.mockReset().mockResolvedValue({
    rpc: h.rpc,
    storage: { from: h.from },
  });
});

describe("AL-2671 N6 PR 1, invariant 3: the upload routes take the request's own session", () => {
  it("stores a donor avatar through custody for a request that carries only its session cookie", async () => {
    h.auth.mockResolvedValue({
      isAuthenticated: true,
      userId: USER,
      tenantId: TENANT,
      role: "donor",
      memberships: membershipsForRole("donor", TENANT),
    });

    const response = await POST(
      cookieRequest("/api/upload/image", {
        bucket: "profiles",
        path: "avatars",
      }),
    );

    expect(response.status).toBe(201);
    expect(h.session).toHaveBeenCalledWith(expect.any(Request), SCOPE);
    expect(h.from).toHaveBeenCalledWith("cms-media");
    expect(h.bearer).not.toHaveBeenCalled();
  });

  it("stores an editor image for a staff request that carries only its session cookie", async () => {
    const response = await adminPOST(
      cookieRequest("/api/upload/editor-image", { purpose: "care-note" }),
    );

    expect(response.status).toBe(201);
    expect(h.session).toHaveBeenCalledWith(expect.any(Request), SCOPE);
    expect(h.from).toHaveBeenCalledWith("cms-media");
    expect(h.bearer).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request with 401 before reading the form", async () => {
    h.auth.mockResolvedValue({ isAuthenticated: false, userId: null });

    const response = await POST(
      cookieRequest("/api/upload/image", { path: "avatars" }),
    );

    expect(response.status).toBe(401);
    expect(h.session).not.toHaveBeenCalled();
  });
});
