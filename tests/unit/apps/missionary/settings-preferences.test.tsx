// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import SettingsPage from "../../../../apps/missionary/app/settings/page-client";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ user: null })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("distinguishes an account lookup in progress from an unavailable sign-in email", async () => {
  render(<SettingsPage />);
  expect(screen.getByText("Loading…")).toBeTruthy();
  await screen.findByText("Unavailable");
  expect(screen.queryByText("Loading…")).toBeNull();
});

test.each([
  ["new@example.test", "new@example.test"],
  [null, "Unavailable"],
])(
  "shows the session login %s even with an older profile",
  async (email, expected) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        user: { id: "user-1", email },
        profile: {
          id: "profile-1",
          user_id: "user-1",
          first_name: "Jordan",
          last_name: "Hale",
          display_name: "Jordan Hale",
          email: "old@example.test",
          avatar_url: null,
        },
      }),
    );

    render(<SettingsPage />);
    await screen.findByText(expected);
    expect(screen.queryByText("old@example.test")).toBeNull();
  },
);

test("offers only settings that really work", () => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  render(<SettingsPage />);

  // Real: the sign-in email, a password change, ending other sessions.
  expect(screen.getByRole("heading", { name: "Account" })).toBeTruthy();
  // Shown as text: only the organization can change it.
  expect(screen.getByRole("group", { name: "Sign-in email" })).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Sign-in email" })).toBeNull();
  expect(screen.getByRole("form", { name: "Change password" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Sign out other devices" }),
  ).toBeTruthy();

  // Gone: the preview notice and every control that saved nothing.
  expect(screen.queryByText(/aren't saved yet|aren’t saved yet/i)).toBeNull();
  expect(screen.queryByText(/not available/i)).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByText(/two-factor/i)).toBeNull();
  expect(screen.queryByText(/mailchimp|zapier|developer mode/i)).toBeNull();
  expect(screen.queryByText(/contact our support/i)).toBeNull();
});

test.each([
  ["on", "1"],
  ["off", ""],
])(
  "offers the change of sign-in email with the switch %s (AL-2671 N4 2c, ruling D3)",
  (_mode, value) => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

    try {
      render(<SettingsPage />);
      const email = screen.getByRole("group", { name: "Sign-in email" });
      expect(email.textContent).toContain("Change it below.");
      expect(email.textContent).not.toContain("administrator can change it");
      expect(
        screen.getByRole("form", { name: "Change sign-in email" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("heading", { name: "Sign-in email" }),
      ).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
