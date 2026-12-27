// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  DONOR_FEED_PAGE_SIZE,
  DONOR_FEED_POSTS_QUERY_KEY,
  useDonorFeedPostPages,
  useDonorFeedPosts,
} from "../../../../packages/database/hooks/donor-feed-posts";
import { z } from "zod";
import * as reactQuery from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const queryModule = z.object({
  onlineManager: z.object({
    setOnline: z.function({ input: [z.boolean()] }),
  }),
});

function hasOnlineManager(
  module: typeof reactQuery,
): module is typeof reactQuery & z.infer<typeof queryModule> {
  return queryModule.safeParse(module).success;
}

const post = (id: number) => ({ id: `post-${id}` });

const failures: unknown[] = [];

function respondWith(pages: { id: string }[][]) {
  const fetchMock = vi.fn(async (url: string) => {
    const offset = Number(
      new URL(url, "http://local").searchParams.get("offset") ?? 0,
    );

    const page = pages[offset / DONOR_FEED_PAGE_SIZE] ?? [];

    return Response.json(
      { posts: page },
      { status: 200, headers: { "content-type": "text/plain;charset=UTF-8" } },
    );
  });

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    try {
      const target = new URL(url, "http://local");

      if (
        target.origin !== "http://local" ||
        target.pathname !== "/api/posts" ||
        (init?.method ?? "GET") !== "GET"
      ) {
        throw new Error("Unexpected feed request");
      }

      return await fetchMock(url);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });

  return fetchMock;
}

function renderPages(offset?: number) {
  return renderHook(() => useDonorFeedPostPages({ offset }), {
    wrapper: ({ children }) => <QueryProvider>{children}</QueryProvider>,
  });
}

/**
 * The device's connection, set on TanStack Query's online manager itself, so
 * it holds even before a mounted provider listens for the browser's events.
 */
function setOnline(online: boolean) {
  act(() => {
    if (!hasOnlineManager(reactQuery)) {
      throw new TypeError("Expected TanStack Query's online manager");
    }

    reactQuery.onlineManager.setOnline(online);
  });
}

afterEach(() => {
  cleanup();
  setOnline(true);
  vi.unstubAllGlobals();
  getQueryClient().clear();
  assert.deepEqual(failures.splice(0), []);
});

