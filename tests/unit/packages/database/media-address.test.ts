import { afterEach, describe, expect, it, vi } from "vitest";

import {
  careImageSource,
  custodyImagePath,
  custodyImageSource,
} from "../../../../packages/database/media-address";

const ID = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
const TENANT = "11111111-1111-4111-8111-111111111111";
const AUTHOR = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("WP7 2a: an update image's custody address", () => {
  it("is known with or without an app's base path or a bounded variant, and nothing else is", () => {
    expect(custodyImagePath(`/api/media/${ID}`)).toBe(`/api/media/${ID}`);
    expect(custodyImagePath(`/missionary/api/media/${ID.toUpperCase()}`)).toBe(
      `/api/media/${ID}`,
    );
    expect(custodyImagePath(`/admin/api/media/${ID}?variant=w960`)).toBe(
      `/api/media/${ID}?variant=w960`,
    );
    expect(custodyImagePath(`/api/media/${ID}?variant=`)).toBe(
      `/api/media/${ID}`,
    );
    expect(custodyImagePath(`/admin/api/media/${ID}?variant=`)).toBe(
      `/api/media/${ID}`,
    );
    expect(
      custodyImagePath(`/missionary/api/media/${ID.toUpperCase()}?variant=`),
    ).toBe(`/api/media/${ID}`);

    for (const other of [
      "https://images.unsplash.com/photo-1",
      `https://example.test/api/media/${ID}`,
      `/api/media/${ID}?variant=original`,
      `/api/media/${ID}?`,
      `/api/media/${ID}/x`,
      `/donor/api/media/${ID}`,
      "/api/media/not-an-id",
      "data:image/png;base64,AAAA",
      7,
      null,
    ]) {
      expect(custodyImagePath(other), String(other)).toBeNull();
    }
  });

  it("is served by each app at its own base path and normalizes empty variant queries", () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    expect(custodyImageSource(`/api/media/${ID}`)).toBe(
      `/missionary/api/media/${ID}`,
    );
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    expect(custodyImageSource(`/api/media/${ID}?variant=`)).toBe(
      `/admin/api/media/${ID}`,
    );
    expect(
      custodyImageSource("https://images.unsplash.com/photo-1"),
    ).toBeNull();
  });

  it("permits only custody paths or project-origin legacy document-uploads editor URLs for care images", () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projalpha123.supabase.co");

    expect(careImageSource(`/api/media/${ID}`)).toBe(`/admin/api/media/${ID}`);
    const legacy = `https://projalpha123.supabase.co/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${ID}.png`;
    expect(careImageSource(legacy)).toBe(legacy);
    const mixedCaseLegacy = `https://projalpha123.supabase.co/storage/v1/object/PUBLIC/Document-Uploads/editor/${TENANT}/${AUTHOR}/${ID}.webp`;
    expect(careImageSource(mixedCaseLegacy)).toBe(mixedCaseLegacy);

    for (const blocked of [
      "https://evil.example/pixel",
      `https://other.supabase.co/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${ID}.png`,
      `https://projalpha123.supabase.co/storage/v1/object/public/other-bucket/editor/${TENANT}/${AUTHOR}/${ID}.png`,
      `https://projalpha123.supabase.co/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${ID}.png?token=1`,
      `https://user:pass@projalpha123.supabase.co/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${ID}.png`,
      `https://projalpha123.supabase.co/storage/v1/object/public/document-uploads/editor/../../profiles/a.png`,
      "data:image/png;base64,AAAA",
      // oxlint-disable-next-line no-script-url -- AL-2728: A script URL is never an allowed care image source.
      "javascript:alert(1)",
    ]) {
      expect(careImageSource(blocked), blocked).toBeNull();
    }

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(careImageSource(legacy)).toBeNull();
    expect(careImageSource(`/api/media/${ID}`)).toBe(`/admin/api/media/${ID}`);
  });
});
