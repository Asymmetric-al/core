// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";

import NoAccessPage from "../../../../apps/missionary/app/no-access/page";

import { readFileSync } from "node:fs";
import { registerClientSessionCleanup } from "@asym/auth/client-session";
import { observeDocumentLoads } from "../donor/donor-policy-navigation-fixture";
import { renderSettled } from "../render-settled";

const session = { signOut: vi.fn<() => Promise<Response>>() };
const unexpected: string[] = [];

function deferred<T>() {
  return Promise.withResolvers<T>();
}

beforeEach(() => {
  session.signOut.mockReset();
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/auth/signout" && init?.method === "POST") {
      try {
        const answer = await session.signOut();

        if (answer instanceof Response) {
          return answer;
        }
      } catch (error) {
        unexpected.push("Unexpected signout rejection");
        throw error;
      }
    }

    unexpected.push(`${init?.method} ${path}`);
    throw new Error("Unexpected signout request");
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

test("offers explicit account switching without signing out on mount", () => {
  render(<NoAccessPage />);

  expect(screen.getByRole("heading", { name: "No access" })).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Go to home" }).getAttribute("href"),
  ).toBe("/");
  expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Switch account" })).toBeNull();
  expect(session.signOut).not.toHaveBeenCalled();
});

test("makes switching account the primary exit, since home refuses a person with no missionary row", () => {
  render(<NoAccessPage />);

  const switchAccount = screen.getByRole("button", { name: "Switch account" });
  const home = screen.getByRole("link", { name: "Go to home" });
  expect(switchAccount.getAttribute("data-variant")).toBe("default");
  expect(home.getAttribute("data-variant")).toBe("outline");
  expect(home.getAttribute("data-slot")).toBe("button-link");
  expect(
    switchAccount.compareDocumentPosition(home) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("explains both exits without assuming a session or calling the workspace a portal", () => {
  render(<NoAccessPage />);

  const message = screen.getByRole("main").textContent;
  expect(message).not.toContain("Your account does not have permission");
  expect(message).not.toContain("portal");
  expect(message).toContain("Use “Switch account” to sign in");
  expect(message).toContain(
    "try Home if you already have access to the Missionary Dashboard",
  );
});

test("keeps the exit pending, reports failure, and allows a retry", async () => {
  const first = deferred<Response>();
  const retry = deferred<Response>();
  session.signOut.mockReturnValueOnce(first.promise);
  session.signOut.mockReturnValueOnce(retry.promise);
  await renderSettled(<NoAccessPage />);

  const button = screen.getByRole("button", { name: "Switch account" });
  button.focus();
  fireEvent.click(button);

  const pending = screen.getByRole("button", { name: "Signing out…" });
  expect(screen.getByRole("status").textContent).toBe("Signing out…");
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(pending);
  fireEvent.click(pending);
  expect(session.signOut).toHaveBeenCalledOnce();

  await act(async () => {
    first.resolve(
      Response.json(
        { error: "Unable to sign out. Try again." },
        { status: 503 },
      ),
    );
  });

  const alert = screen.getByRole("alert");
  expect(screen.getByRole("status").textContent).toBe("");
  expect(alert.textContent).toBe("Unable to sign out. Try again.");
  const available = screen.getByRole("button", { name: "Switch account" });
  expect(available.getAttribute("aria-describedby")).toBe(alert.id);
  expect(available.getAttribute("aria-disabled")).not.toBe("true");
  expect(screen.queryByRole("link", { name: "Switch account" })).toBeNull();

  fireEvent.click(available);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Signing out…" })).toBeTruthy();
  expect(session.signOut).toHaveBeenCalledTimes(2);
  const { loadDocument } = observeDocumentLoads();
  await act(async () => {
    retry.resolve(Response.json({ ok: true }));
  });
  expect(loadDocument).toHaveBeenCalledExactlyOnceWith(
    "/login?reason=signed_out",
    {
      replace: false,
    },
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

test("leaves successful redirect and session cleanup with the existing operation", async () => {
  const success = deferred<Response>();
  session.signOut.mockReturnValueOnce(success.promise);
  const cleaned = vi.fn<() => void>();
  const unregister = registerClientSessionCleanup(() => cleaned);
  await renderSettled(<NoAccessPage />);

  fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

  const operation = readFileSync(
    "packages/ui/components/auth/SwitchAccountButton.tsx",
    "utf-8",
  );

  expect(operation.match(/\bsignOutClientSession\s*\([^)]*\)/g)).toEqual([
    "signOutClientSession({ notify: setError })",
  ]);
  const { loadDocument } = observeDocumentLoads();

  try {
    expect(cleaned).not.toHaveBeenCalled();
    await act(async () => {
      success.resolve(Response.json({ ok: true }));
    });
    expect(cleaned).toHaveBeenCalledOnce();
    expect(loadDocument).toHaveBeenCalledExactlyOnceWith(
      "/login?reason=signed_out",
      {
        replace: false,
      },
    );
  } finally {
    unregister();
  }

  expect(session.signOut).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();
});
