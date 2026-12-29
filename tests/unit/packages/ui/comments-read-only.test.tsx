// @vitest-environment jsdom

// Use the UI package's context under Bun's isolated peer graph.
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommentsDialog } from "../../../../packages/ui/components/ministry-update/comments-dialog";
import type { EngagementTransport } from "../../../../packages/ui/components/ministry-update/engagement-transport";

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
});

function transport(comments: unknown[] = []): EngagementTransport {
  return {
    listComments: vi.fn().mockResolvedValue(comments),
    addComment: vi.fn(),
    setReaction: vi.fn().mockResolvedValue({ applied: true }),
  };
}

function show(
  t: EngagementTransport,
  canComment: boolean,
  retainOnRefreshFailure?: boolean,
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  const view = render(
    <QueryClientProvider client={client}>
      <CommentsDialog
        updateId="update-1"
        transport={t}
        open
        onOpenChange={vi.fn<() => void>()}
        canComment={canComment}
        retainOnRefreshFailure={retainOnRefreshFailure}
      />
    </QueryClientProvider>,
  );

  return { client, view };
}

describe("comments that can only be read", () => {
  it("shows the conversation without a box that pretends to post", async () => {
    show(
      transport([
        {
          id: "c1",
          content: "Praying for the new classroom",
          created_at: "2026-11-01T10:00:00.000Z",
          user: {
            id: "p1",
            first_name: "Avery",
            last_name: "Lopez",
            avatar_url: null,
          },
        },
      ]),
      false,
    );
    await expect(
      screen.findByText("Praying for the new classroom"),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Comment text" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send comment" })).toBeNull();
  });

  it("says plainly when there are no comments, without inviting one", async () => {
    show(transport(), false);
    await expect(screen.findByText("No comments yet.")).resolves.toBeTruthy();
    expect(screen.queryByText(/Be the first/)).toBeNull();
  });

  it("replaces stale comments with Try again when refresh fails and retainOnRefreshFailure is false (REQ28-Q08)", async () => {
    const initial = [
      {
        id: "c1",
        content: "Praying for the new classroom",
        created_at: "2026-11-01T10:00:00.000Z",
        user: {
          id: "p1",
          first_name: "Avery",
          last_name: "Lopez",
          avatar_url: null,
        },
      },
    ];

    const listComments = vi
      .fn<EngagementTransport["listComments"]>()
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce([]);

    const { client } = show(
      {
        listComments,
        addComment: vi.fn(),
        setReaction: vi.fn().mockResolvedValue({ applied: true }),
      },
      false,
      false,
    );

    await screen.findByText("Praying for the new classroom");
    expect(screen.getByText("Avery Lopez")).toBeTruthy();

    await act(async () => {
      await client.refetchQueries({
        queryKey: ["ministry-update-comments", "update-1"],
      });
    });

    await screen.findByText("Couldn't load comments. Please try again.");
    expect(screen.queryByText("Praying for the new classroom")).toBeNull();
    expect(screen.queryByText("Avery Lopez")).toBeNull();
    expect(screen.queryByText(/last loaded comments/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No comments yet.");
    expect(screen.queryByText("Avery Lopez")).toBeNull();
  });

  async function resumePausedComments() {
    const initial = [
      {
        id: "c1",
        content: "Praying for the new classroom",
        created_at: "2026-11-01T10:00:00.000Z",
        user: {
          id: "p1",
          first_name: "Avery",
          last_name: "Lopez",
          avatar_url: null,
        },
      },
    ];

    const fresh = [
      {
        id: "c2",
        content: "Fresh reply after reconnect",
        created_at: "2026-11-02T10:00:00.000Z",
        user: {
          id: "p2",
          first_name: "Sam",
          last_name: "Rivera",
          avatar_url: null,
        },
      },
    ];

    const reconnect = Promise.withResolvers<typeof fresh>();

    const listComments = vi
      .fn<EngagementTransport["listComments"]>()
      .mockResolvedValueOnce(initial)
      .mockReturnValue(reconnect.promise);

    const source = { ...transport(), listComments };
    const { client, view } = show(source, false, false);

    await screen.findByText("Praying for the new classroom");

    await act(async () => {
      onlineManager.setOnline(false);
      await client.invalidateQueries({
        queryKey: ["ministry-update-comments", "update-1"],
      });
    });

    await screen.findByText("Couldn't load comments. Please try again.");
    expect(screen.queryByText("Praying for the new classroom")).toBeNull();
    expect(screen.queryByText("Avery Lopez")).toBeNull();

    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    expect(document.activeElement).toBe(retry);

    act(() => {
      onlineManager.setOnline(true);
    });

    await waitFor(() => expect(listComments).toHaveBeenCalledTimes(2));
    await screen.findByRole("status", { name: "Loading" });
    expect(screen.queryByText("Praying for the new classroom")).toBeNull();
    expect(screen.queryByText("Avery Lopez")).toBeNull();
    expect(screen.queryByText("No comments yet.")).toBeNull();

    async function finishReconnect() {
      await act(async () => {
        reconnect.resolve(fresh);
        await reconnect.promise;
      });

      await screen.findByText("Fresh reply after reconnect");
      expect(screen.queryByText("Praying for the new classroom")).toBeNull();
      expect(screen.queryByText("Avery Lopez")).toBeNull();
    }

    return { client, view, source, finishReconnect };
  }

  it("keeps private comments hidden and moves focus from Try again to the heading on automatic reconnect (REQ28-Q08)", async () => {
    const { finishReconnect } = await resumePausedComments();
    const heading = screen.getByRole("heading", { name: "Comments" });
    expect(document.activeElement).toBe(heading);
    await finishReconnect();
    expect(document.activeElement).toBe(heading);
  });

  it("withholds private comments on remount with the same client until reconnect succeeds (REQ28-Q08)", async () => {
    const { client, view, source, finishReconnect } =
      await resumePausedComments();

    view.unmount();
    show(source, false, false, client);

    await screen.findByRole("dialog", { name: "Comments" });
    expect(screen.queryByText("Praying for the new classroom")).toBeNull();
    expect(screen.queryByText("Avery Lopez")).toBeNull();
    expect(screen.queryByText("No comments yet.")).toBeNull();
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    await finishReconnect();
  });
});
