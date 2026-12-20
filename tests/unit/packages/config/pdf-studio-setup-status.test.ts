import { afterEach, describe, expect, it, vi } from "vitest";

describe("PDF Studio setup status", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function setupStatus(whiteLabel: boolean) {
    vi.resetModules();
    vi.stubEnv("SKIP_ENV_VALIDATION", "");
    vi.stubEnv("NEXT_PUBLIC_UNLAYER_PROJECT_ID", "123456");
    vi.stubEnv("NEXT_PUBLIC_UNLAYER_WHITE_LABEL", String(whiteLabel));

    const { getPDFStudioSetupStatus } =
      await import("../../../../packages/config/pdf-studio");

    return getPDFStudioSetupStatus();
  }

  it("says a configured account still exports with the editor's branding until white-label is on", async () => {
    const status = await setupStatus(false);

    expect(status.status).toBe("configured");
    expect(status.message).toBe(
      "PDF Studio is configured. Exports keep the Unlayer editor's branding until white-label is enabled.",
    );
  });

  it("does not mention branding once white-label is enabled", async () => {
    const status = await setupStatus(true);

    expect(status.status).toBe("white_label");
    expect(status.message).not.toMatch(/branding/i);
  });
});
