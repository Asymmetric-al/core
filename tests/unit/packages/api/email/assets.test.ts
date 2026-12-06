import { createHash } from "node:crypto";
import { type NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  getAuthContextMock,
  requireRoleMock,
  getAdminClientMock,
  uploadMock,
  getPublicUrlMock,
  storageFromMock,
  envState,
} = vi.hoisted(() => {
  const upload = vi.fn().mockResolvedValue({ data: null, error: null });
  const getPublicUrl = vi.fn(() => ({
    data: { publicUrl: "https://storage.example/email-assets/file.png" },
  }));
  const storageFrom = vi.fn(() => ({ upload, getPublicUrl }));
  return {
    getAuthContextMock: vi.fn(),
    requireRoleMock: vi.fn(),
    getAdminClientMock: vi.fn(),
    uploadMock: upload,
    getPublicUrlMock: getPublicUrl,
    storageFromMock: storageFrom,
    envState: {
      NEXT_PUBLIC_CLOUDINARY_ENABLED: false as boolean,
      NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME: undefined as string | undefined,
      NEXT_PUBLIC_CLOUDINARY_API_KEY: undefined as string | undefined,
      CLOUDINARY_API_SECRET: undefined as string | undefined,
    },
  };
});

vi.mock("@asym/auth/context", () => ({
  getAuthContext: getAuthContextMock,
  requireRole: requireRoleMock,
  // AL-2675: the gates that replaced requireRole, stubbed alike.
  requireCapability: requireRoleMock,
  requireTenantAdministrator: requireRoleMock,
  requireRoleClass: requireRoleMock,
  requireAuth: () => undefined,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/env", () => ({
  serverEnv: envState,
  clientEnv: envState,
}));

import { POST } from "../../../../../packages/api/src/email/assets";
import { generateCloudinarySignature } from "../../../../../packages/lib/cloudinary-server";

const PNG_HEADER = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_HEADER = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const GIF_HEADER = new TextEncoder().encode("GIF89a\x01\x00\x01\x00\x00\x00");
const WEBP_HEADER = new TextEncoder().encode("RIFF\x24\x00\x00\x00WEBPVP8 ");

function pngBytesOfLength(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_HEADER);
  return bytes;
}

function createUploadRequest(
  file: File,
  templateId = "template_1",
): NextRequest {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("templateId", templateId);

  return new Request("https://example.com/api/email/assets/upload", {
    method: "POST",
    body: formData,
  }) as NextRequest;
}

function resetEnv() {
  envState.NEXT_PUBLIC_CLOUDINARY_ENABLED = false;
  envState.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME = undefined;
  envState.NEXT_PUBLIC_CLOUDINARY_API_KEY = undefined;
  envState.CLOUDINARY_API_SECRET = undefined;
}

