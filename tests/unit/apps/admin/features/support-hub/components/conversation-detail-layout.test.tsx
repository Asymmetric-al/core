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

import { supportQueries } from "../support-fixture";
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
  const { client, staffWrapper: Staff } = supportQueries();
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
    postedAt: conversation.lastMessageAt,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
  };

  client.setQueryData(keys.messages(conversation.id), [message]);
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.inboxSettings, []);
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
}

function composer() {
  return screen.getByRole("group", { name: "Conversation composer" });
}

afterEach(cleanup);

describe("ConversationDetail layouts", () => {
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
