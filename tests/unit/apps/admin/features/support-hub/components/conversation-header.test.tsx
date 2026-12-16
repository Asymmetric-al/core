// @vitest-environment jsdom
import { supportConversation } from "../support-conversation";
import { supportQueries } from "../support-fixture";

import {
  cleanup,
  render as renderBase,
  screen,
  within,
} from "@testing-library/react";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

import { ConversationHeader } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationHeader";

const inboxSettingsState = vi.hoisted(() => ({
  byInbox: {} as Record<string, { showContactSidecar: boolean }>,
  requested: [] as (string | null | undefined)[],
}));

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-inbox-settings",
  () => ({
    useSupportInboxSettings: (inboxId?: string | null) => {
      inboxSettingsState.requested.push(inboxId);

      return {
        data: inboxId ? inboxSettingsState.byInbox[inboxId] : undefined,
        all: [],
        isLoading: false,
        isReady: true,
        isError: false,
      };
    },
  }),
);

function render(ui: React.ReactElement) {
  vi.setSystemTime(new Date("2026-11-09T12:00:00.000Z"));

  const { staffWrapper, fetchSupport } = supportQueries();

  fetchSupport.mockImplementation(async (path) => {
    if (path === "/api/admin/support/agents") {
      return Response.json({ agents: [] });
    }

    if (path === "/api/admin/support/labels") {
      return Response.json({ labels: [] });
    }

    throw new Error(`Unexpected request: ${path}`);
  });

  return renderBase(ui, { wrapper: staffWrapper });
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  inboxSettingsState.byInbox = {};
  inboxSettingsState.requested = [];
});

const conversation: typeof supportConversation = {
  ...supportConversation,
  id: "c-1",
  subject: "Receipt for my March gift is missing the employer match",
  inboxId: "inbox-donor-care",
  status: "open",
  lastMessageAt: "2026-11-09T10:00:00.000Z",
  labels: [],
};

describe("ConversationHeader", () => {
  it("names the status in sentence case in the crumb", () => {
    render(
      <ConversationHeader
        conversation={conversation}
        onClose={vi.fn<() => void>()}
      />,
    );
    const crumb = screen.getByText("Open", { selector: "span" });
    expect(crumb).toBeTruthy();
    expect(screen.queryByText("open", { exact: true })).toBeNull();
  });

  it("wraps a long subject to two lines instead of cutting it off", () => {
    render(
      <ConversationHeader
        conversation={conversation}
        onClose={vi.fn<() => void>()}
      />,
    );
    const subject = screen.getByRole("heading", { level: 2 });
    const classes = subject.className.split(" ");
    expect(classes).toContain("line-clamp-2");
    expect(classes).not.toContain("truncate");
  });

  it("stacks the donor card above the menus unless the pane itself is wide", () => {
    const { container } = render(
      <ConversationHeader
        conversation={conversation}
        onClose={vi.fn<() => void>()}
      />,
    );

    // The desktop pane is a third of the page: a viewport breakpoint would
    // squeeze the donor card and the menus side by side, so the header
    // measures itself (container query) instead.
    const header = container.querySelector("header");
    assert.isNotNull(header);
    expect(header.className).toContain("@container");

    const card =
      screen.getByText("Anita Gonzalez").parentElement?.parentElement
        ?.parentElement;

    assert.exists(card);
    const row = card.parentElement;
    assert.isNotNull(row);
    expect(row.className.split(" ")).toContain("@md:flex-row");
    expect(row.className).not.toContain("lg:flex-row");
  });

  it("hides the donor panel when the conversation's inbox turns it off", () => {
    inboxSettingsState.byInbox = {
      "inbox-donor-care": { showContactSidecar: false },
    };
    render(
      <ConversationHeader
        conversation={conversation}
        onClose={vi.fn<() => void>()}
      />,
    );
    expect(inboxSettingsState.requested).toContain("inbox-donor-care");
    expect(screen.queryByText("Anita Gonzalez")).toBeNull();
    // The menus keep their row.
    expect(
      screen.getByRole("group", { name: "Conversation settings" }),
    ).toBeTruthy();
  });

  it("shows the donor panel when the inbox turns it on", () => {
    inboxSettingsState.byInbox = {
      "inbox-donor-care": { showContactSidecar: true },
    };
    render(
      <ConversationHeader
        conversation={conversation}
        onClose={vi.fn<() => void>()}
      />,
    );
    expect(screen.getByText("Anita Gonzalez")).toBeTruthy();
  });

  it("shows the donor panel when the inbox has no saved settings (the stored default)", () => {
    render(
      <ConversationHeader
        conversation={conversation}
        onClose={vi.fn<() => void>()}
      />,
    );
    expect(screen.getByText("Anita Gonzalez")).toBeTruthy();
  });

  it("keeps status, owner, priority and labels on one wrapping row", () => {
    // Two stacked rows took height from the thread in the desktop pane.
    render(
      <ConversationHeader
        conversation={{
          ...conversation,
          labels: [
            {
              id: "l-1",
              tenantId: "tenant-1",
              slug: "receipts",
              description: null,
              name: "Receipts",
              tone: "blue",
            },
          ],
        }}
        onClose={vi.fn<() => void>()}
      />,
    );
    const group = screen.getByRole("group", { name: "Conversation settings" });

    for (const name of ["Open", "Unassigned", "Priority: Normal"]) {
      expect(within(group).getByRole("button", { name })).toBeTruthy();
    }

    expect(
      within(group).getByRole("combobox", { name: "Edit labels, 1 applied" }),
    ).toBeTruthy();
    expect(within(group).getByText("Receipts")).toBeTruthy();
    expect(group.className.split(" ")).toContain("flex-wrap");
  });
});