describe("api/email/assets/upload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetEnv();
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue("uuid-1234");
    getAuthContextMock.mockResolvedValue({
      tenantId: "tenant_1",
      profileId: "profile_1",
      role: "admin",
    });
    requireRoleMock.mockReturnValue(undefined);
    getAdminClientMock.mockReturnValue({
      client: {
        storage: {
          from: storageFromMock,
        },
      },
      error: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    [4_000_000, 201],
    [4_000_001, 413],
  ])("a multipart image of %i bytes gets %i", async (size, status) => {
    const req = createUploadRequest(
      new File([pngBytesOfLength(size)], "test.png", { type: "image/png" }),
    );
    expect((await req.clone().arrayBuffer()).byteLength).toBeLessThan(
      4_500_000,
    );
    const response = await POST(req);
    expect(response.status).toBe(status);
    if (status === 413)
      expect(await response.json()).toEqual({
        error: "Image file must be 4 MB or smaller.",
      });
  });

  it.each(["declared", "streamed"])(
    "refuses a %s oversized multipart envelope before parsing",
    async (kind) => {
      const req = createUploadRequest(
        new File(["x"], "a.png", { type: "image/png" }),
        "x".repeat(4_500_000),
      );
      if (kind === "declared") req.headers.set("content-length", "4500000");
      const parse = vi.spyOn(Response.prototype, "formData");
      const originalParse = vi.spyOn(req, "formData");
      const response = await POST(req);
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        error: "Image file must be 4 MB or smaller.",
      });
      expect(parse).not.toHaveBeenCalled();
      expect(originalParse).not.toHaveBeenCalled();
      expect(uploadMock).not.toHaveBeenCalled();
    },
  );
  it("rejects unsupported image MIME types", async () => {
    const response = await POST(
      createUploadRequest(
        new File(["not an image"], "file.svg", { type: "image/svg+xml" }),
      ),
    );
    const body = await response.json();

    expect(response.status).toBe(415);
    expect(body.error).toContain("Unsupported image type");
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("stores images in tenant-scoped Supabase Storage paths", async () => {
    const response = await POST(
      createUploadRequest(
        new File([PNG_HEADER], "hero.png", { type: "image/png" }),
        "template_9",
      ),
    );
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.url).toBe("https://storage.example/email-assets/file.png");
    expect(body.asset.url).toBe(
      "https://storage.example/email-assets/file.png",
    );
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
    envState.NEXT_PUBLIC_CLOUDINARY_ENABLED = true;
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const response = await POST(
      createUploadRequest(
        new File([PNG_HEADER], "hero.png", { type: "image/png" }),
      ),
    );
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.error).toBe(
      "Cloudinary image upload is enabled but not fully configured.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("signs live Cloudinary uploads with SHA-256 via generateCloudinarySignature", async () => {
    envState.NEXT_PUBLIC_CLOUDINARY_ENABLED = true;
    envState.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME = "demo";
    envState.NEXT_PUBLIC_CLOUDINARY_API_KEY = "1234";
    envState.CLOUDINARY_API_SECRET = "abcd";

    vi.useFakeTimers();
    vi.setSystemTime(new Date(1315060510 * 1000));

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          secure_url:
            "https://res.cloudinary.com/demo/image/upload/v1/email-assets/tenant_1/template_1/uuid-1234.png",
          public_id: "email-assets/tenant_1/template_1/uuid-1234",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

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

    const response = await POST(
      createUploadRequest(
        new File([PNG_HEADER], "hero.png", { type: "image/png" }),
      ),
    );
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.url).toBe(
      "https://res.cloudinary.com/demo/image/upload/v1/email-assets/tenant_1/template_1/uuid-1234.png",
    );
    expect(body.asset.provider).toBe("cloudinary");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.cloudinary.com/v1_1/demo/image/upload");
    expect(init).toMatchObject({ method: "POST" });

    const uploaded = init?.body as FormData;
    const signature = String(uploaded.get("signature"));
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
      new File([JPEG_HEADER], "mismatch.png", { type: "image/png" }),
    ],
    [
      "PNG bytes with spoofed .svg filename",
      new File([PNG_HEADER], "evil.svg", { type: "image/png" }),
    ],
    [
      "PNG bytes with spoofed .html filename",
      new File([PNG_HEADER], "evil.html", { type: "image/png" }),
    ],
    [
      "PNG bytes with mismatched .jpg filename",
      new File([PNG_HEADER], "wrong.jpg", { type: "image/png" }),
    ],
  ])("refuses %s with 415 before any upload", async (_label, file) => {
    const response = await POST(createUploadRequest(file));
    expect(response.status).toBe(415);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it.each([
    ["PNG", PNG_HEADER, "blob", "image/png", "png"],
    ["JPEG", JPEG_HEADER, "photo.jpeg", "image/jpeg", "jpg"],
    ["GIF", GIF_HEADER, "anim", "image/gif", "gif"],
    ["WebP", WEBP_HEADER, "banner.webp", "image/webp", "webp"],
  ] as const)(
    "accepts verified %s bytes and derives stored extension and MIME type from bytes",
    async (_label, bytes, filename, expectedMime, expectedExt) => {
      const response = await POST(
        createUploadRequest(
          new File([bytes], filename, { type: expectedMime }),
          "template_2",
        ),
      );
      const body = await response.json();
      expect(response.status).toBe(201);
      expect(body.asset.contentType).toBe(expectedMime);
      expect(uploadMock).toHaveBeenCalledWith(
        `email-assets/tenant_1/template_2/uuid-1234.${expectedExt}`,
        expect.any(File),
        expect.objectContaining({ contentType: expectedMime }),
      );
    },
  );
});
