// @vitest-environment jsdom

import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import { PENDING_FOLLOW_REQUESTS_QUERY_KEY } from "../../../../../../packages/database/hooks/missionary-portal";
import { act, cleanup, waitFor } from "@testing-library/react";
import { renderDraftHook as renderHook } from "../../../../fixtures/retained-drafts";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { useWorkerFeedPageView } from "../../../../../../apps/missionary/app/feed/use-worker-feed-page-view";

const unexpected: string[] = [];

const published = {
  id: "post-1",
  post_type: "Story",
  title: "New classroom",
  content: "<p>We opened it.</p>",
  created_at: "2026-11-01T10:00:00.000Z",
  updated_at: "2026-11-01T10:00:00.000Z",
  visibility: "partners_only",
  status: "published",
  media: [{ url: "https://images.unsplash.com/photo-1", type: "image" }],
};

function json(status: number, body: unknown) {
  return Response.json(body, { status });
}

const fetchMock =
  vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (
      [
        "GET /api/posts?status=published&scope=own&limit=100&offset=0",
        "GET /api/posts?status=draft&scope=own&limit=100&offset=0",
        "GET /api/follower-requests?status=pending",
        "POST /api/posts",
        "DELETE /api/posts/post-1",
        "PATCH /api/follower-requests/req-1",
      ].includes(request)
    ) {
      return await fetchMock(path, init);
    }

    unexpected.push(request);
    throw new Error(request);
  });
  vi.stubGlobal("scrollTo", vi.fn());
  fetchMock.mockImplementation(async (url, init) => {
    const method = init?.method ?? "GET";

    if (url.startsWith("/api/posts?status=published")) {
      return json(200, { posts: [published] });
    }

    if (url.startsWith("/api/posts?status=draft")) {
      return json(200, { posts: [] });
    }

    if (url.startsWith("/api/follower-requests?")) {
      return json(200, {
        requests: [
          {
            id: "req-1",
            name: "Logan Rivera",
            status: "pending",
            initials: "LR",
          },
        ],
      });
    }

    if (url === "/api/posts" && method === "POST") {
      return json(201, { post: { ...published, id: "post-2" } });
    }

    if (url === "/api/posts/post-1" && method === "DELETE") {
      return json(200, {});
    }

    if (url === "/api/follower-requests/req-1") {
      return json(200, {});
    }

    unexpected.push(url);
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

async function ready() {
  const view = renderHook(() => useWorkerFeedPageView());
  await waitFor(() => expect(view.result.current.isLoading).toBe(false));
  await waitFor(() =>
    expect(view.result.current.isLoadingRequests).toBe(false),
  );

  return view;
}

describe("worker feed actions", () => {
  it("publishes a new update with its title, type and audience", async () => {
    const { result } = await ready();
    act(() => {
      result.current.setPostTitle("Water for every school");
      result.current.setPostType("Milestone");
      result.current.setPostPrivacy("partners");
      result.current.setPostContent("<p>All five schools have filters.</p>");
    });
    await act(async () => {
      await result.current.handlePost("published");
    });

    const call = fetchMock.mock.calls.find(
      ([url, init]) => url === "/api/posts" && init?.method === "POST",
    );

    expect(JSON.parse(z.string().parse(call?.[1]?.body))).toMatchObject({
      title: "Water for every school",
      post_type: "Milestone",
      visibility: "partners",
      status: "published",
    });
    expect(result.current.postTitle).toBe("");
  });

  it("loads a post’s title, audience and photos when editing it, so saving keeps them", async () => {
    const { result } = await ready();
    const [post] = result.current.posts;
    assert.isDefined(post);
    act(() => result.current.handleEditDraft(post));
    expect(result.current.postTitle).toBe("New classroom");
    expect(result.current.postPrivacy).toBe("partners");
    expect(result.current.selectedMedia).toEqual(published.media);
    act(() => result.current.cancelEditing());
    expect(result.current.editingPostId).toBeNull();
    expect(result.current.postTitle).toBe("");
  });

  it("asks before deleting, and deletes only once confirmed", async () => {
    const { result } = await ready();
    act(() => result.current.requestDeletePost("post-1"));
    expect(result.current.pendingDelete?.title).toBe("New classroom");
    act(() => result.current.cancelDeletePost());
    expect(result.current.pendingDelete).toBeNull();
    expect(
      fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE"),
    ).toBe(false);

    act(() => result.current.requestDeletePost("post-1"));
    await act(async () => {
      await result.current.confirmDeletePost();
    });
    expect(result.current.posts).toEqual([]);
    expect(result.current.pendingDelete).toBeNull();
  });

  it("keeps the confirmation open while deleting and reports a failure in it", async () => {
    let respond = (_response: Response) => {};

    const deleteCalls = () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");

    const { result } = await ready();
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );
    act(() => result.current.requestDeletePost("post-1"));
    const deleting: Promise<void>[] = [];
    act(() => {
      deleting.push(
        result.current.confirmDeletePost(),
        result.current.confirmDeletePost(),
      );
    });
    expect(result.current.isDeleting).toBe(true);
    expect(deleteCalls()).toHaveLength(1);

    // A pending delete can't be abandoned halfway.
    act(() => result.current.cancelDeletePost());
    expect(result.current.pendingDelete?.id).toBe("post-1");

    await act(async () => {
      respond(json(500, {}));
      await Promise.all(deleting);
    });
    expect(result.current.isDeleting).toBe(false);
    expect(result.current.pendingDelete?.id).toBe("post-1");
    expect(result.current.posts).toHaveLength(1);
    expect(result.current.deleteError).toBe(
      "Couldn’t delete that update. Try again.",
    );

    act(() => result.current.cancelDeletePost());
    expect(result.current.pendingDelete).toBeNull();
    expect(result.current.deleteError).toBeNull();
  });

  it("refreshes the follow-request count after accepting someone", async () => {
    const { result } = await ready();
    const client = getQueryClient();
    client.setQueryData(PENDING_FOLLOW_REQUESTS_QUERY_KEY, 1);
    const invalidated = vi.fn();

    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "invalidate" &&
        event.query.queryKey === PENDING_FOLLOW_REQUESTS_QUERY_KEY
      ) {
        invalidated();
      }
    });

    await act(async () => {
      await result.current.handleResolveRequest("req-1", true);
    });
    unsubscribe();
    expect(invalidated).toHaveBeenCalledOnce();
    expect(
      client.getQueryState(PENDING_FOLLOW_REQUESTS_QUERY_KEY)?.isInvalidated,
    ).toBe(true);
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => url === "/api/follower-requests/req-1",
      ),
    ).toHaveLength(1);
  });

  it("asks before replacing unsaved writing with another post", async () => {
    const { result } = await ready();
    act(() => result.current.setPostContent("<p>Half-written thoughts</p>"));
    const [post] = result.current.posts;
    assert.isDefined(post);
    act(() => result.current.requestEditPost(post));
    expect(result.current.pendingEdit?.id).toBe("post-1");
    expect(result.current.editingPostId).toBeNull();
    act(() => result.current.confirmEditPost());
    expect(result.current.editingPostId).toBe("post-1");
    expect(result.current.pendingEdit).toBeNull();
  });

  it("edits straight away when nothing is unsaved", async () => {
    const { result } = await ready();
    const [post] = result.current.posts;
    assert.isDefined(post);
    act(() => result.current.requestEditPost(post));
    expect(result.current.editingPostId).toBe("post-1");
    expect(result.current.pendingEdit).toBeNull();
  });

  it("keeps failed draft and request loads distinct from empty lists", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.startsWith("/api/posts?status=published")) {
        return json(200, { posts: [] });
      }

      if (url.startsWith("/api/posts?status=draft")) {
        return json(500, { error: "down" });
      }

      if (url.startsWith("/api/follower-requests?")) {
        return json(500, { error: "down" });
      }

      unexpected.push(url);
      throw new Error(`unexpected ${url}`);
    });
    const { result } = await ready();
    await waitFor(() => expect(result.current.draftsError).toBe(true));
    expect(result.current.requestsError).toBe(true);
  });
});
