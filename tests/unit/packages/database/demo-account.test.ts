import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEMO_AVAILABILITY_FALLBACK,
  fetchDemoAvailability,
} from "@asym/database/hooks";

describe("fetchDemoAvailability", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("coerces missing flags to false on partial availableRoles payloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ availableRoles: { missionary: true } }),
      ),
    );

    await expect(fetchDemoAvailability()).resolves.toEqual({
      admin: false,
      missionary: true,
      donor: false,
    });
  });

  it("prefers partial roles over availableRoles without falling through", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          roles: { admin: true },
          availableRoles: { admin: false, missionary: true, donor: true },
        }),
      ),
    );

    await expect(fetchDemoAvailability()).resolves.toEqual({
      admin: true,
      missionary: false,
      donor: false,
    });
  });

  it("falls back to all false when both role maps are absent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({})),
    );

    await expect(fetchDemoAvailability()).resolves.toEqual(
      DEMO_AVAILABILITY_FALLBACK,
    );
  });
});
