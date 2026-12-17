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

import { createServerClient } from "@supabase/ssr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthRequests } from "../../auth/next-auth-request";
import { requestScopeOf } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import type { Database } from "@asym/database/types";

import type { ImageUploadDependencies } from "../../../../packages/api/src/upload/image";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  assignment,
  callerTransport,
  checkTransport,
  hasMethod,
} from "../../packages/api/file-route-fixture";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const ASSET_ID = "88888888-8888-4888-8888-888888888888";

const handler = fileURLToPath(
  new URL("../../../../packages/api/src/upload/image.ts", import.meta.url),
);

const TOKEN = "acceptance-caller-token";
const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

if (projectUrl === undefined) {
  throw new TypeError("Missing projectUrl");
}

const project = new URL(projectUrl);
const cookieName = `sb-${project.hostname.split(".")[0]}-auth-token`;
const BROWSER_SESSION = `${cookieName}=base64-e30`;
const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const ANON_KEY = "test-anon-key";
const ADMIN_KEY = "offline-avatar-custody";
const stagingPath = `tmp/${TENANT}/${ASSET_ID}`;
const signedPath = `/storage/v1/object/upload/sign/cms-media/${stagingPath}`;
const start = "POST /rest/v1/rpc/start_donor_avatar_upload";
const stage = `PUT ${signedPath}`;
const admit = "POST /rest/v1/rpc/admit_donor_avatar_finalize";
const assignments = "POST /rest/v1/rpc/current_user_assignments";
const asset = "GET /rest/v1/media_assets";
const prepare = "POST /rest/v1/rpc/prepare_media_upload_token";
const assetArgs = { p_tenant_id: TENANT, p_asset_id: ASSET_ID };
const scope = { tenantId: TENANT, assignmentId: assignment };

let context: AuthContext;
let h: ReturnType<typeof uploadSession>;
let originalFile: File | null;

async function custody(req: Request, operation: string, ready: boolean) {
  const { searchParams } = new URL(req.url);
  expect(req.headers.get("authorization")).toBe(`Bearer ${ADMIN_KEY}`);

  if (operation === prepare) {
    await expect(req.json()).resolves.toEqual(assetArgs);

    return Response.json({ outcome: "prepared" });
  }

  if (operation === `POST ${signedPath}`) {
    return Response.json({
      url: `/object/upload/sign/cms-media/${stagingPath}?token=signed-token`,
    });
  }

  expect(searchParams.get("tenant_id")).toBe(`eq.${TENANT}`);

  switch (operation) {
    case asset: {
      expect(searchParams.get("id")).toBe(`eq.${ASSET_ID}`);

      return Response.json([
        {
          id: ASSET_ID,
          tenant_id: TENANT,
          status: ready ? "ready" : "uploading",
          declared_byte_size: 4_000_000,
          declared_mime_type: "image/webp",
          mime_type: ready ? "image/webp" : null,
          content_hash: null,
          master_key: null,
          variants: {},
          byte_size: ready ? 4_000_000 : null,
          width: ready ? 1 : null,
          height: ready ? 1 : null,
          created_by: USER,
          created_at: "2026-12-17T00:00:00Z",
          updated_at: "2026-12-17T00:00:00Z",
          deleted_at: null,
          purge_after: null,
        },
      ]);
    }

    case "PATCH /rest/v1/media_assets": {
      expect(searchParams.get("id")).toBe(`eq.${ASSET_ID}`);
      expect(searchParams.get("created_by")).toBe(`eq.${USER}`);
      expect(searchParams.get("status")).toBe("eq.uploading");

      return Response.json([{ id: ASSET_ID }]);
    }

    case "GET /rest/v1/ministry_media_uploads":
    case "GET /rest/v1/donor_avatar_uploads": {
      expect(searchParams.get("asset_id")).toBe(`eq.${ASSET_ID}`);

      return Response.json(
        operation.endsWith("/donor_avatar_uploads") ? [{ user_id: USER }] : [],
      );
    }

    default: {
      throw new Error(`Unexpected custody request: ${operation}`);
    }
  }
}

async function upload(req: Request, operation: string) {
  if (!originalFile) {
    throw new Error("No file supplied");
  }

  switch (operation) {
    case start: {
      await expect(req.json()).resolves.toEqual({
        p_tenant_id: TENANT,
        p_byte_size: originalFile.size,
        p_mime_type: originalFile.type,
      });

      return Response.json({ asset_id: ASSET_ID });
    }

    case stage: {
      expect(new URL(req.url).search).toBe("?token=signed-token");
      expect(req.headers.get("x-upsert")).toBe("false");
      const staged = (await req.formData()).get("");

      if (!(staged instanceof File)) {
        throw new TypeError("Missing staged file");
      }

      expect(staged.type).toBe(originalFile.type);
      expect(
        Buffer.from(await staged.arrayBuffer()).equals(
          Buffer.from(await originalFile.arrayBuffer()),
        ),
      ).toBe(true);

      if (h.storageFailure) {
        return Response.json({ message: "private detail" }, { status: 400 });
      }

      return Response.json({ Key: `cms-media/${stagingPath}` });
    }

    case admit: {
      await expect(req.json()).resolves.toEqual(assetArgs);

      return Response.json(true);
    }

    default: {
      throw new Error(`Unexpected caller request: ${operation}`);
    }
  }
}

