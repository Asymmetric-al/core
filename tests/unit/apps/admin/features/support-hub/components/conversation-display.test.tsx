// @vitest-environment jsdom
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";

import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
} from "@testing-library/react";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { supportHubQueryKeys } from "@asym/database/query-keys";
import {
  supportQueries,
  supportWriteBody,
  pendingSupportResponse,
} from "../support-fixture";
import { supportConversation } from "../support-conversation";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

import { ConversationSlaChip } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationSlaChip";
import { ConversationSnoozeMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationSnoozeMenu";
import { InboxCell } from "../../../../../../../apps/admin/features/support-hub/components/table/cells";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

const unexpected: string[] = [];

function refuse(operation: string): never {
  unexpected.push(operation);
  throw new Error(operation);
}

const conversation: SupportConversation = {
  id: "conversation-1",
  tenantId: "tenant-1",
  inboxId: "inbox-1",
  subject: "A question",
  status: "open",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  externalContactName: "A donor",
  externalContactEmail: "donor@example.org",
  contact: null,
  labels: [],
  unreadCount: 0,
  messageCount: 1,
  firstMessageAt: "2026-04-15T12:00:00.000Z",
  lastMessageAt: "2026-04-15T12:00:00.000Z",
  lastCustomerMessageAt: null,
  lastMessageDirection: "inbound",
  firstRespondedAt: null,
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolvedAt: null,
  snoozedUntil: null,
  escalatedAt: null,
  boardOrder: 0,
  slaPolicyId: null,
  createdAt: "2026-04-15T12:00:00.000Z",
  updatedAt: "2026-04-15T12:00:00.000Z",
};

function render(
  ui: React.ReactElement,
  expected?: "PATCH" | "DELETE" | "refused" | "inbox",
) {
  vi.setSystemTime(new Date("2026-04-15T12:00:00.000Z"));
  const { client, wrapper: Queries, fetchSupport } = supportQueries();
  vi.stubGlobal("fetch", fetchSupport);

  const loading = pendingSupportResponse();

  if (expected === "inbox") {
    client.setQueryData(supportHubQueryKeys.inboxCover, {
      inboxes: [{ id: "inbox-1", name: "Donor care", people: [] }],
      agents: [],
      staff: null,
    });
  }

  fetchSupport.mockImplementation(async (path, init: RequestInit = {}) => {
    const method = init.method ?? "GET";

    if (
      expected === "inbox" &&
      path === "/api/admin/support/inboxes/cover" &&
      method === "GET"
    ) {
      if (fetchSupport.mock.calls.length === 1) {
        return Response.json({ error: "Unavailable" }, { status: 503 });
      }

      if (fetchSupport.mock.calls.length === 2) {
        return await loading.promise;
      }
    }

    if (
      path === "/api/admin/support/conversations/conversation-1/snooze" &&
      fetchSupport.mock.calls.length === 1 &&
      method === (expected === "refused" ? "PATCH" : expected)
    ) {
      if (expected === "refused") {
        return Response.json(
          { error: "Couldn’t save the snooze time." },
          { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
        );
      }

      return Response.json({
        conversation: { ...supportConversation, id: "conversation-1" },
      });
    }

    return refuse(`${method} ${path}`);
  });

  const view = renderBase(ui, {
    wrapper: ({ children }) => (
      <Queries>
        <SupportNowProvider>{children}</SupportNowProvider>
      </Queries>
    ),
  });

  return { view, client, fetchSupport };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  cleanup();

  if (unexpected.length > 0) {
    throw new Error(
      `Unexpected support requests: ${unexpected.splice(0).join(", ")}`,
    );
  }
});

describe("conversation display", () => {
  it("names inboxes without exposing their database identifiers", async () => {
    const { view, client } = render(<InboxCell inboxId="inbox-1" />, "inbox");
    expect(screen.getByText("Donor care")).toBeTruthy();
    expect(view.container.textContent).not.toContain("inbox-1");
    await act(async () => {
      await client.refetchQueries({ queryKey: supportHubQueryKeys.inboxCover });
    });
    expect(client.getQueryState(supportHubQueryKeys.inboxCover)?.status).toBe(
      "error",
    );
    view.rerender(<InboxCell inboxId="inbox-1" />);
    expect(screen.getByText("Donor care")).toBeTruthy();
    view.rerender(<InboxCell inboxId="inbox-2" />);
    expect(screen.getByText("Inbox unavailable")).toBeTruthy();
    expect(view.container.textContent).not.toContain("inbox-2");

    const reset = client.resetQueries({
      queryKey: supportHubQueryKeys.inboxCover,
    });

    view.rerender(<InboxCell inboxId="inbox-1" />);
    expect(screen.getByText("Loading inbox…")).toBeTruthy();
    await client.cancelQueries({ queryKey: supportHubQueryKeys.inboxCover });
    await reset;
  });

  it.each([
    ["2026-04-15T09:00:00.000Z", "Reply overdue by 3h", "destructive-subtle"],
    ["2026-04-15T12:20:00.000Z", "Reply due in 20m", "warning"],
    ["2026-04-15T14:00:00.000Z", "On track, due in 2h", "success"],
  ])("uses precise reply timing for %s", (due, text, variant) => {
    render(
      <ConversationSlaChip
        conversation={{ ...conversation, firstResponseDueAt: due }}
      />,
    );
    expect(screen.getByText(text).getAttribute("data-variant")).toBe(variant);
  });

  it("saves a real next-day morning wake time", async () => {
    const { fetchSupport } = render(
      <ConversationSnoozeMenu conversation={conversation} />,
      "PATCH",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Snooze conversation" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^Tomorrow morning/ }),
    );
    const now = new Date("2026-04-15T12:00:00.000Z");
    await waitFor(() =>
      expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
        "/api/admin/support/conversations/conversation-1/snooze",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    const call = fetchSupport.mock.calls[0];
    assert.isDefined(call);
    expect(supportWriteBody(call[1])).toEqual({
      conversationId: "conversation-1",
      snoozedUntil: new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        8,
      ).toISOString(),
    });
  });

  it("shows an existing wake time and offers wake up now", async () => {
    const { fetchSupport } = render(
      <ConversationSnoozeMenu
        conversation={{
          ...conversation,
          status: "snoozed",
          snoozedUntil: "2026-04-16T08:00:00.000Z",
        }}
      />,
      "DELETE",
    );

    const trigger = screen.getByRole("button", { name: /^Snoozed until / });
    expect(trigger.textContent).toMatch(/^Snoozed until \S.*\d/);
    expect(trigger.getAttribute("aria-label")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Wake up now" }),
    );
    await waitFor(() =>
      expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
        "/api/admin/support/conversations/conversation-1/snooze",
        expect.objectContaining({ method: "DELETE", body: undefined }),
      ),
    );
  });

  it("reports a failed snooze instead of an unhandled rejection", async () => {
    const showError = vi.spyOn(toast, "error");
    render(<ConversationSnoozeMenu conversation={conversation} />, "refused");
    fireEvent.click(
      screen.getByRole("button", { name: "Snooze conversation" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /^In 1 hour/ }),
    );
    await waitFor(() =>
      expect(showError).toHaveBeenCalledWith("Couldn’t save the snooze time."),
    );
  });
});
