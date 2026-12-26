// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SupportBoardView } from "../../../../../../../apps/admin/features/support-hub/components/board/SupportBoardView";

import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

const NOW = "2026-04-15T12:00:00.000Z";
const EARLIER = "2026-04-15T08:00:00.000Z";

function conversation(
  id: string,
  status: SupportConversation["status"],
  snoozedUntil: string | null = null,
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
    externalContactName: `Contact ${id}`,
    externalContactEmail: `${id}@example.org`,
    contact: null,
    labels: [],
    unreadCount: 0,
    messageCount: 1,
    firstMessageAt: EARLIER,
    lastMessageAt: EARLIER,
    lastCustomerMessageAt: EARLIER,
    lastMessageDirection: "inbound",
    firstRespondedAt: null,
    firstResponseDueAt: null,
    nextResponseDueAt: null,
    resolvedAt: null,
    snoozedUntil,
    escalatedAt: null,
    boardOrder: 0,
    slaPolicyId: null,
    createdAt: EARLIER,
    updatedAt: EARLIER,
  };
}

function renderBoard(conversations: SupportConversation[]) {
  const client = new QueryClient();

  return render(
    <QueryClientProvider client={client}>
      <SupportBoardView
        conversations={conversations}
        selectedConversationId={null}
        onSelectConversation={() => {}}
        nowIso={NOW}
      />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe("Support Inbox board naming", () => {
  it("names the board region for the conversations it holds, not one audience", () => {
    renderBoard([conversation("c1", "open")]);

    const board = screen.getByRole("region", { name: "Conversation board" });

    expect(within(board).getByText("Subject c1")).toBeTruthy();
    expect(screen.queryByRole("region", { name: /donor care/i })).toBeNull();
  });

  it("does not promise that a snoozed conversation comes back by itself", async () => {
    renderBoard([
      conversation("c1", "open"),
      conversation("c4", "snoozed", EARLIER),
    ]);

    const lane = screen.getByRole("region", {
      name: "Snoozed conversations, 1 item",
    });

    expect(within(lane).getByText("Subject c4")).toBeTruthy();
    expect(lane.textContent).not.toMatch(/resurface|automatically|comes back/i);
    expect(
      within(lane).getByText(
        "Stays here until a new incoming reply arrives or staff move it.",
      ),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Move Subject c1 from Contact c1" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Snoozed" }));

    const dialog = await screen.findByRole("dialog", { name: "Snooze until" });
    expect(dialog.textContent).not.toMatch(
      /returns to the inbox|resurface|automatically|comes back/i,
    );
    expect(
      within(dialog).getByText(
        "Set a reminder time. It stays snoozed until a new incoming reply arrives or staff move it.",
      ),
    ).toBeTruthy();
  });
});
