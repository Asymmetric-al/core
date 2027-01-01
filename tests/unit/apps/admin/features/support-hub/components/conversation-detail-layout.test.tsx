// @vitest-environment jsdom

import { SupportFailureRecoveryProvider } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { checkPattern } from "../../../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";

import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { focusManager } from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import type {
  SupportConversation,
  SupportMessage,
} from "../../../../../../../apps/admin/features/support-hub/types";

const conversation: SupportConversation = {
  id: "c-1",
  subject: "Receipt for my March gift",
  status: "open",
  tenantId: "fixture-tenant",
  inboxId: "fixture-inbox",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  externalContactName: "Fixture contact",
  externalContactEmail: "contact@example.invalid",
  contact: null,
  labels: [],
  unreadCount: 0,
  messageCount: 1,
  firstMessageAt: "2026-04-15T08:00:00.000Z",
  lastMessageAt: "2026-04-15T08:00:00.000Z",
  lastCustomerMessageAt: "2026-04-15T08:00:00.000Z",
  lastMessageDirection: "inbound",
  firstRespondedAt: null,
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolvedAt: null,
  snoozedUntil: null,
  escalatedAt: null,
  boardOrder: 0,
  slaPolicyId: null,
  createdAt: "2026-04-15T08:00:00.000Z",
  updatedAt: "2026-04-15T08:00:00.000Z",
};

function mountDetail(layout: "sheet" | "inline") {
  const { client, staffWrapper: Staff, fetchSupport } = supportQueries();
  client.setQueryData(keys.agents, [
    {
      id: "fixture-agent",
      name: "Alex",
      email: "staff@example.test",
      title: null,
      avatarUrl: null,
    },
  ]);
  client.setQueryData(keys.conversation(conversation.id), conversation);
  client.setQueryData(keys.conversations, { conversations: [conversation] });

  const message: SupportMessage = {
    id: "message-1",
    tenantId: conversation.tenantId,
    conversationId: conversation.id,
    type: "system",
    direction: "inbound",
    isPrivate: true,
    deliveryState: "stored",
    author: {
      id: "fixture-agent",
      role: "agent",
      name: "Alex",
      email: "staff@example.test",
      avatarUrl: null,
    },
    body: { json: null, html: "", text: "Thread messages" },
    attachments: [],
    emailHeaders: null,
    outboundSendLogId: null,
    inboundEmailId: null,
    postedAt: conversation.createdAt,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
  };

  client.setQueryData(keys.messages(conversation.id), [message]);
  client.setQueryData(keys.replyDesk(conversation.id), { enabled: false });
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.inboxCover, {
    inboxes: [],
    agents: [],
    staff: null,
  });
  client.setQueryData(keys.inboxSettings, []);

  const open = () =>
    render(
      <ConversationDetail
        conversationId={conversation.id}
        onClose={vi.fn<() => void>()}
        layout={layout}
      />,
      {
        wrapper: ({ children }) => (
          <Staff>
            <SupportFailureRecoveryProvider>
              {children}
            </SupportFailureRecoveryProvider>
          </Staff>
        ),
      },
    );

  const { unmount } = open();

  return { fetchSupport, message, client, unmount, open };
}

function composer() {
  return screen.getByRole("group", { name: "Conversation composer" });
}

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
});

