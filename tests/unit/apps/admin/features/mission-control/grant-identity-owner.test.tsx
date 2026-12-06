/** @vitest-environment jsdom */

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  pressGrant,
  UnresolvedGrantsGuard,
  useUnresolvedGrants,
} from "../../../../../../apps/admin/features/mission-control/grant-identity";
import { signOutClientSession } from "../../../../../../packages/auth/client-session";

const documentScope = vi.hoisted(() => ({
  current: null as null | {
    addressPrefix: string;
    assignmentId: string;
    tenantId: string;
    userId: string;
  },
}));

vi.mock("@asym/database/document-scope", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDocumentScope: () => documentScope.current,
  useDocumentScope: () => documentScope.current,
}));

function signIn(userId: string, tenantId: string) {
  documentScope.current = {
    addressPrefix: `/${tenantId}`,
    assignmentId: `${userId}-in-${tenantId}`,
    tenantId,
    userId,
  };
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
  return renderHook(() => useUnresolvedGrants<Body>("model")).result.current;
}

function storedGrants() {
  return Array.from(
    { length: window.localStorage.length },
    (_, index) => window.localStorage.key(index) ?? "",
  )
    .filter((key) => key.startsWith("asym.admin.unresolved-grants"))
    .flatMap((key) =>
      Object.values(
        JSON.parse(window.localStorage.getItem(key) ?? "{}") as Record<
          string,
          unknown
        >,
      ),
    );
}

beforeEach(() => {
  window.localStorage.clear();
  signIn("user-a", "tenant-a");
});

afterEach(() => {
  cleanup();
});

describe("an unconfirmed grant kept in the browser belongs to the login and the organization that wrote it", () => {
  it("is shown to its writer after a remount, and the writer's press sends the first identity and contents", () => {
    const first = pressGrant("model", SCOPE, asking("Outage cover", 5));

    expect(shownNow()).toEqual([first]);
    expect(pressGrant("model", SCOPE, asking("Changed my mind", 9))).toEqual(
      first,
    );
  });

  it("does not exist for the same login in another organization: nothing is shown, and a press sends the form's own contents under a new identity", () => {
    const first = pressGrant("model", SCOPE, asking("Outage cover", 5));

    signIn("user-a", "tenant-b");

    expect(shownNow()).toEqual([]);
    const second = pressGrant("model", SCOPE, asking("Cover in B", 2));
    expect(second.overrideId).not.toBe(first.overrideId);
    expect(second).toMatchObject({
      additionalRequests: 2,
      reason: "Cover in B",
    });
  });

  it("does not exist for another login in the same organization: nothing is shown, and a press sends the form's own contents under a new identity", () => {
    const first = pressGrant("model", SCOPE, asking("Outage cover", 5));

    signIn("user-b", "tenant-a");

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
    signIn("user-b", "tenant-a");
    expect(shownNow()).toEqual([]);
    signIn("user-a", "tenant-a");
    expect(shownNow()).toEqual([]);
  });

  it("removes an expired entry from the store, not only passes it over", () => {
    pressGrant(
      "model",
      SCOPE,
      asking("Outage cover", 5, new Date(Date.now() - 1_000).toISOString()),
    );

    expect(shownNow()).toEqual([]);
    expect(storedGrants()).toEqual([]);
  });
});
