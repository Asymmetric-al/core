// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

type Grants =
  typeof import("../../../../../../apps/admin/features/mission-control/grant-identity");

type Session = typeof import("../../../../../../packages/auth/client-session");

let pressGrant: Grants["pressGrant"];
let UnresolvedGrantsGuard: Grants["UnresolvedGrantsGuard"];
let useUnresolvedGrants: Grants["useUnresolvedGrants"];
let runSessionChangeCleanups: Session["runSessionChangeCleanups"];
let runSessionEndCleanups: Session["runSessionEndCleanups"];
let signOutClientSession: Session["signOutClientSession"];
let retireDocumentScope: typeof import("@asym/database/document-scope").retireDocumentScope;
const originalAddress = window.location.href;

async function signIn(userId: string, tenantId: string) {
  cleanup();
  vi.resetModules();

  const scope = {
    addressPrefix: `/${tenantId}`,
    assignmentId: `${userId}-in-${tenantId}`,
    tenantId,
    userId,
  };

  window.history.replaceState(null, "", scope.addressPrefix);
  const documentScope = await import("@asym/database/document-scope");
  retireDocumentScope = documentScope.retireDocumentScope;
  const { DocumentScopeProvider } = documentScope;
  ({ pressGrant, UnresolvedGrantsGuard, useUnresolvedGrants } =
    await import("../../../../../../apps/admin/features/mission-control/grant-identity"));
  ({ runSessionChangeCleanups, runSessionEndCleanups, signOutClientSession } =
    await import("../../../../../../packages/auth/client-session"));
  render(
    <DocumentScopeProvider scope={scope}>{null}</DocumentScopeProvider>,
  ).unmount();
  expect(documentScope.getDocumentScope()).toMatchObject(scope);
}

type Body = {
  action: "override_budget";
  additionalRequests: number;
  expiresAt: string;
  overrideId: string;
  reason: string;
  scopeId: string;
  scopeType: string;
};

const SCOPE = { scopeId: "agent", scopeType: "role" };

function asking(
  reason: string,
  additionalRequests: number,
  expiresAt = new Date(Date.now() + 3_600_000).toISOString(),
) {
  return (overrideId: string): Body => ({
    action: "override_budget",
    additionalRequests,
    expiresAt,
    overrideId,
    reason,
    ...SCOPE,
  });
}

function shownNow() {
  return renderHook(() => useUnresolvedGrants("model")).result.current;
}

function storedGrants() {
  return Array.from(
    { length: window.localStorage.length },
    (_, index) => window.localStorage.key(index) ?? "",
  )
    .filter((key) => key.startsWith("asym.admin.unresolved-grants"))
    .flatMap((key) =>
      Object.values(
        z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(window.localStorage.getItem(key) ?? "{}")),
      ),
    );
}

beforeEach(async () => {
  window.localStorage.clear();
  await signIn("user-a", "tenant-a");
});

afterEach(() => {
  cleanup();

  vi.restoreAllMocks();
  window.history.replaceState(null, "", originalAddress);
  window.localStorage.clear();
});