function observeStorage() {
  const { storage } = createFakeSupabaseClient(async () => {
    throw new Error("Unexpected storage probe");
  });

  const bucket = storage.from("cms-media");
  const store = Reflect.getPrototypeOf(storage);
  const api = Reflect.getPrototypeOf(bucket);

  if (
    !hasMethod(store, storage, "from") ||
    !hasMethod(api, bucket, "uploadToSignedUrl") ||
    !hasMethod(api, bucket, "upload") ||
    !hasMethod(api, bucket, "remove")
  ) {
    throw new Error("Storage methods missing");
  }

  return {
    from: vi.spyOn(store, "from"),
    upload: vi.spyOn(api, "upload"),
    uploadToSignedUrl: vi.spyOn(api, "uploadToSignedUrl"),
    remove: vi.spyOn(api, "remove"),
  };
}

function uploadSession() {
  const sent: string[] = [];

  const caller = callerTransport(
    {
      token: TOKEN,
      role: "donor",
      userId: USER,
      profileId: PROFILE,
      tenantId: TENANT,
    },
    async (input, init) => {
      const req = new Request(input, init);

      return await upload(req, `${req.method} ${new URL(req.url).pathname}`);
    },
  );

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const req = new Request(input, init);
    const { origin, pathname } = new URL(req.url);
    expect(origin).toBe(project.origin);
    const operation = `${req.method} ${pathname}`;
    sent.push(operation);

    return req.headers.get("apikey") === ADMIN_KEY
      ? await custody(req, operation, sent.includes(admit))
      : await caller(input, init);
  });

  const client = vi.fn<ImageUploadDependencies["openSession"]>(
    async (_request, actualScope) =>
      createServerClient<Database>(project.origin, ANON_KEY, {
        cookies: { getAll: () => [] },
        global: {
          headers: {
            ...requestScopeHeaders(actualScope),
            Authorization: `Bearer ${TOKEN}`,
          },
          fetch: transport,
        },
      }),
  );

  return {
    ...observeStorage(),
    client,
    sent,
    transport,
    storageFailure: false,
    auth: vi.fn<ImageUploadDependencies["readAuth"]>(async () => context),
    issue: vi.fn<ImageUploadDependencies["issue"]>(async () => ({
      stagingPath,
      token: "signed-token",
    })),
    finalize: vi.fn<ImageUploadDependencies["finalize"]>(async () => ({
      id: ASSET_ID,
    })),
  };
}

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
  originalFile = file;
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

  const { uploadImage } =
    await import("../../../../packages/api/src/upload/image");

  const response = await uploadImage(req, {
    readAuth: h.auth,
    openSession: h.client,
    issue: h.issue,
    finalize: h.finalize,
  });

  expect(h.upload).not.toHaveBeenCalled();
  expect(h.remove).not.toHaveBeenCalled();

  for (const [input] of h.auth.mock.calls) {
    expect(input).toBe(req);
  }

  for (const [input, actualScope] of h.client.mock.calls) {
    expect(input).toBe(req);
    expect(actualScope).toEqual(scope);
  }

  return response;
}

async function checkRejection(response: Response) {
  const error: unknown = expect.any(String);
  expect(response.headers.get("content-type")).toContain("application/json");
  await expect(response.json()).resolves.toEqual({ error });
  expect(h.sent).toEqual([]);
  expect(h.client).not.toHaveBeenCalled();
  expect(h.issue).not.toHaveBeenCalled();
  expect(h.finalize).not.toHaveBeenCalled();
  expect(h.upload).not.toHaveBeenCalled();
  expect(h.uploadToSignedUrl).not.toHaveBeenCalled();
}

function uploadedFile() {
  const call = h.uploadToSignedUrl.mock.calls[0];

  if (call === undefined) {
    throw new TypeError("Missing call");
  }

  if (!(call[2] instanceof File)) {
    throw new TypeError("Missing uploaded file");
  }

  return call[2];
}

async function checkAsset(response: Response) {
  const body: unknown = await response.json();
  expect(body).toEqual({
    assetId: ASSET_ID,
    path: `/api/media/${ASSET_ID}`,
    url: `/api/media/${ASSET_ID}`,
  });
}

function checkStorage(ext: string) {
  expect(h.from).toHaveBeenCalledWith("cms-media");
  expect(h.from.mock.calls.every(([bucket]) => bucket === "cms-media")).toBe(
    true,
  );
  expect(h.upload).not.toHaveBeenCalled();
  expect(h.uploadToSignedUrl).toHaveBeenCalledOnce();
  expect(h.uploadToSignedUrl).toHaveBeenCalledWith(
    `tmp/${TENANT}/${ASSET_ID}`,
    "signed-token",
    expect.any(File),
    expect.objectContaining({
      contentType: `image/${ext === "jpg" ? "jpeg" : ext}`,
    }),
  );
  expect(h.remove).not.toHaveBeenCalled();
}

