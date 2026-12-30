// @vitest-environment jsdom

import { requiredItem } from "../../../../helpers/required-item";
import { readFileSync } from "node:fs";

import {
  act,
  cleanup,
  renderHook as renderPlainHook,
  waitFor,
} from "@testing-library/react";
import {
  DraftTestProvider,
  renderDraftHook as renderHook,
} from "../../../../fixtures/retained-drafts";
import { Fragment, StrictMode } from "react";
import { toast } from "sonner";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { useWorkerFeedPageView } from "../../../../../../apps/missionary/app/feed/use-worker-feed-page-view";
import { normalizeStoredPostContent } from "../../../../../../packages/api/src/posts/content";

import type { ReactNode } from "react";

type Post = Parameters<
  ReturnType<typeof useWorkerFeedPageView>["handleEditDraft"]
>[0];

function firstDraft(drafts: readonly Post[]) {
  const [draft] = drafts;
  assert.isDefined(draft);

  return draft;
}

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

const fetchMock =
  vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

function currentHandler() {
  const handler = fetchMock.getMockImplementation();
  assert.isDefined(handler);

  return handler;
}

const postWrite = z.looseObject({
  title: z.string().nullish(),
  content: z.string(),
  post_type: z.string(),
  visibility: z.string(),
  status: z.string(),
  media: z
    .array(
      z.looseObject({
        url: z.string(),
        type: z.enum(["image", "video"]),
        width: z.number().optional(),
        height: z.number().optional(),
      }),
    )
    .nullish(),
  expected_updated_at: z.string().nullish(),
  autosave: z.boolean().optional(),
});

function readPost(init: RequestInit | undefined) {
  return postWrite.parse(JSON.parse(z.string().parse(init?.body)));
}

function StrictModeWrapper({ children }: { children: ReactNode }) {
  return <StrictMode>{children}</StrictMode>;
}

const unexpected: string[] = [];

