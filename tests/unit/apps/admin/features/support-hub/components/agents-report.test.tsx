// @vitest-environment jsdom

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { AgentsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/AgentsReport";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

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

function mountReport(extra = "") {
  const { client, wrapper, fetchSupport } = supportQueries();
  onTestFinished(() => expect(fetchSupport).not.toHaveBeenCalled());

  const conversations = Array.from({ length: 9 }, (_, index) => {
    const row = { ...conversation, id: `conversation-${index}` };

    if (index < 4) {
      return row;
    }

    const dana = index < 7;

    return {
      ...row,
      assignee: {
        id: dana ? "agent-1" : "agent-2",
        name: dana ? "Dana Reyes" : "Alex Moore",
        email: dana ? "dana@example.test" : "alex@example.test",
        title: null,
        avatarUrl: null,
      },
    };
  });

  client.setQueryData(keys.reports("agent-mix", null), {
    conversations,
    messages: [],
  });
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.businessHours, []);
  client.setQueryData(keys.teams, []);

  const updated = vi.fn<(next: { searchParams: URLSearchParams }) => void>();
  render(
    <NuqsTestingAdapter
      searchParams={`?from=2026-04-01&to=2026-04-30${extra}`}
      onUrlUpdate={updated}
      hasMemory
    >
      <AgentsReport />
    </NuqsTestingAdapter>,
    { wrapper },
  );

  return updated;
}

beforeEach(() => {
  // The report table sits on the shared data grid, which reads the
  // viewport and its own width.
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

describe("Agents report", () => {
  it("clears a hidden agent scope without losing the linked date range", async () => {
    const updated = mountReport("&scopeKind=agent&scopeId=agent-1");

    const chart = screen.getByRole("figure", {
      name: "Conversations per agent",
    });

    expect(chart.textContent).toContain("Alex Moore: 2");
    expect(screen.getByText("4 conversations have no agent yet")).toBeTruthy();
    await waitFor(() => expect(updated).toHaveBeenCalledOnce());
    expect(updated.mock.calls[0]?.[0].searchParams.toString()).toBe(
      "from=2026-04-01&to=2026-04-30",
    );
  });

  it("offers only the filters the agent mix applies: no Group by, no Business hours", () => {
    // The agent mix counts conversations in the window per agent: it has no
    // periods to group and no message times to clip to business hours.
    mountReport();
    expect(screen.getByLabelText("From")).toBeTruthy();
    expect(screen.queryByText("Scope")).toBeNull();
    expect(screen.queryByText("Group by")).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Business hours only" }),
    ).toBeNull();
  });

  it("ranks agents only, and counts unassigned conversations apart", () => {
    mountReport();

    expect(
      screen.getByText("Counts use current assignments, even for past dates."),
    ).toBeTruthy();

    const bars = screen.getByRole("figure", {
      name: "Conversations per agent",
    });

    expect(bars.textContent).not.toContain("Unassigned");
    expect(bars.textContent).toContain("Dana Reyes: 3");
    const table = screen.getByRole("table");
    expect(within(table).queryByText("Unassigned")).toBeNull();
    expect(screen.getByText("4 conversations have no agent yet")).toBeTruthy();
  });

  it("states unassigned work in a callout, not as bare text between filters and chart", () => {
    mountReport();

    const note = screen.getByRole("status", {
      name: "Unassigned conversations",
    });

    expect(note.textContent).toContain("4 conversations have no agent yet");
    expect(note.textContent).toContain("Assign them from the inbox");
  });

  it("links the callout to the inbox's unassigned view, where they can be assigned", () => {
    mountReport();

    const note = screen.getByRole("status", {
      name: "Unassigned conversations",
    });

    const link = within(note).getByRole("link", {
      name: "Assign them from the inbox",
    });

    expect(link.getAttribute("href")).toBe("/support?view=unassigned");
  });

  it("does not call a range with only unassigned conversations empty of activity", () => {
    const { client, wrapper, fetchSupport } = supportQueries();
    onTestFinished(() => expect(fetchSupport).not.toHaveBeenCalled());
    client.setQueryData(keys.reports("agent-mix", null), {
      conversations: Array.from({ length: 9 }, (_, index) => ({
        ...conversation,
        id: `unassigned-${index}`,
      })),
      messages: [],
    });
    client.setQueryData(keys.labels, []);
    client.setQueryData(keys.businessHours, []);
    client.setQueryData(keys.teams, []);
    render(
      <NuqsTestingAdapter searchParams="?from=2026-04-01&to=2026-04-30">
        <AgentsReport />
      </NuqsTestingAdapter>,
      { wrapper },
    );

    expect(screen.getByText("9 conversations have no agent yet")).toBeTruthy();

    const card = screen
      .getByRole("heading", { name: "Conversations per agent" })
      .closest("[data-slot=card]");

    if (!(card instanceof HTMLElement)) {
      throw new TypeError("The chart card is missing");
    }

    const chart = within(card).getByRole("status");

    expect(chart.textContent).toBe(
      "No conversations in this range have an agent yet",
    );
    expect(screen.queryByText("No activity in this range")).toBeNull();
  });
});
