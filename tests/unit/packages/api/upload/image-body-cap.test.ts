/**
 * #2308 r1 (PR #2415 review): the request body is capped before it is buffered.
 */
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { getAuthContext } from "@asym/auth/context";
import { createRequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import type { ImageUploadDependencies } from "../../../../../packages/api/src/upload/image";
import { z } from "zod";
import {
  MAX_PROFILE_IMAGE_BYTES,
  MAX_UPLOAD_BODY_BYTES,
  uploadImage,
} from "../../../../../packages/api/src/upload/image";

const ASSET_ID = "88888888-8888-4888-8888-888888888888";

const h = {
  upload: vi.fn(),
  issueSignedUpload: vi.fn<ImageUploadDependencies["issue"]>(),
  finalizeMediaUpload: vi.fn<ImageUploadDependencies["finalize"]>(),
};

const POST = (request: Request) =>
  uploadImage(request, {
    readAuth: getAuthContext,
    openSession: createRequestSessionClient,
    issue: h.issueSignedUpload,
    finalize: h.finalizeMediaUpload,
  });

const UPLOAD_URL = "http://localhost/api/upload/image";
const MULTIPART = "multipart/form-data; boundary=cap-test-boundary";
const MiB = 1024 * 1024;

function webp(size: number) {
  const bytes = new Uint8Array(size);
  bytes.set(Buffer.from("RIFF\0\0\0\0WEBP", "latin1"));

  return new File([bytes], "crop.webp", { type: "image/webp" });
}

/** A form-shaped request whose multipart bytes and real length are known. */
async function encodedForm(file: File) {
  const form = new FormData();
  form.set("file", file);
  form.set("path", "avatars");
  form.set("bucket", "profiles");
  const encoded = new Request(UPLOAD_URL, { method: "POST", body: form });

  const bytes = new Uint8Array(await encoded.arrayBuffer());
  const contentType = encoded.headers.get("content-type");
  assert.isNotNull(contentType);

  return {
    bytes,
    contentType,
  };
}

/** Body stream that counts what the handler pulls; nothing is read eagerly. */
function trackedStream(totalBytes: number, chunkBytes = MiB) {
  const stats = { pulled: 0, cancelled: false };
  let remaining = totalBytes;

  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (remaining <= 0) {
          controller.close();

          return;
        }

        const size = Math.min(chunkBytes, remaining);
        remaining -= size;
        stats.pulled += size;
        controller.enqueue(new Uint8Array(size));
      },
      cancel() {
        stats.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );

  return { stream, stats };
}

function upload(body: BodyInit, headers: Record<string, string> = {}) {
  const init = {
    method: "POST",
    headers: {
      authorization: "Bearer cap-test",
      "x-asym-role-class": "donor",
      ...headers,
    },
    body,
    duplex: "half",
  } satisfies RequestInit & { duplex: "half" };

  return new Request(UPLOAD_URL, init);
}

async function expect413(response: Response) {
  expect(response.status).toBe(413);
  const errorMessage: unknown = expect.any(String);

  await expect(response.json()).resolves.toEqual({ error: errorMessage });
  expect(h.upload).not.toHaveBeenCalled();
}

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";

const transportErrors: unknown[] = [];

function prepareUpload() {
  vi.resetAllMocks();

  h.issueSignedUpload.mockResolvedValue({
    stagingPath: `tmp/${tenantId}/${ASSET_ID}`,
    token: "tok",
  });
  h.finalizeMediaUpload.mockResolvedValue({ id: ASSET_ID });
}

