// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reloadDocument = vi.hoisted(() => vi.fn());

vi.mock(
  "../../../../packages/database/document-reload",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reloadDocument,
    loadDocument: vi.fn(),
  }),
);

const TENANT = "00000000-0000-0000-0000-000000000001";
const SIGNAL_A = "session-a-signal-000001";
const SIGNAL_B = "session-b-signal-000002";

const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: `/${TENANT}`,
  sessionSignal: SIGNAL_A,
};

const PERSON_B = "00000000-0000-4000-8000-0000000000b2";
const SESSION_COOKIE = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split(".")[0]}-auth-token`;
const SIGNAL = "asym-session";

function signalFor(value: string | null) {
  document.cookie = `${SIGNAL}=; max-age=0; path=/`;

  if (value !== null) {
    document.cookie = `${SIGNAL}=${value}; path=/`;
  }
}

const fetchMock = vi.fn(async () => Response.json({}));

async function renderPage() {
  vi.resetModules();
  const mod = await import("../../../../packages/database/document-scope");
  render(
    <mod.DocumentScopeProvider scope={SCOPE}>
      <p>rows of the first organization</p>
    </mod.DocumentScopeProvider>,
  );
  expect(screen.getByText("rows of the first organization")).toBeTruthy();

  return mod;
}

function returnToTab() {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

beforeEach(() => {
  reloadDocument.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `${SCOPE.addressPrefix}/care`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  for (const pair of document.cookie.split(";")) {
    const name = pair.trim().split("=")[0];

    if (name) {
      document.cookie = `${name}=; max-age=0; path=/`;
    }
  }

  window.history.replaceState(null, "", "/");
});

describe("AL-2671 N6 PR 1, invariant 5: the tab signal says which session is signed in (D-18, fix round 1, R3: the signal is the session's, and the server hands the page its own)", () => {
  it("a script-visible session cookie of another person beside the signal retires nothing: the signal alone is read", async () => {
    signalFor(SIGNAL_A);
    const json = JSON.stringify({ access_token: "t", user: { id: PERSON_B } });
    document.cookie = `${SESSION_COOKIE}=base64-${Buffer.from(json).toString("base64url")}; path=/`;
    await renderPage();
    returnToTab();
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it("another tab's sign-in as someone else rewrites the signal, and the tab gives way on return", async () => {
    signalFor(SIGNAL_A);
    const mod = await renderPage();
    signalFor(SIGNAL_B);
    returnToTab();
    expect(mod.getDocumentScope()).toBeNull();
    expect(screen.queryByText("rows of the first organization")).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });

  it("another tab's sign-out clears the signal, and the tab gives way on return", async () => {
    signalFor(SIGNAL_A);
    await renderPage();
    signalFor(null);
    returnToTab();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a sign-out in another tab", null],
    ["a sign-in as another session in another tab", SIGNAL_B],
  ])(
    "addendum 1, A4: after %s before this page hydrated, the page rendered for a signed-in session retires at once, with no return to the tab",
    async (_label, signal) => {
      signalFor(signal);
      vi.resetModules();
      const mod = await import("../../../../packages/database/document-scope");
      render(
        <mod.DocumentScopeProvider scope={SCOPE}>
          <p>rows of the first organization</p>
        </mod.DocumentScopeProvider>,
      );
      expect(mod.getDocumentScope()).toBeNull();
      expect(screen.queryByText("rows of the first organization")).toBeNull();
      expect(reloadDocument).toHaveBeenCalledTimes(1);
    },
  );

  it("a sign-in by another session between the server's render and hydration retires the page: the cookie no longer carries the server's signal (D-18, addendum 1, A4: at once, before any return to the tab)", async () => {
    signalFor(SIGNAL_B);
    vi.resetModules();
    const mod = await import("../../../../packages/database/document-scope");
    render(
      <mod.DocumentScopeProvider scope={SCOPE}>
        <p>rows of the first organization</p>
      </mod.DocumentScopeProvider>,
    );
    expect(mod.getDocumentScope()).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });
});
