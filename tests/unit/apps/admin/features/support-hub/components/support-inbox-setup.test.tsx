// @vitest-environment jsdom

import type { supportConversationsAnswer } from "@asym/api/admin/support-hub/answers";
import type { SupportMove } from "@asym/database/collections/support-hub.schema";
import { getQueryClient } from "@asym/database/providers";
import { supportHubQueryKeys } from "@asym/database/query-keys";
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
import {
  focusManager,
  onlineManager,
} from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

import { desk } from "../address-fixture";
import type { OpenDesk } from "../address-fixture";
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
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.restoreAllMocks();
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

const cover = {
  inboxes: [
    { id: "help", name: "Help", people: [{ id: "ana", name: "Ana" }] },
    { id: "receipts", name: "Receipts", people: [] },
  ],
  agents: [],
  staff: null,
};

const inboxResponses = {
  "inboxes/cover": { inboxes: [], agents: [], staff: null },
  "address-setups": { allowed: false },
  agents: { agents: [] },
  "saved-views": { savedViews: [], access },
  conversations: { conversations: [] },
  "conversations/unassigned": {
    conversations: [],
    total: 0,
    byStatus: { open: 0, pending: 0, snoozed: 0 },
    nextCursor: null,
  },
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

const paymentMove = {
  id: "move-1",
  conversationId: "conv-1",
  postedAt: "2026-04-15T09:00:00.000Z",
  source: "General",
  destination: "Finance",
  reason: "Review payment",
};

const otherMove = {
  ...paymentMove,
  id: "move-2",
  conversationId: "conv-2",
  reason: "Send receipt",
};

const bothMoves = [paymentMove, otherMove];

const historyKey = [
  ...supportHubQueryKeys.inboxes,
  "support-inbox-default",
  "moves",
];

function moveHistory(moves: SupportMove[]) {
  return Response.json({ inboxId: "support-inbox-default", moves });
}

async function prepareMoveHistory(moves = bothMoves) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { fetchSupport, staffWrapper } = supportQueries(getQueryClient());

  const readInboxes = vi.fn(async () =>
    Response.json({ inboxes: SUPPORT_INBOXES_FIXTURE }),
  );

  const readMoves = vi.fn(async (_init: RequestInit) => moveHistory(moves));

  fetchSupport.mockImplementation(async (path, init) => {
    if (path === "/api/admin/support/inboxes") {
      return await readInboxes();
    }

    if (path === "/api/admin/support/inboxes/support-inbox-default/moves") {
      return await readMoves(init);
    }

    return inboxResponse(path);
  });
  renderInbox(staffWrapper);
  await screen.findByText("No conversations yet");
  expect(readMoves).not.toHaveBeenCalled();

  return { readInboxes, readMoves };
}

async function clickMoveHistory() {
  fireEvent.click(screen.getByRole("button", { name: "Move history" }));

  return within(await screen.findByRole("dialog", { name: "Move history" }));
}

async function openMoveHistory(moves = bothMoves) {
  const { readMoves } = await prepareMoveHistory(moves);
  const dialog = await clickMoveHistory();

  await dialog.findByText(paymentMove.reason, {}, { timeout: 5000 });

  return { dialog, readMoves };
}

test("opens the source inbox history without making moved work replyable, even with an empty queue", async () => {
  const { dialog } = await openMoveHistory([paymentMove]);
  const marker = dialog.getByLabelText("Activity entry");
  expect(marker.textContent).toContain("Moved to Finance");
  expect(marker.textContent).toContain("conv-1");
  expect(marker.querySelector("a, button")).toBeNull();
  expect(dialog.queryByRole("button", { name: "Reply" })).toBeNull();
  expect(screen.getByText("No conversations yet")).toBeTruthy();
});

test("visible history removes only the move sealed elsewhere with no conversation selected", async () => {
  const { dialog, readMoves } = await openMoveHistory();
  expect(dialog.getByText(/conv-1/)).toBeTruthy();
  expect(dialog.getByText(otherMove.reason)).toBeTruthy();
  readMoves.mockResolvedValueOnce(moveHistory([otherMove]));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  await waitFor(() =>
    expect(dialog.queryByText(paymentMove.reason)).toBeNull(),
  );
  expect(dialog.queryByText(/conv-1/)).toBeNull();
  expect(dialog.getByText(/conv-2/)).toBeTruthy();
  expect(dialog.getByText(otherMove.reason)).toBeTruthy();
  expect(readMoves).toHaveBeenCalledTimes(2);
  focusManager.setFocused(false);
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(readMoves).toHaveBeenCalledTimes(2);
});

