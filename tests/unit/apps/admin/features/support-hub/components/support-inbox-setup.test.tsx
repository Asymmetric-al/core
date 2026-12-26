// @vitest-environment jsdom

import type { supportConversationsAnswer } from "@asym/api/admin/support-hub/answers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { z } from "zod";

import { SupportInbox } from "../../../../../../../apps/admin/features/support-hub/components/SupportInbox";
import { SUPPORT_INBOXES_FIXTURE } from "../../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import { onlineManager } from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

import { pendingSupportResponse, supportQueries } from "../support-fixture";

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

function renderInbox(
  wrapper: ReturnType<typeof supportQueries>["staffWrapper"],
) {
  render(
    <NuqsTestingAdapter>
      <SupportInbox />
    </NuqsTestingAdapter>,
    { wrapper },
  );
}

const access = { agentId: null, canManageAll: true };

const inboxResponses = {
  agents: { agents: [] },
  "saved-views": { savedViews: [], access },
  conversations: { conversations: [] },
  labels: { labels: [] },
  macros: { macros: [] },
  "canned-responses": { cannedResponses: [] },
  "notification-preferences": { preferences: [], access },
};

function inboxResponse(path: string) {
  for (const [read, answer] of Object.entries(inboxResponses)) {
    if (path === `/api/admin/support/${read}`) {
      return Response.json(answer);
    }
  }

  throw new Error(`Unexpected inbox request: ${path}`);
}

test("opens the source inbox history without making moved work replyable, even with an empty queue", async () => {
  const { fetchSupport, staffWrapper } = supportQueries();
  const history = "/api/admin/support/inboxes/support-inbox-default/moves";

  fetchSupport.mockImplementation(async (path) => {
    if (path === "/api/admin/support/inboxes") {
      return Response.json({ inboxes: SUPPORT_INBOXES_FIXTURE });
    }

    if (path === history) {
      return Response.json({
        inboxId: "support-inbox-default",
        moves: [
          {
            id: "move-1",
            conversationId: "conv-1",
            postedAt: "2026-04-15T09:00:00.000Z",
            source: "General",
            destination: "Finance",
            reason: "Review payment",
          },
        ],
      });
    }

    return inboxResponse(path);
  });
  renderInbox(staffWrapper);
  await screen.findByText("No conversations yet");
  expect(fetchSupport).not.toHaveBeenCalledWith(history, expect.anything());
  fireEvent.click(screen.getByRole("button", { name: "Move history" }));

  const dialog = within(
    await screen.findByRole("dialog", { name: "Move history" }),
  );

  await dialog.findByText("Review payment", {}, { timeout: 5000 });

  const marker = dialog.getByLabelText("Activity entry");
  expect(marker.textContent).toContain("Moved to Finance");
  expect(marker.textContent).toContain("conv-1");
  expect(marker.querySelector("a, button")).toBeNull();
  expect(dialog.queryByRole("button", { name: "Reply" })).toBeNull();
  expect(screen.getByText("No conversations yet")).toBeTruthy();
});

test("renders the agent setup notice above the summary when setup reads succeed on first load", async () => {
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) => inboxResponse(path));
  renderInbox(staffWrapper);

  const notice = await screen.findByText("Support agent setup");
  const summary = screen.getByRole("region", { name: "Inbox summary" });
  expect(notice.compareDocumentPosition(summary)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

test.each(["agents", "saved-views"])(
  "keeps the inbox available when a failed %s read retries and recovers",
  async (failedRead) => {
    const response = pendingSupportResponse();
    let attempts = 0;
    const { fetchSupport, staffWrapper } = supportQueries();
    fetchSupport.mockImplementation(async (path) => {
      if (path === `/api/admin/support/${failedRead}`) {
        attempts += 1;

        return attempts === 1
          ? Response.json({ error: "Unavailable" }, { status: 500 })
          : await response.promise;
      }

      return inboxResponse(path);
    });

    renderInbox(staffWrapper);

    expect(screen.getByRole("status", { name: "Loading inbox" })).toBeTruthy();
    await waitFor(() => expect(attempts).toBe(2));

    const statusFilter = await screen.findByRole("combobox", {
      name: "Status filter",
    });

    expect(screen.queryByRole("status", { name: "Loading inbox" })).toBeNull();
    expect(screen.queryByText("Support agent setup")).toBeNull();
    act(() => statusFilter.focus());

    await act(async () => {
      response.resolve(inboxResponse(`/api/admin/support/${failedRead}`));
    });
    const notice = await screen.findByText("Support agent setup");
    const emptyState = await screen.findByText("No conversations yet");
    expect(emptyState.compareDocumentPosition(notice)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.getByRole("combobox", { name: "Status filter" })).toBe(
      statusFilter,
    );
    expect(document.activeElement).toBe(statusFilter);
    expect(
      screen
        .getByRole("link", { name: "Review collaborators" })
        .getAttribute("href"),
    ).toBe("/support/settings/collaborators");

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss support agent setup" }),
    );
    expect(screen.queryByText("Support agent setup")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Status filter" })).toBe(
      statusFilter,
    );
  },
);

test("keeps the inbox mounted when initially paused setup reads start on reconnect", async () => {
  onlineManager.setOnline(false);
  const agents = pendingSupportResponse();
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/agents"
      ? await agents.promise
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);

  const statusFilter = screen.getByRole("combobox", { name: "Status filter" });
  expect(fetchSupport).not.toHaveBeenCalled();
  act(() => statusFilter.focus());

  act(() => onlineManager.setOnline(true));
  await waitFor(() =>
    expect(fetchSupport).toHaveBeenCalledWith(
      "/api/admin/support/agents",
      expect.anything(),
    ),
  );
  await expect(
    screen.findByRole("combobox", { name: "Status filter" }),
  ).resolves.toBe(statusFilter);

  await act(async () => {
    agents.resolve(Response.json(inboxResponses.agents));
  });
  const notice = await screen.findByText("Support agent setup");
  expect(statusFilter.compareDocumentPosition(notice)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(document.activeElement).toBe(statusFilter);
});

const WINDOW_NOTICE = "Showing the 2,000 most recently updated conversations";

async function renderInboxWindow(
  window: Pick<
    z.input<typeof supportConversationsAnswer>,
    "truncated" | "limit"
  >,
) {
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/conversations"
      ? Response.json({ conversations: [], ...window })
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);
  await screen.findByText("No conversations yet");
}

test.each([
  ["the server returned every conversation", { truncated: false, limit: 2000 }],
  ["an older server does not say whether the list was cut", {}],
])("shows no conversation window notice when %s", async (_, window) => {
  await renderInboxWindow(window);

  expect(screen.queryByText(WINDOW_NOTICE)).toBeNull();
  expect(screen.queryByText("The inbox could not load")).toBeNull();
});

test("discloses a cut conversation window above the inbox totals", async () => {
  await renderInboxWindow({ truncated: true, limit: 2000 });

  const notice = screen.getByText(WINDOW_NOTICE);
  const summary = screen.getByRole("region", { name: "Inbox summary" });

  expect(notice.closest("[role=note]")).toBeTruthy();
  expect(
    screen.getByText(
      "Older conversations are not in this list, its search, filters, tabs or totals.",
    ),
  ).toBeTruthy();
  expect(notice.compareDocumentPosition(summary)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});