function ownUpdates(status: "published" | "draft", count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${status}-${index}`,
    content: `${status} ${index}`,
    status,
  }));
}

function answerPage(url: string, rows: readonly { id: string }[]) {
  const params = new URL(url, "https://missionary.test").searchParams;
  const offset = Number(params.get("offset") ?? "0");
  const limit = Number(params.get("limit") ?? "10");

  return jsonResponse(200, { posts: rows.slice(offset, offset + limit) });
}

function feedRequest(method: string, path: string) {
  switch (method) {
    case "GET": {
      return (
        path === "/api/follower-requests?status=pending" ||
        /^\/api\/posts\?status=(?:published|draft)&scope=own(?:&id=[^&]+&limit=1|&limit=100&offset=\d+)?$/.test(
          path,
        )
      );
    }

    case "POST": {
      return (
        path === "/api/posts" || /^\/api\/posts\/[^/?]+\/withdraw$/.test(path)
      );
    }

    case "PATCH": {
      return /^\/api\/(?:posts|follower-requests)\/[^/?]+$/.test(path);
    }

    case "DELETE": {
      return /^\/api\/posts\/[^/?]+$/.test(path);
    }

    default: {
      return false;
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(toast, "error");
  vi.spyOn(toast, "success");
  vi.spyOn(toast, "info");
  fetchMock.mockReset().mockImplementation((path) => {
    unexpected.push(path);

    throw new Error(`No response for ${path}`);
  });
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    if (!feedRequest(method, path)) {
      unexpected.push(`${method} ${path}`);

      throw new Error(`Unexpected request ${path}`);
    }

    return fetchMock(path, init);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

describe("useWorkerFeedPageView initial loads", () => {
  it("reads only the worker's own published updates and drafts (AL-3338 UI-002)", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/follower-requests?")) {
        return jsonResponse(200, { requests: [] });
      }

      return jsonResponse(200, { posts: [] });
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));

    const postReads = fetchMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url.startsWith("/api/posts?"));

    expect(postReads).toContain(
      "/api/posts?status=published&scope=own&limit=100&offset=0",
    );
    expect(postReads).toContain(
      "/api/posts?status=draft&scope=own&limit=100&offset=0",
    );
  });

  it("lists every own update when there are more than one page", async () => {
    const published = ownUpdates("published", 101);
    const drafts = ownUpdates("draft", 11);

    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/follower-requests?")) {
        return jsonResponse(200, { requests: [] });
      }

      return answerPage(url, url.includes("status=draft") ? drafts : published);
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));

    expect({
      posts: result.current.posts.length,
      drafts: result.current.drafts.length,
    }).toStrictEqual({ posts: 101, drafts: 11 });
    expect(result.current.posts).toStrictEqual(published);
    expect(result.current.drafts).toStrictEqual(drafts);

    await act(async () => {
      await result.current.reloadPosts();
      await result.current.reloadDrafts();
    });

    expect(result.current.posts).toStrictEqual(published);
    expect(result.current.drafts).toStrictEqual(drafts);
  });

  it("shows an update once when a new one moves it onto the next page", async () => {
    const before = ownUpdates("published", 101);

    const after = [
      { id: "new", content: "new", status: "published" },
      ...before,
    ];

    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/follower-requests?")) {
        return jsonResponse(200, { requests: [] });
      }

      if (url.includes("status=draft")) {
        return jsonResponse(200, { posts: [] });
      }

      return answerPage(url, url.endsWith("&offset=100") ? after : before);
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.posts.map((post) => post.id)).toStrictEqual(
      before.map((post) => post.id),
    );
  });

  it.each(["published", "draft"] as const)(
    "shows the failure, not a shorter list, when a later page fails: %s",
    async (failing) => {
      const rows = ownUpdates(failing, 101);
      vi.spyOn(console, "error").mockReturnValue(undefined);

      fetchMock.mockImplementation(async (url) => {
        if (url.startsWith("/api/follower-requests?")) {
          return jsonResponse(200, { requests: [] });
        }

        if (!url.includes(`status=${failing}`)) {
          return jsonResponse(200, { posts: [] });
        }

        return url.endsWith("&offset=100")
          ? jsonResponse(500, { error: "database unavailable" })
          : answerPage(url, rows);
      });
      const { result } = renderHook(() => useWorkerFeedPageView());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));

      expect(result.current.feedError).toBe(
        failing === "published" ? "Couldn’t load published updates" : null,
      );
      expect(result.current.draftsError).toBe(failing === "draft");
      expect(result.current.posts).toStrictEqual([]);
      expect(result.current.drafts).toStrictEqual([]);
    },
  );

  it("stops asking for pages after the page is left", async () => {
    const firstPage = Promise.withResolvers<Response>();

    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/follower-requests?")) {
        return jsonResponse(200, { requests: [] });
      }

      if (url.includes("status=draft")) {
        return jsonResponse(200, { posts: [] });
      }

      return await firstPage.promise;
    });
    const { result, unmount } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));
    unmount();

    await act(async () => {
      firstPage.resolve(
        jsonResponse(200, { posts: ownUpdates("published", 100) }),
      );
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    const publishedReads = fetchMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url.startsWith("/api/posts?status=published"));

    expect(publishedReads).toStrictEqual([
      "/api/posts?status=published&scope=own&limit=100&offset=0",
    ]);
  });

  it("keeps partial feed rows, nested media, and pending requests exactly as received", async () => {
    const posts = [
      { id: "sparse", content: "latest" },
      {
        id: "nullable",
        content: null,
        title: "",
        post_type: null,
        visibility: null,
        created_at: null,
        author: null,
        media: null,
        like_count: 0,
        user_liked: false,
      },
      {
        id: "media",
        media: [{ type: "image", url: "photo", width: 0, credit: "" }],
        extra: { source: null },
      },
    ];

    const drafts = [{ id: "draft", status: "draft", updated_at: null }];

    const requests = [
      { id: "follow", name: "Pat", status: "pending" },
      {
        id: "anonymous",
        name: "",
        donor_id: null,
        avatar_url: null,
        is_donor: false,
        status: "pending",
      },
    ];

    fetchMock.mockImplementation(async (input: Request | string) => {
      const url = input instanceof Request ? input.url : input;

      if (url.startsWith("/api/follower-requests?")) {
        return jsonResponse(200, { requests });
      }

      return jsonResponse(200, {
        posts: url.includes("status=draft") ? drafts : posts,
      });
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoadingRequests).toBe(false));
    await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.posts).toStrictEqual(posts);
    expect(result.current.drafts).toStrictEqual(drafts);
    expect(result.current.pendingRequests).toStrictEqual(requests);
  });

  it("treats an HTTP error from /api/posts as a failed load instead of an empty feed", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts?status=published")) {
        return jsonResponse(500, { error: "database unavailable" });
      }

      if (url.startsWith("/api/posts?status=draft")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    const { result } = renderHook(() => useWorkerFeedPageView());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Could not load feed", {
        id: "worker-feed-load-error",
      }),
    );
    expect(result.current.posts).toEqual([]);
    expect(result.current.feedError).toBe("Couldn’t load published updates");
  });

  it("treats a successful empty feed as empty without feedError", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    const { result } = renderHook(() => useWorkerFeedPageView());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.posts).toEqual([]);
    expect(result.current.feedError).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("clears stale posts and records feedError when a refetch fails (REQ28-Q08)", async () => {
    const publishedPost = {
      id: "post-1",
      content: "Hello partners",
      created_at: "2026-01-01T00:00:00.000Z",
      post_type: "Update",
      status: "published",
      visibility: "public",
    };

    fetchMock
      .mockImplementationOnce(async () =>
        jsonResponse(200, { posts: [publishedPost] }),
      )
      .mockImplementationOnce(async () => jsonResponse(200, { posts: [] }))
      .mockImplementationOnce(async () => jsonResponse(200, { requests: [] }))
      .mockImplementationOnce(async () =>
        jsonResponse(500, { error: "database unavailable" }),
      );

    const { result } = renderHook(() => useWorkerFeedPageView());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.posts).toEqual([publishedPost]);
    expect(result.current.feedError).toBeNull();

    await act(async () => {
      await result.current.reloadPosts();
    });

    expect(result.current.posts).toEqual([]);
    expect(result.current.feedError).toBe("Couldn’t load published updates");
    expect(toast.error).toHaveBeenCalledWith("Could not load feed", {
      id: "worker-feed-load-error",
    });
  });

  it("uses one stable notification for concurrent post failures in StrictMode", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts")) {
        return jsonResponse(500, { error: "database unavailable" });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    renderHook(() => useWorkerFeedPageView(), {
      wrapper: StrictModeWrapper,
    });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Could not load feed",
        expect.objectContaining({ id: "worker-feed-load-error" }),
      ),
    );

    const feedErrorCalls = vi
      .mocked(toast.error)
      .mock.calls.filter(([message]) => message === "Could not load feed");

    expect(feedErrorCalls.length).toBeGreaterThan(1);
    expect(
      feedErrorCalls.every(
        ([, options]) => options?.id === "worker-feed-load-error",
      ),
    ).toBe(true);
  });

  it("surfaces an HTTP error from /api/follower-requests without showing failed data", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(503, {
          requests: [{ id: "not-a-request", error: "upstream failed" }],
        });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const { result } = renderHook(() => useWorkerFeedPageView());

    await waitFor(() => expect(result.current.isLoadingRequests).toBe(false));
    expect(result.current.pendingRequests).toEqual([]);
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to fetch follower requests:",
      expect.any(Error),
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Could not load follower requests",
      {
        id: "worker-feed-follower-requests-load-error",
      },
    );

    await act(async () => {});
    consoleError.mockRestore();
  });

  it("keeps a successful empty follower-request response quiet", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    const { result } = renderHook(() => useWorkerFeedPageView());

    await waitFor(() => expect(result.current.isLoadingRequests).toBe(false));
    expect(result.current.pendingRequests).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps published loading visible when a pending draft request finishes during reload", async () => {
    const draft = Promise.withResolvers<Response>();
    const publishedRetry = Promise.withResolvers<Response>();
    let publishedCalls = 0;

    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts?status=published")) {
        publishedCalls += 1;

        if (publishedCalls === 1) {
          return jsonResponse(500, { error: "database unavailable" });
        }

        return await publishedRetry.promise;
      }

      if (url.startsWith("/api/posts?status=draft")) {
        return await draft.promise;
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    const { result } = renderHook(() => useWorkerFeedPageView());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.feedError).toBe("Couldn’t load published updates");

    let reloadPromise: Promise<void> | undefined;
    await act(async () => {
      reloadPromise = result.current.reloadPosts();
    });
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      draft.resolve(jsonResponse(200, { posts: [] }));
      await draft.promise;
    });
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      publishedRetry.resolve(jsonResponse(200, { posts: [] }));
      await reloadPromise;
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
  });

  it("does not clear published loading when the initial draft request finishes first", async () => {
    const published = Promise.withResolvers<Response>();

    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts?status=published")) {
        return await published.promise;
      }

      if (url.startsWith("/api/posts?status=draft")) {
        return jsonResponse(200, {
          posts: [{ id: "draft-1", status: "draft" }],
        });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    const { result } = renderHook(() => useWorkerFeedPageView());

    await waitFor(() =>
      expect(result.current.drafts).toEqual([
        { id: "draft-1", status: "draft" },
      ]),
    );
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      published.resolve(jsonResponse(200, { posts: [] }));
      await published.promise;
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
  });

  it("keeps initial feed loads inside the effect so set-state-in-effect stays clean", () => {
    const source = readFileSync(
      "apps/missionary/app/feed/use-worker-feed-page-view.ts",
      "utf-8",
    );

    expect(source).toContain("const loadInitialPosts = async");
    expect(source).toContain("const loadInitialFollowerRequests = async");
    expect(source).not.toMatch(/void loadPosts\(/);
  });
});

describe("published request ownership", () => {
  it("ignores a failed reload after the feed unmounts", async () => {
    const reloadResponse = Promise.withResolvers<Response>();
    let publishedCalls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (url.includes("status=published")) {
        publishedCalls += 1;

        return publishedCalls === 1
          ? jsonResponse(200, { posts: [] })
          : await reloadResponse.promise;
      }

      return jsonResponse(
        200,
        url.includes("follower-requests") ? { requests: [] } : { posts: [] },
      );
    });
    const { result, unmount } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    let reload: Promise<void> | undefined;
    act(() => {
      reload = result.current.reloadPosts();
    });
    unmount();

    await act(async () => {
      reloadResponse.resolve(jsonResponse(500, { error: "obsolete failure" }));
      await reload;
    });

    expect(toast.error).not.toHaveBeenCalled();
  });

  it("ignores an older published response and its loading completion after a newer reload starts", async () => {
    const older = Promise.withResolvers<Response>();
    const newer = Promise.withResolvers<Response>();
    let calls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (url.includes("status=published")) {
        return ++calls === 1 ? await older.promise : await newer.promise;
      }

      return jsonResponse(
        200,
        url.includes("follower-requests") ? { requests: [] } : { posts: [] },
      );
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    let retry: Promise<void>;
    act(() => {
      retry = result.current.reloadPosts();
    });
    await act(async () => {
      older.resolve(jsonResponse(500, { error: "obsolete failure" }));
      await older.promise;
    });
    expect(result.current.isLoading).toBe(true);
    expect(result.current.feedError).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    await act(async () => {
      newer.resolve(jsonResponse(200, { posts: [] }));
      await retry;
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.feedError).toBeNull();
  });

  it("keeps the latest successful posts when an older reload finishes afterward", async () => {
    const older = Promise.withResolvers<Response>();
    const newer = Promise.withResolvers<Response>();
    let calls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (url.includes("status=published")) {
        calls += 1;

        if (calls === 1) {
          return jsonResponse(500, { error: "first failure" });
        }

        return calls === 2 ? await older.promise : await newer.promise;
      }

      return jsonResponse(
        200,
        url.includes("follower-requests") ? { requests: [] } : { posts: [] },
      );
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.feedError).not.toBeNull());
    let oldRetry: Promise<void>;
    let newRetry: Promise<void>;
    act(() => {
      oldRetry = result.current.reloadPosts();
    });
    expect(result.current.feedError).toBeNull();
    act(() => {
      newRetry = result.current.reloadPosts();
    });
    const newestPost = { id: "newest", content: "latest" };
    await act(async () => {
      newer.resolve(jsonResponse(200, { posts: [newestPost] }));
      await newRetry;
    });
    await act(async () => {
      older.resolve(jsonResponse(200, { posts: [{ id: "stale" }] }));
      await oldRetry;
    });
    expect(result.current.posts).toEqual([newestPost]);
    expect(result.current.feedError).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });
});

describe("composer autosave", () => {
  const published: Post = {
    id: "post-live",
    content: "<p>Live update</p>",
    post_type: "Update",
    visibility: "public",
    status: "published",
    media: [],
    created_at: "2026-01-29T12:00:00Z",
    updated_at: "2026-01-29T12:00:00Z",
  };

  const draft: Post = { ...published, id: "post-draft", status: "draft" };

  function mockFeed() {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts?status=published")) {
        return jsonResponse(200, { posts: [published] });
      }

      if (url.startsWith("/api/posts?status=draft")) {
        return jsonResponse(200, { posts: [draft] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      if (url.startsWith("/api/posts/")) {
        return jsonResponse(200, { post: draft });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
  }

  function patchCalls() {
    return fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  // Autosave writes status "draft". Running it while editing a published
  // update would silently unpublish it, so autosave is limited to drafts.
  it("never autosaves an edited published update as a draft", async () => {
    mockFeed();
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    act(() => result.current.handleEditDraft(published));
    act(() => result.current.setPostContent("<p>Live update, edited</p>"));
    act(() => {
      vi.advanceTimersByTime(31_000);
    });

    expect(patchCalls()).toEqual([]);
  });

  it("still autosaves an edited draft", async () => {
    mockFeed();
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.drafts).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    act(() => result.current.handleEditDraft(draft));
    act(() => result.current.setPostContent("<p>Draft, edited</p>"));
    await act(async () => vi.advanceTimersByTime(31_000));

    expect(patchCalls()).toHaveLength(1);
    const entry1 = patchCalls()[0];
    assert.isDefined(entry1);
    const [url, init] = entry1;
    expect(url).toBe("/api/posts/post-draft");
    expect(readPost(init).status).toBe("draft");
  });

  it("keeps the writer editing after an autosave", async () => {
    mockFeed();
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.drafts).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    act(() => result.current.handleEditDraft(draft));
    act(() => result.current.setPostTitle("Rainy season"));
    act(() => result.current.setPostContent("<p>Draft, edited</p>"));
    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    vi.useRealTimers();

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    await waitFor(() => expect(result.current.lastSaved).not.toBeNull());
    expect(result.current.editingPostId).toBe("post-draft");
    expect(result.current.postTitle).toBe("Rainy season");
    expect(result.current.postContent).toBe("<p>Draft, edited</p>");
  });

  it("serializes overlapping autosaves before publishing (since the 1e fix round, F1: a second autosave waits for the first, so the publish follows the first)", async () => {
    mockFeed();
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.drafts).toHaveLength(1));
    const finish: ((response: Response) => void)[] = [];
    const base = currentHandler();
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "PATCH" && readPost(init).status === "draft") {
        return await new Promise<Response>((resolve) => {
          finish.push(resolve);
        });
      }

      return await base(input, init);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => result.current.handleEditDraft(draft));
    act(() => result.current.setPostContent("<p>First edit</p>"));
    await act(async () => vi.advanceTimersByTime(31_000));
    act(() => result.current.setPostContent("<p>Latest edit</p>"));
    await act(async () => vi.advanceTimersByTime(31_000));
    expect(patchCalls()).toHaveLength(1);
    let publishing!: Promise<void>;
    act(() => {
      publishing = result.current.handlePost("published");
    });
    await act(async () => {
      requiredItem(finish, 0)(jsonResponse(200, { post: draft }));
      await publishing;
    });
    expect(patchCalls()).toHaveLength(2);
    expect(readPost(requiredItem(patchCalls(), 1)[1])).toMatchObject({
      status: "published",
      content: "<p>Latest edit</p>",
    });
  });

  it("waits for an old composer's autosave after unmount and remount", async () => {
    mockFeed();

    const remountDraft = {
      ...draft,
      id: "post-remount",
      updated_at: "2026-11-11T12:00:00.000Z",
    };

    let finishAutosave!: (response: Response) => void;
    const base = currentHandler();
    fetchMock.mockImplementation(async (input, init) => {
      if (input.startsWith("/api/posts?status=draft")) {
        return jsonResponse(200, { posts: [remountDraft] });
      }

      if (input === "/api/posts/post-remount" && init?.method === "PATCH") {
        if (readPost(init).status === "draft") {
          return await new Promise<Response>((resolve) => {
            finishAutosave = resolve;
          });
        }

        return jsonResponse(200, {
          post: { ...remountDraft, status: "published" },
        });
      }

      return await base(input, init);
    });
    const first = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(first.result.current.drafts).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => first.result.current.handleEditDraft(remountDraft));
    act(() => first.result.current.setPostContent("<p>Old editor</p>"));
    await act(async () => vi.advanceTimersByTime(31_000));
    vi.useRealTimers();
    first.unmount();

    const second = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(second.result.current.drafts).toHaveLength(1));
    act(() => second.result.current.handleEditDraft(remountDraft));
    act(() => second.result.current.setPostContent("<p>Latest editor</p>"));
    let publishing!: Promise<void>;
    act(() => {
      publishing = second.result.current.handlePost("published");
    });
    await act(async () => {});
    expect(patchCalls()).toHaveLength(1);
    await act(async () => {
      finishAutosave(
        jsonResponse(200, {
          post: { ...remountDraft, updated_at: "2026-11-11T12:01:00.000Z" },
        }),
      );
      await publishing;
    });
    expect(patchCalls()).toHaveLength(2);
    expect(readPost(requiredItem(patchCalls(), 1)[1])).toMatchObject({
      status: "published",
      content: "<p>Latest editor</p>",
      expected_updated_at: "2026-11-11T12:01:00.000Z",
    });
  });

  // An autosave in flight writes status "draft"; if it landed after a
  // publish it would unpublish the update, so publishing waits for it.
  it("publishes only after an autosave in flight has finished", async () => {
    mockFeed();
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.drafts).toHaveLength(1));

    let finishAutosave = (_response: Response) => {};
    const base = currentHandler();
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "PATCH" && readPost(init).status === "draft") {
        return await new Promise<Response>((resolve) => {
          finishAutosave = resolve;
        });
      }

      return await base(input, init);
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    act(() => result.current.handleEditDraft(draft));
    act(() => result.current.setPostContent("<p>Draft, edited</p>"));
    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    vi.useRealTimers();
    await waitFor(() => expect(patchCalls()).toHaveLength(1));

    let publishing!: Promise<void>;
    act(() => {
      publishing = result.current.handlePost("published");
    });
    // The publish waits behind the autosave rather than racing it.
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(patchCalls()).toHaveLength(1);

    await act(async () => {
      finishAutosave(jsonResponse(200, { post: draft }));
      await publishing;
    });
    expect(patchCalls()).toHaveLength(2);
    const last = patchCalls()[1];
    assert.isDefined(last);
    expect(readPost(last[1]).status).toBe("published");
  });
});

describe("saving moves a post to the list for its saved status", () => {
  const live: Post = {
    id: "post-live",
    content: "<p>Live update</p>",
    post_type: "Update",
    visibility: "public",
    status: "published",
    media: [],
    created_at: "2026-01-29T12:00:00Z",
    updated_at: "2026-01-29T12:00:00Z",
  };

  const draft: Post = { ...live, id: "post-draft", status: "draft" };

  function mockSave(saved: Post) {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts?status=published")) {
        return jsonResponse(200, { posts: [live] });
      }

      if (url.startsWith("/api/posts?status=draft")) {
        return jsonResponse(200, { posts: [draft] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      if (url.startsWith("/api/posts/")) {
        return jsonResponse(200, { post: saved });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
  }

  it("moves a published update into drafts when it is saved as a draft", async () => {
    mockSave({ ...live, status: "draft", content: "<p>Back to draft</p>" });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(1));

    act(() => result.current.handleEditDraft(live));
    act(() => result.current.setPostContent("<p>Back to draft</p>"));
    await act(() => result.current.handlePost("draft"));

    expect(result.current.posts.map((post) => post.id)).toEqual([]);
    expect(result.current.drafts.map((post) => post.id)).toEqual([
      "post-live",
      "post-draft",
    ]);
  });

  it("moves a draft into the feed when published from the Published tab", async () => {
    mockSave({ ...draft, status: "published" });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.drafts).toHaveLength(1));

    expect(result.current.activeTab).toBe("published");
    act(() => result.current.handleEditDraft(draft));
    await act(() => result.current.handlePost("published"));

    expect(result.current.drafts).toEqual([]);
    expect(result.current.posts.map((post) => post.id)).toEqual([
      "post-draft",
      "post-live",
    ]);
  });
});

describe("follower requests", () => {
  const request = {
    id: "req-1",
    name: "Logan Rivera",
    status: "pending",
    created_at: "2026-11-01T10:00:00.000Z",
  };

  function serve(patchStatus: number) {
    fetchMock.mockImplementation(async (url, init) => {
      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests?")) {
        return jsonResponse(200, { requests: [request] });
      }

      if (url === "/api/follower-requests/req-1" && init?.method === "PATCH") {
        return jsonResponse(
          patchStatus,
          patchStatus === 200 ? { request } : { error: "nope" },
        );
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
  }

  it("confirms acceptance of the request without promising access to updates", async () => {
    serve(200);
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.pendingRequests).toHaveLength(1));

    await act(async () => {
      await result.current.handleResolveRequest("req-1", true);
    });

    const patch = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === "/api/follower-requests/req-1" && init?.method === "PATCH",
    );

    expect(JSON.parse(z.string().parse(patch?.[1]?.body))).toEqual({
      status: "approved",
    });
    expect(result.current.pendingRequests).toHaveLength(0);
    expect(toast.success).toHaveBeenCalledWith("Request accepted");
  });

  it("saves a decline on the server", async () => {
    serve(200);
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.pendingRequests).toHaveLength(1));
    await act(async () => {
      await result.current.handleResolveRequest("req-1", false);
    });

    const patch = fetchMock.mock.calls.find(
      ([url, init]) =>
        url === "/api/follower-requests/req-1" && init?.method === "PATCH",
    );

    expect(JSON.parse(z.string().parse(patch?.[1]?.body))).toEqual({
      status: "rejected",
    });
    expect(toast.success).toHaveBeenCalledWith("Request declined");
  });

  function serveDecision(
    decide: (id: string) => Promise<Response>,
    readAgain: () => Promise<Response>,
    waiting = [request],
  ) {
    let reads = 0;

    fetchMock.mockImplementation(async (url, init) => {
      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests?")) {
        reads += 1;

        return reads === 1
          ? jsonResponse(200, { requests: waiting })
          : await readAgain();
      }

      if (init?.method === "PATCH") {
        return await decide(url.replace("/api/follower-requests/", ""));
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    return () => reads;
  }

  async function decideAfterLoad() {
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.pendingRequests).toHaveLength(1));
    await act(async () => {
      await result.current.handleResolveRequest("req-1", true);
    });
    expect(toast.success).not.toHaveBeenCalled();

    return result;
  }

  it("AL-3339 ISM-11: a refused decision reads the pending list again and shows the server's row, not the old copy", async () => {
    const current = { ...request, name: "Logan Rivera-Cole" };

    const reads = serveDecision(
      async () => jsonResponse(500, { error: "nope" }),
      async () => jsonResponse(200, { requests: [current] }),
    );

    const result = await decideAfterLoad();

    expect(reads()).toBe(2);
    expect(result.current.pendingRequests).toEqual([current]);
    expect(result.current.requestsError).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn’t update that request. Try again.",
    );
  });

  it.each([
    {
      failure: "another decision came first",
      decide: async () => jsonResponse(404, { error: "Request not found" }),
    },
    {
      failure: "the reply was lost after the server recorded it",
      decide: async (): Promise<Response> => {
        throw new TypeError("Failed to fetch");
      },
    },
  ])(
    "AL-3339 ISM-11: a failed decision on a request that is gone says it was already answered and does not offer it again ($failure)",
    async ({ decide }) => {
      const reads = serveDecision(decide, async () =>
        jsonResponse(200, { requests: [] }),
      );

      const result = await decideAfterLoad();

      expect(reads()).toBe(2);
      expect(result.current.pendingRequests).toHaveLength(0);
      expect(result.current.requestsError).toBe(false);
      expect(toast.info).toHaveBeenCalledWith(
        "That request was already answered.",
      );
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("AL-3339 ISM-11: when the pending list can't be read again either, it is shown as not loaded, without the old copy", async () => {
    const reads = serveDecision(
      async () => jsonResponse(500, { error: "nope" }),
      async () => jsonResponse(500, { error: "down" }),
    );

    const result = await decideAfterLoad();

    expect(reads()).toBe(2);
    expect(result.current.pendingRequests).toHaveLength(0);
    expect(result.current.requestsError).toBe(true);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("AL-3339 ISM-11: the list read after one failed decision does not offer a request whose own decision is still on its way", async () => {
    const other = { ...request, id: "req-2", name: "Ada Quist" };
    const answer = Promise.withResolvers<Response>();

    serveDecision(
      async (id) =>
        id === "req-2"
          ? await answer.promise
          : jsonResponse(500, { error: "nope" }),
      async () => jsonResponse(200, { requests: [request, other] }),
      [request, other],
    );

    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.pendingRequests).toHaveLength(2));

    let accepting = Promise.resolve();
    act(() => {
      accepting = result.current.handleResolveRequest("req-2", true);
    });
    await act(() => result.current.handleResolveRequest("req-1", true));
    expect(result.current.pendingRequests).toEqual([request]);

    await act(async () => {
      answer.resolve(jsonResponse(200, { request: other }));
      await accepting;
    });
    expect(result.current.pendingRequests).toEqual([request]);
    expect(toast.success).toHaveBeenCalledWith("Request accepted");
  });
});

describe("drafts loading", () => {
  it("reports drafts as loading until they arrive, so the tab never claims there are none", async () => {
    let releaseDrafts: (response: Response) => void = () => {};

    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts?status=published")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/posts?status=draft")) {
        return await new Promise<Response>((resolve) => {
          releaseDrafts = resolve;
        });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isLoadingDrafts).toBe(true);

    await act(async () => {
      releaseDrafts(jsonResponse(200, { posts: [] }));
    });
    await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));
  });
});

describe("unsaved writing", () => {
  it("reports writing that would be lost by leaving the page", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasUnsavedWriting).toBe(false);
    act(() => result.current.setPostContent("<p>Rainy season</p>"));
    expect(result.current.hasUnsavedWriting).toBe(true);
  });
});

describe("a refused save", () => {
  function serveSave(status: number) {
    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/posts" && init?.method === "POST") {
        return jsonResponse(status, { error: "refused" });
      }

      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
  }

  it("says the updates are read-only and the draft is kept, instead of asking for a retry, when writing is refused", async () => {
    serveSave(403);
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setPostContent("<p>Rainy season</p>"));

    await act(() => result.current.handlePost("published"));

    expect(result.current.canWrite).toBe(false);
    expect(result.current.postContent).toBe("<p>Rainy season</p>");
    expect(toast.error).toHaveBeenCalledOnce();
    const firstCall = vi.mocked(toast.error).mock.calls[0];
    assert.isDefined(firstCall);
    const [message] = firstCall;
    expect(message).toMatch(/read-only/);
    expect(message).toMatch(/draft is kept/);
    expect(message).not.toMatch(/Try again/);
  });

  it("still asks for a retry when the save fails for another reason", async () => {
    serveSave(500);
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setPostContent("<p>Rainy season</p>"));

    await act(() => result.current.handlePost("published"));

    expect(result.current.canWrite).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn’t save your update. Try again.",
    );
  });
});

describe("withdrawing one's own update (AL-2680, WP7 pull request 1)", () => {
  const published = {
    id: "post-1",
    post_type: "Update",
    title: "Clinic opens",
    content: "<p>We opened.</p>",
    created_at: "2026-11-27T10:00:00.000Z",
    visibility: "public",
    status: "published",
    review_state: "approved",
  };

  const ALREADY_WITHDRAWN = () =>
    jsonResponse(409, {
      error: "Only a submitted or approved update can be withdrawn",
    });

  function feed(withdraw: () => Response | Promise<Response>) {
    const stored = { ...published };
    fetchMock.mockImplementation(async (url) => {
      if (url === "/api/posts/post-1/withdraw") {
        if (!["submitted", "approved"].includes(stored.review_state)) {
          return ALREADY_WITHDRAWN();
        }

        const answer = await withdraw();

        if (answer.ok) {
          stored.review_state = "withdrawn";
        }

        return answer;
      }

      if (url.startsWith("/api/posts?status=published")) {
        return jsonResponse(200, { posts: [{ ...stored }] });
      }

      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
  }

  const withdrawCalls = () =>
    fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === "/api/posts/post-1/withdraw" && init?.method === "POST",
    );

  it("posts to the update's withdraw route and shows it withdrawn", async () => {
    feed(() => jsonResponse(200, { success: true }));
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(1));
    await act(async () => {
      await result.current.withdrawPost("post-1");
    });
    expect(withdrawCalls()).toHaveLength(1);
    expect(result.current.posts[0]?.review_state).toBe("withdrawn");
    expect(toast.success).toHaveBeenCalledWith("Update withdrawn");
  });

  it("sends one withdrawal while one is in flight, however often it is asked (fix round C2)", async () => {
    let answer: (response: Response) => void = () => undefined;
    feed(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(1));
    const withdrawals: Promise<void>[] = [];
    await act(async () => {
      withdrawals.push(
        result.current.withdrawPost("post-1"),
        result.current.withdrawPost("post-1"),
        result.current.withdrawPost("post-1"),
      );
    });
    answer(jsonResponse(200, { success: true }));
    await act(async () => {
      await Promise.all(withdrawals);
    });
    expect(withdrawCalls()).toHaveLength(1);
    expect(result.current.posts[0]?.review_state).toBe("withdrawn");
  });

  it("shows loading when overlapping withdrawals refresh a failed published feed (REQ28-Q08)", async () => {
    const posts = [published, { ...published, id: "post-2" }];
    const firstRefresh = Promise.withResolvers<Response>();
    const secondWithdrawal = Promise.withResolvers<Response>();
    const recovery = Promise.withResolvers<Response>();
    feed(() => jsonResponse(200, { success: true }));
    const base = currentHandler();
    let publishedRead = Promise.resolve(jsonResponse(200, { posts }));
    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/posts/post-2/withdraw") {
        return await secondWithdrawal.promise;
      }

      if (url.startsWith("/api/posts?status=published")) {
        return await publishedRead;
      }

      return await base(url, init);
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(2));

    publishedRead = firstRefresh.promise;
    let first: Promise<void>;
    let second: Promise<void>;
    await act(async () => {
      first = result.current.withdrawPost("post-1");
      second = result.current.withdrawPost("post-2");
    });
    expect(result.current.posts[0]?.review_state).toBe("withdrawn");
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      firstRefresh.resolve(jsonResponse(500, { error: "unavailable" }));
      await first;
    });
    expect(result.current.posts).toEqual([]);
    expect(result.current.feedError).not.toBeNull();

    publishedRead = recovery.promise;
    await act(async () => {
      secondWithdrawal.resolve(jsonResponse(200, { success: true }));
    });
    expect(result.current.posts).toEqual([]);
    expect(result.current.feedError).toBeNull();
    expect(result.current.isLoading).toBe(true);

    const withdrawn = posts.map((post) => ({
      ...post,
      review_state: "withdrawn",
    }));

    await act(async () => {
      recovery.resolve(jsonResponse(200, { posts: withdrawn }));
      await second;
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.posts).toEqual(withdrawn);
  });

  it("starts a newer read of the published list on a withdrawal, so a Retry still in flight cannot show the update published again (WP7 1b, item 13)", async () => {
    const stored = { ...published };
    const retry = Promise.withResolvers<Response>();
    let reads = 0;
    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/posts" && init?.method === "POST") {
        return jsonResponse(201, { post: { ...stored } });
      }

      if (url === "/api/posts/post-1/withdraw") {
        if (!["submitted", "approved"].includes(stored.review_state)) {
          return ALREADY_WITHDRAWN();
        }

        stored.review_state = "withdrawn";

        return jsonResponse(200, { success: true });
      }

      if (url.startsWith("/api/posts?status=published")) {
        reads += 1;

        if (reads === 1) {
          return jsonResponse(500, { error: "first failure" });
        }

        if (reads === 2) {
          return await retry.promise;
        }

        return jsonResponse(200, { posts: [{ ...stored }] });
      }

      if (url.startsWith("/api/posts")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.feedError).not.toBeNull());
    let inFlight: Promise<void> = Promise.resolve();
    act(() => {
      inFlight = result.current.reloadPosts();
    });
    act(() => result.current.setPostContent("<p>We opened.</p>"));
    await act(() => result.current.handlePost("published"));
    expect(result.current.posts.map((post) => post.id)).toEqual(["post-1"]);
    await act(async () => {
      await result.current.withdrawPost("post-1");
    });
    await act(async () => {
      retry.resolve(jsonResponse(200, { posts: [{ ...published }] }));
      await inFlight;
    });
    await waitFor(() =>
      expect(result.current.posts[0]?.review_state).toBe("withdrawn"),
    );
    expect(result.current.posts).toHaveLength(1);
  });

  it("keeps the update as it was and says so when the withdrawal fails", async () => {
    feed(() => jsonResponse(500, { error: "unavailable" }));
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(1));
    await act(async () => {
      await result.current.withdrawPost("post-1");
    });
    expect(withdrawCalls()).toHaveLength(1);
    expect(result.current.posts[0]?.review_state).toBe("approved");
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn’t withdraw that update. Try again.",
    );
  });
});

describe("saving a new update again after an unconfirmed save (AL-3339 ISM-06)", () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  const CHANGED =
    "This update changed while you were editing. Reload it before saving again.";

  const other = {
    id: "other",
    content: "<p>Another update</p>",
    post_type: "Update",
    visibility: "public",
    status: "published",
    updated_at: "2026-11-29T07:00:00.000Z",
  };

  type Answer = () => Response | Promise<Response>;

  const lost: Answer = () => new Response('{"post":', { status: 201 });

  const created =
    (id: string, content: string, revision: string): Answer =>
    () =>
      jsonResponse(201, {
        post: { id, content, status: "published", updated_at: revision },
        revision,
      });

  const changed =
    (id: string): Answer =>
    () =>
      jsonResponse(409, { error: CHANGED, id });

  function serveCreates(answers: readonly Answer[]) {
    const keys: (string | null)[] = [];
    const remaining = [...answers];

    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/posts" && init?.method === "POST") {
        keys.push(new Headers(init.headers).get("Idempotency-Key"));
        const answer = remaining.shift();
        assert.isDefined(answer);

        return await answer();
      }

      if (init?.method === "DELETE") {
        return jsonResponse(200, { success: true });
      }

      if (url.startsWith("/api/posts?")) {
        return jsonResponse(200, {
          posts: url.includes("status=published") ? [other] : [],
        });
      }

      return jsonResponse(200, { requests: [] });
    });

    return keys;
  }

  async function openPage() {
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));

    return result;
  }

  it("sends the same key when the save is sent again, changed words included, and a fresh one for the next new update", async () => {
    const keys = serveCreates([
      lost,
      lost,
      created("post-1", "<p>Rainy season</p>", "2026-11-29T08:01:00.000Z"),
      created("post-2", "<p>Second update</p>", "2026-11-29T08:02:00.000Z"),
    ]);

    const result = await openPage();
    act(() => result.current.setPostContent("<p>Rainy</p>"));
    await act(() => result.current.handlePost("published"));
    expect(result.current.editingPostId).toBeNull();
    expect(result.current.postContent).toBe("<p>Rainy</p>");

    await act(() => result.current.handlePost("published"));
    act(() => result.current.setPostContent("<p>Rainy season</p>"));
    await act(() => result.current.handlePost("published"));
    expect(result.current.postContent).toBe("");

    act(() => result.current.setPostContent("<p>Second update</p>"));
    await act(() => result.current.handlePost("published"));

    expect(keys).toHaveLength(4);
    expect(keys[0]).toMatch(UUID);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[3]).toMatch(UUID);
    expect(keys[3]).not.toBe(keys[0]);
  });

  it("keeps the key when another update is deleted in between", async () => {
    const keys = serveCreates([lost, lost]);
    const result = await openPage();
    act(() => result.current.setPostContent("<p>Rainy season</p>"));
    await act(() => result.current.handlePost("published"));

    act(() => result.current.requestDeletePost("other"));
    await act(() => result.current.confirmDeletePost());
    expect(result.current.posts).toEqual([]);

    await act(() => result.current.handlePost("published"));

    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(UUID);
    expect(keys[1]).toBe(keys[0]);
  });

  it.each([
    [
      "discards it",
      (page: ReturnType<typeof useWorkerFeedPageView>) => page.cancelEditing(),
    ],
    [
      "opens another update",
      (page: ReturnType<typeof useWorkerFeedPageView>) => {
        page.handleEditDraft(firstDraft(page.posts));
        page.cancelEditing();
      },
    ],
    [
      "clears the words but keeps the chosen type",
      (page: ReturnType<typeof useWorkerFeedPageView>) => {
        page.setPostType("Story");
        page.setPostContent("<p></p>");
      },
    ],
  ])(
    "takes a fresh key once the missionary %s",
    async (_name, leaveTheWords) => {
      vi.spyOn(window, "scrollTo").mockReturnValue(undefined);
      const keys = serveCreates([lost, lost]);
      const result = await openPage();
      act(() => result.current.setPostContent("<p>First words</p>"));
      await act(() => result.current.handlePost("published"));

      act(() => leaveTheWords(result.current));
      act(() => result.current.setPostContent("<p>Unrelated words</p>"));
      await act(() => result.current.handlePost("published"));

      expect(keys).toHaveLength(2);
      expect(keys[0]).toMatch(UUID);
      expect(keys[1]).toMatch(UUID);
      expect(keys[1]).not.toBe(keys[0]);
    },
  );

  it.each([
    ["after that save ended", false],
    ["before that save ended", true],
  ])(
    "takes a fresh key when the composer was emptied during a save that failed, and new words were typed %s",
    async (_name, typedDuringSave) => {
      const saving = Promise.withResolvers<Response>();
      const keys = serveCreates([() => saving.promise, lost]);
      const result = await openPage();
      act(() => result.current.setPostContent("<p>First words</p>"));

      let first = Promise.resolve();
      act(() => {
        first = result.current.handlePost("published");
      });
      act(() => result.current.setPostContent(""));

      if (typedDuringSave) {
        act(() => result.current.setPostContent("<p>Unrelated words</p>"));
      }

      await act(async () => {
        saving.resolve(await lost());
        await first;
      });

      if (!typedDuringSave) {
        act(() => result.current.setPostContent("<p>Unrelated words</p>"));
      }

      await act(() => result.current.handlePost("published"));

      expect(keys).toHaveLength(2);
      expect(keys[0]).toMatch(UUID);
      expect(keys[1]).toMatch(UUID);
      expect(keys[1]).not.toBe(keys[0]);
    },
  );

  it("points the composer at the update its key created when that changed elsewhere, and keeps the typed words", async () => {
    const keys = serveCreates([lost, changed("post-1")]);
    const result = await openPage();
    act(() => result.current.setPostContent("<p>First words</p>"));
    await act(() => result.current.handlePost("published"));
    act(() => result.current.setPostContent("<p>Better words</p>"));
    await act(() => result.current.handlePost("published"));

    expect(keys[1]).toBe(keys[0]);
    expect(result.current.editingPostId).toBe("post-1");
    expect(result.current.postContent).toBe("<p>Better words</p>");
    expect(result.current.hasUnsavedWriting).toBe(true);
    expect(result.current.saveHold).toEqual({
      message: CHANGED,
      refreshing: false,
      changed: true,
    });
    expect(toast.error).toHaveBeenLastCalledWith(CHANGED);

    await act(() => result.current.handlePost("published"));
    expect(keys).toHaveLength(2);
  });

  it("keeps words typed while the changed answer was on its way", async () => {
    const saving = Promise.withResolvers<Response>();
    serveCreates([() => saving.promise]);
    const result = await openPage();
    act(() => result.current.setPostContent("<p>Sent words</p>"));

    let save = Promise.resolve();
    act(() => {
      save = result.current.handlePost("published");
    });
    act(() => result.current.setPostContent("<p>Later words</p>"));
    await act(async () => {
      saving.resolve(await changed("post-1")());
      await save;
    });

    expect(result.current.editingPostId).toBe("post-1");
    expect(result.current.postContent).toBe("<p>Later words</p>");
  });

  it("leaves an emptied composer alone when the changed answer arrives", async () => {
    const saving = Promise.withResolvers<Response>();
    serveCreates([() => saving.promise]);
    const result = await openPage();
    act(() => result.current.setPostContent("<p>Sent words</p>"));

    let save = Promise.resolve();
    act(() => {
      save = result.current.handlePost("published");
    });
    act(() => result.current.setPostContent(""));
    await act(async () => {
      saving.resolve(await changed("post-1")());
      await save;
    });

    expect(result.current.editingPostId).toBeNull();
    expect(result.current.saveHold).toBeNull();
  });
});

describe("what the page says after a save (AL-2680, round 2, G2)", () => {
  const NOT_LINKED =
    "Your worker record is not linked to your sign-in yet: ask your organization’s staff.";

  function serve(answer: () => Response) {
    let created:
      | (ReturnType<typeof readPost> & {
          id: string;
          created_at: string;
          updated_at: string;
        })
      | null = null;

    fetchMock.mockImplementation(async (url, init) => {
      if (url === "/api/posts" && init?.method === "POST") {
        const response = answer();

        if (response.ok) {
          created = {
            ...readPost(init),
            id: "post-9",
            created_at: "2026-11-29T08:00:00.000Z",
            updated_at: "2026-11-29T08:00:00.000Z",
          };
        }

        return response;
      }

      if (url.startsWith("/api/posts?")) {
        const params = new URLSearchParams(url.slice("/api/posts?".length));
        const id = params.get("id");

        return jsonResponse(200, {
          posts:
            created &&
            params.get("status") === created.status &&
            (!id || id === created.id)
              ? [created]
              : [],
        });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });
  }

  it("reads back an ID-only save with a revision before showing the published row", async () => {
    const revision = "2026-11-29T08:00:00.000Z";
    serve(() => jsonResponse(201, { post: { id: "post-9" }, revision }));
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setPostContent("<p>Rainy season</p>"));
    await act(() => result.current.handlePost("published"));
    expect(result.current.posts).toMatchObject([
      { id: "post-9", updated_at: revision, content: "<p>Rainy season</p>" },
    ]);
    expect(result.current.saveHold).toBeNull();
    expect(toast.success).toHaveBeenCalledWith("Update saved");
  });

  it.each([
    ["truncated success JSON", () => new Response('{"post":', { status: 201 })],
    [
      "an unusable save acknowledgement",
      () => jsonResponse(201, { revision: "r1" }),
    ],
  ])(
    "keeps the composer and reports an unconfirmed write on %s",
    async (_, answer) => {
      serve(answer);
      const { result } = renderHook(() => useWorkerFeedPageView());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      act(() => result.current.setPostContent("<p>Still here</p>"));
      await act(() => result.current.handlePost("published"));
      expect(result.current.postContent).toBe("<p>Still here</p>");
      expect(result.current.isSaving).toBe(false);
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn’t reach the server, so this save may not have gone through. What you wrote is still here.",
      );
    },
  );

  it("keeps what the missionary typed and says the update is saved, never published, when the answer carries only its id", async () => {
    serve(() => jsonResponse(201, { post: { id: "post-9" } }));
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setPostContent("<p>Rainy season</p>"));

    await act(() => result.current.handlePost("published"));

    expect(toast.success).toHaveBeenCalledWith("Update saved");
    expect(vi.mocked(toast.success).mock.calls.flat()).not.toContain(
      "Update published",
    );
    const saved = result.current.posts.find((post) => post.id === "post-9");
    expect(saved?.content).toBe("<p>Rainy season</p>");
    expect(saved?.status).toBe("published");
    expect(Number.isNaN(Date.parse(saved?.created_at ?? ""))).toBe(false);
  });

  it("turns to the workspace's one not-set-up state and keeps the draft and the composer writable when the sign-in has no worker record here (D-18, AL-2678 WP5 rest part C: the route's 409 WORKER_RECORD_NOT_SET_UP replaces WP7's 403 worker_not_linked)", async () => {
    serve(() =>
      jsonResponse(409, {
        error: NOT_LINKED,
        code: "WORKER_RECORD_NOT_SET_UP",
      }),
    );
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => result.current.setPostContent("<p>Rainy season</p>"));

    await act(() => result.current.handlePost("published"));

    expect(result.current.notSetUp).toBe(true);
    expect(toast.error).not.toHaveBeenCalledWith(
      "Your updates are read-only, so this wasn’t saved. Your draft is kept.",
    );
    expect(result.current.canWrite).toBe(true);
    expect(result.current.postContent).toBe("<p>Rainy season</p>");
  });
});

describe("fix round C5: the not-set-up answer anywhere on Updates switches the page to the one notice, with no toast", () => {
  const REFUSAL = {
    error:
      "Your sign-in isn’t connected to a worker record in this organization yet.",
    code: "WORKER_RECORD_NOT_SET_UP",
  };

  const published = {
    id: "post-1",
    content: "<p>News</p>",
    created_at: "2026-11-01T00:00:00.000Z",
    post_type: "Update",
    status: "published",
    visibility: "public",
    review_state: "approved",
  };

  function serve(refused: (url: string, method: string) => boolean) {
    fetchMock.mockImplementation(async (url, init) => {
      const method = init?.method ?? "GET";

      if (refused(url, method)) {
        return jsonResponse(409, REFUSAL);
      }

      if (url.startsWith("/api/posts?status=published")) {
        return jsonResponse(200, { posts: [published] });
      }

      if (url.startsWith("/api/posts?")) {
        return jsonResponse(200, { posts: [] });
      }

      if (url.startsWith("/api/follower-requests?")) {
        return jsonResponse(200, {
          requests: [{ id: "req-1", name: "Pat", status: "pending" }],
        });
      }

      return jsonResponse(200, { success: true });
    });
  }

  it("a first load whose own updates and follower requests answer it raises no error toast (red: Could not load feed and Could not load follower requests beside the notice)", async () => {
    serve(
      (url) =>
        url.startsWith("/api/posts?status=draft") ||
        url.startsWith("/api/follower-requests"),
    );
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.notSetUp).toBe(true));
    await waitFor(() => expect(result.current.isLoadingDrafts).toBe(false));
    await waitFor(() => expect(result.current.isLoadingRequests).toBe(false));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("an update delete it answers turns to the notice, with no delete error and no toast (red: Couldn’t delete that update)", async () => {
    serve((url, method) => url === "/api/posts/post-1" && method === "DELETE");
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(1));
    act(() => result.current.requestDeletePost("post-1"));
    await act(() => result.current.confirmDeletePost());
    expect(result.current.notSetUp).toBe(true);
    expect(result.current.deleteError).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a withdrawal it answers turns to the notice with no toast (red: Couldn’t withdraw that update)", async () => {
    serve((url) => url === "/api/posts/post-1/withdraw");
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.posts).toHaveLength(1));
    await act(() => result.current.withdrawPost("post-1"));
    expect(result.current.notSetUp).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a follower decision it answers turns to the notice with no toast (red: Couldn’t update that request)", async () => {
    serve(
      (url, method) =>
        url === "/api/follower-requests/req-1" && method === "PATCH",
    );
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.pendingRequests).toHaveLength(1));
    await act(() => result.current.handleResolveRequest("req-1", true));
    expect(result.current.notSetUp).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("AL-3339 ISM-11: a follower decision it answers keeps no old copy; the list read before the notice goes away brings the request back", async () => {
    serve(
      (url, method) =>
        url === "/api/follower-requests/req-1" && method === "PATCH",
    );
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.pendingRequests).toHaveLength(1));
    await act(() => result.current.handleResolveRequest("req-1", true));
    expect(result.current.notSetUp).toBe(true);
    expect(result.current.pendingRequests).toHaveLength(0);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(result.current.notSetUp).toBe(false));
    expect(result.current.pendingRequests).toHaveLength(1);
  });
});

describe("a save whose read-back failed (WP7 1b, item 4)", () => {
  const R1 = "2026-11-27T10:00:00.000Z";
  const R2 = "2026-11-27T10:01:00.000Z";

  const CHANGED =
    "This update changed while you were editing. Reload it before saving again.";

  type Row = {
    id: string;
    post_type: string;
    title: string | null;
    content: string;
    created_at: string;
    updated_at: string | null;
    visibility: string;
    status: Post["status"];
    media: NonNullable<Post["media"]>;
    review_state?: Post["review_state"];
  };

  const sentStatus = (value: string): Row["status"] => {
    if (value === "draft" || value === "published") {
      return value;
    }

    throw new Error(`the page sent the status ${value}`);
  };

  function server({
    rows = [
      {
        id: "draft-1",
        post_type: "Update",
        title: "Clinic",
        content: "<p>One</p>",
        created_at: R1,
        updated_at: R1,
        visibility: "public",
        status: "draft",
        media: [],
      },
    ],
    bare = [1],
    bareCreate = true,
    answerRevision = true,
    refuse = () => false,
  }: {
    rows?: Row[];
    bare?: number[];
    bareCreate?: boolean;
    answerRevision?: boolean;
    refuse?: (url: string, method: string) => boolean;
  } = {}) {
    const stored = new Map(rows.map((row) => [row.id, { ...row }]));

    function storedPost(id: string) {
      const row = stored.get(id);
      assert.isDefined(row, `Missing stored post ${id}`);

      return row;
    }

    const sent: unknown[] = [];
    let clock = 0;

    const nextRevision = () =>
      `2026-11-27T10:${String(++clock).padStart(2, "0")}:00.000Z`;

    let saves = 0;
    const deferred: { status: string; release: () => void }[] = [];
    const deferStatuses: { status: string; atRelease: boolean }[] = [];
    const heldAnswers: (() => void)[] = [];
    let holdNextAnswer = false;
    let afterBareSave: (() => void) | null = null;

    const list = (params: URLSearchParams) => {
      const status = params.get("status") ?? "published";
      const id = params.get("id");
      const limit = Number(params.get("limit") ?? "10");
      const offset = Number(params.get("offset") ?? "0");

      return [...stored.values()]
        .filter((row) => row.status === status && (!id || row.id === id))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(offset, offset + limit)
        .map((row) => ({ ...row }));
    };

    fetchMock.mockImplementation(async (url, init) => {
      const method = init?.method ?? "GET";

      if (refuse(url, method)) {
        return jsonResponse(409, {
          error:
            "Your sign-in isn’t connected to a worker record in this organization yet.",
          code: "WORKER_RECORD_NOT_SET_UP",
        });
      }

      if (url === "/api/posts" && method === "POST") {
        const body = readPost(init);
        const stamp = nextRevision();

        const row: Row = {
          id: `new-${stored.size + 1}`,
          post_type: body.post_type,
          title: (body.title ?? "").trim() || null,
          content: normalizeStoredPostContent(body.content),
          created_at: stamp,
          updated_at: stamp,
          visibility:
            body.visibility === "partners" ? "partners_only" : body.visibility,
          status: sentStatus(body.status),
          media: body.media ?? [],
        };

        stored.set(row.id, row);

        return jsonResponse(201, {
          post: bareCreate ? { id: row.id } : { ...row },
          ...(answerRevision && { revision: row.updated_at }),
        });
      }

      const patched = /^\/api\/posts\/([^/?]+)$/.exec(url);

      if (patched && init?.method === "PATCH") {
        const id = patched[1];
        assert.isDefined(id);
        const row = storedPost(id);
        const body = readPost(init);
        sent.push(body.expected_updated_at);

        if (
          body.expected_updated_at !== undefined &&
          body.expected_updated_at !== null &&
          body.expected_updated_at !== row.updated_at
        ) {
          return jsonResponse(409, { error: CHANGED });
        }

        if (body.autosave === true && row.status !== "draft") {
          return jsonResponse(409, { error: CHANGED });
        }

        saves += 1;
        Object.assign(row, {
          title: (body.title ?? "").trim() || null,
          content: normalizeStoredPostContent(body.content),
          post_type: body.post_type,
          visibility:
            body.visibility === "partners" ? "partners_only" : body.visibility,
          status: body.status,
          media: body.media ?? row.media,
          updated_at: nextRevision(),
          ...(body.status === "published" && { review_state: "submitted" }),
        });
        const bound = answerRevision ? { revision: row.updated_at } : {};

        const answer = bare.includes(saves)
          ? jsonResponse(200, { post: { id: row.id }, ...bound })
          : jsonResponse(200, { post: { ...row }, ...bound });

        if (bare.includes(saves)) {
          afterBareSave?.();
        }

        if (!holdNextAnswer) {
          return answer;
        }

        holdNextAnswer = false;

        return await new Promise<Response>((resolve) => {
          heldAnswers.push(() => resolve(answer));
        });
      }

      if (patched && init?.method === "DELETE") {
        const id = patched[1];
        assert.isDefined(id);
        stored.delete(id);

        return jsonResponse(200, { success: true });
      }

      const withdrawn = /^\/api\/posts\/([^/?]+)\/withdraw$/.exec(url);

      if (withdrawn) {
        const id = withdrawn[1];
        assert.isDefined(id);
        const row = storedPost(id);

        if (!["submitted", "approved"].includes(row.review_state ?? "")) {
          return jsonResponse(409, {
            error: "Only a submitted or approved update can be withdrawn",
          });
        }

        Object.assign(row, { review_state: "withdrawn" });

        return jsonResponse(200, { success: true });
      }

      if (url.startsWith("/api/posts?")) {
        const params = new URLSearchParams(url.slice("/api/posts?".length));
        const answer = () => jsonResponse(200, { posts: list(params) });
        const status = params.get("status") ?? "published";
        const at = deferStatuses.findIndex((entry) => entry.status === status);

        if (at === -1) {
          return answer();
        }

        const [entry] = deferStatuses.splice(at, 1);
        const snapshot = entry?.atRelease ? null : answer();

        return await new Promise<Response>((resolve) => {
          deferred.push({
            status,
            release: () => resolve(snapshot ?? answer()),
          });
        });
      }

      if (url.startsWith("/api/follower-requests")) {
        return jsonResponse(200, { requests: [] });
      }

      unexpected.push(url);

      throw new Error(`unexpected fetch ${url}`);
    });

    return {
      sent,
      stored,
      storedPost,
      deferred,
      heldAnswers,
      deferNextRead: (status: string, atRelease = false) =>
        deferStatuses.push({ status, atRelease }),
      holdNextAnswer: () => {
        holdNextAnswer = true;
      },
      afterBareSave: (run: () => void) => {
        afterBareSave = run;
      },
      otherTab: (id: string, changes: Partial<Row>) =>
        Object.assign(storedPost(id), changes, { updated_at: nextRevision() }),
      add: (row: Row) => stored.set(row.id, { ...row }),
      remove: (id: string) => stored.delete(id),
    };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reloads the committed revision, so saving the update again from the list is not refused as changed", async () => {
    const { sent } = server();
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.drafts).toHaveLength(1));
    act(() =>
      result.current.handleEditDraft(firstDraft(result.current.drafts)),
    );
    act(() => result.current.setPostContent("<p>Two</p>"));
    await act(() => result.current.handlePost("draft"));
    act(() =>
      result.current.handleEditDraft(firstDraft(result.current.drafts)),
    );
    act(() => result.current.setPostContent("<p>Three</p>"));
    await act(() => result.current.handlePost("draft"));
    expect(sent).toEqual([R1, R2]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("reloads the committed revision after an autosave, so the next save while still editing is not refused as changed", async () => {
    const { sent } = server();
    const { result } = renderHook(() => useWorkerFeedPageView());
    await waitFor(() => expect(result.current.drafts).toHaveLength(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() =>
      result.current.handleEditDraft(firstDraft(result.current.drafts)),
    );
    act(() => result.current.setPostContent("<p>Two</p>"));
    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    vi.useRealTimers();
    await waitFor(() => expect(result.current.lastSaved).not.toBeNull());
    act(() => result.current.setPostContent("<p>Three</p>"));
    await act(() => result.current.handlePost("draft"));
    expect(sent).toEqual([R1, R2]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  describe("the page never guesses a revision (WP7 1b fix round, V1)", () => {
    const HOLD =
      "Your last save went through. Refresh this update before you edit it again.";

    async function editing(srv: ReturnType<typeof server>, list = "drafts") {
      const view = renderHook(() => useWorkerFeedPageView());
      await waitFor(() =>
        expect(
          list === "drafts"
            ? view.result.current.drafts
            : view.result.current.posts,
        ).toHaveLength(1),
      );

      const row =
        list === "drafts"
          ? view.result.current.drafts[0]
          : view.result.current.posts[0];

      assert.isDefined(row);

      act(() => view.result.current.handleEditDraft(row));

      return { ...view, srv };
    }

    it("two tabs: when another tab saved after this tab's autosave, the first tab's next save is refused, not applied, and its writing stays", async () => {
      const srv = server();
      srv.afterBareSave(() => {
        srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
      });
      const { result } = await editing(srv);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      act(() => result.current.setPostContent("<p>Two</p>"));
      await act(async () => {
        vi.advanceTimersByTime(31_000);
      });
      vi.useRealTimers();
      await waitFor(() =>
        expect(result.current.saveHold?.message).toBe(CHANGED),
      );
      expect(result.current.lastSaved).toBeNull();
      act(() => result.current.setPostContent("<p>Three</p>"));
      await act(() => result.current.handlePost("draft"));
      expect(srv.storedPost("draft-1").content).toBe("<p>Other tab</p>");
      expect(srv.sent).toEqual([R1]);
      expect(result.current.postContent).toBe("<p>Three</p>");
      expect(result.current.saveHold?.message).toBe(CHANGED);
      expect(toast.error).toHaveBeenCalledWith(CHANGED);
    });

    it("a save queued behind an autosave whose read-back failed goes out with the autosave's revision, never with none", async () => {
      const srv = server();
      const { result } = await editing(srv);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      act(() => result.current.setPostContent("<p>Two</p>"));
      srv.holdNextAnswer();
      await act(async () => {
        vi.advanceTimersByTime(31_000);
      });
      vi.useRealTimers();
      await waitFor(() => expect(srv.heldAnswers).toHaveLength(1));
      act(() => result.current.setPostContent("<p>Three</p>"));
      let saving: Promise<void> = Promise.resolve();
      act(() => {
        saving = result.current.handlePost("draft");
      });
      await act(async () => {
        const heldAnswer = srv.heldAnswers[0];
        assert.isDefined(heldAnswer);
        heldAnswer();
        await saving;
      });
      expect(srv.sent).toEqual([R1, R2]);
      expect(srv.storedPost("draft-1").content).toBe("<p>Three</p>");
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("confirms an update outside the newest ten by reading it by its id, so its next save is not refused as changed", async () => {
      const srv = server();
      const { result } = await editing(srv);

      for (let i = 1; i <= 10; i += 1) {
        srv.add({
          ...srv.storedPost("draft-1"),
          id: `newer-${i}`,
          created_at: `2026-11-27T11:${String(i).padStart(2, "0")}:00.000Z`,
        });
      }

      act(() => result.current.setPostContent("<p>Two</p>"));
      await act(() => result.current.handlePost("draft"));
      const saved = result.current.drafts.find((post) => post.id === "draft-1");
      assert.isDefined(saved);
      act(() => result.current.handleEditDraft(saved));
      act(() => result.current.setPostContent("<p>Three</p>"));
      await act(() => result.current.handlePost("draft"));
      expect(srv.sent).toEqual([R1, R2]);
      expect(srv.storedPost("draft-1").content).toBe("<p>Three</p>");
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("keeps what the missionary types while the save is being confirmed", async () => {
      const srv = server();
      const { result } = await editing(srv);
      act(() => result.current.setPostContent("<p>Two</p>"));
      srv.deferNextRead("draft");
      let saving: Promise<void> = Promise.resolve();
      act(() => {
        saving = result.current.handlePost("draft");
      });
      await waitFor(() => expect(srv.deferred).toHaveLength(1));
      act(() => result.current.setPostContent("<p>Two, and more</p>"));
      await act(async () => {
        const deferred1 = srv.deferred[0];
        assert.isDefined(deferred1);
        deferred1.release();
        await saving;
      });
      expect(result.current.postContent).toBe("<p>Two, and more</p>");
      expect(result.current.editingPostId).toBe("draft-1");
      await act(() => result.current.handlePost("draft"));
      expect(srv.sent).toEqual([R1, R2]);
      expect(srv.storedPost("draft-1").content).toBe("<p>Two, and more</p>");
    });

    it("keeps an update withdrawn while a read that confirms its save is still in flight", async () => {
      const srv = server({
        rows: [
          {
            id: "post-1",
            post_type: "Update",
            title: "Clinic opens",
            content: "<p>We opened.</p>",
            created_at: R1,
            updated_at: R1,
            visibility: "public",
            status: "published",
            media: [],
            review_state: "approved",
          },
        ],
      });

      const { result } = await editing(srv, "posts");
      act(() => result.current.setPostContent("<p>We opened, edited.</p>"));
      srv.deferNextRead("published");
      let saving: Promise<void> = Promise.resolve();
      act(() => {
        saving = result.current.handlePost("published");
      });
      await waitFor(() => expect(srv.deferred).toHaveLength(1));
      await act(async () => {
        await result.current.withdrawPost("post-1");
      });
      expect(result.current.posts[0]?.review_state).toBe("withdrawn");
      await act(async () => {
        const deferred2 = srv.deferred[0];
        assert.isDefined(deferred2);
        deferred2.release();
        await saving;
      });
      expect(
        result.current.posts.find((post) => post.id === "post-1")?.review_state,
      ).toBe("withdrawn");
    });

    it("holds the update's saves when its save cannot be confirmed, says so, and a refresh that finds the same words lets the next save go with that revision", async () => {
      const srv = server({ answerRevision: false });
      const { result } = await editing(srv);
      const base = currentHandler();
      let failNextRead = true;
      fetchMock.mockImplementation(async (input, init) => {
        if (failNextRead && input.startsWith("/api/posts?status=")) {
          failNextRead = false;

          return jsonResponse(500, { error: "unavailable" });
        }

        return await base(input, init);
      });
      act(() => result.current.setPostContent("<p>Two</p>"));
      await act(() => result.current.handlePost("draft"));
      expect(result.current.saveHold?.message).toBe(HOLD);
      expect(result.current.postContent).toBe("<p>Two</p>");
      act(() => result.current.setPostContent("<p>Three</p>"));
      await act(() => result.current.handlePost("draft"));
      expect(srv.sent).toEqual([R1]);
      expect(toast.error).toHaveBeenCalledWith(HOLD);
      await act(() => result.current.refreshHeldUpdate());
      expect(result.current.saveHold).toBeNull();
      expect(result.current.postContent).toBe("<p>Three</p>");
      await act(() => result.current.handlePost("draft"));
      expect(srv.sent).toEqual([R1, R2]);
      expect(srv.storedPost("draft-1").content).toBe("<p>Three</p>");
    });
  });

  describe("the hold and the not-set-up answer on the Updates page (WP7 1d: issue 2850 items 14 to 18, issue 2835 items 1 and 4)", () => {
    const R3 = "2026-11-27T10:02:00.000Z";

    const HOLD =
      "Your last save went through. Refresh this update before you edit it again.";

    const REFRESH_FAILED = "Couldn’t refresh this update. Try again.";

    const GONE =
      "That update isn’t on your page anymore. What you wrote is still here; saving it makes a new update.";

    function failIdReads(count: number) {
      const base = currentHandler();
      let left = count;
      fetchMock.mockImplementation(async (url, init) => {
        if (left > 0 && url.startsWith("/api/posts?") && url.includes("&id=")) {
          left -= 1;

          return jsonResponse(500, { error: "unavailable" });
        }

        return await base(url, init);
      });
    }

    function remountable() {
      let generation = 0;

      const view = renderPlainHook(() => useWorkerFeedPageView(), {
        wrapper: ({ children }) => (
          <DraftTestProvider>
            <Fragment key={generation}>{children}</Fragment>
          </DraftTestProvider>
        ),
      });

      return {
        ...view,
        remount: () => {
          generation += 1;
          view.rerender();
        },
      };
    }

    async function editingDraft() {
      const view = remountable();
      await waitFor(() => expect(view.result.current.drafts).toHaveLength(1));
      act(() =>
        view.result.current.handleEditDraft(
          firstDraft(view.result.current.drafts),
        ),
      );

      return view;
    }

    it("14: a new update whose save cannot be confirmed keeps its hold through a remount of the page, so its next save is held and never sent without a revision", async () => {
      const srv = server({ rows: [], answerRevision: false });
      const view = remountable();
      await waitFor(() =>
        expect(view.result.current.isLoadingDrafts).toBe(false),
      );
      failIdReads(1);
      act(() => view.result.current.setPostContent("<p>New</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.saveHold?.message).toBe(HOLD);
      const id = view.result.current.editingPostId;
      assert.isNotNull(id);
      srv.otherTab(id, { content: "<p>Other tab</p>" });
      act(() => view.remount());
      await waitFor(() =>
        expect(view.result.current.isLoadingDrafts).toBe(false),
      );
      expect(view.result.current.editingPostId).toBe(id);
      expect(view.result.current.saveHold?.message).toBe(HOLD);
      act(() => view.result.current.setPostContent("<p>Mine</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(srv.sent).toEqual([]);
      expect(srv.storedPost(id).content).toBe("<p>Other tab</p>");
      expect(view.result.current.postContent).toBe("<p>Mine</p>");
    });

    it("14: a revision a refresh confirmed outlives a remount of the page, so the next save goes with it", async () => {
      const srv = server({ answerRevision: false });
      const view = await editingDraft();
      failIdReads(1);
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.saveHold?.message).toBe(HOLD);
      await act(() => view.result.current.refreshHeldUpdate());
      expect(view.result.current.saveHold).toBeNull();
      act(() => view.remount());
      await waitFor(() => expect(view.result.current.drafts).toHaveLength(1));
      act(() => view.result.current.setPostContent("<p>Three</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(srv.sent).toEqual([R1, R2]);
      expect(srv.storedPost("draft-1").content).toBe("<p>Three</p>");
    });

    it("15: a hold whose stored words changed offers the stored update; it asks before replacing unsaved writing, then loads the stored words and their revision", async () => {
      const srv = server();
      srv.afterBareSave(() => {
        srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
      });
      const view = await editingDraft();
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.saveHold?.message).toBe(CHANGED);
      act(() => view.result.current.setPostContent("<p>Mine</p>"));
      await act(() => view.result.current.refreshHeldUpdate());
      expect(view.result.current.pendingEdit?.id).toBe("draft-1");
      expect(view.result.current.postContent).toBe("<p>Mine</p>");
      act(() => view.result.current.confirmEditPost());
      expect(view.result.current.postContent).toBe("<p>Other tab</p>");
      expect(view.result.current.saveHold).toBeNull();
      act(() => view.result.current.setPostContent("<p>Read it first</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(srv.sent).toEqual([R1, R3]);
      expect(srv.storedPost("draft-1").content).toBe("<p>Read it first</p>");
    });

    it("15: an update published elsewhere is found where it now is: Published shows the stored row, Drafts no stand-in, and the hold says it changed", async () => {
      const srv = server();
      srv.afterBareSave(() => {
        srv.otherTab("draft-1", { status: "published" });
      });
      const view = await editingDraft();
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.drafts).toEqual([]);
      expect(
        view.result.current.posts.find((post) => post.id === "draft-1")
          ?.updated_at,
      ).toBe(srv.storedPost("draft-1").updated_at);
      expect(view.result.current.saveHold?.message).toBe(CHANGED);
    });

    it("15: an update gone from both lists leaves them, and what was written stays as unsaved writing for a new update", async () => {
      const srv = server();
      srv.afterBareSave(() => {
        srv.remove("draft-1");
      });
      const view = await editingDraft();
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.drafts).toEqual([]);
      expect(view.result.current.editingPostId).toBeNull();
      expect(view.result.current.postContent).toBe("<p>Two</p>");
      expect(view.result.current.hasUnsavedWriting).toBe(true);
      expect(view.result.current.saveHold).toBeNull();
      expect(toast.info).toHaveBeenCalledWith(GONE);
    });

    it("deleting one of two drafts removes that draft from Drafts by its id alone, and the other stays as it was", async () => {
      const draft = (id: string, at: string): Row => ({
        id,
        post_type: "Update",
        title: id,
        content: `<p>${id}</p>`,
        created_at: at,
        updated_at: at,
        visibility: "public",
        status: "draft",
        media: [],
      });

      server({ rows: [draft("draft-1", R1), draft("draft-2", R2)] });
      const view = remountable();
      await waitFor(() => expect(view.result.current.drafts).toHaveLength(2));

      const kept = view.result.current.drafts.find(
        (post) => post.id === "draft-2",
      );

      act(() => view.result.current.requestDeletePost("draft-1"));
      await act(() => view.result.current.confirmDeletePost());
      expect(view.result.current.drafts).toEqual([kept]);
    });

    it("15: a refresh that cannot read the update says so and leaves the hold's kind, the lists and the revisions as they were", async () => {
      const srv = server();
      srv.afterBareSave(() => {
        srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
      });
      const view = await editingDraft();
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      await act(() => view.result.current.handlePost("draft"));
      const drafts = view.result.current.drafts;
      failIdReads(2);
      await act(() => view.result.current.refreshHeldUpdate());
      expect(toast.error).toHaveBeenCalledWith(REFRESH_FAILED);
      expect(view.result.current.saveHold).toMatchObject({
        message: CHANGED,
        refreshing: false,
      });
      expect(view.result.current.drafts).toEqual(drafts);
    });

    it("15: Edit on the update already being edited asks before it replaces unsaved writing", async () => {
      server();
      const view = await editingDraft();
      act(() => view.result.current.setPostContent("<p>Mine</p>"));
      act(() =>
        view.result.current.requestEditPost(
          firstDraft(view.result.current.drafts),
        ),
      );
      expect(view.result.current.pendingEdit?.id).toBe("draft-1");
      expect(view.result.current.postContent).toBe("<p>Mine</p>");
    });

    async function checkStoredLink(answerRevision: boolean) {
      const srv = server({ answerRevision });
      const view = await editingDraft();

      const linked = JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Write to us",
                marks: [
                  // oxlint-disable-next-line eslint/no-script-url -- AL-2728: Prove the server drops this script link without reporting an edit conflict.
                  { type: "link", attrs: { href: "javascript:alert(1)" } },
                ],
              },
            ],
          },
        ],
      });

      expect(normalizeStoredPostContent(linked)).not.toContain("alert(1)");
      act(() => view.result.current.setPostContent(linked));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.saveHold).toBeNull();
      act(() =>
        view.result.current.handleEditDraft(
          firstDraft(view.result.current.drafts),
        ),
      );
      act(() => view.result.current.setPostContent("<p>Next</p>"));
      await act(() => view.result.current.handlePost("draft"));

      return srv.sent;
    }

    it("16: a save is judged unchanged against its words as the server stores them, so a link the server's rule drops is not called a change", async () => {
      await expect(checkStoredLink(true)).resolves.toEqual([R1, R2]);
    });

    it("compares the stored link when a save returns no revision", async () => {
      await expect(checkStoredLink(false)).resolves.toEqual([R1, R2]);
    });

    it("17: a draft's confirming read answered before a newer read of Published never changes Published", async () => {
      const srv = server();
      const view = await editingDraft();
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      srv.deferNextRead("draft");
      let saving: Promise<void> = Promise.resolve();
      act(() => {
        saving = view.result.current.handlePost("draft");
      });
      await waitFor(() => expect(srv.deferred).toHaveLength(1));
      srv.otherTab("draft-1", { status: "published" });
      await act(() => view.result.current.reloadPosts());
      expect(view.result.current.posts.map((post) => post.id)).toEqual([
        "draft-1",
      ]);
      await act(async () => {
        const deferred3 = srv.deferred[0];
        assert.isDefined(deferred3);
        deferred3.release();
        await saving;
      });
      expect(view.result.current.posts.map((post) => post.id)).toEqual([
        "draft-1",
      ]);
    });

    it("18: a save that ends held raises no success toast, so the hold's message is its one announcement", async () => {
      server({ answerRevision: false });
      const view = await editingDraft();
      failIdReads(1);
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.saveHold?.message).toBe(HOLD);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("2835 item 1: a create's confirming read that the not-set-up answer meets turns the page to the notice, with no stand-in row, no toast, and the writing kept", async () => {
      server({
        rows: [],
        answerRevision: false,
        refuse: (url) => url.includes("&id="),
      });
      const view = remountable();
      await waitFor(() =>
        expect(view.result.current.isLoadingDrafts).toBe(false),
      );
      act(() => view.result.current.setPostContent("<p>New</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.notSetUp).toBe(true);
      expect(view.result.current.notSetUpTakesFocus).toBe(true);
      expect(view.result.current.drafts).toEqual([]);
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(view.result.current.postContent).toBe("<p>New</p>");
    });

    it("2835 item 1: Refresh update that the not-set-up answer meets turns the page to the notice, with no toast and the writing kept", async () => {
      let refusing = false;
      server({
        answerRevision: false,
        refuse: (url) => refusing && url.includes("&id="),
      });
      const view = await editingDraft();
      failIdReads(1);
      act(() => view.result.current.setPostContent("<p>Two</p>"));
      await act(() => view.result.current.handlePost("draft"));
      expect(view.result.current.saveHold?.message).toBe(HOLD);
      refusing = true;
      vi.mocked(toast.success).mockClear();
      vi.mocked(toast.error).mockClear();
      await act(() => view.result.current.refreshHeldUpdate());
      expect(view.result.current.notSetUp).toBe(true);
      expect(view.result.current.notSetUpTakesFocus).toBe(true);
      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(view.result.current.postContent).toBe("<p>Two</p>");
    });

    it("2835 item 4: a Try again on drafts that the not-set-up answer meets gives the notice focus", async () => {
      let refusing = false;
      server({
        refuse: (url) => refusing && url.startsWith("/api/posts?status=draft"),
      });
      const view = remountable();
      await waitFor(() =>
        expect(view.result.current.isLoadingDrafts).toBe(false),
      );
      refusing = true;
      await act(() => view.result.current.reloadDrafts());
      expect(view.result.current.notSetUp).toBe(true);
      expect(view.result.current.notSetUpTakesFocus).toBe(true);
    });

    it("2835 item 4: a Try again on follower requests that the not-set-up answer meets gives the notice focus", async () => {
      let refusing = false;
      server({
        refuse: (url) => refusing && url.startsWith("/api/follower-requests"),
      });
      const view = remountable();
      await waitFor(() =>
        expect(view.result.current.isLoadingRequests).toBe(false),
      );
      refusing = true;
      await act(() => view.result.current.reloadRequests());
      expect(view.result.current.notSetUp).toBe(true);
      expect(view.result.current.notSetUpTakesFocus).toBe(true);
    });

    describe("the fix round of pull request 2884 (F1 to F3)", () => {
      const unrevised = (row: Partial<Row> & { id: string }): Row => ({
        post_type: "Update",
        title: "Clinic",
        content: "<p>One</p>",
        created_at: R1,
        updated_at: null,
        visibility: "public",
        status: "draft",
        media: [],
        ...row,
      });

      function otherTabAfterCreate(srv: ReturnType<typeof server>) {
        const base = currentHandler();
        fetchMock.mockImplementation(async (input, init) => {
          const answer = await base(input, init);

          if (input === "/api/posts" && init?.method === "POST") {
            const createdId = [...srv.stored.keys()].at(-1);
            assert.isDefined(createdId);
            srv.otherTab(createdId, {
              content: "<p>Other tab</p>",
            });
          }

          return answer;
        });
      }

      it("F1: a create whose confirming read settles in the page that was left holds the page that replaced it, so its next save is not sent and another tab's words stay", async () => {
        const srv = server({ rows: [] });
        const view = remountable();
        await waitFor(() =>
          expect(view.result.current.isLoadingDrafts).toBe(false),
        );
        otherTabAfterCreate(srv);
        srv.deferNextRead("draft");
        act(() => view.result.current.setPostContent("<p>New</p>"));
        let saving: Promise<void> = Promise.resolve();
        act(() => {
          saving = view.result.current.handlePost("draft");
        });
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        const [id] = srv.stored.keys();
        assert.isDefined(id);
        act(() => view.remount());
        await waitFor(() =>
          expect(view.result.current.isLoadingDrafts).toBe(false),
        );
        await act(async () => {
          const deferred4 = srv.deferred[0];
          assert.isDefined(deferred4);
          deferred4.release();
          await saving;
        });
        expect(view.result.current.editingPostId).toBe(id);
        expect(view.result.current.saveHold?.message).toBe(CHANGED);
        act(() => view.result.current.setPostContent("<p>Mine</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(srv.sent).toEqual([]);
        expect(srv.storedPost(id).content).toBe("<p>Other tab</p>");
      });

      it("F1: autosave in the page that replaced the one holding a create sends nothing", async () => {
        const srv = server({ rows: [] });
        const view = remountable();
        await waitFor(() =>
          expect(view.result.current.isLoadingDrafts).toBe(false),
        );
        otherTabAfterCreate(srv);
        srv.deferNextRead("draft");
        act(() => view.result.current.setPostContent("<p>New</p>"));
        let saving: Promise<void> = Promise.resolve();
        act(() => {
          saving = view.result.current.handlePost("draft");
        });
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        const [id] = srv.stored.keys();
        assert.isDefined(id);
        act(() => view.remount());
        await waitFor(() =>
          expect(view.result.current.drafts.map((d) => d.id)).toEqual([id]),
        );
        await act(async () => {
          const deferred5 = srv.deferred[0];
          assert.isDefined(deferred5);
          deferred5.release();
          await saving;
        });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Mine</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await act(async () => {
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        });
        expect(srv.sent).toEqual([]);
        expect(srv.storedPost(id).content).toBe("<p>Other tab</p>");
      });

      it("F1, since WP7 1e: an update read without a revision (none is stored since 20261129060000) is never saved without one", async () => {
        const srv = server({ rows: [unrevised({ id: "draft-1" })], bare: [] });
        const view = await editingDraft();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(srv.sent).not.toContain(null);
        expect(srv.storedPost("draft-1").content).toBe("<p>One</p>");
        expect(view.result.current.postContent).toBe("<p>Two</p>");
      });

      it("F1, since WP7 1e: an update read without a revision is held, never called changed, and never saved without one", async () => {
        const srv = server({
          rows: [unrevised({ id: "draft-1" })],
          answerRevision: false,
        });

        const view = await editingDraft();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(
          "Refresh this update before you save it. What you wrote is still here.",
        );
        expect(toast.error).not.toHaveBeenCalledWith(CHANGED);
        expect(srv.sent).not.toContain(null);
      });

      it("F1: Reload on a changed hold whose stored update has no revision loads it and ends the hold, so Reload does not loop", async () => {
        const srv = server();
        srv.afterBareSave(() => {
          srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
          srv.storedPost("draft-1").updated_at = null;
        });
        const view = await editingDraft();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(CHANGED);
        await act(() => view.result.current.refreshHeldUpdate());

        if (view.result.current.pendingEdit) {
          act(() => view.result.current.confirmEditPost());
        }

        expect(view.result.current.postContent).toBe("<p>Other tab</p>");
        expect(view.result.current.saveHold?.message).toBe(
          "Refresh this update before you save it. What you wrote is still here.",
        );
      });

      it("F2: a save that ends in a changed hold leaves the writing unsaved, so Reload and Edit ask before they replace it", async () => {
        const srv = server();
        srv.afterBareSave(() => {
          srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
        });
        const view = await editingDraft();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(CHANGED);
        expect(view.result.current.hasUnsavedWriting).toBe(true);
        act(() =>
          view.result.current.requestEditPost(
            firstDraft(view.result.current.drafts),
          ),
        );
        expect(view.result.current.pendingEdit?.id).toBe("draft-1");
        act(() => view.result.current.cancelEditPost());
        await act(() => view.result.current.refreshHeldUpdate());
        expect(view.result.current.pendingEdit?.id).toBe("draft-1");
        expect(view.result.current.postContent).toBe("<p>Two</p>");
      });

      it("F2: writing typed while Refresh reads stays unsaved writing", async () => {
        const srv = server({ answerRevision: false });
        const view = await editingDraft();
        failIdReads(1);
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(HOLD);
        expect(view.result.current.hasUnsavedWriting).toBe(false);
        srv.deferNextRead("draft");
        let refreshing: Promise<void> = Promise.resolve();
        act(() => {
          refreshing = view.result.current.refreshHeldUpdate();
        });
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        act(() => view.result.current.setPostContent("<p>Typed</p>"));
        await act(async () => {
          const deferred6 = srv.deferred[0];
          assert.isDefined(deferred6);
          deferred6.release();
          await refreshing;
        });
        expect(view.result.current.saveHold).toBeNull();
        expect(view.result.current.postContent).toBe("<p>Typed</p>");
        expect(view.result.current.hasUnsavedWriting).toBe(true);
      });

      it("F3: a save of a deleted draft that finishes after another draft was opened says nothing", async () => {
        const srv = server({
          rows: [
            unrevised({ id: "draft-1", updated_at: R1 }),
            unrevised({
              id: "draft-2",
              title: "Second",
              created_at: R2,
              updated_at: R2,
            }),
          ],
        });

        srv.afterBareSave(() => {
          srv.remove("draft-1");
        });
        const view = remountable();
        await waitFor(() => expect(view.result.current.drafts).toHaveLength(2));

        const first = view.result.current.drafts.find(
          (d) => d.id === "draft-1",
        );

        assert.isDefined(first);

        const second = view.result.current.drafts.find(
          (d) => d.id === "draft-2",
        );

        assert.isDefined(second);

        act(() => view.result.current.handleEditDraft(first));
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        srv.deferNextRead("draft");
        let saving: Promise<void> = Promise.resolve();
        act(() => {
          saving = view.result.current.handlePost("draft");
        });
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        act(() => view.result.current.handleEditDraft(second));
        await act(async () => {
          const deferred7 = srv.deferred[0];
          assert.isDefined(deferred7);
          deferred7.release();
          await saving;
        });
        expect(view.result.current.editingPostId).toBe("draft-2");
        expect(toast.info).not.toHaveBeenCalledWith(GONE);
      });

      it("F3: a queued save of an update the page already knows is gone puts no hold back and says nothing about a hold", async () => {
        const srv = server();
        srv.afterBareSave(() => {
          srv.remove("draft-1");
        });
        const view = await editingDraft();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        srv.holdNextAnswer();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() => expect(srv.heldAnswers).toHaveLength(1));
        act(() => view.result.current.setPostContent("<p>Three</p>"));
        let saving: Promise<void> = Promise.resolve();
        act(() => {
          saving = view.result.current.handlePost("draft");
        });
        await act(async () => {
          const heldAnswer1 = srv.heldAnswers[0];
          assert.isDefined(heldAnswer1);
          heldAnswer1();
          await saving;
        });
        expect(view.result.current.saveHold).toBeNull();
        expect(toast.error).not.toHaveBeenCalledWith(HOLD);
        expect(toast.error).not.toHaveBeenCalledWith(CHANGED);
      });

      it("F3: “Draft saved” is not shown beside a hold or beside the not-set-up notice", async () => {
        server({ answerRevision: false });
        const view = await editingDraft();
        failIdReads(1);
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(HOLD);
        expect(view.result.current.lastSaved).toBeNull();
      });

      it("F3: “Draft saved” is not shown beside the not-set-up notice a create's confirming read met", async () => {
        server({ rows: [], refuse: (url) => url.includes("&id=") });
        const view = remountable();
        await waitFor(() =>
          expect(view.result.current.isLoadingDrafts).toBe(false),
        );
        act(() => view.result.current.setPostContent("<p>New</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.notSetUp).toBe(true);
        expect(view.result.current.lastSaved).toBeNull();
      });
    });

    describe("round 2, R1: an autosave never unpublishes (issue 2850 item 32, the page's half)", () => {
      async function changedHold() {
        const srv = server();
        srv.afterBareSave(() => {
          srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
        });
        const view = await editingDraft();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(CHANGED);
        expect(view.result.current.drafts.map((post) => post.id)).toEqual([
          "draft-1",
        ]);

        return { srv, view };
      }

      async function reload(
        view: Awaited<ReturnType<typeof changedHold>>["view"],
      ) {
        await act(() => view.result.current.refreshHeldUpdate());

        if (view.result.current.pendingEdit) {
          act(() => view.result.current.confirmEditPost());
        }

        expect(view.result.current.editingPostId).toBe("draft-1");
        expect(view.result.current.saveHold).toBeNull();
      }

      it("R1: Reload update on a changed hold whose update was published in another tab opens it from Published, not Drafts, and no autosave is sent", async () => {
        const { srv, view } = await changedHold();
        srv.otherTab("draft-1", { status: "published" });
        await reload(view);
        expect(view.result.current.drafts).toEqual([]);
        expect(
          view.result.current.posts.find((post) => post.id === "draft-1")
            ?.status,
        ).toBe("published");
        const sent = srv.sent.length;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Typed</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        expect(srv.sent).toHaveLength(sent);
        expect(srv.storedPost("draft-1").status).toBe("published");
      });

      it("R1: Reload update on a changed hold whose update is still a draft keeps it in Drafts, where autosave still saves it", async () => {
        const { srv, view } = await changedHold();
        await reload(view);
        expect(view.result.current.drafts.map((post) => post.id)).toEqual([
          "draft-1",
        ]);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Typed</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        expect(srv.stored.get("draft-1")).toMatchObject({
          status: "draft",
          content: "<p>Typed</p>",
        });
      });
    });

    describe("WP7 1e: the server is the guard (issue 2850 items 28 to 31, 33 and 34)", () => {
      const TRY_AGAIN = "Couldn’t save your update. Try again.";

      const UNCONFIRMED =
        "Couldn’t reach the server, so this save may not have gone through. What you wrote is still here.";

      async function changedHold() {
        const srv = server();
        srv.afterBareSave(() => {
          srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
        });
        const view = await editingDraft();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(CHANGED);

        return { srv, view };
      }

      async function reload(
        view: Awaited<ReturnType<typeof changedHold>>["view"],
      ) {
        await act(() => view.result.current.refreshHeldUpdate());

        if (view.result.current.pendingEdit) {
          act(() => view.result.current.confirmEditPost());
        }

        expect(view.result.current.saveHold).toBeNull();
      }

      const REFRESH_REQUIRED =
        "Refresh this update before you save it. What you wrote is still here.";

      const draftRow = (id: string, title: string, at: string): Row => ({
        id,
        post_type: "Update",
        title,
        content: "<p>One</p>",
        created_at: at,
        updated_at: at,
        visibility: "public",
        status: "draft",
        media: [],
      });

      it("item 28: the next save expects the revision its own write stored, never one a later read finds, so another tab's write in between is not replaced", async () => {
        const srv = server();
        srv.afterBareSave(() => {
          srv.otherTab("draft-1", {});
        });
        const view = await editingDraft();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        act(() => view.result.current.setPostContent("<p>Three</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() =>
          expect(view.result.current.saveHold?.message).toBe(CHANGED),
        );
        expect(srv.sent).not.toContain(R3);
        expect(srv.storedPost("draft-1").content).toBe("<p>Two</p>");
        expect(view.result.current.postContent).toBe("<p>Three</p>");
      });

      it("item 29: a save refused because the stored update moved puts the page in the changed state with the writing kept, says no Try again, and autosave does not run in it", async () => {
        const srv = server({ bare: [] });
        const view = await editingDraft();
        srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
        act(() => view.result.current.setPostContent("<p>Mine</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold).toMatchObject({
          message: CHANGED,
          changed: true,
        });
        expect(view.result.current.postContent).toBe("<p>Mine</p>");
        expect(toast.error).not.toHaveBeenCalledWith(TRY_AGAIN);
        const sent = srv.sent.length;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>More</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        expect(srv.sent).toHaveLength(sent);
        expect(srv.storedPost("draft-1").content).toBe("<p>Other tab</p>");
      });

      it("item 29: an autosave refused because the stored update moved puts the page in the changed state too", async () => {
        const srv = server({ bare: [] });
        const view = await editingDraft();
        srv.otherTab("draft-1", { content: "<p>Other tab</p>" });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Mine</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() =>
          expect(view.result.current.saveHold).toMatchObject({
            message: CHANGED,
            changed: true,
          }),
        );
        expect(view.result.current.postContent).toBe("<p>Mine</p>");
        expect(srv.storedPost("draft-1").content).toBe("<p>Other tab</p>");
      });

      it("item 29: a save whose answer never arrived is not called a failed save: it may have gone through", async () => {
        server({ bare: [] });
        const view = await editingDraft();
        const base = currentHandler();
        fetchMock.mockImplementation(async (input, init) =>
          init?.method === "PATCH"
            ? await Promise.reject(new TypeError("Failed to fetch"))
            : await base(input, init),
        );
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(toast.error).not.toHaveBeenCalledWith(TRY_AGAIN);
        expect(toast.error).toHaveBeenCalledWith(UNCONFIRMED);
        expect(view.result.current.postContent).toBe("<p>Two</p>");
      });

      it("item 30: “Draft saved” and its time belong to the draft they were said of; opening another draft shows none", async () => {
        server({
          rows: [
            draftRow("draft-1", "Clinic", R1),
            draftRow("draft-2", "Second", R2),
          ],
          bare: [],
        });
        const view = remountable();
        await waitFor(() => expect(view.result.current.drafts).toHaveLength(2));

        const byId = (id: string) => {
          const found = view.result.current.drafts.find(
            (post) => post.id === id,
          );

          assert.isDefined(found);

          return found;
        };

        act(() => view.result.current.handleEditDraft(byId("draft-1")));
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() =>
          expect(view.result.current.lastSaved).not.toBeNull(),
        );
        act(() => view.result.current.handleEditDraft(byId("draft-2")));
        expect(view.result.current.lastSaved).toBeNull();
      });

      it("fix round F5 (a): a draft saved by hand leaves no saved time beside the new, empty update the composer starts", async () => {
        server({ bare: [] });
        const view = await editingDraft();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(toast.success).toHaveBeenCalledWith("Draft saved");
        expect(view.result.current.editingPostId).toBeNull();
        expect(view.result.current.lastSaved).toBeNull();
      });

      it("fix round F5 (b): an update opened without a revision is held with its own refresh notice; a save sends nothing and does not say a save went through", async () => {
        const srv = server({ bare: [] });
        const view = await editingDraft();
        act(() =>
          view.result.current.handleEditDraft({
            ...firstDraft(view.result.current.drafts),
            updated_at: undefined,
          }),
        );
        expect(view.result.current.saveHold?.message).toBe(REFRESH_REQUIRED);
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(srv.sent).toEqual([]);
        expect(toast.error).not.toHaveBeenCalledWith(HOLD);
        expect(toast.error).toHaveBeenCalledWith(REFRESH_REQUIRED);
      });

      it("item 35: switching drafts invalidates a pending Reload update", async () => {
        const { srv, view } = await changedHold();
        const second = draftRow("post-2", "Second", R2);
        srv.add(second);
        srv.deferNextRead("draft");
        let refresh!: Promise<void>;
        act(() => {
          refresh = view.result.current.refreshHeldUpdate();
        });
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        act(() => view.result.current.handleEditDraft(second));
        await act(async () => {
          const deferred8 = srv.deferred[0];
          assert.isDefined(deferred8);
          deferred8.release();
          await refresh;
        });
        expect(view.result.current.editingPostId).toBe("post-2");
        expect(view.result.current.pendingEdit).toBeNull();
        expect(view.result.current.saveHold).toBeNull();
      });

      async function autosavedDraft() {
        const srv = server({ bare: [2] });
        const view = await editingDraft();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Saved once</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() =>
          expect(view.result.current.lastSaved).not.toBeNull(),
        );

        return { srv, view };
      }

      it("item 36: a previously autosaved draft that is lost has no remaining saved stamp", async () => {
        const { srv, view } = await autosavedDraft();
        srv.afterBareSave(() => {
          srv.remove("draft-1");
        });
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.editingPostId).toBeNull();

        expect(view.result.current.lastSaved).toBeNull();
      });

      it("item 36: a previously autosaved draft that is published has no remaining saved stamp", async () => {
        const { srv, view } = await autosavedDraft();

        srv.holdNextAnswer();
        let saving!: Promise<void>;
        act(() => {
          saving = view.result.current.handlePost("published");
        });
        await waitFor(() => expect(srv.heldAnswers).toHaveLength(1));
        act(() => view.result.current.setPostContent("<p>New writing</p>"));
        await act(async () => {
          const heldAnswer2 = srv.heldAnswers[0];
          assert.isDefined(heldAnswer2);
          heldAnswer2();
          await saving;
        });
        expect(view.result.current.postContent).toBe("<p>New writing</p>");
        expect(view.result.current.lastSaved).toBeNull();
      });

      it("fix round F1 (a): a slow Refresh read that finishes after the update was reopened at a newer revision does not put the older one back", async () => {
        const srv = server({ answerRevision: false });
        const view = await editingDraft();
        failIdReads(1);
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(view.result.current.saveHold?.message).toBe(HOLD);
        srv.deferNextRead("draft");
        let refreshing: Promise<void> = Promise.resolve();
        act(() => {
          refreshing = view.result.current.refreshHeldUpdate();
        });
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        srv.otherTab("draft-1", {});
        act(() =>
          view.result.current.handleEditDraft({
            ...srv.storedPost("draft-1"),
          }),
        );
        await act(async () => {
          const deferred9 = srv.deferred[0];
          assert.isDefined(deferred9);
          deferred9.release();
          await refreshing;
        });
        act(() => view.result.current.setPostContent("<p>Three</p>"));
        await act(() => view.result.current.handlePost("draft"));
        expect(srv.sent.at(-1)).toBe(R3);
        expect(srv.storedPost("draft-1").content).toBe("<p>Three</p>");
      });

      it("fix round F1 (b): a second autosave waits for the first save to finish, so the first one's late confirmation never calls the update changed", async () => {
        const srv = server();
        const view = await editingDraft();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        srv.deferNextRead("draft", true);
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        act(() => view.result.current.setPostContent("<p>Three</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        expect(srv.sent).toEqual([R1]);
        await act(async () => {
          const deferred10 = srv.deferred[0];
          assert.isDefined(deferred10);
          deferred10.release();
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
        });
        expect(view.result.current.saveHold).toBeNull();
        expect(toast.error).not.toHaveBeenCalledWith(CHANGED);
      });

      it("fix round F1 (c): a confirmation that finishes after its draft was deleted does not bring it back", async () => {
        const srv = server();
        const view = await editingDraft();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        srv.deferNextRead("draft");
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        act(() => view.result.current.requestDeletePost("draft-1"));
        await act(() => view.result.current.confirmDeletePost());
        expect(view.result.current.drafts).toEqual([]);
        await act(async () => {
          const deferred11 = srv.deferred[0];
          assert.isDefined(deferred11);
          deferred11.release();
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
        });
        expect(view.result.current.drafts).toEqual([]);
      });

      it("fix round F2: when the page comes back, drafts whose first read met the notice are read again", async () => {
        let refusing = true;
        server({
          refuse: (url) =>
            refusing &&
            (url.startsWith("/api/follower-requests") ||
              url.startsWith("/api/posts?status=draft")),
        });
        const view = remountable();
        await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
        expect(view.result.current.draftsError).toBe(true);
        refusing = false;
        await act(async () => {
          window.dispatchEvent(new Event("focus"));
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        });
        await waitFor(() => expect(view.result.current.notSetUp).toBe(false));
        await waitFor(() =>
          expect(view.result.current.draftsError).toBe(false),
        );
        expect(view.result.current.drafts.map((post) => post.id)).toEqual([
          "draft-1",
        ]);
      });

      describe("round 2, R1: only the worker's own reads bring the page back", () => {
        type Mode = "refused" | "failing" | "requests-only" | "repaired";

        function probeServer() {
          let mode: Mode = "refused";
          let publishedFails = false;

          const srv = server({
            refuse: (url) =>
              mode === "refused" &&
              (url.startsWith("/api/follower-requests") ||
                url.startsWith("/api/posts?status=draft")),
          });

          const base = currentHandler();
          fetchMock.mockImplementation(async (url, init) => {
            const gated =
              url.startsWith("/api/follower-requests") ||
              url.startsWith("/api/posts?status=draft");

            if (
              url.startsWith("/api/posts?status=published") &&
              publishedFails
            ) {
              return jsonResponse(500, { error: "unavailable" });
            }

            if (gated && mode === "refused") {
              await new Promise((resolve) => {
                setTimeout(resolve, 15);
              });

              return await base(url, init);
            }

            if (
              (gated && mode === "failing") ||
              (mode === "requests-only" &&
                url.startsWith("/api/posts?status=draft"))
            ) {
              return jsonResponse(500, { error: "unavailable" });
            }

            return await base(url, init);
          });

          return {
            srv,
            setMode: (next: Mode) => {
              mode = next;
            },
            failPublished: (fails: boolean) => {
              publishedFails = fails;
            },
          };
        }

        function watched() {
          const history: boolean[] = [];

          const view = renderPlainHook(
            () => {
              const current = useWorkerFeedPageView();
              history.push(current.notSetUp);

              return current;
            },
            {
              wrapper: ({ children }) => (
                <DraftTestProvider>{children}</DraftTestProvider>
              ),
            },
          );

          return { view, history };
        }

        async function probe() {
          await act(async () => {
            window.dispatchEvent(new Event("focus"));
            await new Promise((resolve) => {
              setTimeout(resolve, 60);
            });
          });
        }

        it("item 38: an obsolete initial follower refusal cannot replace the result of Retry", async () => {
          server();
          const base = currentHandler();
          const first = Promise.withResolvers<Response>();
          let calls = 0;
          fetchMock.mockImplementation((input, init) => {
            if (input.startsWith("/api/follower-requests") && ++calls === 1) {
              return first.promise;
            }

            return base(input, init);
          });
          const { view } = watched();
          await waitFor(() => expect(calls).toBe(1));
          await act(() => view.result.current.reloadRequests());
          await act(async () =>
            first.resolve(
              jsonResponse(409, {
                code: "WORKER_RECORD_NOT_SET_UP",
                error: "No worker",
              }),
            ),
          );
          expect(view.result.current.requestsError).toBe(false);
          expect(view.result.current.notSetUp).toBe(false);
        });

        it("item 38: a superseded recovery read cannot clear the setup notice", async () => {
          const control = probeServer();
          const { view } = watched();
          await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
          control.setMode("repaired");
          const base = currentHandler();
          const delayed = Promise.withResolvers<Response>();
          let calls = 0;
          fetchMock.mockImplementation((input, init) => {
            if (input.startsWith("/api/follower-requests")) {
              return ++calls === 1
                ? delayed.promise
                : Promise.resolve(jsonResponse(500, { error: "unavailable" }));
            }

            return base(input, init);
          });
          await probe();
          expect(calls).toBe(1);
          await act(() => view.result.current.reloadRequests());
          await act(async () =>
            delayed.resolve(jsonResponse(200, { requests: [] })),
          );
          expect(view.result.current.notSetUp).toBe(true);
          expect(view.result.current.requestsError).toBe(true);
        });

        it("item 39: recovery retries Published when its initial response failed during the probe", async () => {
          const control = probeServer();
          const base = currentHandler();
          const published = Promise.withResolvers<Response>();
          const follower = Promise.withResolvers<Response>();
          let publishedCalls = 0;
          let followerCalls = 0;
          fetchMock.mockImplementation((input, init) => {
            if (input.includes("status=published") && ++publishedCalls === 1) {
              return published.promise;
            }

            if (
              input.startsWith("/api/follower-requests") &&
              ++followerCalls === 2
            ) {
              return follower.promise;
            }

            return base(input, init);
          });
          const { view } = watched();
          await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
          control.setMode("repaired");
          await probe();
          expect(followerCalls).toBe(2);
          await act(async () =>
            published.resolve(jsonResponse(500, { error: "unavailable" })),
          );
          expect(view.result.current.feedError).not.toBeNull();
          await act(async () =>
            follower.resolve(jsonResponse(200, { requests: [] })),
          );
          await waitFor(() => expect(view.result.current.notSetUp).toBe(false));
          expect(publishedCalls).toBe(2);
          expect(view.result.current.feedError).toBeNull();
        });

        it("shows loading after a failed refresh until Published recovers, without restoring stale posts (REQ28-Q08)", async () => {
          const control = probeServer();
          control.setMode("repaired");
          control.srv.otherTab("draft-1", { status: "published" });
          const { view } = watched();
          const { result } = view;
          await waitFor(() => expect(result.current.posts).toHaveLength(1));

          control.failPublished(true);
          await act(() => result.current.reloadPosts());
          expect(result.current.feedError).not.toBeNull();
          expect(result.current.posts).toEqual([]);
          control.setMode("refused");
          await act(() => result.current.reloadRequests());
          expect(result.current.notSetUp).toBe(true);

          control.setMode("repaired");
          control.failPublished(false);
          control.srv.remove("draft-1");
          control.srv.deferNextRead("published");
          await probe();
          expect(result.current.notSetUp).toBe(false);
          expect(result.current.isLoading).toBe(true);
          expect(result.current.posts).toEqual([]);

          await act(async () =>
            requiredItem(control.srv.deferred, 0).release(),
          );
          expect(result.current.isLoading).toBe(false);
          expect(result.current.feedError).toBeNull();
          expect(result.current.posts).toEqual([]);
        });

        it("R1: a published read that answers before the refused ones never lifts the notice, not even for a moment", async () => {
          probeServer();
          const { view, history } = watched();
          await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
          const from = history.length;
          act(() => {
            window.dispatchEvent(new Event("focus"));
          });

          for (let step = 0; step < 6; step += 1) {
            await act(async () => {
              await new Promise((resolve) => {
                setTimeout(resolve, 5);
              });
            });
          }

          await act(async () => {
            await new Promise((resolve) => {
              setTimeout(resolve, 40);
            });
          });
          expect(history.slice(from)).not.toContain(false);
          expect(view.result.current.notSetUp).toBe(true);
        });

        it("R1: a published read that succeeds while the worker's reads fail for another reason keeps the notice", async () => {
          const control = probeServer();
          const { view } = watched();
          await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
          control.setMode("failing");
          await probe();
          expect(view.result.current.notSetUp).toBe(true);
        });

        it("R1: follower requests that succeed while drafts fail keep the notice", async () => {
          const control = probeServer();
          const { view } = watched();
          await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
          control.setMode("requests-only");
          await probe();
          expect(view.result.current.notSetUp).toBe(true);
        });

        it("R1: once both of the worker's reads succeed the page comes back, with its drafts and the published updates that had failed", async () => {
          const control = probeServer();
          control.failPublished(true);
          const { view } = watched();
          await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
          await waitFor(() =>
            expect(view.result.current.feedError).not.toBeNull(),
          );
          control.failPublished(false);
          control.setMode("repaired");
          await probe();
          await waitFor(() => expect(view.result.current.notSetUp).toBe(false));
          expect(view.result.current.draftsError).toBe(false);
          expect(view.result.current.drafts.map((post) => post.id)).toEqual([
            "draft-1",
          ]);
          await waitFor(() => expect(view.result.current.feedError).toBeNull());
        });
      });

      it("fix round F6: a background ask that meets the notice again does not take focus", async () => {
        server({ refuse: (url) => url.startsWith("/api/follower-requests") });
        const view = remountable();
        await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
        expect(view.result.current.notSetUpTakesFocus).toBe(false);
        const beforeAsk = fetchMock.mock.calls.length;
        await act(async () => {
          window.dispatchEvent(new Event("focus"));
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        });
        const reads = fetchMock.mock.calls.slice(beforeAsk);
        expect(reads.length).toBeGreaterThan(0);
        expect(view.result.current.notSetUp).toBe(true);
        expect(view.result.current.notSetUpTakesFocus).toBe(false);
      });

      it("item 30: an autosave that finishes after newer typing does not stamp the composer as saved", async () => {
        const srv = server({ bare: [] });
        const view = await editingDraft();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        srv.holdNextAnswer();
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        vi.useRealTimers();
        await waitFor(() => expect(srv.heldAnswers).toHaveLength(1));
        act(() => view.result.current.setPostContent("<p>Three</p>"));
        await act(async () => {
          const heldAnswer3 = srv.heldAnswers[0];
          assert.isDefined(heldAnswer3);
          heldAnswer3();
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
        });
        expect(srv.storedPost("draft-1").content).toBe("<p>Two</p>");
        expect(view.result.current.lastSaved).toBeNull();
        expect(view.result.current.hasUnsavedWriting).toBe(true);
      });

      it("issue 2835 point 2: under the notice the page asks again when the window is focused, and comes back in the same mount once the record is repaired", async () => {
        let refusing = true;
        server({
          refuse: (url) => refusing && url.startsWith("/api/follower-requests"),
        });
        const view = remountable();
        await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
        refusing = false;
        await act(async () => {
          window.dispatchEvent(new Event("focus"));
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        });
        await waitFor(() => expect(view.result.current.notSetUp).toBe(false));
      });

      it("issue 2835 point 1: while the notice replaces the page, an open draft's autosave sends nothing", async () => {
        const srv = server({
          bare: [],
          refuse: (url) => url.startsWith("/api/follower-requests"),
        });

        const view = await editingDraft();
        await waitFor(() => expect(view.result.current.notSetUp).toBe(true));
        const sent = srv.sent.length;
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        act(() => view.result.current.setPostContent("<p>Two</p>"));
        await act(async () => {
          vi.advanceTimersByTime(31_000);
        });
        expect(srv.sent).toHaveLength(sent);
        expect(srv.storedPost("draft-1").content).toBe("<p>One</p>");
      });

      it("item 34: a draft read asked before an update was published elsewhere and reloaded does not put it back among the drafts", async () => {
        const { srv, view } = await changedHold();
        srv.deferNextRead("draft");
        let reading: Promise<void> = Promise.resolve();
        act(() => {
          reading = view.result.current.reloadDrafts();
        });
        await waitFor(() => expect(srv.deferred).toHaveLength(1));
        srv.otherTab("draft-1", { status: "published" });
        await reload(view);
        expect(view.result.current.drafts).toEqual([]);
        await act(async () => {
          const deferred12 = srv.deferred[0];
          assert.isDefined(deferred12);
          deferred12.release();
          await reading;
        });
        expect(view.result.current.drafts).toEqual([]);
        expect(
          view.result.current.posts.find((post) => post.id === "draft-1")
            ?.status,
        ).toBe("published");
      });

      it("clears stale published posts and follow requests when a reload fails while preserving typed composer text (REQ28-Q08)", async () => {
        let failReads = false;

        fetchMock.mockImplementation(async (url) => {
          if (failReads) {
            return jsonResponse(503, { error: "Unavailable" });
          }

          if (url.startsWith("/api/posts?status=published")) {
            return jsonResponse(200, {
              posts: [
                {
                  id: "pub-1",
                  title: "Field note",
                  content: "<p>Published body</p>",
                  status: "published",
                  visibility: "public",
                  post_type: "ministry_update",
                  created_at: "2026-11-01T10:00:00.000Z",
                },
              ],
            });
          }

          if (url.startsWith("/api/posts?status=draft")) {
            return jsonResponse(200, { posts: [] });
          }

          if (url.startsWith("/api/follower-requests")) {
            return jsonResponse(200, {
              requests: [
                {
                  id: "req-1",
                  donor_id: "donor-1",
                  name: "Logan Rivera",
                  avatar_url: null,
                  is_donor: true,
                  access_level: "public",
                  status: "pending",
                  created_at: "2026-11-02T12:00:00.000Z",
                },
              ],
            });
          }

          unexpected.push(url);

          return jsonResponse(404, { error: "Unexpected" });
        });

        const { result } = renderHook(() => useWorkerFeedPageView());
        await waitFor(() => expect(result.current.posts).toHaveLength(1));
        await waitFor(() =>
          expect(result.current.pendingRequests).toHaveLength(1),
        );

        act(() => {
          result.current.setPostContent("<p>Unfinished update draft</p>");
        });

        failReads = true;
        await act(async () => {
          await result.current.reloadPosts();
          await result.current.reloadRequests();
        });

        expect(result.current.posts).toEqual([]);
        expect(result.current.feedError).not.toBeNull();
        expect(result.current.pendingRequests).toEqual([]);
        expect(result.current.requestsError).toBe(true);
        expect(result.current.postContent).toBe(
          "<p>Unfinished update draft</p>",
        );
      });
    });
  });
});