test.each([
  ["focus", (active: boolean) => focusManager.setFocused(active)],
  ["reconnect", (active: boolean) => onlineManager.setOnline(active)],
] as const)(
  "rechecks move history on %s even with a pre-seal request pending",
  async (_, setActive) => {
    const { dialog, readMoves } = await openMoveHistory();
    const pending = pendingSupportResponse();
    readMoves
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(moveHistory([otherMove]));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(readMoves).toHaveBeenCalledTimes(2);
    setActive(false);
    await act(async () => setActive(true));

    try {
      await waitFor(() => {
        expect(dialog.queryByText(/conv-1/)).toBeNull();
        expect(dialog.getByText(otherMove.reason)).toBeTruthy();
      });
    } finally {
      await act(async () => pending.resolve(moveHistory(bothMoves)));
    }

    expect(getQueryClient().getQueryData(historyKey)).toEqual([otherMove]);
    expect(dialog.queryByText(paymentMove.reason)).toBeNull();
    expect(dialog.getByText(/conv-2/)).toBeTruthy();
  },
);

test("opening history offline defers the first move read if inboxes load while hidden", async () => {
  const { readInboxes, readMoves } = await prepareMoveHistory();
  const inboxes = pendingSupportResponse();
  const afterSeal = pendingSupportResponse();
  readInboxes.mockReturnValueOnce(inboxes.promise);
  await act(async () => onlineManager.setOnline(false));
  const dialog = await clickMoveHistory();
  expect(dialog.getByText("Loading inboxes…")).toBeTruthy();
  expect(readInboxes).not.toHaveBeenCalled();

  await act(async () => focusManager.setFocused(false));
  await act(async () => onlineManager.setOnline(true));
  await waitFor(() => expect(readInboxes).toHaveBeenCalledOnce());
  await act(async () =>
    inboxes.resolve(Response.json({ inboxes: SUPPORT_INBOXES_FIXTURE })),
  );
  await dialog.findByRole("combobox", { name: "From inbox" });
  expect(readMoves).not.toHaveBeenCalled();

  readMoves.mockReturnValueOnce(afterSeal.promise);
  await act(async () => focusManager.setFocused(true));
  expect(getQueryClient().getQueryData(historyKey)).toBeUndefined();
  expect(dialog.queryByText(/conv-1/)).toBeNull();
  expect(dialog.queryByText(paymentMove.reason)).toBeNull();
  expect(readMoves).toHaveBeenCalledOnce();

  await act(async () => afterSeal.resolve(moveHistory([otherMove])));
  await dialog.findByText(otherMove.reason);
  expect(dialog.queryByText(/conv-1/)).toBeNull();
  expect(getQueryClient().getQueryData(historyKey)).toEqual([otherMove]);
});

test("a hidden reconnect cannot publish a move sealed before the inbox returns", async () => {
  const { dialog, readMoves } = await openMoveHistory([paymentMove]);
  const beforeSeal = pendingSupportResponse();
  readMoves.mockReturnValue(beforeSeal.promise);
  await act(async () => focusManager.setFocused(false));
  await act(async () => onlineManager.setOnline(false));
  await act(async () => onlineManager.setOnline(true));
  expect(readMoves).toHaveBeenCalledOnce();

  readMoves.mockImplementation(async () => moveHistory([paymentMove]));
  await act(async () => focusManager.setFocused(true));
  await act(async () => beforeSeal.resolve(moveHistory(bothMoves)));
  await dialog.findByText(paymentMove.reason);
  expect(getQueryClient().getQueryData(historyKey)).toEqual([paymentMove]);
  expect(readMoves).toHaveBeenCalledTimes(2);
  expect(dialog.queryByText(/conv-2/)).toBeNull();
  expect(dialog.queryByText(otherMove.reason)).toBeNull();
});

