// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { SupportTableView } from "../../../../../../../apps/admin/features/support-hub/components/table/SupportTableView";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

function renderTable(table: React.ReactElement) {
  const { client, staffWrapper } = supportQueries();
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.agents, [
    {
      id: "fixture-agent",
      name: "Alex",
      email: "staff@example.test",
      avatarUrl: null,
      title: null,
    },
  ]);

  return render(table, { wrapper: staffWrapper });
}

const first: SupportConversation = {
  id: "fixture-conversation-one",
  subject: "Receipt question",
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

const second = {
  ...first,
  id: "fixture-conversation-two",
  subject: "Second receipt question",
  externalContactName: "Second fixture contact",
};

const rows = [first, second];

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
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
  vi.unstubAllGlobals();
});

describe("Support conversation table header", () => {
  it("shows the conversation count beside the column menu", () => {
    renderTable(
      <SupportTableView
        conversations={rows}
        selectedConversationId={null}
        onSelectConversation={vi.fn<() => void>()}
      />,
    );
    const region = screen.getByRole("region", { name: "Conversations" });
    expect(region.textContent).toContain("2 conversations");
  });

  it("wraps a long subject to two lines instead of cutting it off", () => {
    renderTable(
      <SupportTableView
        conversations={rows}
        selectedConversationId={null}
        onSelectConversation={vi.fn<() => void>()}
      />,
    );

    const subject = within(screen.getByRole("table")).getByText(
      "Receipt question",
    );

    const classes = subject.className.split(" ");
    expect(classes).toContain("line-clamp-2");
    expect(classes).not.toContain("truncate");
  });

  it("does not repeat the priority as a label of the same name", () => {
    const urgent: SupportConversation = {
      ...first,
      priority: "urgent",
      labels: [
        {
          id: "label-urgent",
          tenantId: "fixture-tenant",
          slug: "urgent",
          name: "Urgent",
          tone: "zinc",
          description: null,
        },
        {
          id: "label-refund",
          tenantId: "fixture-tenant",
          slug: "refund",
          name: "Refund",
          tone: "blue",
          description: null,
        },
      ],
    };

    renderTable(
      <SupportTableView
        conversations={[urgent]}
        selectedConversationId={null}
        onSelectConversation={vi.fn<() => void>()}
      />,
    );

    const row = within(screen.getByRole("table"))
      .getByText("Receipt question")
      .closest("tr");

    assert.isNotNull(row);

    // The Priority column already says Urgent; the board drops the twin too.
    expect(within(row).getAllByText("Urgent")).toHaveLength(1);
    expect(within(row).getByText("Refund")).toBeTruthy();
  });

  it("offers the conversation ID under Columns, hidden by default", async () => {
    renderTable(
      <SupportTableView
        conversations={rows}
        selectedConversationId={null}
        onSelectConversation={vi.fn<() => void>()}
      />,
    );
    const table = screen.getByRole("table");
    expect(screen.queryByRole("columnheader", { name: /^ID/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    const option = await screen.findByRole("menuitemcheckbox", { name: "ID" });
    fireEvent.click(option);
    await waitFor(() =>
      expect(
        table.querySelector("td")?.closest("tr")?.textContent ?? "",
      ).toBeTruthy(),
    );
    await expect(
      screen.findByRole("columnheader", { name: /^ID/ }),
    ).resolves.toBeTruthy();
  });
});

describe("Support conversation table open state", () => {
  it("marks the open conversation's subject without replacing the focused control", () => {
    const onSelectConversation = vi.fn<() => void>();

    const view = renderTable(
      <SupportTableView
        conversations={rows}
        selectedConversationId={first.id}
        onSelectConversation={onSelectConversation}
      />,
    );

    const subject = (text: string) => {
      const button = within(screen.getByRole("table"))
        .getByText(text)
        .closest("button");

      assert.isNotNull(button);

      return button;
    };

    expect(subject("Receipt question").getAttribute("aria-current")).toBe(
      "true",
    );
    const secondSubject = subject("Second receipt question");
    expect(secondSubject.getAttribute("aria-current")).toBe("false");
    expect(secondSubject.hasAttribute("aria-pressed")).toBe(false);

    secondSubject.focus();
    fireEvent.click(secondSubject);
    expect(onSelectConversation).toHaveBeenCalledExactlyOnceWith(second.id);
    view.rerender(
      <SupportTableView
        conversations={rows}
        selectedConversationId={second.id}
        onSelectConversation={onSelectConversation}
      />,
    );
    // Same element, still focused: the open state must not remount the cell.
    expect(subject("Second receipt question")).toBe(secondSubject);
    expect(secondSubject.getAttribute("aria-current")).toBe("true");
    expect(subject("Receipt question").getAttribute("aria-current")).toBe(
      "false",
    );
    expect(document.activeElement).toBe(secondSubject);
  });
});
