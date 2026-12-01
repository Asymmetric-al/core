// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

describe("Mission Control's account page (AL-2671 N4)", () => {
  it("offers every staff person their own password change, by the current password, outside the administration pages", async () => {
    const { default: AccountPage, metadata } =
      await import("../../../../apps/admin/app/(app)/account/page");
    const html = renderToStaticMarkup(<AccountPage />);
    expect(metadata).toMatchObject({ title: "Your account" });
    expect(html).toContain("Your account");
    expect(html).toContain('aria-label="Change password"');
    expect(html).toContain("Current password");
    expect(html).toContain('autoComplete="current-password"');
  });
});

describe("Mission Control's account page and the change of sign-in e-mail (AL-2671 N4 2c, ruling D3)", () => {
  it("offers no change of e-mail with the switch off (guard)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    try {
      const { default: AccountPage } =
        await import("../../../../apps/admin/app/(app)/account/page");
      const html = renderToStaticMarkup(<AccountPage />);
      expect(html).not.toContain("Sign-in e-mail");
      expect(html).not.toContain('aria-label="Change sign-in e-mail"');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("offers the change of sign-in e-mail with the switch on", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    try {
      const { default: AccountPage } =
        await import("../../../../apps/admin/app/(app)/account/page");
      const html = renderToStaticMarkup(<AccountPage />);
      expect(html).toContain("Sign-in e-mail");
      expect(html).toContain('aria-label="Change sign-in e-mail"');
      expect(html).toContain('autoComplete="email"');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
