import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MISSIONARY_SETTINGS_HEADER_VT_NAME,
  crmRecordAvatarTransitionName,
  crmRecordTitleTransitionName,
  workerHeroImageTransitionName,
  workerTitleTransitionName,
} from "../../../../packages/lib/view-transitions/names";

describe("view-transitions/names", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("builds stable worker transition names from ids", () => {
    expect(workerHeroImageTransitionName("w-1")).toBe("worker-hero:w-1");
    expect(workerTitleTransitionName("w-1")).toBe("worker-title:w-1");
  });

  it("builds stable CRM record transition names from ids", () => {
    expect(crmRecordTitleTransitionName("r-99")).toBe("crm-record-title:r-99");
    expect(crmRecordAvatarTransitionName("r-99")).toBe(
      "crm-record-avatar:r-99",
    );
  });

  it("exposes fixed settings name constants", () => {
    expect(MISSIONARY_SETTINGS_HEADER_VT_NAME).toBe(
      "missionary-settings-header",
    );
  });

  it("treats string false as disabled when SKIP_ENV_VALIDATION bypasses env coercion", async () => {
    vi.resetModules();
    vi.stubEnv("SKIP_ENV_VALIDATION", "1");
    vi.stubEnv("NEXT_PUBLIC_VIEW_TRANSITIONS_ENABLED", "false");

    const { isViewTransitionsFeatureEnabled } =
      await import("../../../../packages/lib/view-transitions/flags");

    expect(isViewTransitionsFeatureEnabled()).toBe(false);
  });
});
