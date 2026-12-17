// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SupportTableView } from "../../../../../../../apps/admin/features/support-hub/components/table/SupportTableView";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

import { supportQueries, supportWriteBody } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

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

function label(row: SupportConversation) {
  return `Select ${row.subject} from ${row.externalContactName}`;
}

beforeEach(() => {
  vi.setSystemTime(new Date("2026-04-15T12:00:00.000Z"));
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches:
      query.includes("max-width") || query.includes("prefers-reduced-motion"),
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Support mobile row selection", () => {
  it("selects original stable rows independently of opening detail and invokes the existing bulk status payload", async () => {
    const onOpen = vi.fn<() => void>();
    const { client, staffWrapper, fetchSupport } = supportQueries();
    client.setQueryData(keys.agents, [
      {
        id: "fixture-agent",
        name: "Alex",
        email: "staff@example.test",
        title: null,
        avatarUrl: null,
      },
    ]);
    client.setQueryData(keys.labels, []);
    fetchSupport.mockImplementation(async (url, init) => {
      if (url === "/api/admin/support/agents") {
        return Response.json({ agents: client.getQueryData(keys.agents) });
      }

      if (url === "/api/admin/support/labels") {
        return Response.json({ labels: [] });
      }

      if (
        url === `/api/admin/support/conversations/${first.id}/status` &&
        init.method === "PATCH"
      ) {
        return Response.json({
          conversation: { ...first, status: "resolved" },
        });
      }

      throw new Error(`Unexpected support request ${url}`);
    });

    const view = render(
      <SupportTableView
        conversations={rows}
        selectedConversationId={first.id}
        onSelectConversation={onOpen}
      />,
      { wrapper: staffWrapper },
    );

    const checkbox = await screen.findByRole("checkbox", {
      name: label(first),
    });

    expect(checkbox.closest("button")).toBeNull();
    fireEvent.click(checkbox);
    expect(onOpen).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(checkbox.getAttribute("aria-checked")).toBe("true"),
    );
    expect(
      screen
        .getByRole("checkbox", { name: label(second) })
        .getAttribute("aria-checked"),
    ).toBe("false");
    view.rerender(
      <SupportTableView
        conversations={[...rows].reverse()}
        selectedConversationId={first.id}
        onSelectConversation={onOpen}
      />,
    );
    expect(
      screen
        .getByRole("checkbox", { name: label(first) })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark resolved" }),
    );
    await waitFor(() => {
      const writes = fetchSupport.mock.calls.filter(
        ([, init]) => init.method === "PATCH",
      );

      expect(
        writes.map(([url, init]) => [url, supportWriteBody(init)]),
      ).toEqual([
        [
          `/api/admin/support/conversations/${first.id}/status`,
          { conversationId: first.id, status: "resolved" },
        ],
      ]);
    });
    // A bulk action clears the selection it acted on.
    await waitFor(() =>
      expect(
        screen.queryByRole("toolbar", { name: "Selected record actions" }),
      ).toBeNull(),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: /^Fixture contact.*Receipt question/,
      }),
    );
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(first.id);
  });
});
