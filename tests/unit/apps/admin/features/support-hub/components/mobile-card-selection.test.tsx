// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { SupportTableView } from "../../../../../../../apps/admin/features/support-hub/components/table/SupportTableView";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

// The real shared grid renders its phone cards below the md breakpoint.
beforeEach(() => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query.includes("max-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const conversation: SupportConversation = {
  id: "conversation-one",
  subject: "Receipt question",
  status: "open",
  tenantId: "tenant-one",
  inboxId: "inbox-one",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  externalContactName: "Fixture contact",
  externalContactEmail: "contact@example.test",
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

test("announces selection without replacing the focused card or its stable conversation ID", () => {
  const onSelectConversation = vi.fn<() => void>();

  vi.setSystemTime(new Date("2026-04-15T12:00:00.000Z"));
  const { client, staffWrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.labels, []);

  const view = render(
    <SupportTableView
      conversations={[conversation]}
      selectedConversationId={null}
      onSelectConversation={onSelectConversation}
    />,
    { wrapper: staffWrapper },
  );

  const card = screen.getByRole("button", {
    name: /Fixture contact.*Receipt question/,
  });

  // Pressing it again does not close the conversation, so it is not a toggle:
  // the open one is the current item, as on the board.
  expect(card.hasAttribute("aria-pressed")).toBe(false);
  expect(card.getAttribute("aria-current")).toBe("false");
  card.focus();
  fireEvent.click(card);
  expect(onSelectConversation).toHaveBeenCalledExactlyOnceWith(
    "conversation-one",
  );
  view.rerender(
    <SupportTableView
      conversations={[conversation]}
      selectedConversationId="conversation-one"
      onSelectConversation={onSelectConversation}
    />,
  );
  expect(screen.getByRole("button", { current: true })).toBe(card);
  expect(card.hasAttribute("aria-pressed")).toBe(false);
  expect(document.activeElement).toBe(card);
});

test("shows a snoozed conversation’s status and reminder on its phone card", () => {
  vi.setSystemTime(new Date(2026, 3, 15, 12));
  const { client, staffWrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.labels, []);
  render(
    <SupportTableView
      conversations={[
        {
          ...conversation,
          status: "snoozed",
          snoozedUntil: new Date(2026, 3, 16, 8).toISOString(),
        },
      ]}
      selectedConversationId={null}
      onSelectConversation={vi.fn<() => void>()}
    />,
    { wrapper: staffWrapper },
  );

  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText("Snoozed")).toBeTruthy();
  expect(screen.getByText(/^Reminder: Tomorrow, 8:00/)).toBeTruthy();
});

test("says on a phone card which inbox a conversation is in while several are mixed", () => {
  const { client, staffWrapper } = supportQueries();
  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.labels, []);

  const view = render(
    <SupportTableView
      conversations={[conversation]}
      inboxNames={new Map([["inbox-one", "Gifts"]])}
      selectedConversationId={null}
      onSelectConversation={vi.fn<() => void>()}
    />,
    { wrapper: staffWrapper },
  );

  expect(screen.getByText("Inbox: Gifts")).toBeTruthy();
  view.rerender(
    <SupportTableView
      conversations={[conversation]}
      selectedConversationId={null}
      onSelectConversation={vi.fn<() => void>()}
    />,
  );
  expect(screen.queryByText(/^Inbox/)).toBeNull();
});