describe("an unconfirmed grant kept in the browser belongs to the login and the organization that wrote it", () => {
  it("is shown to its writer after a remount, and the writer's press sends the first identity and contents", () => {
    const first = pressGrant("model", SCOPE, asking("Outage cover", 5));

    expect(shownNow()).toEqual([first]);
    expect(pressGrant("model", SCOPE, asking("Changed my mind", 9))).toEqual(
      first,
    );
  });

  it("does not exist for the same login in another organization: nothing is shown, and a press sends the form's own contents under a new identity", async () => {
    const first = pressGrant("model", SCOPE, asking("Outage cover", 5));

    await signIn("user-a", "tenant-b");

    expect(shownNow()).toEqual([]);
    const second = pressGrant("model", SCOPE, asking("Cover in B", 2));
    expect(second.overrideId).not.toBe(first.overrideId);
    expect(second).toMatchObject({
      additionalRequests: 2,
      reason: "Cover in B",
    });
  });

  it("does not exist for another login in the same organization: nothing is shown, and a press sends the form's own contents under a new identity", async () => {
    const first = pressGrant("model", SCOPE, asking("Outage cover", 5));

    await signIn("user-b", "tenant-a");

    expect(shownNow()).toEqual([]);
    const second = pressGrant("model", SCOPE, asking("My own cover", 3));
    expect(second.overrideId).not.toBe(first.overrideId);
    expect(second).toMatchObject({
      additionalRequests: 3,
      reason: "My own cover",
    });
  });

  it("is removed at sign-out, so neither the next login nor its writer finds it", async () => {
    render(<UnresolvedGrantsGuard />);
    pressGrant("model", SCOPE, asking("Outage cover", 5));
    expect(storedGrants()).toHaveLength(1);

    await act(() =>
      signOutClientSession({
        notify: () => {},
        redirect: () => {},
        signOutOnServer: async () => ({ ok: true }),
      }),
    );

    expect(storedGrants()).toEqual([]);
    await signIn("user-b", "tenant-a");
    expect(shownNow()).toEqual([]);
    await signIn("user-a", "tenant-a");
    expect(shownNow()).toEqual([]);
  });

  it.each([
    [
      "refuses it",
      async () => ({
        ok: false,
        message: "Unable to sign out. Please try again.",
      }),
    ],
    [
      "cannot be reached",
      async (): Promise<{ ok: boolean }> => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])(
    "is removed when a sign-out is pressed and the server %s",
    async (_case, signOutOnServer) => {
      render(<UnresolvedGrantsGuard />);
      pressGrant("model", SCOPE, asking("Outage cover", 5));
      expect(storedGrants()).toHaveLength(1);

      await act(() =>
        signOutClientSession({
          logger: { warn: () => {} },
          notify: () => {},
          redirect: () => {},
          signOutOnServer,
        }),
      );

      expect(storedGrants()).toEqual([]);
    },
  );

  it("is removed when the session ends in this document without a pressed sign-out, as at the idle limit's deadline", () => {
    render(<UnresolvedGrantsGuard />);
    pressGrant("model", SCOPE, asking("Outage cover", 5));

    act(() => runSessionEndCleanups());

    expect(storedGrants()).toEqual([]);
  });

  it("is removed when a sign-in, a new password or an organization choice replaces the session in this document", () => {
    render(<UnresolvedGrantsGuard />);
    pressGrant("model", SCOPE, asking("Outage cover", 5));

    act(() => runSessionChangeCleanups());

    expect(storedGrants()).toEqual([]);
  });

  it("is removed when another tab signs out or another login replaces the session, and an entry the other login wrote stays", async () => {
    render(<UnresolvedGrantsGuard />);
    pressGrant("model", SCOPE, asking("Outage cover", 5));

    const theirs = {
      body: asking("Their own cover", 2)(crypto.randomUUID()),
      retried: false,
    };

    window.localStorage.setItem(
      "asym.admin.unresolved-grants::user-b::tenant-a",
      JSON.stringify({ "model:role:agent": theirs }),
    );

    vi.spyOn(document, "cookie", "get").mockReturnValue(
      "asym-session=user-b-session",
    );
    act(() => retireDocumentScope());

    expect(storedGrants()).toEqual([theirs]);
    await signIn("user-a", "tenant-a");
    expect(shownNow()).toEqual([]);
  });

  it("removes an expired entry from the store, not only passes it over", () => {
    pressGrant(
      "model",
      SCOPE,
      asking("Outage cover", 5, new Date(Date.now() - 1000).toISOString()),
    );

    expect(shownNow()).toEqual([]);
    expect(storedGrants()).toEqual([]);
  });

  it("clears a store that does not hold grants and shows nothing from it", () => {
    const key = "asym.admin.unresolved-grants::user-a::tenant-a";

    pressGrant("model", SCOPE, asking("Outage cover", 5));
    expect(window.localStorage.getItem(key)).not.toBeNull();
    window.localStorage.setItem(key, "null");

    expect(shownNow()).toEqual([]);
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("removes a shown entry from the store once it expires", () => {
    vi.useFakeTimers();
    pressGrant(
      "model",
      SCOPE,
      asking("Outage cover", 5, new Date(Date.now() + 5000).toISOString()),
    );

    expect(shownNow()).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(storedGrants()).toEqual([]);
    vi.useRealTimers();
  });
});