test("disconnecting during a visible refresh withdraws history until a fresh read succeeds", async () => {
  const { dialog, readMoves } = await openMoveHistory();
  const beforeSeal = pendingSupportResponse();
  const afterSeal = pendingSupportResponse();
  readMoves
    .mockReturnValueOnce(beforeSeal.promise)
    .mockReturnValueOnce(afterSeal.promise);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(readMoves).toHaveBeenCalledTimes(2);
  await act(async () => onlineManager.setOnline(false));
  await dialog.findByRole("alert");
  expect(readMoves.mock.calls[1]?.[0].signal?.aborted).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  expect(dialog.queryByText(paymentMove.reason)).toBeNull();
  expect(dialog.queryByText(/conv-1/)).toBeNull();
  expect(getQueryClient().getQueryData(historyKey)).toBeUndefined();
  expect(dialog.getByRole("alert")).toBeTruthy();
  expect(readMoves).toHaveBeenCalledTimes(2);

  await act(async () => onlineManager.setOnline(true));
  await act(async () => beforeSeal.resolve(moveHistory(bothMoves)));
  expect(dialog.queryByRole("listitem")).toBeNull();
  expect(getQueryClient().getQueryData(historyKey)).toBeUndefined();
  await act(async () => afterSeal.resolve(moveHistory([otherMove])));
  await dialog.findByText(otherMove.reason);
  expect(dialog.queryByText(paymentMove.reason)).toBeNull();
  expect(getQueryClient().getQueryData(historyKey)).toEqual([otherMove]);
  expect(readMoves).toHaveBeenCalledTimes(3);
});

test("repeated tab switches keep old moves hidden while a fresh history read stalls", async () => {
  const { dialog, readMoves } = await openMoveHistory();
  const beforeSeal = pendingSupportResponse();
  readMoves.mockReturnValueOnce(beforeSeal.promise);
  await act(async () => focusManager.setFocused(false));
  await act(async () => focusManager.setFocused(true));
  expect(readMoves).toHaveBeenCalledTimes(2);
  await dialog.findByText("Loading move history…");

  const pending = pendingSupportResponse();
  const deadline = new AbortController();

  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(deadline.signal);

  readMoves.mockImplementationOnce(({ signal }) => {
    signal?.addEventListener("abort", () => pending.resolve(Response.error()));

    return pending.promise;
  });
  await act(async () => focusManager.setFocused(false));
  await act(async () => focusManager.setFocused(true));
  expect(readMoves).toHaveBeenCalledTimes(3);
  expect(timeout).toHaveBeenCalledWith(15_000);
  await act(async () => beforeSeal.resolve(moveHistory(bothMoves)));
  expect(getQueryClient().getQueryData(historyKey)).toBeUndefined();
  expect(dialog.queryByText(/conv-1/)).toBeNull();
  expect(dialog.queryByText(paymentMove.reason)).toBeNull();
  await act(async () => deadline.abort());
  await dialog.findByRole("alert");
  expect(dialog.queryByRole("listitem")).toBeNull();
});

test("a refused move history refresh withdraws cached rows and stops polling until retry", async () => {
  const { dialog, readMoves } = await openMoveHistory();
  expect(getQueryClient().getQueryData(historyKey)).toEqual(bothMoves);
  const body = new TransformStream<Uint8Array, Uint8Array>();
  readMoves.mockResolvedValueOnce(new Response(body.readable, { status: 403 }));

  try {
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await dialog.findByRole("alert");
    expect(getQueryClient().getQueryData(historyKey)).toBeUndefined();
    expect(dialog.queryByRole("listitem")).toBeNull();
  } finally {
    await body.writable.close();
  }

  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(readMoves).toHaveBeenCalledTimes(2);

  readMoves.mockResolvedValueOnce(
    Response.json({ error: "Busy" }, { status: 503 }),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(readMoves).toHaveBeenCalledTimes(3));
  expect(dialog.queryByRole("listitem")).toBeNull();
  readMoves.mockResolvedValueOnce(moveHistory([otherMove]));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  await dialog.findByText(otherMove.reason);
  expect(dialog.queryByText(paymentMove.reason)).toBeNull();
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
        .getByRole("link", { name: "Choose who can answer" })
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
      "Older conversations are not in this list, its search, filters, tabs or totals. Only Unassigned and your own unfinished conversations under Mine are complete.",
    ),
  ).toBeTruthy();
  expect(notice.compareDocumentPosition(summary)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

test("says above the inbox that nobody covers one of the inboxes, and still lists the conversations", async () => {
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/inboxes/cover"
      ? Response.json(cover)
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);

  const notice = await screen.findByText("Nobody covers the Receipts inbox.");
  expect(
    notice.compareDocumentPosition(
      screen.getByRole("region", { name: "Inbox summary" }),
    ),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByText("Inbox not covered")).toBeTruthy();
  expect(screen.getByText(/Ask an administrator to choose/)).toBeTruthy();
  expect(
    screen.queryByRole("link", { name: "Choose who covers it" }),
  ).toBeNull();
  await expect(screen.findByText("No conversations yet")).resolves.toBeTruthy();
});

