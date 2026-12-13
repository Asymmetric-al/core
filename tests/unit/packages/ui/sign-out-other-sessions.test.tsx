/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ ownApiFetch: vi.fn() }));

vi.mock("@asym/database/own-api", () => ({ ownApiFetch: api.ownApiFetch }));

const scope = vi.hoisted(() => ({ kind: "unscoped" as string }));

vi.mock("@asym/database/document-scope", () => ({
  readDocumentScopeForSend: () => ({ kind: scope.kind }),
}));

import { SignOutOtherSessions } from "../../../../packages/ui/components/auth/sign-out-other-sessions";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  scope.kind = "unscoped";
});

describe("SignOutOtherSessions", () => {
  // Last read of the first release, L4: Auth traffic does not pass the
  // request wrappers, so on a page rendered for one person, after another
  // signed in, the click would end the second person's other sessions. The
  // document's one read (L1) says the scope is retired: nothing is sent.
  it("ends no session from a page whose scope is retired, and says to reload", async () => {
    scope.kind = "retired";
    render(<SignOutOtherSessions />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Reload the page",
    );
    expect(api.ownApiFetch).not.toHaveBeenCalled();
  });

  it("signs out every other session and keeps this one (D-18, AL-2671 N6 PR 1: through Core's /api/auth/other-sessions on the page's own cookie)", async () => {
    api.ownApiFetch.mockResolvedValue(new Response(null, { status: 200 }));
    render(<SignOutOtherSessions />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    await waitFor(() =>
      expect(api.ownApiFetch).toHaveBeenCalledWith("/api/auth/other-sessions", {
        method: "POST",
      }),
    );
    expect((await screen.findByRole("status")).textContent).toContain(
      "You’re signed out everywhere else.",
    );
  });

  it("says so when it couldn't sign the other devices out (D-18, AL-2671 N6 PR 1: through Core's /api/auth/other-sessions on the page's own cookie)", async () => {
    api.ownApiFetch.mockResolvedValue(new Response(null, { status: 503 }));
    render(<SignOutOtherSessions />);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Other devices couldn’t be signed out. Try again.",
    );
  });

  it("keeps focus on the button while it works and ignores repeat presses", async () => {
    let finish!: (value: Response) => void;
    api.ownApiFetch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(<SignOutOtherSessions />);

    const button = screen.getByRole("button", {
      name: "Sign out other devices",
    });

    button.focus();
    fireEvent.click(button);

    const pending = await screen.findByRole("button", {
      name: "Signing out…",
    });

    expect(pending).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(api.ownApiFetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish(new Response(null, { status: 200 }));
    });
    expect(screen.getByRole("button", { name: "Sign out other devices" })).toBe(
      button,
    );
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(button);
  });
});
