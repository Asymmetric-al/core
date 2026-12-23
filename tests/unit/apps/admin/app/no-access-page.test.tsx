// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import NoAccessPage from "../../../../../apps/admin/app/(auth)/no-access/page";
import { renderSettled } from "../../render-settled";

const signOut = vi.fn<typeof fetch>();

beforeEach(() => {
  signOut.mockReset();
  vi.stubGlobal("fetch", signOut);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("draws both exits as buttons, not plain text links", () => {
  render(<NoAccessPage />);

  expect(screen.getByRole("heading", { name: "No access" })).toBeTruthy();
  const home = screen.getByRole("link", { name: "Go to home" });
  expect(home.getAttribute("href")).toBe("/");
  // Button styling comes from the shared button variants.
  expect(home.getAttribute("data-slot")).toBe("button-link");
  expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();
  expect(signOut).not.toHaveBeenCalled();
});

test("makes switching account the primary exit, since home rejects the same roles", () => {
  render(<NoAccessPage />);

  // The edge proxy sends a rejected role from "/" straight back here, so
  // "Go to home" only helps someone blocked from a single page (Eve). It
  // stays available but secondary, after the primary action.
  const switchAccount = screen.getByRole("button", { name: "Switch account" });
  const home = screen.getByRole("link", { name: "Go to home" });
  expect(switchAccount.getAttribute("data-variant")).toBe("default");
  expect(home.getAttribute("data-variant")).toBe("outline");
  expect(
    switchAccount.compareDocumentPosition(home) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("explains both exits without assuming the visitor is signed in", () => {
  render(<NoAccessPage />);

  const message = screen.getByRole("main").textContent;
  expect(message).not.toContain("Your account does not have permission");
  expect(message).toContain("Use “Switch account” to sign in");
  expect(message).toContain(
    "try Home if you already have access to Mission Control",
  );
});

test("signs out to switch account, since /login sends a signed-in user back", async () => {
  signOut.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await renderSettled(<NoAccessPage />);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
  });

  expect(signOut).toHaveBeenCalledExactlyOnceWith(
    "/api/auth/signout",
    expect.objectContaining({ method: "POST" }),
  );
  expect(screen.queryByRole("link", { name: "Switch account" })).toBeNull();
});

test("reports a failed sign-out and lets the person try again", async () => {
  signOut.mockResolvedValueOnce(
    Response.json({ error: "Could not sign out. Try again." }, { status: 500 }),
  );
  await renderSettled(<NoAccessPage />);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
  });

  expect(screen.getByRole("alert").textContent).toBe(
    "Could not sign out. Try again.",
  );
  const retry = screen.getByRole("button", { name: "Switch account" });
  expect(retry.getAttribute("aria-describedby")).toBeTruthy();
});
