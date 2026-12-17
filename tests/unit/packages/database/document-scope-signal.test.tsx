// @vitest-environment jsdom
import type { JSDOM } from "jsdom";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

declare const jsdom: JSDOM;

const reloadDocument = vi.fn();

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
const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

assert.isDefined(projectUrl);

const SESSION_COOKIE = `sb-${new URL(projectUrl).hostname.split(".")[0]}-auth-token`;
const SIGNAL = "asym-session";

function signalFor(value: string | null) {
  jsdom.cookieJar.setCookieSync(`${SIGNAL}=; max-age=0; path=/`, document.URL);

  if (value !== null) {
    jsdom.cookieJar.setCookieSync(`${SIGNAL}=${value}; path=/`, document.URL);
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
  vi.stubGlobal("location", {
    origin: document.location.origin,
    protocol: document.location.protocol,
    host: document.location.host,
    hostname: document.location.hostname,
    search: document.location.search,
    hash: document.location.hash,
    get href() {
      return document.location.href;
    },
    get pathname() {
      return document.location.pathname;
    },
    reload: reloadDocument,
  });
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
      jsdom.cookieJar.setCookieSync(
        `${name}=; max-age=0; path=/`,
        document.URL,
      );
    }
  }

  window.history.replaceState(null, "", "/");
});

describe("AL-2671 N6 PR 1, invariant 5: the tab signal says which session is signed in (D-18, fix round 1, R3: the signal is the session's, and the server hands the page its own)", () => {
  it("a script-visible session cookie of another person beside the signal retires nothing: the signal alone is read", async () => {
    signalFor(SIGNAL_A);
    const json = JSON.stringify({ access_token: "t", user: { id: PERSON_B } });
    jsdom.cookieJar.setCookieSync(
      `${SESSION_COOKIE}=base64-${Buffer.from(json).toString("base64url")}; path=/`,
      document.URL,
    );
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
    expect(reloadDocument).toHaveBeenCalledOnce();
  });

  it("another tab's sign-out clears the signal, and the tab gives way on return", async () => {
    signalFor(SIGNAL_A);
    await renderPage();
    signalFor(null);
    returnToTab();
    expect(reloadDocument).toHaveBeenCalledOnce();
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
      expect(reloadDocument).toHaveBeenCalledOnce();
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
    expect(reloadDocument).toHaveBeenCalledOnce();
  });
});
