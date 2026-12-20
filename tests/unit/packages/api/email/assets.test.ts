import { createHash } from "node:crypto";

import { NextRequest } from "next/server";
import sharp from "sharp";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { mailAdministrator, mailRequests } from "./mail-requests";

const transport = mailRequests();

const fetchMock = vi.fn<typeof fetch>(async () => {
  throw new Error("Unexpected asset upload");
});

const uploadMock =
  vi.fn<(path: string, body: unknown, options: unknown) => void>();

const storageFromMock = vi.fn<(bucket: string) => void>();
const getPublicUrlMock = vi.fn<(path: string) => void>();
const storageErrors: unknown[] = [];

async function postUpload(request: NextRequest) {
  const { getAdminClient } = await import("@asym/database/supabase/admin");
  const { client } = getAdminClient();
  assert.isNotNull(client);
  const bucket = client.storage.from("email-assets");
  const upload = bucket.upload.bind(bucket);
  vi.spyOn(bucket, "upload").mockImplementation((path, body, options) => {
    uploadMock(path, body, options);

    return upload(path, body, options);
  });
  vi.spyOn(bucket, "getPublicUrl").mockImplementation((path) => {
    getPublicUrlMock(path);

    return {
      data: { publicUrl: "https://storage.example/email-assets/file.png" },
    };
  });
  vi.spyOn(client.storage, "from").mockImplementation((name) => {
    storageFromMock(name);

    if (name !== "email-assets") {
      const error = new Error("Unexpected asset bucket");
      storageErrors.push(error);
      throw error;
    }

    return bucket;
  });

  const { createEmailAssetHandler } =
    await import("../../../../../packages/api/src/email/assets");

  return await createEmailAssetHandler(async () => mailAdministrator())(
    request,
  );
}

const PNG_TRUNCATED = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const pixelInput = {
  create: {
    width: 2,
    height: 2,
    channels: 4 as const,
    background: { r: 24, g: 96, b: 180, alpha: 1 },
  },
};

const REAL_PNG = new Uint8Array(await sharp(pixelInput).png().toBuffer());
const REAL_JPEG = new Uint8Array(await sharp(pixelInput).jpeg().toBuffer());
const REAL_GIF = new Uint8Array(await sharp(pixelInput).gif().toBuffer());
const REAL_WEBP = new Uint8Array(await sharp(pixelInput).webp().toBuffer());

function crc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;

  for (const byte of bytes) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xed_b8_83_20 : 0);
    }
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function pngBytesOfLength(size: number) {
  const iendOffset = REAL_PNG.byteLength - 12;
  const textPayloadSize = size - REAL_PNG.byteLength - 12;

  if (textPayloadSize < 0) {
    const padded = new Uint8Array(size);
    padded.set(PNG_TRUNCATED.subarray(0, size));

    return padded;
  }

  const chunkType = new TextEncoder().encode("tEXt");
  const payload = new Uint8Array(textPayloadSize);
  payload.fill(0x61);

  if (textPayloadSize >= 2) {
    payload[0] = 0x6b;
    payload[1] = 0x00;
  }

  const chunk = new Uint8Array(12 + textPayloadSize);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, textPayloadSize, false);
  chunk.set(chunkType, 4);
  chunk.set(payload, 8);
  view.setUint32(
    8 + textPayloadSize,
    crc32(chunk.subarray(4, 8 + textPayloadSize)),
    false,
  );
  const out = new Uint8Array(size);
  out.set(REAL_PNG.subarray(0, iendOffset), 0);
  out.set(chunk, iendOffset);
  out.set(REAL_PNG.subarray(iendOffset), iendOffset + chunk.byteLength);

  return out;
}

function createUploadRequest(
  file: File,
  templateId = "template_1",
): NextRequest {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("templateId", templateId);

  return new NextRequest("https://example.com/api/email/assets/upload", {
    method: "POST",
    headers: { authorization: "Bearer fixture" },
    body: formData,
  });
}

function resetEnv() {
  vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_ENABLED", undefined);
  vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME", undefined);
  vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_API_KEY", undefined);
  vi.stubEnv("CLOUDINARY_API_SECRET", undefined);
}

