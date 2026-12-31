// @vitest-environment jsdom

import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";

import { ViewTabs } from "../../../../../../../apps/admin/features/support-hub/components/tabs/ViewTabs";

import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

import {
  isUnassignedRead,
  supportQueries,
  unassignedAnswer,
} from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

configure({ asyncUtilTimeout: 10_000 });

function viewTabs(
  conversations: SupportConversation[],
  { older = [], refuse = false }: TabFixture = {},
) {
  vi.setSystemTime(new Date("2026-04-15T12:00:00.000Z"));
  const { client, staffWrapper, fetchSupport } = supportQueries();
  fetchSupport.mockImplementation(async (path) => {
    if (!isUnassignedRead(path)) {
      throw new Error(`Unexpected request to ${path}`);
    }

    return refuse
      ? Response.json({ error: "Not now" }, { status: 503 })
      : unassignedAnswer(path, [...conversations, ...older]);
  });
  client.setQueryData(keys.agents, [
    {
      id: "agent-1",
      name: "Alex",
      email: "staff@example.test",
      title: null,
      avatarUrl: null,
    },
  ]);
  client.setQueryData(keys.conversations, { conversations });

  return staffWrapper;
}

interface TabFixture {
  older?: SupportConversation[];
  refuse?: boolean;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function conversation(
  id: string,
  subject: string,
  status: SupportConversation["status"],
): SupportConversation {
  return {
    id,
    subject,
    status,
    tenantId: "tenant-1",
    inboxId: "inbox-1",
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
}

function viewChoice(name: RegExp) {
  return within(screen.getByRole("tablist", { name: "Inbox views" })).getByRole(
    "tab",
    { name },
  );
}

test("counts the current search and status facets independently of the selected view", async () => {
  const wrapper = viewTabs([
    conversation("one", "Receipt question", "open"),
    conversation("two", "Receipt resent", "resolved"),
    conversation("three", "Address update", "open"),
  ]);

  const onValueChange = vi.fn<() => void>();

  const view = render(
    <ViewTabs
      value="mine"
      onValueChange={onValueChange}
      baseFilter={{
        status: "open",
        q: "receipt",
        labelSlugs: [],
        assignee: "",
        agentId: "agent-1",
      }}
    />,
    { wrapper },
  );

  await screen.findByRole("tab", { name: "Unassigned, 1 conversation" });
  expect(viewChoice(/^All, \d+ conversations?$/).textContent).toBe(
    "All1, 1 conversation",
  );
  expect(viewChoice(/^Unassigned, \d+ conversations?$/).textContent).toBe(
    "Unassigned1, 1 conversation",
  );
  expect(viewChoice(/^Mine, \d+ conversations?$/).textContent).toBe(
    "Mine0, 0 conversations",
  );
  fireEvent.click(viewChoice(/^Unassigned, \d+ conversations?$/));
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith("unassigned");
  view.rerender(
    <ViewTabs value="all" onValueChange={onValueChange} baseFilter={null} />,
  );
  await screen.findByRole("tab", { name: "Unassigned, 2 conversations" });
  expect(viewChoice(/^All, \d+ conversations?$/).textContent).toBe(
    "All3, 3 conversations",
  );
  expect(viewChoice(/^Unassigned, \d+ conversations?$/).textContent).toBe(
    "Unassigned2, 2 conversations",
  );
});

test("counts Unassigned under the same filters with the conversations the shared list leaves out", async () => {
  const wrapper = viewTabs(
    [
      conversation("one", "Receipt question", "open"),
      conversation("two", "Receipt parked", "snoozed"),
    ],
    {
      older: [
        conversation("three", "Receipt from years ago", "open"),
        conversation("four", "Address from years ago", "open"),
      ],
    },
  );

  render(
    <ViewTabs
      value="all"
      onValueChange={vi.fn<() => void>()}
      baseFilter={{
        status: "all",
        q: "receipt",
        labelSlugs: [],
        assignee: "",
        agentId: "agent-1",
      }}
    />,
    { wrapper },
  );

  await screen.findByRole("tab", { name: "Unassigned, 3 conversations" });
  expect(viewChoice(/^All, \d+ conversations?$/).textContent).toBe(
    "All2, 2 conversations",
  );
});

test("shows no number for Unassigned while it is unknown, and still counts the other views", async () => {
  const wrapper = viewTabs([conversation("one", "Receipt question", "open")], {
    refuse: true,
  });

  render(
    <ViewTabs
      value="all"
      onValueChange={vi.fn<() => void>()}
      baseFilter={null}
    />,
    { wrapper },
  );

  expect(viewChoice(/^All, 1 conversation$/)).toBeTruthy();
  await waitFor(() =>
    expect(viewChoice(/^Unassigned/).textContent).toBe("Unassigned"),
  );
  expect(viewChoice(/^Mine, 0 conversations$/)).toBeTruthy();
});

// The strip keeps the shared tab strip (its look) and Tabs' roving focus, so
// tabbing in lands on the selected view rather than the first one.
test("keeps the shared tab strip with the selected view as its one tab stop", async () => {
  const wrapper = viewTabs([conversation("one", "Receipt question", "open")]);
  const onValueChange = vi.fn<() => void>();
  render(
    <ViewTabs value="mine" onValueChange={onValueChange} baseFilter={null} />,
    { wrapper },
  );
  const list = screen.getByRole("tablist", { name: "Inbox views" });
  expect(list.getAttribute("data-slot")).toBe("tabs-list");
  const tabs = within(list).getAllByRole("tab");
  expect(tabs.map((tab) => tab.getAttribute("data-slot"))).toEqual(
    Array.from({ length: 5 }, () => "tabs-trigger"),
  );
  expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
    "false",
    "true",
    "false",
    "false",
    "false",
  ]);
  expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([tabs[1]]);

  const tab1 = tabs[1];
  assert.isDefined(tab1);
  act(() => tab1.focus());
  // Base UI moves roving focus in a microtask after the key press.
  await act(async () => {
    fireEvent.keyDown(tab1, { key: "ArrowRight" });
  });
  expect(document.activeElement).toBe(tabs[2]);
  const tab2 = tabs[2];
  assert.isDefined(tab2);
  fireEvent.click(tab2);
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith("unassigned");
});