async function checkStored(response: Response, req: Request, ext = "webp") {
  await checkAsset(response);
  expect(h.sent).toEqual([start, stage, admit]);
  expect(requestScopeOf(context)).toEqual(scope);
  expect(h.auth).toHaveBeenCalledExactlyOnceWith(req);
  expect(h.issue).toHaveBeenCalledExactlyOnceWith(context, {
    assetId: ASSET_ID,
  });
  expect(h.finalize).toHaveBeenCalledExactlyOnceWith(
    context,
    expect.objectContaining({
      assetId: ASSET_ID,
      lane: "donor_avatar",
      signal: req.signal,
    }),
  );
  expect(h.client).toHaveBeenCalledExactlyOnceWith(
    req,
    requestScopeOf(context),
  );
  checkStorage(ext);
}

beforeEach(() => {
  context = {
    userId: USER,
    tenantId: TENANT,
    profileId: PROFILE,
    email: "caller@example.test",
    role: "donor",
    memberships: membershipsForRole("donor", TENANT),
    assignment: {
      ...scope,
      userId: USER,
      membershipRole: "donor",
      staffRole: null,
      isTenantAdmin: false,
      revision: "1",
    },
    isAuthenticated: true,
  };
  vi.spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("No live services"),
  );
  originalFile = null;
  h = uploadSession();
});

afterEach(() => {
  const requests = vi.mocked(globalThis.fetch).mock.calls.length;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();

  checkTransport(h.transport);

  if (requests > 0) {
    throw new Error("Unexpected fetch during image upload");
  }
});

function mountedRequest(size: number) {
  const session = Buffer.from(
    JSON.stringify({
      access_token: TOKEN,
      refresh_token: "offline-refresh",
      expires_at: 4_102_444_800,
      user: { id: USER },
    }),
  ).toString("base64url");

  const file = image("image/webp", size);
  expect(file.size).toBe(size);

  const req = request({
    file,
    cookie: `${cookieName}=base64-${session}`,
  });

  expect(req.headers.has("authorization")).toBe(false);
  expect(req.headers.has("cookie")).toBe(true);
  req.headers.set("host", "localhost:4000");
  req.headers.set("x-asym-role-class", "donor");
  req.headers.set("x-asym-tenant", TENANT);
  req.headers.set("x-asym-assignment", assignment);
  req.headers.set("sec-fetch-site", "same-origin");

  return req;
}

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
    const uploaded = uploadedFile();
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
    context.assignment = null;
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
    const requests = createAuthRequests();
    stubSupabasePublicEnv(projectUrl, ANON_KEY);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", ADMIN_KEY);
    vi.stubGlobal("fetch", h.transport);

    try {
      vi.resetModules();

      const { POST } =
        await import("../../../../apps/donor/app/api/upload/image/route");

      const shared = await import("../../../../packages/api/src/upload/image");
      expect(POST).toBe(shared.POST);

      const atLimit = mountedRequest(4_000_000);
      expect((await atLimit.clone().arrayBuffer()).byteLength).toBeLessThan(
        4_500_000,
      );
      const stored = await requests.inRequest(atLimit, POST);
      expect(stored.status).toBe(201);
      await checkAsset(stored);
      checkStorage("webp");
      expect(uploadedFile().size).toBe(4_000_000);
      const auth = ["GET /auth/v1/user", "GET /rest/v1/profiles", assignments];
      expect(h.sent).toEqual([
        ...auth,
        start,
        asset,
        prepare,
        `POST ${signedPath}`,
        "PATCH /rest/v1/media_assets",
        stage,
        admit,
        asset,
        "GET /rest/v1/ministry_media_uploads",
        "GET /rest/v1/donor_avatar_uploads",
        assignments,
      ]);

      const before = h.sent.length;
      const buckets = h.from.mock.calls.length;
      const refused = await requests.inRequest(mountedRequest(4_000_001), POST);
      expect(refused.status).toBe(413);
      await expect(refused.json()).resolves.toEqual({
        error: "Image file must be 4 MB or smaller.",
      });
      expect(h.sent.slice(before)).toEqual(auth);
      expect(h.from).toHaveBeenCalledTimes(buckets);
      checkStorage("webp");
    } finally {
      try {
        await requests.settle();
      } finally {
        vi.unstubAllGlobals();
        vi.resetModules();
      }
    }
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
    expect(uploadedFile().size).toBe(MAX_PROFILE_IMAGE_BYTES);
  });

  it("C9: a cropped upload of 4 MB + 1 byte returns 413", async () => {
    const response = await post(
      request({ file: image("image/webp", 4_000_000 + 1) }),
    );

    expect(response.status).toBe(413);
    await checkRejection(response);
  });

  it("C10: storage rejection returns generic 502 { error }", async () => {
    h.storageFailure = true;
    const response = await post(request());
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      error: "Image upload failed.",
    });
    checkStorage("webp");
    expect(h.sent).toEqual([start, stage]);
    expect(h.finalize).not.toHaveBeenCalled();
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
      const response = await post(request());
      expect(response.status).toBe(503);
      expect(h.auth).not.toHaveBeenCalled();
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
    expect(h.sent).toEqual([]);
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
