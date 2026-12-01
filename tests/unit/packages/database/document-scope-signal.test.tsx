// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AL-2671 N6 PR 1, invariant 5: a page script can no longer read the session
 * cookie, so a tab learns of a sign-in or sign-out in another tab from the
 * opaque tab signal the server sets and clears with it.
 */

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
const SCOPE = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: `/${TENANT}`,
};
const PERSON_B = "00000000-0000-4000-8000-0000000000b2";
const SESSION_COOKIE = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split(".")[0]}-auth-token`;
const SIGNAL = "asym-session";

async function signalOf(userId: string): Promise<string> {
  const { sessionSignalOf } =
    await import("../../../../packages/database/session-cookie");
  return sessionSignalOf(userId);
}

async function signalFor(userId: string | null) {
  document.cookie = `${SIGNAL}=; max-age=0; path=/`;
  if (userId !== null)
    document.cookie = `${SIGNAL}=${await signalOf(userId)}; path=/`;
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
    if (name) document.cookie = `${name}=; max-age=0; path=/`;
  }
  window.history.replaceState(null, "", "/");
});

describe("AL-2671 N6 PR 1, invariant 5: the tab signal says who is signed in", () => {
  it("a script-visible session cookie of another person beside the signal retires nothing: the signal alone is read", async () => {
    await signalFor(SCOPE.userId);
    const json = JSON.stringify({ access_token: "t", user: { id: PERSON_B } });
    document.cookie = `${SESSION_COOKIE}=base64-${Buffer.from(json).toString("base64url")}; path=/`;
    await renderPage();
    returnToTab();
    expect(reloadDocument).not.toHaveBeenCalled();
  });

  it("another tab's sign-in as someone else rewrites the signal, and the tab gives way on return", async () => {
    await signalFor(SCOPE.userId);
    const mod = await renderPage();
    await signalFor(PERSON_B);
    returnToTab();
    expect(mod.getDocumentScope()).toBeNull();
    expect(screen.queryByText("rows of the first organization")).toBeNull();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });

  it("another tab's sign-out clears the signal, and the tab gives way on return", async () => {
    await signalFor(SCOPE.userId);
    await renderPage();
    await signalFor(null);
    returnToTab();
    expect(reloadDocument).toHaveBeenCalledTimes(1);
  });
});