beforeEach(() => {
  prepareUpload();

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const token = request.headers.get("authorization");

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          token !== "Bearer cap-test"
        ) {
          throw new Error("Unexpected upload caller");
        }

        if (request.method === "GET" && url.pathname === "/auth/v1/user") {
          return Response.json({ id: userId, email: "caller@example.test" });
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${userId}` &&
          url.searchParams.get("select") === "id"
        ) {
          return Response.json({ id: "33333333-3333-4333-8333-333333333333" });
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: "44444444-4444-4444-8444-444444444444",
              user_id: userId,
              tenant_id: tenantId,
              role: "donor",
              staff_role: null,
              is_tenant_admin: false,
              updated_at: "1",
            },
          ]);
        }

        if (
          request.headers.get("x-asym-tenant") !== tenantId ||
          request.headers.get("x-asym-assignment") !==
            "44444444-4444-4444-8444-444444444444"
        ) {
          throw new Error("Unexpected avatar assignment");
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/start_donor_avatar_upload"
        ) {
          z.object({
            p_tenant_id: z.literal(tenantId),
            p_byte_size: z.number(),
            p_mime_type: z.literal("image/webp"),
          }).parse(await request.json());

          return Response.json({ asset_id: ASSET_ID });
        }

        if (
          request.method === "PUT" &&
          url.pathname ===
            `/storage/v1/object/upload/sign/cms-media/tmp/${tenantId}/${ASSET_ID}` &&
          url.searchParams.get("token") === "tok" &&
          init?.body instanceof FormData
        ) {
          const objectKey = url.pathname.slice(
            "/storage/v1/object/upload/sign/cms-media/".length,
          );

          h.upload(objectKey, url.searchParams.get("token"), init.body.get(""));

          return Response.json({ Key: objectKey });
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/admit_donor_avatar_finalize"
        ) {
          z.object({
            p_tenant_id: z.literal(tenantId),
            p_asset_id: z.literal(ASSET_ID),
          }).parse(await request.json());

          return Response.json(null);
        }

        throw new Error(
          `Unexpected avatar upload request: ${request.method} ${url.pathname}`,
        );
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected avatar upload transport",
    );
  }
});

describe("#2308 upload body cap", () => {
  it("allows the file cap plus a bounded multipart allowance", () => {
    expect(MAX_UPLOAD_BODY_BYTES).toBeLessThan(4_500_000);
    expect(MAX_UPLOAD_BODY_BYTES).toBeGreaterThan(MAX_PROFILE_IMAGE_BYTES);
    expect(MAX_UPLOAD_BODY_BYTES - MAX_PROFILE_IMAGE_BYTES).toBeLessThanOrEqual(
      64 * 1024,
    );
  });

  it("returns 413 for an over-limit Content-Length without reading the body", async () => {
    const { stream, stats } = trackedStream(64 * MiB);

    const request = upload(stream, {
      "content-type": MULTIPART,
      "content-length": String(MAX_UPLOAD_BODY_BYTES + 1),
    });

    await expect413(await POST(request));
    expect(stats.pulled).toBe(0);
  });

  it.each([
    ["missing", {}],
    ["understated", { "content-length": "1024" }],
  ])(
    "aborts an oversized stream with 413 when Content-Length is %s",
    async (_label, lengthHeader: Record<string, string>) => {
      const { stream, stats } = trackedStream(64 * MiB);

      const request = upload(stream, {
        "content-type": MULTIPART,
        ...lengthHeader,
      });

      await expect413(await POST(request));
      expect(stats.pulled).toBeLessThanOrEqual(MAX_UPLOAD_BODY_BYTES + MiB);
      expect(stats.cancelled).toBe(true);
    },
  );

  it("reads a body of exactly the limit and rejects one byte more", async () => {
    const atLimit = trackedStream(MAX_UPLOAD_BODY_BYTES, 64 * 1024);

    const atLimitResponse = await POST(
      upload(atLimit.stream, { "content-type": MULTIPART }),
    );

    // Not multipart, so it fails to parse; the cap did not reject it.
    expect(atLimitResponse.status).toBe(400);
    expect(atLimit.stats.pulled).toBe(MAX_UPLOAD_BODY_BYTES);

    const overLimit = trackedStream(MAX_UPLOAD_BODY_BYTES + 1, 64 * 1024);
    await expect413(
      await POST(upload(overLimit.stream, { "content-type": MULTIPART })),
    );
  });

  it.each([
    ["an accurate", true],
    ["no", false],
  ])(
    "stores an exact-cap file with %s Content-Length",
    async (_label, withLength) => {
      const { bytes, contentType } = await encodedForm(
        webp(MAX_PROFILE_IMAGE_BYTES),
      );

      const headers = { "content-type": contentType };

      const responseHeaders = withLength
        ? { ...headers, "content-length": String(bytes.byteLength) }
        : headers;

      const response = await POST(upload(bytes, responseHeaders));

      expect(response.status).toBe(201);
      expect(h.upload).toHaveBeenCalledOnce();
      const firstCall = h.upload.mock.calls[0];
      assert.isDefined(firstCall);
      const stored: unknown = firstCall[2];
      assert.instanceOf(stored, File);
      expect(stored.size).toBe(MAX_PROFILE_IMAGE_BYTES);
    },
  );

  it("keeps the per-file 413 for a cap + 1 file inside the body limit", async () => {
    const { bytes, contentType } = await encodedForm(
      webp(MAX_PROFILE_IMAGE_BYTES + 1),
    );

    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_UPLOAD_BODY_BYTES);

    await expect413(
      await POST(
        upload(bytes, {
          "content-type": contentType,
          "content-length": String(bytes.byteLength),
        }),
      ),
    );
  });
});
