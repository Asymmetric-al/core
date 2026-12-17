// @vitest-environment jsdom

import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { browserSessionCookiePolicy } from "../../../../../packages/database/session-cookie";
import { DOCUMENT_RELOAD_CLAIM_KEYS } from "../../../../../packages/database/document-reload-claim";
import type { PropsWithChildren } from "react";

/**
 * Council on the joined release, JB1 (a): Mission Control's client context
 * must not keep the person it was rendered for when the browser's session
 * becomes someone else's (another tab signed in as another person). It drops
 * that person and retires the document's scope, which reloads the document
 * once through the shared bounded claim (JB2).
 */

const failures: unknown[] = [];
let session = Promise.withResolvers<Response>();

const FIRST = "00000000-0000-4000-9000-0000000000a1";
const SECOND = "00000000-0000-4000-9000-0000000000b2";

async function renderMissionControl(bindDocument = true) {
  const { createMCBootstrapState } =
    await import("../../../../../packages/lib/mission-control/bootstrap");

  const { MCProvider, useMC } =
    await import("../../../../../packages/lib/mission-control/context");

  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../../packages/database/document-scope");

  const writes = vi.spyOn(Storage.prototype, "setItem");

  const claims = () =>
    writes.mock.calls.filter(
      ([key]) => key === DOCUMENT_RELOAD_CLAIM_KEYS.refused,
    );

  if (bindDocument) {
    const { claimDocumentReload } =
      await import("../../../../../packages/database/document-reload-claim");

    assert.isTrue(claimDocumentReload("refused"));
    writes.mockClear();
    const addedToWindow = vi.spyOn(window, "addEventListener");
    const addedToDocument = vi.spyOn(document, "addEventListener");
    render(<SessionDocument signal={null}>{null}</SessionDocument>);

    const watchers = addedToWindow.mock.calls.filter(
      ([type]) => type === "focus" || type === "pageshow",
    );

    const visibility = addedToDocument.mock.calls.filter(
      ([type]) => type === "visibilitychange",
    );

    addedToWindow.mockRestore();
    addedToDocument.mockRestore();
    onTestFinished(() => {
      for (const [type, listener, options] of watchers) {
        window.removeEventListener(type, listener, options);
      }

      for (const [type, listener, options] of visibility) {
        document.removeEventListener(type, listener, options);
      }
    });
  }

  const initialState = createMCBootstrapState({
    userId: FIRST,
    tenantId: "00000000-0000-0000-0000-000000000001",
    email: "first@example.test",
    firstName: "First",
    lastName: "Person",
    role: "admin",
    capabilities: ["care.access", "people.manage_members"],
    canManageMembers: true,
    currentMembershipId: "00000000-0000-4000-9000-0000000000m1",
    tenant: null,
  });

  const wrapper = ({ children }: PropsWithChildren) => (
    <MCProvider initialState={initialState}>{children}</MCProvider>
  );

  const hook = renderHook(() => useMC(), { wrapper });

  return { ...hook, claims, readDocumentScopeForSend };
}

async function publishState(user: { id: string } | null) {
  await act(async () => {
    session.resolve(
      user
        ? Response.json({ user: { ...user, email: null } })
        : Response.json({ user: null }, { status: 401 }),
    );
    await session.promise;
  });
}

function signalName() {
  const policy = browserSessionCookiePolicy();

  if (!policy) {
    throw new Error("Missing session cookie policy");
  }

  return policy.signalName;
}

beforeEach(() => {
  vi.resetModules();
  session = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request =
          input instanceof Request
            ? input
            : new Request(new URL(input, window.location.href), init);

        assert.equal(
          request.url,
          new URL("/api/auth/session", window.location.href).href,
        );
        assert.equal(request.method, "GET");

        return await session.promise;
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.removeItem(DOCUMENT_RELOAD_CLAIM_KEYS.refused);
  assert.deepEqual(failures.splice(0), []);
});

describe("Mission Control when the session's person changes", () => {
  it("keeps the person while the session is theirs", async () => {
    const { result, claims, readDocumentScopeForSend } =
      await renderMissionControl();

    await publishState({ id: FIRST });

    expect(result.current.user?.id).toBe(FIRST);
    expect(result.current.capabilities).toEqual([
      "care.access",
      "people.manage_members",
    ]);
    expect(result.current.canManageMembers).toBe(true);
    expect(result.current.currentMembershipId).toBe(
      "00000000-0000-4000-9000-0000000000m1",
    );
    expect(readDocumentScopeForSend().kind).toBe("unscoped");
    expect(claims()).toHaveLength(0);
  });

  it("drops the first person, clears capabilities, and retires the document's scope when another person's session arrives", async () => {
    const { result, claims, readDocumentScopeForSend } =
      await renderMissionControl();

    expect(result.current.user?.id).toBe(FIRST);

    await publishState({ id: SECOND });

    expect(result.current.user).toBeNull();
    expect(result.current.capabilities).toEqual([]);
    expect(result.current.canManageMembers).toBe(false);
    expect(result.current.currentMembershipId).toBeNull();
    expect(readDocumentScopeForSend().kind).toBe("retired");
    expect(claims()).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe(
      "This page could not load again.",
    );
  });

  it("clears capabilities when an active browser session signs out", async () => {
    const { result } = await renderMissionControl(false);

    await publishState({ id: FIRST });
    expect(result.current.capabilities).toEqual([
      "care.access",
      "people.manage_members",
    ]);

    session = Promise.withResolvers<Response>();
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      `${signalName()}=signed-out`,
    );
    window.dispatchEvent(new Event("focus"));
    await publishState(null);

    expect(result.current.user).toBeNull();
    expect(result.current.capabilities).toEqual([]);
    expect(result.current.canManageMembers).toBe(false);
    expect(result.current.currentMembershipId).toBeNull();
  });

  it("preserves server-bootstrapped capabilities when no browser session existed (httpOnly E2E bypass)", async () => {
    const { result } = await renderMissionControl(false);

    await publishState(null);

    expect(result.current.user).toBeNull();
    expect(result.current.capabilities).toEqual([
      "care.access",
      "people.manage_members",
    ]);
    expect(result.current.canManageMembers).toBe(true);
    expect(result.current.currentMembershipId).toBe(
      "00000000-0000-4000-9000-0000000000m1",
    );
  });
});
