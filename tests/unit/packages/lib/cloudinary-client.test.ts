import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { uploadToCloudinary } from "../../../../packages/lib/cloudinary-client";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

const VALID_SIGNATURE = {
  signature: "sig_123",
  timestamp: 1_700_000_000,
  apiKey: "key_123",
  cloudName: "demo-cloud",
  folder: "updates",
  context: "purpose=avatar",
};

const VALID_UPLOAD = {
  public_id: "updates/photo-1",
  version: 1,
  signature: "resp_sig",
  width: 800,
  height: 600,
  format: "jpg",
  resource_type: "image",
  created_at: "2026-01-01T00:00:00Z",
  bytes: 12_345,
  type: "upload",
  url: "http://res.cloudinary.com/demo-cloud/image/upload/v1/updates/photo-1.jpg",
  secure_url:
    "https://res.cloudinary.com/demo-cloud/image/upload/v1/updates/photo-1.jpg",
  folder: "updates",
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("uploadToCloudinary", () => {
  it("requests a server signature and uploads the file to Cloudinary", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, VALID_SIGNATURE))
      .mockResolvedValueOnce(jsonResponse(200, VALID_UPLOAD));

    const file = new Blob(["image-bytes"], { type: "image/jpeg" });

    const result = await uploadToCloudinary(file, {
      folder: "updates",
      purpose: "avatar",
    });

    expect(result).toEqual(VALID_UPLOAD);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [uploadUrl, uploadInit] = fetchMock.mock.calls[1] ?? [];

    expect(uploadUrl).toBe(
      "https://api.cloudinary.com/v1_1/demo-cloud/image/upload",
    );
    expect(uploadInit?.method).toBe("POST");
    expect(uploadInit?.body).toBeInstanceOf(FormData);
  });

  it("surfaces the server error message when the signature request fails", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(403, { error: "Uploads disabled" }),
    );

    const file = new Blob(["image-bytes"], { type: "image/jpeg" });

    await expect(uploadToCloudinary(file)).rejects.toThrow("Uploads disabled");
  });

  it("falls back to the default message when a signature error body lacks a string error", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: 42 }));

    const file = new Blob(["image-bytes"], { type: "image/jpeg" });

    await expect(uploadToCloudinary(file)).rejects.toThrow(
      "Failed to get Cloudinary signature",
    );
  });

  it("rejects malformed signature payloads before contacting Cloudinary", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { signature: "only" }));

    const file = new Blob(["image-bytes"], { type: "image/jpeg" });

    await expect(uploadToCloudinary(file)).rejects.toThrow(
      "Invalid Cloudinary signature response",
    );
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("surfaces the nested Cloudinary error message when upload fails", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, VALID_SIGNATURE))
      .mockResolvedValueOnce(
        jsonResponse(400, { error: { message: "Invalid image file" } }),
      );

    const file = new Blob(["bad"], { type: "image/jpeg" });

    await expect(uploadToCloudinary(file)).rejects.toThrow(
      "Invalid image file",
    );
  });

  it("rejects malformed Cloudinary upload responses", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, VALID_SIGNATURE))
      .mockResolvedValueOnce(jsonResponse(200, { public_id: "incomplete" }));

    const file = new Blob(["image-bytes"], { type: "image/jpeg" });

    await expect(uploadToCloudinary(file)).rejects.toThrow(
      "Invalid Cloudinary upload response",
    );
  });
});