async function openEmptyInbox(change: Partial<OpenDesk>) {
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/address-setups"
      ? Response.json(desk(change))
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);
  await screen.findByText("No conversations yet");
  await waitFor(() =>
    expect(fetchSupport).toHaveBeenCalledWith(
      "/api/admin/support/address-setups",
      expect.anything(),
    ),
  );
}

const setUpLink = () =>
  screen.queryByRole("link", { name: "Set up an email address" });

test("leads from an empty inbox to the setup of an email address", async () => {
  await openEmptyInbox({});

  await waitFor(() =>
    expect(setUpLink()?.getAttribute("href")).toBe(
      "/support/settings/inbox/address",
    ),
  );
  expect(screen.getByRole("link", { name: "Inbox settings" })).toBeTruthy();
});

test.each<[string, Partial<OpenDesk>]>([
  ["addresses can’t be set up here yet", { canStart: false }],
  [
    "an inbox already has one",
    {
      inboxes: [
        {
          id: "care",
          name: "Care",
          address: "care@church.example",
          activeSetupId: null,
        },
      ],
    },
  ],
])("offers no address setup in an empty inbox when %s", async (_, change) => {
  await openEmptyInbox(change);
  await act(async () => {
    await Promise.resolve();
  });

  expect(screen.getByRole("link", { name: "Inbox settings" })).toBeTruthy();
  expect(setUpLink()).toBeNull();
});

test("sends an administrator from the notice to the page where they choose", async () => {
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/inboxes/cover"
      ? Response.json({ ...cover, staff: [] })
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);

  const link = await screen.findByRole("link", {
    name: "Choose who covers it",
  });

  expect(link.getAttribute("href")).toBe("/support/settings/inbox");
});

test("asks for the people of every inbox that nobody covers", async () => {
  const uncovered = cover.inboxes.map((inbox) => ({ ...inbox, people: [] }));
  let staff: [] | null = null;
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/inboxes/cover"
      ? Response.json({ ...cover, inboxes: uncovered, staff })
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);

  await screen.findByText("Nobody covers the Help and Receipts inboxes.");
  expect(screen.getByText("Inboxes not covered")).toBeTruthy();
  expect(
    screen.getByText(/Ask an administrator to choose who covers them\./),
  ).toBeTruthy();

  staff = [];
  await act(async () => {
    window.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(
    screen.findByRole("link", { name: "Choose who covers them" }),
  ).resolves.toBeTruthy();
});

test("keeps the inbox available when who covers it can't be read", async () => {
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/inboxes/cover"
      ? Response.json({ error: "Unavailable" }, { status: 500 })
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);

  await expect(screen.findByText("No conversations yet")).resolves.toBeTruthy();
  expect(screen.queryByText(/Nobody covers/)).toBeNull();
});

test("says that it can't tell who covers the inboxes, and finds out when asked again", async () => {
  let isDown = true;
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) => {
    if (path !== "/api/admin/support/inboxes/cover") {
      return inboxResponse(path);
    }

    return isDown
      ? Response.json({ error: "Unavailable" }, { status: 500 })
      : Response.json(cover);
  });
  renderInbox(staffWrapper);

  await expect(
    screen.findByText("Can’t tell who covers the inboxes"),
  ).resolves.toBeTruthy();
  isDown = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await expect(
    screen.findByText("Nobody covers the Receipts inbox."),
  ).resolves.toBeTruthy();
  expect(screen.queryByText("Can’t tell who covers the inboxes")).toBeNull();
});

test("notices a gap that appears while the inbox stays open", async () => {
  const stored = { ...cover, inboxes: cover.inboxes.slice(0, 1) };
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/inboxes/cover"
      ? Response.json(stored)
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);
  await screen.findByText("No conversations yet");
  expect(screen.queryByText(/Nobody covers/)).toBeNull();

  stored.inboxes = cover.inboxes;
  await act(async () => {
    window.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(
    screen.findByText("Nobody covers the Receipts inbox."),
  ).resolves.toBeTruthy();
});

test("does not keep the conversations waiting for who covers the inbox", async () => {
  const late = pendingSupportResponse();
  const { fetchSupport, staffWrapper } = supportQueries();
  fetchSupport.mockImplementation(async (path) =>
    path === "/api/admin/support/inboxes/cover"
      ? await late.promise
      : inboxResponse(path),
  );
  renderInbox(staffWrapper);

  const emptyState = await screen.findByText("No conversations yet");
  await act(async () => {
    late.resolve(Response.json(cover));
  });

  const notice = await screen.findByText("Nobody covers the Receipts inbox.");
  expect(emptyState.compareDocumentPosition(notice)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});
