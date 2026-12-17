// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const answer = vi.fn<() => Promise<Response>>();

const transport = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input !== "/api/auth/other-sessions" || init?.method !== "POST") {
      throw new Error("Unexpected other-sessions request");
    }

    return await answer();
  },
);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (transport.mock.calls.length !== answer.mock.calls.length) {
    throw new Error("Unexpected other-sessions request");
  }

  answer.mockReset();
});

async function showSessions(retired = false) {
  const { SignOutOtherSessions } =
    await import("../../../../packages/ui/components/auth/sign-out-other-sessions");

  if (retired) {
    const { DocumentScopeProvider, retireDocumentScope } =
      await import("../../../../packages/database/document-scope");

    vi.stubGlobal(
      "location",
      Object.assign(new URL(window.location.href), { reload: vi.fn() }),
    );

    const page = render(
      <DocumentScopeProvider
        scope={{
          userId: "user-one",
          tenantId: "tenant-one",
          assignmentId: "assignment-one",
          addressPrefix: "/tenant-one",
        }}
      >
        <span />
      </DocumentScopeProvider>,
    );

    page.unmount();
    retireDocumentScope();
  }

  render(<SignOutOtherSessions />);
}

describe("SignOutOtherSessions", () => {
  // Last read of the first release, L4: Auth traffic does not pass the
  // request wrappers, so on a page rendered for one person, after another
  // signed in, the click would end the second person's other sessions. The
  // document's one read (L1) says the scope is retired: nothing is sent.
  it("ends no session from a page whose scope is retired, and says to reload", async () => {
    await showSessions(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Reload the page",
    );
    expect(transport).not.toHaveBeenCalled();
  });

  it("signs out every other session and keeps this one (D-18, AL-2671 N6 PR 1: through Core's /api/auth/other-sessions on the page's own cookie)", async () => {
    answer.mockResolvedValue(new Response(null, { status: 200 }));
    await showSessions();
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    await waitFor(() =>
      expect(transport).toHaveBeenCalledWith("/api/auth/other-sessions", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: new Headers(),
      }),
    );
    expect((await screen.findByRole("status")).textContent).toContain(
      "You’re signed out everywhere else.",
    );
  });

  it("says so when it couldn't sign the other devices out (D-18, AL-2671 N6 PR 1: through Core's /api/auth/other-sessions on the page's own cookie)", async () => {
    answer.mockResolvedValue(new Response(null, { status: 503 }));
    await showSessions();
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out other devices" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Other devices couldn’t be signed out. Try again.",
    );
  });

  it("keeps focus on the button while it works and ignores repeat presses", async () => {
    let finish!: (value: Response) => void;
    answer.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await showSessions();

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
    expect(transport).toHaveBeenCalledOnce();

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
