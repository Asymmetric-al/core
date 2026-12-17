/**
 * #2308 spec r1 §4 C1–C10; Samson approval comment 6420148722.
 * Owned by Acceptance. Builder must not edit these tests to satisfy the feature.
 * Fake auth/client boundary only: no live Storage/Auth and no realstack file.
 *
 * D-18 (AL-2671 N6 PR 1, invariant 3): no page script holds a session token,
 * so the route acts as the request's own session, a bearer or the HttpOnly
 * session cookie, through `createRequestSessionClient`. The fake client
 * boundary moves there; C1 refuses a request that carries no session at all,
 * as strictly as it refused one with no bearer; C3 checks the client is made
 * for the request itself under its resolved scope, where it checked the token.
 * Fix round 1, R2: a request carries what a browser now sends, the
 * session cookie alone; a bearer is sent only where a case names one.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { requestScopeOf } from "@asym/auth/context";

import type * as AuthModule from "@asym/auth/context";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

const ASSET_ID = "88888888-8888-4888-8888-888888888888";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  client: vi.fn(),
  from: vi.fn(),
  upload: vi.fn(),
  uploadToSignedUrl:
    vi.fn<
      (
        path: string,
        token: string,
        file: File,
        options: { contentType: string; upsert?: boolean },
      ) => Promise<
        | { data: { path: string }; error: null }
        | { data: null; error: { message: string } }
      >
    >(),
  rpc: vi.fn(),
  publicUrl: vi.fn(),
  remove: vi.fn(),
  issueSignedUpload: vi.fn(),
  finalizeMediaUpload: vi.fn(),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: h.client,
  }),
);

vi.mock("../../../../packages/api/src/storage/media-store", () => ({
  issueSignedUpload: h.issueSignedUpload,
  finalizeMediaUpload: h.finalizeMediaUpload,
}));

const handler = fileURLToPath(
  new URL("../../../../packages/api/src/upload/image.ts", import.meta.url),
);

const TOKEN = "acceptance-caller-token";
const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

if (projectUrl === undefined) {
  throw new TypeError("Missing projectUrl");
}

const BROWSER_SESSION = `sb-${new URL(projectUrl).hostname.split(".")[0]}-auth-token=base64-e30`;
const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const publicUrl = (key: string) => `https://storage.example/profiles/${key}`;

const signatures = {
  "image/jpeg": [0xff, 0xd8, 0xff, 0xe0],
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/gif": [...Buffer.from("GIF89a")],
  "image/webp": [...Buffer.from("RIFF\0\0\0\0WEBP")],
};

function image(type: keyof typeof signatures = "image/webp", size = 1024) {
  const bytes = new Uint8Array(size);
  // A 1×1 WebP, padded to the requested cropped-upload size.
  bytes.set(
    type === "image/webp"
      ? Buffer.from(
          "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
          "base64",
        )
      : signatures[type],
  );

  if (type === "image/webp") {
    new DataView(bytes.buffer).setUint32(4, size - 8, true);
  }

  return new File([bytes], "untrusted-name.png", { type });
}

function request({
  file = image(),
  path = "avatars",
  bucket = "profiles",
  token = null,
  cookie = BROWSER_SESSION,
}: {
  file?: File | null;
  path?: string;
  bucket?: string | null;
  token?: string | null;
  cookie?: string;
} = {}) {
  const form = new FormData();

  if (file) {
    form.set("file", file);
  }

  form.set("path", path);

  if (bucket !== null) {
    form.set("bucket", bucket);
  }

  // Spoofed identity fields must never determine storage ownership.
  form.set("tenantId", "other-tenant");
  form.set("userId", "other-user");
  const headers = new Headers({ cookie });

  if (token !== null) {
    headers.set("authorization", `Bearer ${token}`);
  }

  return new Request("http://localhost:4000/api/upload/image", {
    method: "POST",
    headers,
    body: form,
  });
}

async function post(req: Request) {
  expect(existsSync(handler), "C1–C10: shared upload handler is missing").toBe(
    true,
  );
  const { POST } = await import("../../../../packages/api/src/upload/image");

  return await POST(req);
}

async function checkRejection(response: Response) {
  const error: unknown = expect.any(String);
  expect(response.headers.get("content-type")).toContain("application/json");
  await expect(response.json()).resolves.toEqual({ error });
  expect(h.upload).not.toHaveBeenCalled();
  expect(h.uploadToSignedUrl).not.toHaveBeenCalled();
}

async function checkStored(response: Response, req: Request, ext = "webp") {
  const body: unknown = await response.json();
  expect(body).toEqual({
    assetId: ASSET_ID,
    path: `/api/media/${ASSET_ID}`,
    url: `/api/media/${ASSET_ID}`,
  });
  expect(h.client).toHaveBeenCalledWith(req, requestScopeOf(context));
  expect(h.from).toHaveBeenCalledWith("cms-media");
  expect(h.from.mock.calls.every(([bucket]) => bucket === "cms-media")).toBe(
    true,
  );
  expect(h.upload).not.toHaveBeenCalled();
  expect(h.uploadToSignedUrl).toHaveBeenCalledOnce();
  expect(h.uploadToSignedUrl).toHaveBeenCalledWith(
    `tmp/${TENANT}/${ASSET_ID}`,
    "signed-token",
    expect.anything(),
    expect.objectContaining({
      contentType: `image/${ext === "jpg" ? "jpeg" : ext}`,
    }),
  );
  expect(h.remove).not.toHaveBeenCalled();
}

let context: AuthModule.AuthContext;

beforeEach(() => {
  vi.resetAllMocks();
  context = {
    userId: USER,
    tenantId: TENANT,
    profileId: "33333333-3333-4333-8333-333333333333",
    email: "caller@example.test",
    role: "donor",
    memberships: membershipsForRole("donor", TENANT),
    isAuthenticated: true,
  };
  h.auth.mockImplementation(async () => context);
  h.client.mockResolvedValue({ rpc: h.rpc, storage: { from: h.from } });
  h.rpc.mockImplementation(async (name: string) => {
    if (name === "start_donor_avatar_upload") {
      return { data: { asset_id: ASSET_ID }, error: null };
    }

    return { data: null, error: null };
  });
  h.issueSignedUpload.mockResolvedValue({
    assetId: ASSET_ID,
    stagingPath: `tmp/${TENANT}/${ASSET_ID}`,
    token: "signed-token",
    signedUrl: `https://storage.example/upload/sign/media/tmp/${TENANT}/${ASSET_ID}`,
  });
  h.finalizeMediaUpload.mockResolvedValue({
    id: ASSET_ID,
    tenantId: TENANT,
    status: "ready",
  });
  h.from.mockReturnValue({
    upload: h.upload,
    uploadToSignedUrl: h.uploadToSignedUrl,
    getPublicUrl: h.publicUrl,
    remove: h.remove,
  });
  h.upload.mockImplementation(async (path: string) => ({
    data: { path },
    error: null,
  }));
  h.uploadToSignedUrl.mockImplementation(async (path: string) => ({
    data: { path },
    error: null,
  }));
  h.publicUrl.mockImplementation((key: string) => ({
    data: { publicUrl: publicUrl(key) },
  }));
  vi.spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("No live services"),
  );
});

afterEach(() => {
  const requests = vi.mocked(globalThis.fetch).mock.calls.length;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();

  if (requests > 0) {
    throw new Error("Unexpected fetch during image upload");
  }
});

describe("#2308 missionary avatar and cover uploads (A)", () => {
  it.each(["", "asym_e2e_auth_missionary=fake-signed-session"])(
    "C1: a request with no session, neither a bearer nor the session cookie, returns 401 before auth/client lookup, cookie=%s",
    async (cookie) => {
      const response = await post(request({ token: null, cookie }));
      expect(response.status).toBe(401);
      await checkRejection(response);
      expect(h.auth).not.toHaveBeenCalled();
      expect(h.client).not.toHaveBeenCalled();
    },
  );

  it.each(["invalid-token", "unresolvable-bearer"])(
    "C2: rejected bearer %s returns 401 without storage",
    async (token) => {
      context.isAuthenticated = false;
      const req = request({ token });
      const response = await post(req);
      expect(response.status).toBe(401);
      await checkRejection(response);
      expect(h.auth).toHaveBeenCalledWith(req);
      expect(h.from).not.toHaveBeenCalled();
    },
  );

  it("C3: donor avatar stores the 1 KB crop through custody and returns 201 { url, path, assetId }", async () => {
    const file = image();
    const req = request({ file });
    const response = await post(req);
    expect(response.status).toBe(201);
    await checkStored(response, req);
    expect(h.auth).toHaveBeenCalledWith(req);
    const call = h.uploadToSignedUrl.mock.calls[0];

    if (call === undefined) {
      throw new TypeError("Missing call");
    }

    const uploaded = call[2];
    await expect(new Response(uploaded).arrayBuffer()).resolves.toEqual(
      await file.arrayBuffer(),
    );
  });

  it.each(["avatars/../covers", "other-user"])(
    "C4: client path %s cannot reach the object key",
    async (path) => {
      const response = await post(request({ path }));
      expect(response.status).toBe(400);
      await checkRejection(response);
    },
  );

  it.each(["email-assets", "arbitrary-bucket"])(
    "C5: bucket %s is rejected",
    async (bucket) => {
      const response = await post(request({ bucket }));
      expect(response.status).toBe(400);
      await checkRejection(response);
    },
  );

  it("C5: missing bucket defaults to profiles", async () => {
    const req = request({ bucket: null });
    const response = await post(req);
    expect(response.status).toBe(201);
    await checkStored(response, req);
  });

  it("C6: cover upload is rejected on donor-only upload route", async () => {
    context.role = "missionary";
    context.memberships = membershipsForRole("missionary", TENANT);
    const response = await post(request({ path: "covers" }));
    expect(response.status).toBe(403);
    await checkRejection(response);
  });

  it("C6: a cover upload from a non-missionary gets 403", async () => {
    const response = await post(request({ path: "covers" }));
    expect(response.status).toBe(403);
    await checkRejection(response);
  });

  it("C7: missing file returns 400", async () => {
    const response = await post(request({ file: null }));
    expect(response.status).toBe(400);
    await checkRejection(response);
  });

  it("C7: text/plain returns 415", async () => {
    const response = await post(
      request({ file: new File(["text"], "text.txt", { type: "text/plain" }) }),
    );

    expect(response.status).toBe(415);
    await checkRejection(response);
  });

  it("C7: PNG declaration with non-PNG bytes returns 415", async () => {
    const response = await post(
      request({
        file: new File(["not PNG"], "fake.png", { type: "image/png" }),
      }),
    );

    expect(response.status).toBe(415);
    await checkRejection(response);
  });

  it.each<[keyof typeof signatures, string]>([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
  ])("C8: matching %s bytes store through custody", async (type, ext) => {
    const req = request({ file: image(type) });
    const response = await post(req);
    expect(response.status).toBe(201);
    await checkStored(response, req, ext);
  });

  it("C8: GIF is rejected with 415 under media custody", async () => {
    const response = await post(request({ file: image("image/gif") }));
    expect(response.status).toBe(415);
    await checkRejection(response);
  });

  it("accepts a 4 MB multipart file at the donor mount and refuses one byte more", async () => {
    const { POST } =
      await import("../../../../apps/donor/app/api/upload/image/route");

    const atLimit = request({ file: image("image/webp", 4_000_000) });
    expect((await atLimit.clone().arrayBuffer()).byteLength).toBeLessThan(
      4_500_000,
    );
    expect((await POST(atLimit)).status).toBe(201);

    const refused = await POST(
      request({ file: image("image/webp", 4_000_001) }),
    );

    expect(refused.status).toBe(413);
    await expect(refused.json()).resolves.toEqual({
      error: "Image file must be 4 MB or smaller.",
    });
  });

  it("C9: the 4 MB cap applies to the cropped upload: exactly 4 MB succeeds", async () => {
    const { MAX_PROFILE_IMAGE_BYTES } =
      await import("../../../../packages/api/src/upload/image");

    const file = image("image/webp", MAX_PROFILE_IMAGE_BYTES);
    expect(file.size).toBe(4_000_000);
    const req = request({ file });
    const response = await post(req);
    expect(response.status).toBe(201);
    await checkStored(response, req);
    const call = h.uploadToSignedUrl.mock.calls[0];

    if (call === undefined) {
      throw new TypeError("Missing call");
    }

    expect(call[2].size).toBe(MAX_PROFILE_IMAGE_BYTES);
  });

  it("C9: a cropped upload of 4 MB + 1 byte returns 413", async () => {
    const response = await post(
      request({ file: image("image/webp", 4_000_000 + 1) }),
    );

    expect(response.status).toBe(413);
    await checkRejection(response);
  });

  it("C10: storage rejection returns generic 502 { error }", async () => {
    h.uploadToSignedUrl.mockResolvedValue({
      data: null,
      error: { message: "private detail" },
    });
    const response = await post(request());
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Image upload failed.",
    });
    expect(h.uploadToSignedUrl).toHaveBeenCalledOnce();
  });

  it.each(["url", "key"])(
    "C10: missing public config %s returns 503",
    async (part) => {
      vi.stubEnv(
        "NEXT_PUBLIC_SUPABASE_URL",
        part === "url" ? "" : "https://example.supabase.co",
      );
      vi.stubEnv(
        "NEXT_PUBLIC_SUPABASE_ANON_KEY",
        part === "key" ? "" : "test-anon",
      );
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
      h.client.mockResolvedValue(null);
      const response = await post(request());
      expect(response.status).toBe(503);
      await checkRejection(response);
    },
  );
});

// Acceptance r1: valid multipart with a small image and excessive text padding
// separates the whole-body budget from the existing per-file size contract.
const BODY_CAP = 4_000_000 + 64 * 1024;
const CHUNK_BYTES = 16 * 1024;

async function observedBody(declaredLength?: string) {
  const form = await request().formData();
  form.set("padding", "x".repeat(BODY_CAP + 3 * CHUNK_BYTES));
  const encoded = new Response(form);
  const bytes = new Uint8Array(await encoded.arrayBuffer());
  const observed = { reads: 0, bytes: 0, cancelled: false };

  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        observed.reads++;

        if (observed.bytes === bytes.length) {
          controller.close();

          return;
        }

        const end = Math.min(observed.bytes + CHUNK_BYTES, bytes.length);
        controller.enqueue(bytes.subarray(observed.bytes, end));
        observed.bytes = end;
      },
      cancel() {
        observed.cancelled = true;
      },
    },
    // Prevent speculative pulls: only the handler can initiate a read.
    { highWaterMark: 0 },
  );

  const contentType = encoded.headers.get("content-type");

  if (contentType === null) {
    throw new TypeError("Missing multipart content type");
  }

  const headers = new Headers({
    authorization: `Bearer ${TOKEN}`,
    "content-type": contentType,
  });

  if (declaredLength !== undefined) {
    headers.set("content-length", declaredLength);
  }

  const init = {
    method: "POST",
    headers,
    body,
    duplex: "half",
  } satisfies RequestInit & { duplex: "half" };

  const req = new Request("http://localhost:4000/api/upload/image", init);

  return { req, observed };
}

describe("#2308 body-cap acceptance (A)", () => {
  it("pins the body budget to 4 MB plus 64 KiB of multipart overhead", async () => {
    const limits = await import("../../../../packages/api/src/upload/image");
    expect(limits.MULTIPART_OVERHEAD_ALLOWANCE_BYTES).toBe(64 * 1024);
    expect(limits.MAX_UPLOAD_BODY_BYTES).toBe(BODY_CAP);
  });

  it("rejects declared cap + 1 with 413 before any pull or storage access", async () => {
    const { req, observed } = await observedBody(String(BODY_CAP + 1));
    const response = await post(req);
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({
      error: "Image file must be 4 MB or smaller.",
    });
    expect(observed.reads).toBe(0);
    expect(observed.bytes).toBe(0);
    expect(h.from).not.toHaveBeenCalled();
    expect(h.upload).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["understated", "1000"],
  ])(
    "caps valid multipart when Content-Length is %s",
    async (_label, length) => {
      const { req, observed } = await observedBody(length);
      const response = await post(req);
      expect(response.status).toBe(413);
      await checkRejection(response);
      expect(observed.bytes).toBeGreaterThan(BODY_CAP);
      expect(observed.bytes).toBeLessThanOrEqual(BODY_CAP + CHUNK_BYTES);
      expect(observed.cancelled).toBe(true);
      expect(h.from).not.toHaveBeenCalled();
    },
  );

  it("returns 401 for rejected auth before checking an oversized declaration", async () => {
    context.isAuthenticated = false;
    const { req, observed } = await observedBody(String(BODY_CAP + 1));
    const response = await post(req);
    expect(response.status).toBe(401);
    await checkRejection(response);
    expect(h.auth).toHaveBeenCalledWith(req);
    expect(observed.reads).toBe(0);
    expect(observed.bytes).toBe(0);
    expect(h.from).not.toHaveBeenCalled();
  });
});