describe("useDonorFeedPostPages", () => {
  it("starts and continues at the requested offset independently of the default feed", async () => {
    const offset = DONOR_FEED_PAGE_SIZE;

    const second = Array.from({ length: DONOR_FEED_PAGE_SIZE }, (_, i) =>
      post(offset + i),
    );

    const last = post(offset + DONOR_FEED_PAGE_SIZE);

    respondWith([[post(1)], second, [last]]);
    const first = renderPages();
    await waitFor(() => expect(first.result.current.data).toEqual([post(1)]));

    const { result } = renderPages(offset);
    await waitFor(() => expect(result.current.data).toEqual(second));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.data).toEqual([...second, last]));
    expect(first.result.current.data).toEqual([post(1)]);
  });

  it("loads the next page from where the last one ended, until a short page", async () => {
    const full = Array.from({ length: DONOR_FEED_PAGE_SIZE }, (_, i) =>
      post(i),
    );

    const fetchMock = respondWith([full, [post(100), post(101)]]);
    const { result } = renderPages();

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toHaveLength(DONOR_FEED_PAGE_SIZE);
    // A full page may not be the end.
    expect(result.current.hasMore).toBe(true);
    const firstCall = fetchMock.mock.calls[0];
    assert.isDefined(firstCall);
    const first = new URL(firstCall[0], "http://local");
    expect(first.searchParams.get("limit")).toBe(String(DONOR_FEED_PAGE_SIZE));
    expect(first.searchParams.get("offset")).toBeNull();

    act(() => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.data).toHaveLength(DONOR_FEED_PAGE_SIZE + 2),
    );
    const secondCall = fetchMock.mock.calls[1];
    assert.isDefined(secondCall);
    const second = new URL(secondCall[0], "http://local");
    expect(second.searchParams.get("offset")).toBe(
      String(DONOR_FEED_PAGE_SIZE),
    );
    // A short page is the end of the feed.
    expect(result.current.hasMore).toBe(false);
  });

  it("shows an update once when one published between pages pushes it onto the next page", async () => {
    const full = Array.from({ length: DONOR_FEED_PAGE_SIZE }, (_, i) =>
      post(i),
    );

    const last = full.at(-1);
    assert.isDefined(last);
    // Newest first, by offset: an update published after the first page
    // loaded moves that page's last update to the start of the next one.
    respondWith([full, [last, post(100)]]);
    const { result } = renderPages();
    await waitFor(() =>
      expect(result.current.data).toHaveLength(DONOR_FEED_PAGE_SIZE),
    );

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.hasMore).toBe(false));
    expect(result.current.data).toEqual([...full, post(100)]);
  });

  it("knows a short first page is the whole feed", async () => {
    respondWith([[post(1)]]);
    const { result } = renderPages();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasMore).toBe(false);
  });

  it.each([401, 403])(
    "hides cached posts after access is denied with %s",
    async (status) => {
      const client = getQueryClient();
      client.setQueryDefaults([DONOR_FEED_POSTS_QUERY_KEY], { retry: false });
      const fetchMock = respondWith([[post(1)]]);
      const { result } = renderPages();
      await waitFor(() => expect(result.current.data).toHaveLength(1));
      fetchMock.mockResolvedValue(
        Response.json(
          { error: "Denied" },
          { status, headers: { "content-type": "text/plain;charset=UTF-8" } },
        ),
      );
      await act(async () => {
        await client.refetchQueries({ queryKey: [DONOR_FEED_POSTS_QUERY_KEY] });
      });
      await waitFor(() =>
        expect(result.current.error).toMatchObject({ status }),
      );
      expect(result.current.data).toEqual([]);
      expect(result.current.accessDenied).toBe(true);
    },
  );

  it.each(["Overview", "Updates"])(
    "clears both views and their cached posts when %s returns 403",
    async (source) => {
      const client = getQueryClient();

      const posts = Array.from({ length: 2 * DONOR_FEED_PAGE_SIZE }, (_, i) =>
        post(i),
      );

      const fetchMock = respondWith([
        posts.slice(0, DONOR_FEED_PAGE_SIZE),
        posts.slice(DONOR_FEED_PAGE_SIZE),
      ]);

      const { result: updates } = renderPages();
      await waitFor(() => expect(updates.current.hasMore).toBe(true));
      act(() => updates.current.loadMore());
      await waitFor(() => expect(updates.current.data).toEqual(posts));

      const recent = posts.slice(0, 5);
      fetchMock.mockResolvedValueOnce(Response.json({ posts: recent }));

      const { result: overview } = renderHook(
        () => useDonorFeedPosts({ limit: 5 }),
        {
          wrapper: ({ children }) => <QueryProvider>{children}</QueryProvider>,
        },
      );

      await waitFor(() => expect(overview.current.data).toEqual(recent));

      fetchMock.mockResolvedValueOnce(new Response("{}", { status: 403 }));

      if (source === "Overview") {
        await act(async () => {
          await overview.current.refetch();
        });
      } else {
        act(() => updates.current.loadMore());
      }

      await waitFor(() => {
        const cached = client.getQueriesData({
          queryKey: [DONOR_FEED_POSTS_QUERY_KEY],
        });

        expect({
          overview: overview.current.data.length,
          updates: updates.current.data.length,
          cachedFeeds: cached.filter(([, data]) => data !== undefined).length,
        }).toEqual({ overview: 0, updates: 0, cachedFeeds: 0 });
      });
      expect(overview.current.error).toMatchObject({ status: 403 });
      expect(updates.current.accessDenied).toBe(true);
      expect(updates.current.hasMore).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    },
  );

  it.each(["Overview", "Updates", "next page", "Load more"])(
    "two %s presses before a render cannot displace a refusal with a later outage",
    async (source) => {
      const client = getQueryClient();
      const queryKey = [DONOR_FEED_POSTS_QUERY_KEY];
      client.setQueryDefaults(queryKey, { retry: false });

      const posts = Array.from({ length: DONOR_FEED_PAGE_SIZE }, (_, i) =>
        post(i),
      );

      const read = respondWith([posts]);
      const { result: updates } = renderPages();
      await waitFor(() => expect(updates.current.hasMore).toBe(true));
      const recent = posts.slice(0, 5);
      read.mockResolvedValueOnce(Response.json({ posts: recent }));

      const { result: overview } = renderHook(
        () => useDonorFeedPosts({ limit: 5 }),
        {
          wrapper: ({ children }) => <QueryProvider>{children}</QueryProvider>,
        },
      );

      await waitFor(() => expect(overview.current.data).toEqual(recent));
      const target = source === "Overview" ? overview : updates;

      async function press(action: "retry" | "loadMore" = "retry") {
        if (source === "Overview") {
          await overview.current.refetch();
        } else {
          updates.current[action]();
        }
      }

      if (source !== "Load more") {
        read.mockResolvedValueOnce(new Response("{}", { status: 500 }));
        await act(() => press(source === "next page" ? "loadMore" : "retry"));
      }

      await waitFor(() =>
        expect(target.current.error?.message).toBe(
          source === "Load more" ? undefined : "Failed to load updates (500)",
        ),
      );
      expect(overview.current.data).toEqual(recent);
      expect(updates.current.data).toEqual(posts);

      const refusal = Promise.withResolvers<Response>();
      read.mockReturnValueOnce(refusal.promise);
      read.mockResolvedValueOnce(new Response("{}", { status: 503 }));
      const action = source === "Load more" ? "loadMore" : "retry";
      await act(async () => {
        const presses = Promise.all([press(action), press(action)]);
        refusal.resolve(new Response("{}", { status: 403 }));
        await presses;
      });

      await waitFor(() => {
        expect(overview.current.error).toMatchObject({ status: 403 });
        expect(updates.current.error).toMatchObject({ status: 403 });
      });

      function expectWithdrawn() {
        expect(overview.current.data).toEqual([]);
        expect(updates.current.data).toEqual([]);
        expect(overview.current.hasData).toBe(false);
        expect(updates.current.hasData).toBe(false);
        expect(
          client.getQueriesData({ queryKey }).map(([, data]) => data),
        ).toEqual([undefined, undefined]);
      }

      expectWithdrawn();
      await act(press);
      await waitFor(() =>
        expect(target.current.error).toMatchObject({ status: 503 }),
      );
      expectWithdrawn();
      read.mockResolvedValueOnce(Response.json({ posts: [post(100)] }));
      await act(press);
      await waitFor(() => expect(target.current.data).toEqual([post(100)]));
      const other = source === "Overview" ? updates : overview;
      expect(other.current.data).toEqual([]);
    },
  );

  it("keeps loaded updates on a 503 and retries just the failed next page", async () => {
    const client = getQueryClient();
    client.setQueryDefaults([DONOR_FEED_POSTS_QUERY_KEY], { retry: false });

    const full = Array.from({ length: DONOR_FEED_PAGE_SIZE }, (_, i) =>
      post(i),
    );

    const fetchMock = respondWith([full, [post(100)]]);
    const { result } = renderPages();
    await waitFor(() => expect(result.current.hasMore).toBe(true));

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.isNextPageError).toBe(true));
    expect(result.current.data).toEqual(full);

    act(() => result.current.retry());
    await waitFor(() =>
      expect(result.current.data).toEqual([...full, post(100)]),
    );
    expect(result.current.error).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]).toEqual(fetchMock.mock.calls[1]);
  });

  const unexpected = "Request returned an unexpected response.";

  it.each([
    [
      "an outage",
      () => new Response("{}", { status: 503 }),
      "Failed to load updates (503)",
    ],
    ["truncated JSON", () => new Response('{"posts":['), unexpected],
    ["a null response", () => Response.json(null), unexpected],
    [
      "an invalid post",
      () => Response.json({ posts: [{ id: false }] }),
      unexpected,
    ],
  ] as const)(
    "keeps the last page and retries after %s on refresh",
    async (_, response, message) => {
      const client = getQueryClient();
      client.setQueryDefaults([DONOR_FEED_POSTS_QUERY_KEY], { retry: false });
      const fetchMock = respondWith([[post(1)]]);
      const { result } = renderPages();
      await waitFor(() => expect(result.current.data).toHaveLength(1));
      fetchMock.mockResolvedValueOnce(response());
      await act(async () => {
        await client.refetchQueries({ queryKey: [DONOR_FEED_POSTS_QUERY_KEY] });
      });
      await waitFor(() => expect(result.current.error?.message).toBe(message));
      expect(result.current.hasMore).toBe(false);
      expect(result.current.data).toEqual([post(1)]);
      act(() => result.current.retry());
      await waitFor(() => expect(result.current.error).toBeNull());
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it("says a retry is waiting for a connection, neither loading nor answered", async () => {
    const client = getQueryClient();
    client.setQueryDefaults([DONOR_FEED_POSTS_QUERY_KEY], { retry: false });
    const fetchMock = respondWith([[post(1)]]);
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 503 }));
    const { result } = renderPages();
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.isPaused).toBe(false);

    // Offline, a retry with nothing cached clears the error and waits for
    // the connection without fetching.
    setOnline(false);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isPending).toBe(true);
    expect(result.current.data).toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();

    // The connection returns, so the retry runs and answers.
    setOnline(true);
    await waitFor(() => expect(result.current.data).toEqual([post(1)]));
    expect(result.current.isPaused).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("says a first load is pending while it waits for a connection, with nothing loaded or failed", async () => {
    const fetchMock = respondWith([[post(1)]]);
    // Offline before anything is cached, the first load waits without
    // fetching.
    setOnline(false);
    const { result } = renderPages();
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(result.current.isPending).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    // The connection returns, so the load runs and answers.
    setOnline(true);
    await waitFor(() => expect(result.current.data).toEqual([post(1)]));
    expect(result.current.isPending).toBe(false);
    expect(result.current.isPaused).toBe(false);
  });

  it("does not call a loaded empty feed pending while its refresh waits for a connection", async () => {
    respondWith([[]]);
    const { result } = renderPages();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isPending).toBe(false);

    setOnline(false);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(result.current.isPending).toBe(false);
    expect(result.current.data).toEqual([]);
  });

  it("says a refresh over loaded updates is fetching until it answers, through a lost connection", async () => {
    const client = getQueryClient();
    client.setQueryDefaults([DONOR_FEED_POSTS_QUERY_KEY], { retry: false });
    const fetchMock = respondWith([[post(1)]]);
    const { result } = renderPages();
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(result.current.isFetching).toBe(false);

    let answer: (response: Response) => void = () => {};

    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    // Offline, the refresh waits for the connection without fetching.
    setOnline(false);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(result.current.isFetching).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();

    // Back online it runs; over loaded updates it is neither a first load
    // nor a page load, yet it has not answered.
    setOnline(true);
    await waitFor(() => expect(result.current.isFetching).toBe(true));
    expect(result.current.isPaused).toBe(false);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isLoadingMore).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      answer(
        Response.json(
          { posts: [post(1), post(2)] },
          {
            status: 200,
            headers: { "content-type": "text/plain;charset=UTF-8" },
          },
        ),
      );
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.data).toEqual([post(1), post(2)]);
  });
});

