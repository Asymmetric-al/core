// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

describe("Mission Control's account page (AL-2671 N4)", () => {
  it("keeps the current password and validation local to each change", async () => {
    const { default: AccountPage } =
      await import("../../../../apps/admin/app/(app)/account/page");

    render(<AccountPage />);

    const email = within(
      screen.getByRole("form", { name: "Change sign-in email" }),
    );

    const password = within(
      screen.getByRole("form", { name: "Change password" }),
    );

    const emailProof = email.getByLabelText("Current password");
    const passwordProof = password.getByLabelText("Current password");

    fireEvent.change(emailProof, { target: { value: "fixture" } });
    fireEvent.click(password.getByRole("button", { name: "Change password" }));
    expect(document.activeElement).toBe(passwordProof);
    expect(password.getByText("Enter your current password.")).toBeTruthy();
    expect(email.queryByText("Enter your current password.")).toBeNull();
    expect(email.getByDisplayValue("fixture")).toBe(emailProof);
  });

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

describe("Mission Control's account page and the change of sign-in email (AL-2671 N4 2c, ruling D3)", () => {
  it.each([
    ["on", "1"],
    ["off", ""],
  ])(
    "offers the change of sign-in email with the switch %s",
    async (_mode, value) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

      try {
        const { default: AccountPage } =
          await import("../../../../apps/admin/app/(app)/account/page");

        const html = renderToStaticMarkup(<AccountPage />);
        expect(html).toContain("Sign-in email");
        expect(html).toContain('aria-label="Change sign-in email"');
        expect(html).toContain('autoComplete="email"');
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});
