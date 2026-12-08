import { afterEach, describe, expect, it, vi } from "vitest";

import {
  custodyImagePath,
  custodyImageSource,
} from "../../../../packages/database/media-address";

const ID = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";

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
    ])
      expect(custodyImagePath(other), String(other)).toBeNull();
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
});
