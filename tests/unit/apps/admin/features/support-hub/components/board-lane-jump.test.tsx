// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { toast } from "sonner";
import { markRouteRefusal } from "@asym/database/request-scope-headers";
import { setConversationStatusSchema } from "@asym/api/admin/support-hub/schemas";
import type { z } from "zod";
import { pendingSupportResponse, supportWriteBody } from "../support-fixture";
import {
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SupportBoardView } from "../../../../../../../apps/admin/features/support-hub/components/board/SupportBoardView";

import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

type StatusWrite = z.output<typeof setConversationStatusSchema>;

const move = vi.fn<(body: StatusWrite) => Promise<Response>>();
let rereadExpected = false;
let rereads = 0;
let unexpected: Error | undefined;
let firstToast = 0;
let client: QueryClient;

function render(ui: React.ReactElement) {
  return renderBase(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const NOW = "2026-04-15T12:00:00.000Z";

function conversation(
  id: string,
  status: SupportConversation["status"],
): SupportConversation {
  return {
    id,
    tenantId: "tenant-1",
    inboxId: "inbox-1",
    subject: `Subject ${id}`,
    status,
    priority: "normal",
    channel: "email",
    assignee: null,
    team: null,
    externalContactName: `Donor ${id}`,
    externalContactEmail: `${id}@example.org`,
    contact: null,
    labels: [],
    unreadCount: 0,
    messageCount: 1,
    firstMessageAt: NOW,
    lastMessageAt: NOW,
    lastCustomerMessageAt: NOW,
    lastMessageDirection: "inbound",
    firstRespondedAt: null,
    firstResponseDueAt: null,
    nextResponseDueAt: null,
    resolvedAt: null,
    snoozedUntil: null,
    escalatedAt: null,
    boardOrder: 0,
    slaPolicyId: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const CONVERSATIONS = [
  conversation("c1", "open"),
  conversation("c2", "open"),
  conversation("c3", "pending"),
  conversation("c4", "snoozed"),
  conversation("c5", "resolved"),
];

const scrollTo = vi.fn();

function saved(body: StatusWrite) {
  return Response.json({
    conversation: {
      ...conversation(body.conversationId, "open"),
      status: body.status,
      snoozedUntil: body.snoozedUntil ?? null,
    },
  });
}

function refused() {
  return markRouteRefusal(
    Response.json({ error: "This conversation is closed." }, { status: 409 }),
  );
}

beforeEach(() => {
  vi.setSystemTime(new Date(NOW));
  move.mockReset().mockImplementation(async (body) => saved(body));
  firstToast = toast.getHistory().length;
  client = new QueryClient();
  rereadExpected = false;
  rereads = 0;
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (
      rereadExpected &&
      path === "/api/admin/support/conversations" &&
      init.method === undefined
    ) {
      rereadExpected = false;
      rereads += 1;

      return Response.json({ conversations: CONVERSATIONS });
    }

    const conversationId =
      /^\/api\/admin\/support\/conversations\/([^/]+)\/status$/.exec(path)?.[1];

    if (conversationId !== "c1" || init.method !== "PATCH") {
      unexpected = new Error(`Unexpected request: ${path}`);

      throw unexpected;
    }

    let body: StatusWrite;

    try {
      body = setConversationStatusSchema.strict().parse(supportWriteBody(init));

      if (body.conversationId !== conversationId) {
        throw new Error("Mismatched conversation");
      }
    } catch (error) {
      unexpected = new Error("Invalid conversation status request", {
        cause: error,
      });
      throw unexpected;
    }

    return await move({ ...body, conversationId });
  });
  scrollTo.mockReset();
  vi.stubGlobal("scrollTo", scrollTo);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

function renderBoard(props: { laneScrollOffset?: () => number } = {}) {
  return render(
    <SupportBoardView
      conversations={CONVERSATIONS}
      selectedConversationId={null}
      onSelectConversation={() => undefined}
      nowIso={NOW}
      {...props}
    />,
  );
}

function board(conversations: SupportConversation[]) {
  return (
    <SupportBoardView
      conversations={conversations}
      selectedConversationId={null}
      onSelectConversation={() => undefined}
      nowIso={NOW}
    />
  );
}

/** The list the refetch brings back once a move is saved. */
function movedTo(id: string, status: SupportConversation["status"]) {
  return CONVERSATIONS.map((row) => (row.id === id ? { ...row, status } : row));
}

function moveTrigger(id: string) {
  return screen.getByRole("button", {
    name: `Move Subject ${id} from Donor ${id}`,
  });
}

function openButton(lane: HTMLElement, id: string) {
  return within(lane).getByRole("button", {
    name: new RegExp(`^Subject ${id}, from Donor ${id},`),
  });
}

async function chooseMove(id: string, lane: string) {
  const trigger = moveTrigger(id);
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: lane }));
}

function dropFocusToBody() {
  const sink = document.createElement("button");
  document.body.append(sink);
  sink.focus();
  sink.blur();
  sink.remove();
}

describe("Support board lane jump", () => {
  it("snoozes through a real wake-time picker", async () => {
    renderBoard();
    fireEvent.click(moveTrigger("c1"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Snoozed" }));
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Tomorrow morning/ }),
    );
    const now = new Date(NOW);
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        conversationId: "c1",
        status: "snoozed",
        snoozedUntil: new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + 1,
          8,
        ).toISOString(),
      }),
    );
  });

  it("reports failed moves without claiming success", async () => {
    const invalidate = vi
      .spyOn(client, "invalidateQueries")
      .mockRejectedValueOnce(new Error("cache refresh failed"));

    renderBoard();
    fireEvent.click(moveTrigger("c1"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pending" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
    expect(move).toHaveBeenCalledExactlyOnceWith({
      conversationId: "c1",
      status: "pending",
    });
    await waitFor(() =>
      expect(toast.getHistory().slice(firstToast)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Couldn’t move the conversation. Try again.",
        }),
      ),
    );
  });

  it("warns and rereads after losing the status response", async () => {
    rereadExpected = true;
    move.mockRejectedValueOnce(new Error("write failed"));
    renderBoard();
    fireEvent.click(moveTrigger("c1"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pending" }));
    await waitFor(() => expect(rereads).toBe(1));
    expect(move).toHaveBeenCalledExactlyOnceWith({
      conversationId: "c1",
      status: "pending",
    });
    await waitFor(() =>
      expect(toast.getHistory().slice(firstToast)).toMatchObject([
        {
          type: "warning",
          title:
            "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.",
        },
      ]),
    );
    expect(rereads).toBe(1);
  });

  it("lists compact lane jumps on phones and intermediate widths", () => {
    renderBoard();
    const nav = screen.getByRole("navigation", { name: "Jump to a lane" });
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Open2", "Pending1", "Snoozed1", "Resolved1"]);
    expect(nav.className.split(" ")).toEqual(
      expect.arrayContaining(["flex", "@5xl:hidden"]),
    );
    expect(nav.className.split(" ")).not.toContain("hidden");

    for (const button of within(nav).getAllByRole("button")) {
      expect(button.getAttribute("data-size")).toBe("xs");
    }
  });

  it("scrolls a lane to just under the sticky filters and moves focus to it", () => {
    renderBoard({ laneScrollOffset: () => 200 });
    const nav = screen.getByRole("navigation", { name: "Jump to a lane" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Resolved/ }));

    const lane = screen.getByRole("region", {
      name: "Resolved conversations, 1 item",
    });

    expect(scrollTo).toHaveBeenCalledWith({ top: -200 });
    expect(document.activeElement).toBe(lane);
    // Focusable by script only: no extra Tab stop.
    expect(lane.getAttribute("tabindex")).toBe("-1");
  });

  it("leaves room for the app header when the filters do not stick", () => {
    renderBoard();
    const nav = screen.getByRole("navigation", { name: "Jump to a lane" });
    fireEvent.click(within(nav).getByRole("button", { name: /^Snoozed/ }));
    expect(scrollTo).toHaveBeenCalledWith({ top: -56 });
  });
});

