// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";

const author = {
  id: null,
  first_name: "Member",
  last_name: "",
  avatar_url: null,
};

const DATED = {
  id: "c1",
  content: "Dated comment",
  created_at: "2020-11-01T10:00:00.000Z",
  user: author,
};

const UNDATED = {
  id: "c2",
  parent_id: DATED.id,
  content: "Undated comment",
  created_at: null,
  user: author,
};

beforeEach(() => {
  const request: typeof fetch = async (path, init) => {
    if (
      (path !== "/api/posts/post-1/comments" &&
        path !== "/api/posts/update-1/comments") ||
      (init?.method ?? "GET") !== "GET" ||
      init?.cache !== "no-store"
    ) {
      throw new Error("Unexpected comments request");
    }

    return Response.json({ comments: [DATED, UNDATED] });
  };

  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rowText(content: string): string {
  const row = screen.getByText(content).parentElement;

  if (!row) {
    throw new Error(`no comment row for ${content}`);
  }

  return row.textContent ?? "";
}

describe("a comment with no creation time (post_comments.created_at is nullable; AL-2671)", () => {
  it("keeps the reply link and no author identifier in the shared HTTP transport", async () => {
    const { httpEngagementTransport } =
      await import("../../../../packages/ui/components/ministry-update/engagement-transport");

    const comments = await httpEngagementTransport.listComments("update-1");
    expect(comments[1]).toEqual(UNDATED);
  });

  it("the Ministry Update comments dialog (@asym/ui), reading the comments route through its own-API transport, shows it with no time", async () => {
    const { CommentsDialog } =
      await import("../../../../packages/ui/components/ministry-update/comments-dialog");

    const { httpEngagementTransport } =
      await import("../../../../packages/ui/components/ministry-update/engagement-transport");

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CommentsDialog
          updateId="update-1"
          transport={httpEngagementTransport}
          open
          onOpenChange={vi.fn<() => void>()}
          canComment={false}
        />
      </QueryClientProvider>,
    );
    await screen.findByText(UNDATED.content);
    expect(rowText(DATED.content), "a dated comment shows its age").toMatch(
      /ago/,
    );
    expect(
      rowText(UNDATED.content),
      "a comment with no creation time shows no time, not an age counted from 1970",
    ).not.toMatch(/ago|1970/);
  });

  it("the missionary workspace's comments dialog shows it with no time", async () => {
    const { CommentsDialog } =
      await import("../../../../apps/missionary/features/feed/components/comments-dialog");

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CommentsDialog
          postId="post-1"
          open
          onOpenChange={vi.fn<() => void>()}
        />
      </QueryClientProvider>,
    );
    await screen.findByText(UNDATED.content);
    expect(rowText(DATED.content), "a dated comment shows its age").toMatch(
      /ago/,
    );
    expect(
      rowText(UNDATED.content),
      "a comment with no creation time shows no time, not an age counted from 1970",
    ).not.toMatch(/ago|1970/);
  });
});
