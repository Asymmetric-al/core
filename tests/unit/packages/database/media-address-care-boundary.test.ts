import { afterEach, describe, expect, it, vi } from "vitest";

import {
  careImageSource,
  legacyCareImageSource,
} from "../../../../packages/database/media-address";

const ID = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
const TENANT = "11111111-1111-4111-8111-111111111111";
const AUTHOR = "22222222-2222-4222-8222-222222222222";
const PROJECT = "https://projalpha123.supabase.co";
const CUSTODY = `/api/media/${ID}`;
const LEGACY = `${PROJECT}/storage/v1/object/public/document-uploads/editor/${TENANT}/${AUTHOR}/${ID}.png`;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a care image is read from one string address", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["zero", 0],
    ["true", true],
    ["a one-item list holding the custody path", [CUSTODY]],
    ["a one-item list holding the legacy address", [LEGACY]],
    ["an object holding the legacy address", { src: LEGACY }],
    ["a URL object for the legacy address", new URL(LEGACY)],
  ])("gives no care image for %s", (_label, input) => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", PROJECT);

    expect(careImageSource(input)).toBeNull();
  });

  it("passes a string address to the custody check first and then to the legacy check", () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", PROJECT);

    expect(careImageSource(CUSTODY)).toBe(`/admin${CUSTODY}`);
    expect(careImageSource(LEGACY)).toBe(LEGACY);
    expect(careImageSource(`${LEGACY}#fragment`)).toBeNull();
  });

  it("admits a legacy address only on the configured project origin", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", PROJECT);

    expect(legacyCareImageSource(LEGACY)).toBe(LEGACY);
    expect(legacyCareImageSource(CUSTODY)).toBeNull();
    expect(legacyCareImageSource(`${LEGACY}?token=1`)).toBeNull();
    expect(
      legacyCareImageSource(
        LEGACY.replace(PROJECT, "https://other.supabase.co"),
      ),
    ).toBeNull();

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");

    expect(legacyCareImageSource(LEGACY)).toBeNull();
  });
});