describe("ConversationDetail layouts", () => {
  it("interleaves each move and its reason with the live thread without counting it as mail", async () => {
    const { client, fetchSupport } = mountDetail("inline");

    const moves = [
      {
        id: "move-1",
        conversationId: conversation.id,
        postedAt: "2026-04-15T07:00:00.000Z",
        source: "General",
        destination: "Finance",
        reason: "Review payment",
      },
      {
        id: "move-2",
        conversationId: conversation.id,
        postedAt: "2026-04-15T09:00:00.000Z",
        source: "Finance",
        destination: "Care",
        reason: "Requires follow-up",
      },
    ];

    fetchSupport.mockResolvedValueOnce(
      Response.json({ conversation: { ...conversation, moves } }),
    );
    await act(() =>
      client.refetchQueries({ queryKey: keys.conversation(conversation.id) }),
    );
    await screen.findByText("Requires follow-up");

    const entries = screen.getAllByLabelText("Activity entry");
    expect(entries).toHaveLength(3);
    expect(entries[0]?.textContent).toContain("Moved from General to Finance");
    expect(entries[0]?.textContent).toContain("Review payment");
    expect(entries[1]?.textContent).toContain("Thread messages");
    expect(entries[2]?.textContent).toContain("Moved from Finance to Care");
    expect(screen.getAllByRole("button", { name: "Reply" })).toHaveLength(1);
    expect(fetchSupport).toHaveBeenCalledOnce();
  });

  it("catches up a reopened timeline when its cached header already includes the new message", async () => {
    const { client, fetchSupport, message, unmount, open } =
      mountDetail("inline");

    unmount();
    client.setQueryData(keys.conversation(conversation.id), {
      ...conversation,
      messageCount: 2,
    });

    const added = {
      ...message,
      id: "later",
      body: { ...message.body, text: "Later activity" },
    };

    fetchSupport.mockResolvedValueOnce(
      Response.json({ messages: [message, added] }),
    );
    open();
    await screen.findByText("Later activity");
    expect(fetchSupport).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "follows a changed message count with one more read only if the pending timeline missed it (missed=%s)",
    async (missed) => {
      const { fetchSupport, message } = mountDetail("inline");
      const pending = pendingSupportResponse();

      const added = {
        ...message,
        id: "later",
        body: { ...message.body, text: "Later activity" },
      };

      const draft = {
        ...message,
        id: "draft",
        type: "email",
        direction: "outbound",
        deliveryState: "draft",
      };

      const current = [message, draft, added];
      let reads = 0;
      fetchSupport.mockImplementation(async (path) => {
        if (path.endsWith("/messages")) {
          reads += 1;

          return reads === 1
            ? await pending.promise
            : Response.json({ messages: current });
        }

        return Response.json({
          conversation: { ...conversation, status: "pending", messageCount: 2 },
        });
      });
      focusManager.setFocused(false);
      await act(async () => focusManager.setFocused(true));
      await screen.findByRole("button", { name: "Pending" });
      expect(reads).toBe(1);
      await act(async () =>
        pending.resolve(
          Response.json({ messages: missed ? [message, draft] : current }),
        ),
      );
      await screen.findByText("Later activity");
      expect(reads).toBe(missed ? 2 : 1);
    },
  );

  it("keeps the selected thread and identifies stale details until a successful retry", async () => {
    const { fetchSupport, client } = mountDetail("inline");

    const detail = {
      queryKey: keys.conversation(conversation.id),
      exact: true,
    };

    fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Busy" }, { status: 503 }),
    );
    await act(() => client.refetchQueries(detail));
    await screen.findByText("Couldn’t refresh conversation");
    expect(screen.getByText("Thread messages")).toBeTruthy();
    fetchSupport.mockResolvedValueOnce(Response.json({ conversation }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.queryByText("Couldn’t refresh conversation")).toBeNull(),
    );
    expect(screen.getByText("Thread messages")).toBeTruthy();
  });

  it("withdraws cached conversation content on a refusal even if a later retry is offline", async () => {
    const { fetchSupport, client } = mountDetail("inline");

    const detail = {
      queryKey: keys.conversation(conversation.id),
      exact: true,
    };

    fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Denied" }, { status: 403 }),
    );
    await act(() => client.refetchQueries(detail));
    await screen.findByText("Couldn’t load conversation");
    expect(screen.queryByText("Thread messages")).toBeNull();
    fetchSupport.mockRejectedValueOnce(new Error("Offline"));
    await act(() => client.refetchQueries(detail));
    await screen.findByText("Couldn’t load conversation");
    expect(screen.queryByText("Thread messages")).toBeNull();
    expect(screen.queryByText(conversation.subject)).toBeNull();
  });

  it("identifies a stale thread on a failed refresh and withdraws the messages on refusal", async () => {
    const { fetchSupport, client } = mountDetail("inline");
    const messages = { queryKey: keys.messages(conversation.id), exact: true };
    fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Busy" }, { status: 503 }),
    );
    await act(() => client.refetchQueries(messages));
    await screen.findByText("Couldn’t refresh messages");
    expect(screen.getByText("Thread messages")).toBeTruthy();
    fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Denied" }, { status: 403 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Couldn’t load messages");
    expect(screen.queryByText("Thread messages")).toBeNull();
  });

  it("picks up inbound mail while composing without losing the editor or polling unchanged bodies", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { fetchSupport, message } = mountDetail("inline");
    const detail = "/api/admin/support/conversations/c-1";

    const inbound: SupportMessage = {
      ...message,
      id: "incoming",
      type: "email",
      isPrivate: false,
      deliveryState: "delivered",
      author: { ...message.author, role: "donor" },
      body: { json: null, html: "", text: "I found the receipt." },
    };

    fetchSupport.mockImplementation(async (path) => {
      if (path === detail) {
        return Response.json({
          conversation: { ...conversation, messageCount: 2, status: "pending" },
        });
      }

      if (path === `${detail}/messages`) {
        return Response.json({ messages: [message, inbound] });
      }

      throw new Error(path);
    });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    const editor = await screen.findByRole("textbox", {
      name: "Reply message",
    });

    act(() => editor.focus());
    expect(document.activeElement).toBe(editor);
    fetchSupport.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchSupport).toHaveBeenCalledWith(detail, expect.anything());
    await screen.findByText("I found the receipt.");
    expect(screen.getByRole("button", { name: "Pending" })).toBeTruthy();
    expect(document.activeElement).toBe(editor);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchSupport.mock.calls.map(([path]) => path)).toEqual([
      detail,
      `${detail}/messages`,
      detail,
    ]);
    focusManager.setFocused(false);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchSupport).toHaveBeenCalledTimes(3);
    await act(async () => focusManager.setFocused(true));
    expect(
      fetchSupport.mock.calls
        .slice(3)
        .map(([path]) => path)
        .sort(),
    ).toEqual([detail, `${detail}/messages`]);
  });

  it("shows the thread first on phones, with Reply and Internal note opening the composer", () => {
    mountDetail("sheet");

    const dialog = screen.getByRole("dialog", {
      name: "Receipt for my March gift",
    });

    expect(dialog).toBeTruthy();
    expect(screen.getByText("Thread messages")).toBeTruthy();
    expect(
      screen.queryByRole("group", { name: "Conversation composer" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Internal note" }));
    expect(
      screen
        .getByRole("tab", { name: "Internal note" })
        .getAttribute("aria-selected"),
    ).toBe("true");

    const draft = composer();
    fireEvent.click(screen.getByRole("button", { name: "Hide composer" }));
    expect(draft.closest("[hidden]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show composer" })).toBeTruthy();
  });

  it("puts focus on the thread when the phone sheet opens, not on a toolbar button", async () => {
    mountDetail("sheet");
    const thread = screen.getByRole("region", { name: "Messages" });
    await waitFor(() => expect(document.activeElement).toBe(thread));
  });

  it("keeps one close control in the phone sheet", () => {
    mountDetail("sheet");
    expect(screen.getAllByRole("button", { name: /close/i })).toHaveLength(1);
  });

  it("keeps the desktop pane's height for the thread until Reply opens the composer", () => {
    // The pane is one screen tall; an open composer took most of it, so the
    // thread starts with the room and Reply or Internal note opens it.
    mountDetail("inline");
    expect(
      screen.queryByRole("group", { name: "Conversation composer" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(
      screen.getByRole("tab", { name: "Reply" }).getAttribute("aria-selected"),
    ).toBe("true");

    const draft = composer();
    fireEvent.click(screen.getByRole("button", { name: "Hide composer" }));
    expect(draft.closest("[hidden]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Show composer" })).toBeTruthy();
  });

  it("hides and shows the composer with one disclosure button that keeps focus and the draft", async () => {
    mountDetail("inline");
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    const toggle = screen.getByRole("button", { name: "Hide composer" });
    const draft = composer();

    const regionId = toggle.getAttribute("aria-controls");
    expect(regionId).toBeTruthy();
    const region = document.querySelector<HTMLElement>(`[id="${regionId}"]`);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(region?.contains(draft)).toBe(true);

    toggle.focus();
    fireEvent.click(toggle);
    // Same element: focus stays on it instead of dropping to the page.
    expect(screen.getByRole("button", { name: "Show composer" })).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    expect(region?.hidden).toBe(true);
    expect(draft.isConnected).toBe(true);
    expect(document.querySelector('[aria-label="Conversation composer"]')).toBe(
      draft,
    );

    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Hide composer" })).toBe(toggle);
    expect(region?.hidden).toBe(false);
    expect(composer()).toBe(draft);

    const editor = await screen.findByRole("textbox", {
      name: "Reply message",
    });

    await waitFor(() => expect(document.activeElement).toBe(editor));
    const disclosure = toggle.closest('[data-slot="collapsible"]');

    if (!disclosure) {
      throw new Error("Missing composer disclosure");
    }

    await act(async () => {
      await checkPattern(disclosure, "disclosure");
    });
  });

  it("lets keyboard users focus the scrolling thread", () => {
    mountDetail("inline");
    const messages = screen.getByRole("region", { name: "Messages" });
    expect(messages.getAttribute("tabindex")).toBe("0");
  });
});
