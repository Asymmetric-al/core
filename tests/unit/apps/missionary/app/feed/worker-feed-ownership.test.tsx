// @vitest-environment jsdom

import { DocumentScopeProvider } from "@asym/database/document-scope";
import {
  RetainedDraftProvider,
  SessionRetainedDraftProvider,
} from "@asym/ui/hooks";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import WorkerFeed from "../../../../../../apps/missionary/app/feed/worker-feed-page-client";
import { draftTestOwner } from "../../../../fixtures/retained-drafts";
import { LAYOUT_SCOPE } from "../../layout-shell";

function sessionFor(userId: string) {
  return {
    user: { id: userId, email: null },
    profile: {
      id: "profile",
      user_id: userId,
      email: null,
      first_name: null,
      last_name: null,
      display_name: null,
      avatar_url: null,
    },
  };
}

function serveUpdates(failure?: { list: string; code: number }) {
  const session = Promise.withResolvers<Response>();
  const starts: Record<string, number[]> = {};

  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/auth/session?profile=1") {
      return await session.promise;
    }

    const { pathname, searchParams } = new URL(path, window.location.origin);
    const status = searchParams.get("status");
    const start = Date.now();
    const key = `${pathname} ${status}`;
    (starts[key] ??= []).push(start);

    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });

    if (failure && status === failure.list) {
      return Response.json({ error: "Refused" }, { status: failure.code });
    }

    if (pathname === "/api/follower-requests") {
      return Response.json({
        requests: [{ id: "request", status, name: `Follower at ${start}` }],
      });
    }

    return Response.json({
      posts: [{ id: `${status}-1`, status, title: `News at ${start}` }],
    });
  });

  return { session, starts };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderWithSession() {
  const { session, starts } = serveUpdates();
  render(
    <SessionRetainedDraftProvider>
      <DocumentScopeProvider scope={LAYOUT_SCOPE}>
        <WorkerFeed />
      </DocumentScopeProvider>
    </SessionRetainedDraftProvider>,
    { reactStrictMode: false },
  );

  return { session, starts };
}

function feedFor(owner: typeof draftTestOwner | null, writable = true) {
  return (
    <RetainedDraftProvider owner={owner} writable={writable}>
      <WorkerFeed />
    </RetainedDraftProvider>
  );
}

function batchAt(...times: number[]) {
  return {
    "/api/posts published": times,
    "/api/posts draft": times,
    "/api/follower-requests pending": times,
  };
}

async function expectFirstBatch(start: number) {
  await advance(24);
  expect(screen.queryByRole("heading", { name: /News at/ })).toBeNull();
  await advance(1);
  expect(
    screen.getByRole("heading", { name: `News at ${start}` }),
  ).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Drafts.*1/ })).toBeTruthy();
  expect(screen.getByText(`Follower at ${start}`)).toBeTruthy();
}

function expectUnavailable() {
  expect(screen.getByRole("status").textContent).toBe(
    "Your updates are unavailable in this account.",
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("starts one batch as soon as the session owns Updates", async () => {
  const { session, starts } = renderWithSession();
  await advance(100);
  expect(screen.getByRole("status", { name: "Loading updates" })).toBeTruthy();
  await act(async () => {
    session.resolve(Response.json(sessionFor(LAYOUT_SCOPE.userId)));
  });

  await expectFirstBatch(100);
  expect(starts).toEqual(batchAt(100));
});

test.each([
  ["no user", { user: null, profile: null }],
  [
    "no profile",
    { user: { id: LAYOUT_SCOPE.userId, email: null }, profile: null },
  ],
  ["a different user", sessionFor("other-user")],
] as const)("settles with no feed reads for %s", async (_reason, account) => {
  const { session, starts } = renderWithSession();
  await advance(100);
  await act(async () => {
    session.resolve(Response.json(account));
  });

  expectUnavailable();
  expect(starts).toEqual({});
});

test.each([true, false])(
  "loads immediately for a known owner (writable %s)",
  async (writable) => {
    const { starts } = serveUpdates();
    render(feedFor(draftTestOwner, writable), { reactStrictMode: false });
    await expectFirstBatch(0);
    expect(starts).toEqual(batchAt(0));
  },
);

test("ignores the previous owner's late responses across loss and recovery", async () => {
  const { starts } = serveUpdates();
  const { rerender } = render(feedFor(draftTestOwner));
  await advance(5);
  rerender(feedFor(null));
  expectUnavailable();
  await advance(5);
  rerender(feedFor({ ...draftTestOwner, userId: "another-user" }));
  await expectFirstBatch(10);
  expect(starts).toEqual(batchAt(0, 10));
});

test.each([
  { list: "published", code: 401 },
  { list: "draft", code: 403 },
])("stops reading after a $code on $list", async (failure) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { starts } = serveUpdates(failure);
  render(feedFor(draftTestOwner));
  await advance(50);
  expectUnavailable();
  expect(starts).toEqual(batchAt(0));
});

test("a follower request refusal leaves Updates readable", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { starts } = serveUpdates({ list: "pending", code: 403 });
  render(feedFor(draftTestOwner));
  await advance(25);
  expect(screen.getByRole("heading", { name: "News at 0" })).toBeTruthy();
  expect(screen.getByText("We couldn’t load follow requests.")).toBeTruthy();
  expect(starts).toEqual(batchAt(0));
});