describe("api/email/assets/upload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    resetEnv();
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue("uuid-1234");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "asset-fixture");
    fetchMock.mockReset();
    transport.mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);

      if (
        url.href === "https://api.cloudinary.com/v1_1/demo/image/upload" &&
        init?.method === "POST"
      ) {
        return await fetchMock(input, init);
      }

      const headers = new Headers(init?.headers);

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        !/^\/storage\/v1\/object\/email-assets\/email-assets\/tenant_1\/template_[129]\/uuid-1234\.(png|jpg|webp|gif)$/u.test(
          url.pathname,
        ) ||
        url.search ||
        init?.method !== "POST" ||
        headers.get("authorization") !== "Bearer asset-fixture" ||
        headers.get("apikey") !== "asset-fixture" ||
        !(init.body instanceof FormData) ||
        !(init.body.get("") instanceof File)
      ) {
        throw new Error("Unexpected asset storage request");
      }

      return Response.json({ Key: url.pathname });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();

    if (storageErrors.length) {
      throw new AggregateError(
        storageErrors.splice(0),
        "Unexpected asset storage",
      );
    }
  });

  it.each([
    [4_000_000, 201],
    [4_000_001, 413],
  ])(
    "a multipart image of %i bytes gets %i (D-18: AL-2677 WP4b Wave 3: refusals carry withOperation's request id)",
    async (size, status) => {
      const req = createUploadRequest(
        new File([pngBytesOfLength(size)], "test.png", { type: "image/png" }),
      );

      expect((await req.clone().arrayBuffer()).byteLength).toBeLessThan(
        4_500_000,
      );
      const response = await postUpload(req);
      expect(response.status).toBe(status);

      const payload: unknown = await response.json();

      const refusal = {
        error: "Image file must be 4 MB or smaller.",
        requestId: "uuid-1234",
      };

      const success: unknown = expect.objectContaining({
        success: true,
        url: "https://storage.example/email-assets/file.png",
      });

      expect(payload).toEqual(status === 413 ? refusal : success);
    },
  );

  it.each(["declared", "streamed"])(
    "refuses a %s oversized multipart envelope before parsing (D-18: AL-2677 WP4b Wave 3: refusals carry withOperation's request id)",
    async (kind) => {
      const req = createUploadRequest(
        new File(["x"], "a.png", { type: "image/png" }),
        "x".repeat(4_500_000),
      );

      if (kind === "declared") {
        req.headers.set("content-length", "4500000");
      }

      const parse = vi.spyOn(Response.prototype, "formData");
      const originalParse = vi.spyOn(req, "formData");
      const response = await postUpload(req);
      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toEqual({
        error: "Image file must be 4 MB or smaller.",
        requestId: "uuid-1234",
      });
      expect(parse).not.toHaveBeenCalled();
      expect(originalParse).not.toHaveBeenCalled();
      expect(uploadMock).not.toHaveBeenCalled();
    },
  );

  it("rejects unsupported image MIME types", async () => {
    const response = await postUpload(
      createUploadRequest(
        new File(["not an image"], "file.svg", { type: "image/svg+xml" }),
      ),
    );

    expect(response.status).toBe(415);
    await expect(response.json()).resolves.toHaveProperty(
      "error",
      expect.stringContaining("Unsupported image type"),
    );
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("stores images in tenant-scoped Supabase Storage paths", async () => {
    const response = await postUpload(
      createUploadRequest(
        new File([REAL_PNG], "hero.png", { type: "image/png" }),
        "template_9",
      ),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      url: "https://storage.example/email-assets/file.png",
      asset: { url: "https://storage.example/email-assets/file.png" },
    });
    expect(storageFromMock).toHaveBeenCalledWith("email-assets");
    expect(uploadMock).toHaveBeenCalledWith(
      "email-assets/tenant_1/template_9/uuid-1234.png",
      expect.any(File),
      expect.objectContaining({ contentType: "image/png" }),
    );
    expect(getPublicUrlMock).toHaveBeenCalledWith(
      "email-assets/tenant_1/template_9/uuid-1234.png",
    );
  });

  it("returns 503 when Cloudinary is enabled but not fully configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_ENABLED", "true");

    const response = await postUpload(
      createUploadRequest(
        new File([REAL_PNG], "hero.png", { type: "image/png" }),
      ),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: "Cloudinary image upload is enabled but not fully configured.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("signs live Cloudinary uploads with SHA-256 via generateCloudinarySignature", async () => {
    vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME", "demo");
    vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_API_KEY", "1234");
    vi.stubEnv("CLOUDINARY_API_SECRET", "abcd");

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_315_060_510 * 1000));

    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          secure_url:
            "https://res.cloudinary.com/demo/image/upload/v1/email-assets/tenant_1/template_1/uuid-1234.png",
          public_id: "email-assets/tenant_1/template_1/uuid-1234",
        },
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const { generateCloudinarySignature } =
      await import("../../../../../packages/lib/cloudinary-server");

    const expected = generateCloudinarySignature({
      folder: "email-assets/tenant_1/template_1",
      public_id: "uuid-1234",
    });

    const liveStringToSign =
      "folder=email-assets/tenant_1/template_1&public_id=uuid-1234&timestamp=1315060510abcd";

    const independentLiveDigest = createHash("sha256")
      .update(liveStringToSign)
      .digest("hex");

    const sha1OfOfficialString = createHash("sha1")
      .update(liveStringToSign)
      .digest("hex");

    const response = await postUpload(
      createUploadRequest(
        new File([REAL_PNG], "hero.png", { type: "image/png" }),
      ),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      url: "https://res.cloudinary.com/demo/image/upload/v1/email-assets/tenant_1/template_1/uuid-1234.png",
      asset: { provider: "cloudinary" },
    });
    expect(fetchMock).toHaveBeenCalledOnce();

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.cloudinary.com/v1_1/demo/image/upload");
    expect(init).toMatchObject({ method: "POST" });

    const uploaded = init?.body;
    assert(uploaded instanceof FormData, "the upload sends form data");
    const signature = uploaded.get("signature");
    expect(independentLiveDigest).toBe(
      "54071de8e8ab0810fa44e425dc682d2caa5982f50f470ec1a7cdddcb8970ccc3",
    );
    expect(signature).toHaveLength(64);
    expect(signature).toBe(independentLiveDigest);
    expect(signature).toBe(expected.signature);
    expect(signature).not.toBe(sha1OfOfficialString);
    expect(uploaded.get("api_key")).toBe(expected.apiKey);
    expect(uploaded.get("timestamp")).toBe(String(expected.timestamp));
    expect(uploaded.get("folder")).toBe("email-assets/tenant_1/template_1");
    expect(uploaded.get("public_id")).toBe("uuid-1234");
    // Independent raw Upload API fixture: algorithm selection belongs to
    // SDK configuration, not to the form sent to Cloudinary.
    expect([...uploaded.keys()].toSorted()).toEqual([
      "api_key",
      "file",
      "folder",
      "public_id",
      "signature",
      "timestamp",
    ]);
    expect(
      Object.fromEntries(
        [...uploaded.entries()].filter(([key]) => key !== "file"),
      ),
    ).toEqual({
      api_key: "1234",
      folder: "email-assets/tenant_1/template_1",
      public_id: "uuid-1234",
      signature:
        "54071de8e8ab0810fa44e425dc682d2caa5982f50f470ec1a7cdddcb8970ccc3",
      timestamp: "1315060510",
    });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      "SVG disguised as PNG",
      new File(['<svg onload="alert(1)"></svg>'], "evil.png", {
        type: "image/png",
      }),
    ],
    [
      "HTML disguised as PNG",
      new File(["<!doctype html><script>alert(1)</script>"], "evil.png", {
        type: "image/png",
      }),
    ],
    [
      "JPEG bytes claiming image/png",
      new File([REAL_JPEG], "mismatch.png", { type: "image/png" }),
    ],
    [
      "PNG bytes with spoofed .svg filename",
      new File([REAL_PNG], "evil.svg", { type: "image/png" }),
    ],
    [
      "PNG bytes with spoofed .html filename",
      new File([REAL_PNG], "evil.html", { type: "image/png" }),
    ],
    [
      "PNG bytes with mismatched .jpg filename",
      new File([REAL_PNG], "wrong.jpg", { type: "image/png" }),
    ],
  ])("refuses %s with 415 before any upload", async (_label, file) => {
    const response = await postUpload(createUploadRequest(file));
    expect(response.status).toBe(415);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it.each([
    ["PNG", REAL_PNG, "blob", "image/png", "png"],
    ["JPEG", REAL_JPEG, "photo.jpeg", "image/jpeg", "jpg"],
    ["GIF", REAL_GIF, "anim", "image/gif", "gif"],
    ["WebP", REAL_WEBP, "banner.webp", "image/webp", "webp"],
  ] as const)(
    "accepts verified %s bytes and derives stored extension and MIME type from bytes",
    async (_label, bytes, filename, expectedMime, expectedExt) => {
      const response = await postUpload(
        createUploadRequest(
          new File([bytes], filename, { type: expectedMime }),
          "template_2",
        ),
      );

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({
        success: true,
        asset: { contentType: expectedMime },
      });
      expect(uploadMock).toHaveBeenCalledWith(
        `email-assets/tenant_1/template_2/uuid-1234.${expectedExt}`,
        expect.any(File),
        expect.objectContaining({ contentType: expectedMime }),
      );
    },
  );

  it.each(["../other-tenant/evil", "a/b", "..", "a\\b", "a%2fb", "bad id"])(
    "rejects malformed or traversal templateId %s with 400 before Storage or Cloudinary",
    async (badTemplateId) => {
      for (const useCloudinary of [false, true]) {
        vi.resetModules();
        vi.stubEnv(
          "NEXT_PUBLIC_CLOUDINARY_ENABLED",
          useCloudinary ? "true" : undefined,
        );
        vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME", "demo");
        vi.stubEnv("NEXT_PUBLIC_CLOUDINARY_API_KEY", "1234");
        vi.stubEnv("CLOUDINARY_API_SECRET", "abcd");

        const response = await postUpload(
          createUploadRequest(
            new File([REAL_PNG], "hero.png", { type: "image/png" }),
            badTemplateId,
          ),
        );

        expect(response.status).toBe(400);
      }

      expect(uploadMock).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("refuses truncated 12-byte PNG headers and corrupted payloads with 415", async () => {
    const corrupted = new Uint8Array([
      ...PNG_TRUNCATED,
      0xde,
      0xad,
      0xbe,
      0xef,
    ]);

    for (const payload of [PNG_TRUNCATED, corrupted]) {
      const response = await postUpload(
        createUploadRequest(
          new File([payload], "broken.png", { type: "image/png" }),
        ),
      );

      expect(response.status).toBe(415);
    }

    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("re-encodes uploaded images through sharp to strip trailing polyglot bytes before upload", async () => {
    const marker = new TextEncoder().encode("<script>alert(1)</script>");
    const polyglot = new Uint8Array(REAL_PNG.byteLength + marker.byteLength);
    polyglot.set(REAL_PNG, 0);
    polyglot.set(marker, REAL_PNG.byteLength);

    const response = await postUpload(
      createUploadRequest(
        new File([polyglot], "hero.png", { type: "image/png" }),
        "template_2",
      ),
    );

    expect(response.status).toBe(201);
    const uploadedFile = uploadMock.mock.calls[0]?.[1];
    assert(uploadedFile instanceof File, "the upload sends the file");
    const uploadedBytes = new Uint8Array(await uploadedFile.arrayBuffer());
    const uploadedText = new TextDecoder("latin1").decode(uploadedBytes);
    expect(uploadedText).not.toContain("<script>alert(1)</script>");
    const meta = await sharp(uploadedBytes).metadata();
    expect(meta.format).toBe("png");
    expect(meta.exif).toBeUndefined();
  });
});