describe("useDonorFeedPosts", () => {
  it("can load again after a failure, resolving with the outcome", async () => {
    const client = getQueryClient();
    client.setQueryDefaults([DONOR_FEED_POSTS_QUERY_KEY], { retry: false });
    const fetchMock = respondWith([[post(1)]]);
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 503 }));

    const { result } = renderHook(() => useDonorFeedPosts({ limit: 5 }), {
      wrapper: ({ children }) => <QueryProvider>{children}</QueryProvider>,
    });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.data).toEqual([]);

    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.refetch();
    });
    expect(outcome).toMatchObject({ isError: false });
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(result.current.data).toEqual([post(1)]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("says a first load is pending while it waits for a connection, with nothing loaded or failed", async () => {
    const fetchMock = respondWith([[post(1)]]);
    // Offline before anything is cached, the first load waits without
    // fetching.
    setOnline(false);

    const { result } = renderHook(() => useDonorFeedPosts({ limit: 5 }), {
      wrapper: ({ children }) => <QueryProvider>{children}</QueryProvider>,
    });

    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(result.current.isPending).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    // The connection returns, so the load runs and answers.
    setOnline(true);
    await waitFor(() => expect(result.current.data).toEqual([post(1)]));
    expect(result.current.isPending).toBe(false);
    expect(result.current.isPaused).toBe(false);
  });

  it("does not call a loaded empty feed pending while its refresh waits for a connection", async () => {
    respondWith([[]]);

    const { result } = renderHook(() => useDonorFeedPosts({ limit: 5 }), {
      wrapper: ({ children }) => <QueryProvider>{children}</QueryProvider>,
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isPending).toBe(false);

    setOnline(false);
    let refresh: ReturnType<typeof result.current.refetch> | undefined;
    act(() => {
      refresh = result.current.refetch();
    });
    assert.isDefined(refresh);
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(result.current.isPending).toBe(false);
    expect(result.current.data).toEqual([]);
    await act(async () => {
      setOnline(true);
      await refresh;
    });
  });
});