describe("Support board keyboard moves", () => {
  it("names each card's move menu for its conversation", () => {
    renderBoard();

    for (const row of CONVERSATIONS) {
      expect(moveTrigger(row.id)).toBeTruthy();
    }
  });

  it("follows a card moved from its menu into the new lane", async () => {
    const view = render(board(CONVERSATIONS));
    await chooseMove("c1", "Pending");
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        conversationId: "c1",
        status: "pending",
      }),
    );
    // The card remounts under the Pending lane, taking its menu trigger with it.
    view.rerender(board(movedTo("c1", "pending")));

    const lane = screen.getByRole("region", {
      name: "Pending conversations, 2 items",
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(openButton(lane, "c1")),
    );
  });

  it("follows a card snoozed from the Snooze until dialog", async () => {
    const view = render(board(CONVERSATIONS));
    await chooseMove("c1", "Snoozed");
    fireEvent.click(
      await screen.findByRole("button", { name: /^Tomorrow morning/ }),
    );
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: "c1",
          status: "snoozed",
        }),
      ),
    );
    view.rerender(board(movedTo("c1", "snoozed")));

    const lane = screen.getByRole("region", {
      name: "Snoozed conversations, 2 items",
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(openButton(lane, "c1")),
    );
  });

  it("returns to the card's menu when the move fails", async () => {
    const invalidate = vi
      .spyOn(client, "invalidateQueries")
      .mockRejectedValueOnce(new Error("cache refresh failed"));

    const patch = pendingSupportResponse();
    move.mockReturnValueOnce(patch.promise);
    render(board(CONVERSATIONS));
    await chooseMove("c1", "Pending");
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        conversationId: "c1",
        status: "pending",
      }),
    );
    await waitFor(() =>
      expect(moveTrigger("c1").hasAttribute("disabled")).toBe(true),
    );
    dropFocusToBody();
    expect(document.activeElement).toBe(document.body);
    patch.resolve(saved({ conversationId: "c1", status: "pending" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(toast.getHistory().slice(firstToast)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Couldn’t move the conversation. Try again.",
        }),
      ),
    );
    await waitFor(() => expect(document.activeElement).toBe(moveTrigger("c1")));
  });

  it("reports the server refusal and restores focus without a reread", async () => {
    const patch = pendingSupportResponse();
    move.mockReturnValueOnce(patch.promise);
    render(board(CONVERSATIONS));
    await chooseMove("c1", "Pending");
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        conversationId: "c1",
        status: "pending",
      }),
    );
    await waitFor(() =>
      expect(moveTrigger("c1").hasAttribute("disabled")).toBe(true),
    );
    dropFocusToBody();
    expect(document.activeElement).toBe(document.body);
    patch.resolve(refused());
    await waitFor(() =>
      expect(toast.getHistory().slice(firstToast)).toMatchObject([
        { type: "error", title: "This conversation is closed." },
      ]),
    );
    await waitFor(() => expect(document.activeElement).toBe(moveTrigger("c1")));
    expect(moveTrigger("c1").hasAttribute("disabled")).toBe(false);
    expect(rereads).toBe(0);
  });

  it("focuses the new lane when the moved card leaves the board", async () => {
    const view = render(board(CONVERSATIONS));
    await chooseMove("c1", "Resolved");
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        conversationId: "c1",
        status: "resolved",
      }),
    );
    // A status filter can drop the moved conversation from the list.
    view.rerender(board(CONVERSATIONS.filter((row) => row.id !== "c1")));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("region", { name: "Resolved conversations, 1 item" }),
      ),
    );
  });

  it("leaves focus where the user went while the board caught up", async () => {
    const withSearch = (conversations: SupportConversation[]) => (
      <>
        <input aria-label="Search conversations" />
        {board(conversations)}
      </>
    );

    const view = render(withSearch(CONVERSATIONS));
    await chooseMove("c1", "Pending");
    await waitFor(() =>
      expect(move).toHaveBeenCalledWith({
        conversationId: "c1",
        status: "pending",
      }),
    );

    const search = screen.getByRole("textbox", {
      name: "Search conversations",
    });

    search.focus();
    view.rerender(withSearch(movedTo("c1", "pending")));
    await screen.findByRole("region", {
      name: "Pending conversations, 2 items",
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(document.activeElement).toBe(search);
  });

  it("returns to the card's menu when the Snooze until dialog is dismissed", async () => {
    const view = render(board(CONVERSATIONS));
    await chooseMove("c1", "Snoozed");
    fireEvent.click(
      await screen.findByRole("button", { name: /^Tomorrow morning/ }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Snooze until" })).toBeNull(),
    );
    view.rerender(board(movedTo("c1", "snoozed")));
    await chooseMove("c2", "Snoozed");
    const dialog = await screen.findByRole("dialog", { name: "Snooze until" });
    fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Snooze until" })).toBeNull(),
    );
    expect(move).toHaveBeenCalledOnce();
    await waitFor(() => expect(document.activeElement).toBe(moveTrigger("c2")));
  });

  it("follows a snoozed card when the board refreshes before the save returns", async () => {
    const view = render(board(CONVERSATIONS));
    move.mockImplementationOnce(async (body) => {
      await Promise.resolve();
      view.rerender(board(movedTo("c1", "snoozed")));

      return saved(body);
    });
    await chooseMove("c1", "Snoozed");

    const option = await screen.findByRole("button", {
      name: /^Tomorrow morning/,
    });

    option.focus();
    fireEvent.click(option);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Snooze until" })).toBeNull(),
    );

    const lane = screen.getByRole("region", {
      name: "Snoozed conversations, 2 items",
    });

    await waitFor(() =>
      expect(document.activeElement).toBe(openButton(lane, "c1")),
    );
  });
});
