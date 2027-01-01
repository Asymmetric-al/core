// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { setPlatform } from "../../../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { SupportFailureBanner } from "../../../../../../../apps/admin/features/support-hub/components/SupportFailureBanner";
import {
  SupportFailureRecoveryProvider,
  useSupportFailureRecovery,
} from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import { SupportInbox } from "../../../../../../../apps/admin/features/support-hub/components/SupportInbox";
import { focusManager } from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { useShortcut } from "../../../../../../../packages/ui/components/primitives/shortcut";

import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

import { z } from "zod";
import { useLayoutEffect } from "react";
import { toast } from "sonner";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { OnUrlUpdateFunction } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { useSupportInboxState } from "../../../../../../../apps/admin/features/support-hub/lib/route-state";
import { forgetSupportWrites } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import {
  isUnassignedRead,
  pendingSupportResponse,
  supportQueries,
  supportWriteBody,
  unassignedAnswer,
} from "../support-fixture";
import type { Editor } from "@asym/ui/components/shadcn/rich-text-editor";
import type { ReactNode } from "react";

type Route = ReturnType<typeof useSupportInboxState>["state"];

let initial: Partial<Route>;
let observed: Route;

function RouteObserver() {
  const { state } = useSupportInboxState();
  useLayoutEffect(() => {
    observed = state;
  }, [state]);

  return null;
}

function conversation(
  id: string,
  subject: string,
  boardOrder: number,
  overrides: Partial<SupportConversation> = {},
): SupportConversation {
  return {
    id,
    subject,
    status: "open",
    tenantId: "tenant-1",
    inboxId: "inbox-1",
    priority: "normal",
    channel: "email",
    assignee: null,
    team: null,
    externalContactName: `Donor ${id}`,
    externalContactEmail: `${id}@example.test`,
    contact: null,
    labels: [],
    unreadCount: 0,
    messageCount: 1,
    firstMessageAt: "2026-04-15T08:00:00.000Z",
    lastMessageAt: `2026-04-15T0${8 - boardOrder}:00:00.000Z`,
    lastCustomerMessageAt: "2026-04-15T08:00:00.000Z",
    lastMessageDirection: "inbound",
    firstRespondedAt: null,
    firstResponseDueAt: null,
    nextResponseDueAt: null,
    resolvedAt: null,
    snoozedUntil: null,
    escalatedAt: null,
    boardOrder,
    slaPolicyId: null,
    createdAt: "2026-04-15T08:00:00.000Z",
    updatedAt: "2026-04-15T08:00:00.000Z",
    ...overrides,
  };
}

const ROWS = [
  conversation("one", "Receipt question", 0, {
    assignee: {
      id: "agent-me",
      name: "Me",
      email: "me@example.test",
      avatarUrl: null,
      title: null,
    },
    unreadCount: 1,
  }),
  conversation("two", "Address update", 1),
  conversation("three", "Gift aid form", 2),
];

const mutations: unknown[] = [];

const fixture = {
  rows: ROWS,
  isError: false,
  hasAgent: true,
  agentsLoading: false,
  savedViewsLoading: false,
  savedViewsError: false,
  refetchFails: false,
  pendingDetails: new Set<string>(),
  mutations,
};

let requests: ReturnType<typeof supportQueries>;
let agentsReply: ReturnType<typeof pendingSupportResponse>;
let viewsReply: ReturnType<typeof pendingSupportResponse>;
let detailReply: ReturnType<typeof pendingSupportResponse>;
let listReply: ReturnType<typeof pendingSupportResponse> | null;
let unexpected: string[];
let listReads = 0;
let replyAttempts: number;

function access() {
  return { agentId: fixture.hasAgent ? "agent-me" : null, canManageAll: true };
}

function agents() {
  return fixture.hasAgent
    ? [
        {
          id: "agent-me",
          name: "Me",
          email: "staff@example.test",
          avatarUrl: null,
          title: null,
        },
      ]
    : [];
}

function answer(path: string, init: RequestInit) {
  const method = init.method ?? "GET";
  const base = "/api/admin/support";

  const match = fixture.rows.find(
    (row) =>
      path.startsWith(`${base}/conversations/${row.id}/`) ||
      path === `${base}/conversations/${row.id}`,
  );

  if (method === "GET") {
    if (isUnassignedRead(path)) {
      return unassignedAnswer(path, fixture.rows);
    }

    switch (path) {
      case `${base}/conversations`: {
        listReads++;

        if (listReply && listReads > 1) {
          return listReply.promise;
        }

        return fixture.isError && (listReads === 1 || fixture.refetchFails)
          ? Response.json({ error: "Network down" }, { status: 503 })
          : Response.json({ conversations: fixture.rows });
      }

      case `${base}/agents`: {
        return fixture.agentsLoading
          ? agentsReply.promise
          : Response.json({ agents: agents() });
      }

      case `${base}/saved-views`: {
        if (fixture.savedViewsError) {
          return Response.json({ error: "Unavailable" }, { status: 503 });
        }

        return fixture.savedViewsLoading
          ? viewsReply.promise
          : Response.json({ savedViews: [], access: access() });
      }

      case `${base}/inbox-settings?list=true`: {
        return Response.json({ settings: [] });
      }

      case `${base}/inboxes/cover`: {
        return Response.json({ inboxes: [], agents: [], staff: null });
      }

      case `${base}/labels`: {
        return Response.json({ labels: [] });
      }

      case `${base}/macros`: {
        return Response.json({ macros: [] });
      }

      case `${base}/teams`: {
        return Response.json({ teams: [] });
      }

      case `${base}/canned-responses`: {
        return Response.json({ cannedResponses: [] });
      }

      case `${base}/notification-preferences`: {
        return Response.json({ preferences: [], access: access() });
      }

      default: {
        break;
      }
    }

    if (match && path === `${base}/conversations/${match.id}/messages`) {
      return Response.json({ messages: [] });
    }

    if (match && path === `${base}/conversations/${match.id}/email-reply`) {
      return Response.json({ enabled: false });
    }

    if (match && path === `${base}/conversations/${match.id}`) {
      return fixture.pendingDetails.has(match.id)
        ? detailReply.promise
        : Response.json({ conversation: match });
    }
  }

  if (match && method === "PATCH") {
    const input = supportWriteBody(init);
    const prefix = `${base}/conversations/${match.id}`;

    if (
      fixture.mutations.length === 0 &&
      input.conversationId === match.id &&
      ((path === `${prefix}/status` &&
        z
          .enum(["open", "pending", "resolved", "snoozed"])
          .safeParse(input.status).success) ||
        (path === `${prefix}/snooze` &&
          z.iso.datetime().safeParse(input.snoozedUntil).success))
    ) {
      fixture.mutations.push(input);

      return Response.json({ conversation: match });
    }
  }

  if (
    method === "POST" &&
    path === `${base}/conversations/one/replies` &&
    replyAttempts < 2
  ) {
    const body = supportWriteBody(init);
    z.object({
      conversationId: z.literal("one"),
      authorAgentId: z.literal("agent-me"),
      mode: z.literal("send"),
    }).parse(body);
    fixture.mutations.push(body);
    replyAttempts++;

    return replyAttempts === 1
      ? Response.json(
          { error: "Network down" },
          { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
        )
      : Response.json({ message: { id: "reply-1", conversationId: "one" } });
  }

  unexpected.push(`${method} ${path}`);
  throw new Error(`Unexpected request ${method} ${path}`);
}

let rendered: ReturnType<typeof render>;

function renderInbox(content: ReactNode = <SupportInbox />) {
  const { client, staffWrapper: Staff, fetchSupport } = requests;
  fetchSupport.mockImplementation(
    async (path, init) => await answer(path, init),
  );
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(initial)) {
    params.set(key === "selectedConversationId" ? "id" : key, String(value));
  }

  if (!fixture.isError) {
    client.setQueryData(keys.conversations, { conversations: fixture.rows });
  }

  if (!fixture.agentsLoading) {
    client.setQueryData(keys.agents, agents());
  }

  if (!fixture.savedViewsLoading && !fixture.savedViewsError) {
    client.setQueryData(keys.savedViews, { savedViews: [], access: access() });
  }

  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.notificationPreferences, {
    preferences: [],
    access: access(),
  });

  for (const row of fixture.rows) {
    if (!fixture.pendingDetails.has(row.id)) {
      client.setQueryData(keys.conversation(row.id), row);
    }

    client.setQueryData(keys.messages(row.id), []);
  }

  const onUrlUpdate = vi.fn<OnUrlUpdateFunction>();
  rendered = render(content, {
    wrapper: ({ children }) => (
      <Staff>
        <NuqsTestingAdapter
          hasMemory
          searchParams={params}
          onUrlUpdate={onUrlUpdate}
        >
          <RouteObserver />
          {children}
        </NuqsTestingAdapter>
      </Staff>
    ),
  });

  return onUrlUpdate;
}

function gridObserver(width?: number) {
  return class {
    private readonly onResize: (
      entries: { target: Element; contentRect: { width: number } }[],
    ) => void;
    constructor(
      onResize: (
        entries: { target: Element; contentRect: { width: number } }[],
      ) => void,
    ) {
      this.onResize = onResize;
    }
    observe(target: Element) {
      // Only the grid's panel asks; its columns no longer fit beside the pane.
      if (width !== undefined && target.tagName === "SECTION") {
        this.onResize([{ target, contentRect: { width } }]);
      }
    }
    unobserve() {}
    disconnect() {}
  };
}

beforeEach(() => {
  setPlatform("other");
  vi.setSystemTime(new Date("2026-04-15T12:00:00.000Z"));
  fixture.rows = ROWS;
  fixture.isError = false;
  fixture.hasAgent = true;
  fixture.agentsLoading = false;
  fixture.savedViewsLoading = false;
  fixture.savedViewsError = false;
  fixture.refetchFails = false;
  fixture.pendingDetails.clear();
  fixture.mutations.length = 0;
  initial = {};
  requests = supportQueries();
  agentsReply = pendingSupportResponse();
  viewsReply = pendingSupportResponse();
  detailReply = pendingSupportResponse();
  listReply = null;
  replyAttempts = 0;
  listReads = 0;
  unexpected = [];

  vi.stubGlobal("ResizeObserver", gridObserver());
  vi.stubGlobal("reportError", vi.fn<(cause: unknown) => void>());

  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => document.createElement("span").getClientRects(),
  });

  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(window, "scrollBy").mockReturnValue(undefined);
});

afterEach(async () => {
  cleanup();
  focusManager.setFocused(undefined);
  agentsReply.resolve(Response.json({ agents: [] }));
  viewsReply.resolve(Response.json({ savedViews: [], access: access() }));
  detailReply.resolve(Response.json({ conversation: ROWS[1] }));
  listReply?.resolve(Response.json({ conversations: ROWS }));
  await Promise.allSettled(
    requests.fetchSupport.mock.results.flatMap((result) =>
      result.type === "return" ? [result.value] : [],
    ),
  );
  forgetSupportWrites();
  toast.dismiss();
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  const errors = globalThis.reportError;

  const failures = requests.fetchSupport.mock.settledResults.filter(
    (result) => result.type === "rejected",
  );

  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  if (vi.mocked(errors).mock.calls.length) {
    throw new Error("Unhandled inbox error", {
      cause: vi.mocked(errors).mock.calls[0]?.[0],
    });
  }

  if (unexpected.length || failures.length) {
    throw new Error(`Unexpected inbox request ${unexpected.join(", ")}`, {
      cause: failures[0]?.value,
    });
  }
});

function focused() {
  return document.activeElement;
}

/** A real key press goes to the focused element. */
function pressOnFocused(key: string) {
  fireEvent.keyDown(focused() ?? document.body, { key });
}

function pressSheetKey(key: string) {
  const active = focused();
  assert.isNotNull(active);

  return fireEvent.keyDown(active, { key });
}

function boardCard(subject: string) {
  return screen.getByRole("button", {
    name: (name) => name.includes(subject) && !/^Move\b/.test(name),
  });
}

test("the table does not present the shared count as a personal unread cue", () => {
  initial = { layout: "table" };
  renderInbox();
  const table = within(screen.getByRole("table"));
  expect(table.getByText("Receipt question")).toBeTruthy();
  expect(table.queryByText("Unread")).toBeNull();
});

test("a refused refresh removes the previous inbox even during a subsequent outage", async () => {
  renderInbox();
  expect(boardCard("Receipt question")).toBeTruthy();
  const list = { queryKey: keys.conversations, exact: true };
  requests.fetchSupport.mockResolvedValueOnce(
    Response.json({ error: "Denied" }, { status: 403 }),
  );
  await act(() => requests.client.refetchQueries(list));
  await screen.findByText("The inbox could not load");
  expect(screen.queryByText("Receipt question")).toBeNull();
  requests.fetchSupport.mockResolvedValueOnce(
    Response.json({ error: "Busy" }, { status: 503 }),
  );
  await act(() => requests.client.refetchQueries(list));
  await screen.findByText("The inbox could not load");
  expect(screen.queryByText("Receipt question")).toBeNull();
});

test("a visible inbox picks up incoming conversations once per refresh and catches up on return", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  renderInbox();
  const current = boardCard("Receipt question");
  act(() => current.focus());
  fixture.rows = [conversation("four", "New request", 0), ...ROWS];

  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(listReads).toBe(1);
  await screen.findByText("New request");
  expect(focused()).toBe(current);

  focusManager.setFocused(false);
  fixture.rows = [conversation("five", "While away", 0), ...fixture.rows];
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(listReads).toBe(1);
  expect(screen.queryByText("While away")).toBeNull();
  await act(async () => focusManager.setFocused(true));
  await screen.findByText("While away");
  expect(listReads).toBe(2);
  expect(mutations).toHaveLength(0);
});

test("the Open lane describes both new and previously answered conversations", () => {
  fixture.rows = [
    conversation("new", "Receipt question", 0),
    conversation("replied", "Address update", 1, {
      firstRespondedAt: "2026-04-15T09:00:00.000Z",
      lastMessageAt: "2026-04-15T09:00:00.000Z",
      lastMessageDirection: "outbound",
      messageCount: 2,
    }),
    conversation("pending", "Gift aid form", 2, { status: "pending" }),
  ];
  renderInbox();

  const open = screen.getByRole("region", {
    name: "Open conversations, 2 items",
  });

  expect(open.contains(boardCard("Receipt question"))).toBe(true);
  expect(open.contains(boardCard("Address update"))).toBe(true);
  expect(within(open).getByText("New and ongoing conversations.")).toBeTruthy();
});

test("shows inbox controls only after their preceding setup notice has resolved", async () => {
  fixture.hasAgent = false;
  fixture.agentsLoading = true;
  fixture.savedViewsLoading = true;
  renderInbox();
  expect(screen.getByRole("status", { name: "Loading inbox" })).toBeTruthy();
  expect(screen.queryByLabelText("Inbox summary")).toBeNull();

  fixture.agentsLoading = false;
  await act(async () => agentsReply.resolve(Response.json({ agents: [] })));
  await waitFor(() =>
    expect(requests.client.getQueryData(keys.agents)).toEqual([]),
  );
  expect(screen.queryByLabelText("Inbox summary")).toBeNull();

  fixture.savedViewsLoading = false;
  await act(async () =>
    viewsReply.resolve(Response.json({ savedViews: [], access: access() })),
  );
  const setup = await screen.findByText("Support agent setup");
  const summary = screen.getByLabelText("Inbox summary");
  expect(setup.compareDocumentPosition(summary)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(boardCard("Receipt question")).toBeTruthy();
});

test("keeps the inbox usable if setup permissions fail to load", async () => {
  fixture.hasAgent = false;
  fixture.agentsLoading = true;
  fixture.savedViewsError = true;
  renderInbox();
  await screen.findByLabelText("Inbox summary");
  expect(boardCard("Receipt question")).toBeTruthy();
  expect(screen.queryByText("Support agent setup")).toBeNull();
});

test("shows the inbox to a known agent while setup permissions are still loading", () => {
  fixture.savedViewsLoading = true;
  renderInbox();
  expect(boardCard("Receipt question")).toBeTruthy();
  expect(screen.queryByText("Support agent setup")).toBeNull();
});

test("finds an unlinked contact by name and labels the result as a contact", async () => {
  initial = { layout: "table" };
  fixture.rows = [
    ...ROWS,
    conversation("four", "Joining a team", 3, {
      externalContactName: "Mina Patel",
    }),
  ];
  renderInbox();

  const search = screen.getByRole("textbox", { name: "Search conversations" });
  expect(search.getAttribute("placeholder")).toBe("Name, email or subject…");
  const table = within(screen.getByRole("table"));

  for (const row of ROWS) {
    expect(table.getByText(row.subject)).toBeTruthy();
  }

  fireEvent.change(search, { target: { value: "patel" } });
  await waitFor(() => {
    for (const row of ROWS) {
      expect(table.queryByText(row.subject)).toBeNull();
    }
  });
  expect(table.getByRole("columnheader", { name: /^Contact/ })).toBeTruthy();
  expect(table.getByText("Mina Patel")).toBeTruthy();
  expect(table.getByText("Joining a team")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  await expect(
    screen.findByRole("menuitemcheckbox", { name: "Contact" }),
  ).resolves.toBeTruthy();
});

describe("support inbox: j and k move focus with the selection", () => {
  it("focuses the newly open card on the board, so Tab and Enter act from it", () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    boardCard("Receipt question").focus();

    pressOnFocused("j");
    expect(observed.selectedConversationId).toBe("two");
    expect(focused()?.getAttribute("aria-current")).toBe("true");
    expect(focused()?.getAttribute("aria-label")).toContain("Address update");

    pressOnFocused("k");
    expect(observed.selectedConversationId).toBe("one");
    expect(focused()?.getAttribute("aria-label")).toContain("Receipt question");
  });

  it("focuses the newly open row in the table", async () => {
    initial = { layout: "table", selectedConversationId: "one" };
    renderInbox();
    const table = screen.getByRole("table");
    within(table)
      .getByRole("button", { name: /Receipt question/ })
      .focus();

    pressOnFocused("j");
    expect(observed.selectedConversationId).toBe("two");
    await waitFor(() => expect(focused()?.closest("tr")).not.toBeNull());
    expect(focused()?.textContent).toContain("Address update");
  });

  it("focuses the newly open card when the narrowed table shows cards", () => {
    vi.stubGlobal("ResizeObserver", gridObserver(320));
    initial = { layout: "table", selectedConversationId: "one" };
    renderInbox();
    expect(screen.queryByRole("table")).toBeNull();
    screen.getByRole("button", { name: /Receipt question/ }).focus();

    pressOnFocused("j");
    expect(observed.selectedConversationId).toBe("two");
    expect(focused()?.closest("li")).not.toBeNull();
    expect(focused()?.textContent).toContain("Address update");
  });

  it("leaves focus in the conversation pane when j is pressed there", () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const reply = screen.getByRole("button", { name: "Reply" });
    reply.focus();

    pressOnFocused("j");
    expect(observed.selectedConversationId).toBe("two");
    expect(focused()).toBe(screen.getByRole("button", { name: "Reply" }));
  });

  it("moves focus to the newly open card when the pane drops the focused control", () => {
    // The next conversation is not loaded yet, so the pane shows its skeleton.
    fixture.pendingDetails.add("two");
    fixture.pendingDetails.add("three");
    initial = { selectedConversationId: "one" };
    renderInbox();
    screen.getByRole("button", { name: "Reply" }).focus();

    pressOnFocused("j");
    expect(observed.selectedConversationId).toBe("two");
    expect(
      screen
        .getByRole("complementary", { name: "Conversation detail" })
        .querySelector('[data-slot="skeleton"]'),
    ).toBeTruthy();
    expect(requests.fetchSupport).toHaveBeenCalledWith(
      "/api/admin/support/conversations/two",
      expect.anything(),
    );
    expect(focused()).not.toBe(document.body);
    expect(focused()?.getAttribute("aria-label")).toContain("Address update");
  });
});

/** The saved status arrives with the refetch, which renders the inbox again. */
function land(id: string, status: SupportConversation["status"]) {
  fixture.rows = fixture.rows.map((row) =>
    row.id === id ? { ...row, status } : row,
  );
  act(() => {
    requests.client.setQueryData(keys.conversations, {
      conversations: fixture.rows,
    });
    rendered.rerender(<SupportInbox />);
  });
  expect(requests.client.getQueryData(keys.conversations)).toEqual({
    conversations: fixture.rows,
  });
}

async function chooseSnooze() {
  const option = await screen.findByRole("menuitem", { name: /^In 1 hour/ });
  fireEvent.click(option);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() =>
    expect(fixture.mutations).toContainEqual({
      conversationId: "one",
      snoozedUntil: "2026-04-15T13:00:00.000Z",
    }),
  );
}

async function dismissSnooze() {
  const menu = await screen.findByRole("menu");
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

async function press(key: string) {
  await act(async () => {
    pressOnFocused(key);
  });
}

/** The card's own Move menu, opened from its focused trigger. */
async function moveFromMenu(subject: string, lane: string) {
  const trigger = screen.getByRole("button", {
    name: (name) => name.startsWith(`Move ${subject}`),
  });

  trigger.focus();
  await act(async () => {
    fireEvent.click(trigger);
  });
  const item = await screen.findByRole("menuitem", { name: lane });
  await act(async () => {
    fireEvent.click(item);
  });
}

describe("support inbox: e and s keep focus in the list the conversation leaves", () => {
  it("focuses and opens the card now in the resolved card's place in its lane", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    boardCard("Receipt question").focus();

    await press("e");
    expect(fixture.mutations).toContainEqual({
      conversationId: "one",
      status: "resolved",
    });
    land("one", "resolved");

    expect(focused()).not.toBe(document.body);
    expect(focused()?.getAttribute("aria-label")).toContain("Address update");
    expect(observed.selectedConversationId).toBe("two");

    // The keys keep working from there.
    pressOnFocused("j");
    expect(observed.selectedConversationId).not.toBe("two");
  });

  it("focuses the card before it when the resolved card was the lane's last", async () => {
    initial = { selectedConversationId: "three" };
    renderInbox();
    boardCard("Gift aid form").focus();

    await press("e");
    land("three", "resolved");

    expect(focused()?.getAttribute("aria-label")).toContain("Address update");
    expect(observed.selectedConversationId).toBe("two");
  });

  it("focuses the lane when its last card is snoozed", async () => {
    fixture.rows = ROWS.map((row) =>
      row.id === "one" ? row : { ...row, status: "pending" },
    );
    initial = { selectedConversationId: "one" };
    renderInbox();
    boardCard("Receipt question").focus();

    await press("s");
    await chooseSnooze();
    land("one", "snoozed");

    expect(focused()).toBe(
      screen.getByRole("region", { name: "Open conversations, 0 items" }),
    );
    expect(observed.selectedConversationId).toBe("one");
  });

  it("focuses and opens the row now in the resolved row's place in the table", async () => {
    initial = {
      layout: "table",
      status: "open",
      selectedConversationId: "one",
    };
    renderInbox();
    within(screen.getByRole("table"))
      .getByRole("button", { name: /Receipt question/ })
      .focus();

    await press("e");
    land("one", "resolved");
    expect(focused()?.closest("tr")).not.toBeNull();
    expect(focused()?.textContent).toContain("Address update");
    expect(observed.selectedConversationId).toBe("two");
  });

  async function resolveFirstOpenRow() {
    initial = {
      layout: "table",
      status: "open",
      selectedConversationId: "one",
    };
    const onUrlUpdate = renderInbox();
    const table = within(screen.getByRole("table"));
    table.getByRole("button", { name: /Receipt question/ }).focus();

    await press("e");
    expect(fixture.mutations).toEqual([
      { conversationId: "one", status: "resolved" },
    ]);
    await waitFor(() => expect(requests.client.isMutating()).toBe(0));
    await waitFor(() => expect(requests.client.isFetching()).toBe(0));

    return { table, onUrlUpdate };
  }

  async function refreshResolvedList() {
    const reads = listReads;
    fixture.rows = ROWS.map((row) =>
      row.id === "one" ? { ...row, status: "resolved" } : row,
    );
    await act(async () => {
      await requests.client.refetchQueries({
        queryKey: keys.conversations,
        exact: true,
      });
    });
    expect(listReads).toBeGreaterThan(reads);
    expect(requests.client.getQueryData(keys.conversations)).toEqual({
      conversations: fixture.rows,
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Receipt question/ }),
      ).toBeNull(),
    );
  }

  it("keeps focus on the next subject after the list and URL settle", async () => {
    const { table, onUrlUpdate } = await resolveFirstOpenRow();
    await refreshResolvedList();
    await waitFor(() =>
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("id")).toBe("two"),
    );
    await act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      });
    });

    const next = table.getByRole("button", { name: /Address update/ });
    expect(observed.selectedConversationId).toBe("two");
    expect(next.getAttribute("aria-current")).toBe("true");
    expect(focused()).toBe(next);
  });

  it("keeps focus the agent moved to another subject before the refresh", async () => {
    const { table } = await resolveFirstOpenRow();
    const other = table.getByRole("button", { name: /Gift aid form/ });
    other.focus();
    await refreshResolvedList();

    expect(focused()).toBe(other);
    expect(observed.selectedConversationId).toBe("one");
  });

  it("focuses and opens the card now in its place when the narrowed table shows cards", async () => {
    vi.stubGlobal("ResizeObserver", gridObserver(320));
    initial = {
      layout: "table",
      status: "open",
      selectedConversationId: "one",
    };
    renderInbox();
    expect(screen.queryByRole("table")).toBeNull();
    screen.getByRole("button", { name: /Receipt question/ }).focus();

    await press("e");
    land("one", "resolved");

    expect(focused()?.closest("li")).not.toBeNull();
    expect(focused()?.textContent).toContain("Address update");
    expect(observed.selectedConversationId).toBe("two");
  });

  it("leaves focus the agent moved before the conversation left", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    boardCard("Receipt question").focus();

    await press("e");
    const reply = screen.getByRole("button", { name: "Reply" });
    reply.focus();
    land("one", "resolved");

    expect(focused()).toBe(reply);
    expect(observed.selectedConversationId).toBe("one");
  });

  it("leaves a later Move to the board after s is closed without a choice", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    boardCard("Receipt question").focus();

    await press("s");
    await dismissSnooze();
    // Escape: nothing is snoozed, and the agent moves the card instead.
    boardCard("Receipt question").focus();
    await moveFromMenu("Receipt question", "Pending");
    land("one", "pending");

    await waitFor(() =>
      expect(focused()?.getAttribute("aria-label")).toContain(
        "Receipt question",
      ),
    );
    expect(observed.selectedConversationId).toBe("one");
  });

  it("leaves a later snooze from the card's Move menu to the board after s is closed", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    boardCard("Receipt question").focus();

    await press("s");
    await dismissSnooze();
    boardCard("Receipt question").focus();
    await moveFromMenu("Receipt question", "Snoozed");
    const dialog = await screen.findByRole("dialog", { name: "Snooze until" });
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole("button", { name: /^In 1 hour/ }),
      );
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Snooze until" })).toBeNull(),
    );
    land("one", "snoozed");

    await waitFor(() =>
      expect(focused()?.getAttribute("aria-label")).toContain(
        "Receipt question",
      ),
    );
    expect(observed.selectedConversationId).toBe("one");
  });

  it("records no move for e on a conversation already resolved", async () => {
    fixture.rows = ROWS.map((row) =>
      row.id === "one" ? row : { ...row, status: "resolved" },
    );
    initial = { selectedConversationId: "two" };
    renderInbox();
    boardCard("Address update").focus();

    await press("e");
    expect(fixture.mutations).toEqual([]);
    await moveFromMenu("Address update", "Open");
    land("two", "open");

    await waitFor(() =>
      expect(focused()?.getAttribute("aria-label")).toContain("Address update"),
    );
    expect(observed.selectedConversationId).toBe("two");
  });
});

describe("support inbox: the keys work in the phone conversation sheet", () => {
  beforeEach(() => {
    vi.stubGlobal("innerWidth", 375);
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query.includes("max-width"),
      addEventListener() {},
      removeEventListener() {},
    }));
  });

  async function openSheet() {
    const sheet = await screen.findByRole("dialog", {
      name: /^(Receipt question|Address update|Gift aid form)$/,
    });

    await waitFor(() => expect(sheet.contains(focused())).toBe(true));
    within(sheet)
      .getByRole("button", { name: /^(Assigned to Me|Unassigned)$/ })
      .focus();

    return sheet;
  }

  it("moves to the next and previous conversation with j and k, focus staying in the sheet", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const sheet = await openSheet();

    expect(pressSheetKey("j")).toBe(false);
    expect(observed.selectedConversationId).toBe("two");
    expect(sheet.contains(focused())).toBe(true);
    expect(screen.getByRole("dialog", { name: "Address update" })).toBe(sheet);

    expect(pressSheetKey("k")).toBe(false);
    expect(observed.selectedConversationId).toBe("one");
    expect(sheet.contains(focused())).toBe(true);
  });

  it("resolves with e and opens the snooze menu with s", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const sheet = await openSheet();

    await act(async () => {
      expect(pressSheetKey("e")).toBe(false);
    });
    expect(fixture.mutations).toContainEqual({
      conversationId: "one",
      status: "resolved",
    });

    expect(pressSheetKey("s")).toBe(false);
    // Only the sheet answers: no second menu from a pane CSS hides below lg.
    await screen.findByRole("menu");

    const menus = screen
      .getAllByRole("button", { name: "Snooze conversation", hidden: true })
      .filter((button) => button.getAttribute("aria-expanded") === "true");

    expect(menus).toHaveLength(1);
    const [menu] = menus;
    assert.isDefined(menu);
    expect(sheet.contains(menu)).toBe(true);
    expect(screen.getAllByRole("menu")).toHaveLength(1);
  });

  it("leaves the keys typed in the reply box as text", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const sheet = await openSheet();
    fireEvent.click(within(sheet).getByRole("button", { name: "Reply" }));

    const reply = await within(sheet).findByRole("textbox", {
      name: "Reply message",
    });

    reply.focus();

    for (const key of ["j", "e", "s"]) {
      expect(fireEvent.keyDown(reply, { key })).toBe(true);
    }

    expect(observed.selectedConversationId).toBe("one");
    expect(fixture.mutations).toEqual([]);
  });
});

describe("support inbox: closing the phone sheet returns focus to a live card", () => {
  // The elements scrolled into view, in order.
  let scrolled: Element[] = [];
  beforeEach(() => {
    vi.stubGlobal("innerWidth", 375);
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query.includes("max-width"),
      addEventListener() {},
      removeEventListener() {},
    }));
    scrolled = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) {
        scrolled.push(this);
      },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  // Base UI returns focus without scrolling, so a card that e or s moved
  // down the board would otherwise hold focus below the fold.
  function expectScrolledIntoView(card: HTMLElement) {
    expect(scrolled).toContain(card.closest("[data-conversation-id]"));
  }

  /** Opens the sheet from the card, as a tap or Enter does. */
  async function openFromCard(subject: string) {
    const card = boardCard(subject);
    card.focus();
    await act(async () => {
      fireEvent.click(card);
    });

    const sheet = await screen.findByRole("dialog", {
      name: /^(Receipt question|Address update|Gift aid form)$/,
    });

    await waitFor(() => expect(sheet.contains(focused())).toBe(true));
    within(sheet)
      .getByRole("button", { name: /^(Assigned to Me|Unassigned)$/ })
      .focus();
  }

  async function closeWithEscape() {
    await act(async () => {
      pressOnFocused("Escape");
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(observed.selectedConversationId).toBeNull();
  }

  function laneOfFocus() {
    return focused()?.closest("section")?.getAttribute("aria-label");
  }

  it("focuses the resolved conversation's card in its new lane after e", async () => {
    renderInbox();
    await openFromCard("Receipt question");

    await press("e");
    expect(fixture.mutations).toContainEqual({
      conversationId: "one",
      status: "resolved",
    });
    land("one", "resolved");
    scrolled = [];
    await closeWithEscape();

    await waitFor(() => expect(focused()).toBe(boardCard("Receipt question")));
    expect(laneOfFocus()).toMatch(/^Resolved/);
    expectScrolledIntoView(boardCard("Receipt question"));

    // The inbox keys work from there.
    pressOnFocused("j");
    expect(observed.selectedConversationId).not.toBeNull();
  });

  it("focuses the snoozed conversation's card in its new lane after s", async () => {
    renderInbox();
    await openFromCard("Receipt question");

    await press("s");
    await chooseSnooze();
    land("one", "snoozed");
    scrolled = [];
    await closeWithEscape();

    await waitFor(() => expect(focused()).toBe(boardCard("Receipt question")));
    expect(laneOfFocus()).toMatch(/^Snoozed/);
    expectScrolledIntoView(boardCard("Receipt question"));
  });

  // The status and snooze saves are not optimistic: Escape can close the
  // sheet onto the card before the move lands and remounts it elsewhere.
  it("follows the card to its new lane when e lands after Escape closed the sheet", async () => {
    renderInbox();
    await openFromCard("Receipt question");

    await press("e");
    await closeWithEscape();
    await waitFor(() => expect(focused()).toBe(boardCard("Receipt question")));
    expect(laneOfFocus()).toMatch(/^Open/);

    land("one", "resolved");

    expect(focused()).toBe(boardCard("Receipt question"));
    expect(laneOfFocus()).toMatch(/^Resolved/);
    // Focus follows; the sheet stays shut.
    expect(observed.selectedConversationId).toBeNull();
    pressOnFocused("j");
    expect(observed.selectedConversationId).not.toBeNull();
  });

  it("follows the card to its new lane when s lands after Escape closed the sheet", async () => {
    renderInbox();
    await openFromCard("Receipt question");

    await press("s");
    await chooseSnooze();
    await closeWithEscape();
    await waitFor(() => expect(focused()).toBe(boardCard("Receipt question")));

    land("one", "snoozed");

    expect(focused()).toBe(boardCard("Receipt question"));
    expect(laneOfFocus()).toMatch(/^Snoozed/);
    expect(observed.selectedConversationId).toBeNull();
  });

  it("focuses the card now in its place when a late resolve takes the card out of the list", async () => {
    initial = { status: "open" };
    renderInbox();
    await openFromCard("Receipt question");

    await press("e");
    await closeWithEscape();
    await waitFor(() => expect(focused()).toBe(boardCard("Receipt question")));

    land("one", "resolved");

    expect(focused()).toBe(boardCard("Address update"));
    expect(laneOfFocus()).toMatch(/^Open/);
    expect(observed.selectedConversationId).toBeNull();
  });

  it("leaves focus the agent moved elsewhere when a late move lands", async () => {
    renderInbox();
    await openFromCard("Receipt question");

    await press("e");
    await closeWithEscape();
    await waitFor(() => expect(focused()).toBe(boardCard("Receipt question")));

    const search = screen.getByRole("textbox", {
      name: "Search conversations",
    });

    search.focus();

    land("one", "resolved");

    expect(focused()).toBe(search);
  });

  it("focuses the card of the conversation showing after j, not the one that opened the sheet", async () => {
    renderInbox();
    await openFromCard("Receipt question");

    await press("j");
    expect(observed.selectedConversationId).toBe("two");
    scrolled = [];
    await closeWithEscape();

    await waitFor(() => expect(focused()).toBe(boardCard("Address update")));
    expectScrolledIntoView(boardCard("Address update"));
  });

  it("remembers the card's new position if another card leaves before it", async () => {
    fixture.rows = [...ROWS, conversation("four", "Address change", 3)];
    initial = { status: "open" };
    renderInbox();
    await openFromCard("Address update");

    land("one", "resolved");
    land("two", "resolved");
    await closeWithEscape();

    await waitFor(() => expect(focused()).toBe(boardCard("Gift aid form")));
    expectScrolledIntoView(boardCard("Gift aid form"));
  });

  it("focuses the card now in its place when the resolved conversation leaves the list", async () => {
    initial = { status: "open" };
    renderInbox();
    await openFromCard("Receipt question");

    await press("e");
    land("one", "resolved");
    scrolled = [];
    await closeWithEscape();

    await waitFor(() => expect(focused()).toBe(boardCard("Address update")));
    expect(laneOfFocus()).toMatch(/^Open/);
    expectScrolledIntoView(boardCard("Address update"));
  });

  it("focuses the lane when the conversation leaving Unassigned was its last", async () => {
    const row1 = ROWS[0];
    assert.isDefined(row1);
    const me = row1.assignee;
    fixture.rows = ROWS.map((row) => {
      if (row.id === "one") {
        return { ...row, assignee: null };
      }

      if (row.id === "two") {
        return { ...row, status: "pending" };
      }

      return { ...row, assignee: me };
    });
    initial = { view: "unassigned" };
    renderInbox();
    await screen.findByRole("region", { name: "Open conversations, 1 item" });
    await openFromCard("Receipt question");

    await press("e");
    land("one", "resolved");
    await act(() =>
      requests.client.invalidateQueries({ queryKey: keys.unassignedAll }),
    );
    await closeWithEscape();

    await waitFor(() =>
      expect(focused()).toBe(
        screen.getByRole("region", { name: "Open conversations, 0 items" }),
      ),
    );
  });

  it("focuses the view control when the conversation leaving took the whole list", async () => {
    fixture.rows = ROWS.map((row) =>
      row.id === "one" ? row : { ...row, status: "pending" },
    );
    initial = { status: "open" };
    renderInbox();
    await openFromCard("Receipt question");

    await press("e");
    land("one", "resolved");
    await closeWithEscape();

    expect(
      screen.getByText("No conversations match your filters"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        focused()?.closest('[role="group"][aria-label="Inbox filters"]'),
      ).not.toBeNull(),
    );
    expect(focused()?.getAttribute("aria-label")).toBe("Inbox view");
  });
});

describe("support inbox: Ctrl+K opens and closes its command palette", () => {
  // Mission Control's own search, as the app shell registers it.
  function MissionControlSearch({ onOpen }: { onOpen: () => void }) {
    useShortcut("mod+k", onOpen, {
      description: "Search Mission Control pages",
    });

    return null;
  }

  beforeEach(() => {
    // jsdom has no scrolling; the palette scrolls its active item into view.
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });

  it("closes the open palette from its search field, and Mission Control search stays shut", async () => {
    const openSearch = vi.fn<() => void>();
    renderInbox(
      <>
        <MissionControlSearch onOpen={openSearch} />
        <SupportInbox />
      </>,
    );
    const card = boardCard("Receipt question");
    card.focus();
    fireEvent.keyDown(card, { key: "k", ctrlKey: true });

    const palette = await screen.findByRole("dialog", {
      name: "Support hub commands",
    });

    const search = within(palette).getByPlaceholderText(
      "Search support actions...",
    );

    search.focus();

    expect(fireEvent.keyDown(search, { key: "k", ctrlKey: true })).toBe(false);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Support hub commands" }),
      ).toBeNull(),
    );
    expect(openSearch).not.toHaveBeenCalled();
    await waitFor(() => expect(focused()).toBe(card));
  });
});

describe("support inbox: Escape belongs to the open palette or menu", () => {
  it("does not claim Escape for the inbox", () => {
    renderInbox();
    boardCard("Receipt question").focus();
    expect(
      fireEvent.keyDown(focused() ?? document.body, { key: "Escape" }),
    ).toBe(true);
  });
});

function AssignmentFailure({ retry }: { retry: () => Promise<void> }) {
  const recovery = useSupportFailureRecovery();

  return (
    <button
      type="button"
      onClick={() =>
        recovery.report({
          kind: "assign",
          message: "Network down",
          conversationId: "one",
          retry,
        })
      }
    >
      Report failure
    </button>
  );
}

async function checkAssignmentFailure(action: "Dismiss" | "Retry") {
  const retry = vi.fn(async () => {});

  const view = render(
    <SupportFailureRecoveryProvider>
      <AssignmentFailure retry={retry} />
      <SupportFailureBanner />
    </SupportFailureRecoveryProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Report failure" }));
  expect(screen.getByText("Assignment failed")).toBeTruthy();
  const button = screen.getByRole("button", { name: action });
  button.focus();
  await act(async () => {
    fireEvent.click(button);
  });
  expect(retry).toHaveBeenCalledTimes(action === "Retry" ? 1 : 0);
  expect(screen.queryByText("Assignment failed")).toBeNull();
  view.unmount();
}

async function submitComposer(
  action: "Record reply" | "Save draft" | "Add internal note",
  text: string,
) {
  const note = action === "Add internal note";

  const open = screen.queryByRole("button", {
    name: note ? "Internal note" : "Reply",
  });

  if (open) {
    fireEvent.click(open);
  }

  const textbox = await screen.findByRole<HTMLElement & { editor?: Editor }>(
    "textbox",
    { name: note ? "Internal note" : "Reply message" },
  );

  const editor = textbox.editor;
  assert.isDefined(editor);
  await act(async () => {
    editor.commands.setContent(`<p>${text}</p>`);
  });
  const send = screen.getByRole("button", { name: action });
  await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
  fireEvent.click(send);
}

async function failReply() {
  initial = { selectedConversationId: "one" };
  renderInbox();
  await submitComposer("Record reply", "Please send the receipt.");
  await screen.findByText("Reply failed");

  const editor = screen.getByRole("textbox", { name: "Reply message" });

  await waitFor(() => expect(focused()).toBe(editor));
  expect(replyAttempts).toBe(1);
  expect(fixture.mutations[0]).toMatchObject({
    conversationId: "one",
    authorAgentId: "agent-me",
    mode: "send",
  });
}

describe("support inbox: withdrawn conversation retries", () => {
  const detail = "/api/admin/support/conversations/one";
  const otherReplies = "/api/admin/support/conversations/two/replies";

  const refused = () =>
    Response.json(
      { error: "Could not save this message" },
      { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
    );

  const missingMessage = () =>
    Response.json(
      { error: "Not found." },
      { status: 404, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
    );

  function holdMessageWrite(pathToHold: string) {
    const late = pendingSupportResponse();

    requests.fetchSupport.mockImplementation(async (path, init) =>
      path === pathToHold ? await late.promise : await answer(path, init),
    );

    return late;
  }

  it.each([
    ["Record reply", "Recording reply", "replies"],
    ["Save draft", "Saving draft", "replies"],
    ["Add internal note", "Saving internal note", "notes"],
  ] as const)(
    "keeps %s pending across a switch away and back",
    async (action, pending, route) => {
      initial = { selectedConversationId: "one" };
      renderInbox();
      const path = `${detail}/${route}`;
      const late = holdMessageWrite(path);

      try {
        await submitComposer(action, "Send this once");
        const first = await screen.findByRole("button", { name: pending });
        fireEvent.click(boardCard("Address update"));
        await waitFor(() =>
          expect(observed.selectedConversationId).toBe("two"),
        );
        await waitFor(() => expect(first.isConnected).toBe(false));
        const other = await screen.findByRole("button", { name: action });
        fireEvent.click(boardCard("Receipt question"));
        await waitFor(() =>
          expect(observed.selectedConversationId).toBe("one"),
        );
        await waitFor(() => expect(other.isConnected).toBe(false));
        const busy = await screen.findByRole("button", { name: pending });
        expect(busy.getAttribute("aria-busy")).toBe("true");
        fireEvent.click(busy);
        expect(
          requests.fetchSupport.mock.calls.filter(([url]) => url === path),
        ).toHaveLength(1);
      } finally {
        await act(async () =>
          late.resolve(
            Response.json({
              message: { id: "message-1", conversationId: "one" },
            }),
          ),
        );
      }

      await screen.findByRole("button", { name: action });
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it("holds a retry from the earlier composer while a new send is pending", async () => {
    await failReply();
    fireEvent.click(boardCard("Address update"));
    await waitFor(() => expect(observed.selectedConversationId).toBe("two"));
    fireEvent.click(boardCard("Receipt question"));
    await waitFor(() => expect(observed.selectedConversationId).toBe("one"));
    const path = `${detail}/replies`;
    const late = holdMessageWrite(path);

    try {
      await submitComposer("Record reply", "Please send the receipt.");
      await screen.findByRole("button", { name: "Recording reply" });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      });
      expect(screen.getByText("Reply failed")).toBeTruthy();
      expect(
        requests.fetchSupport.mock.calls.filter(([url]) => url === path),
      ).toHaveLength(2);
    } finally {
      await act(async () =>
        late.resolve(
          Response.json({ message: { id: "reply-1", conversationId: "one" } }),
        ),
      );
    }

    await waitFor(() => expect(screen.queryByText("Reply failed")).toBeNull());
  });

  function openForTransfer(note?: ReturnType<typeof pendingSupportResponse>) {
    initial = { selectedConversationId: "one" };
    renderInbox();
    requests.fetchSupport.mockImplementation(async (path, init) => {
      if (path === `${detail}/notes`) {
        return note ? await note.promise : refused();
      }

      if (path === `${detail}/transfer`) {
        fixture.rows = ROWS.slice(1);

        return Response.json({ transferred: true });
      }

      if (path === detail || path === `${detail}/messages`) {
        return Response.json({ error: "Unavailable" }, { status: 503 });
      }

      return await answer(path, init);
    });
  }

  async function transferSelected() {
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Transfer to Member Care & Seal",
      }),
    );

    const beforeTransfer = requests.fetchSupport.mock.calls.length;

    fireEvent.click(
      await screen.findByRole("button", { name: "Transfer & seal" }),
    );
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });

    return requests.fetchSupport.mock.calls
      .slice(beforeTransfer)
      .map(([path]) => path);
  }

  it("keeps the confirmed transfer notice and drops a failed note when conversation reads are unavailable", async () => {
    openForTransfer();
    await submitComposer("Add internal note", "A private note");
    await screen.findByText("Internal note failed");
    const paths = await transferSelected();
    expect(screen.queryByText("Couldn’t load conversation")).toBeNull();
    expect(screen.queryByText("Internal note failed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      requests.client.getQueryData(keys.conversation("one")),
    ).toBeUndefined();
    expect(requests.client.getQueryData(keys.messages("one"))).toBeUndefined();

    expect(
      paths.filter((path) => path === "/api/admin/support/conversations"),
    ).toHaveLength(1);
    expect(paths).not.toContain(detail);
    expect(paths).not.toContain(`${detail}/messages`);
  });

  it("keeps the confirmed transfer when a pending note reports the conversation missing", async () => {
    const note = pendingSupportResponse();
    openForTransfer(note);

    try {
      await submitComposer("Add internal note", "A private note");
      await screen.findByRole("button", { name: "Saving internal note" });
      await transferSelected();
      requests.fetchSupport.mockClear();
    } finally {
      await act(async () => note.resolve(missingMessage()));
    }

    expect(
      requests.fetchSupport.mock.calls.map(([path]) => path),
    ).not.toContain(detail);
    expect(
      screen.getByRole("heading", {
        name: "This conversation was transferred",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Internal note failed")).toBeNull();
  });

  it("keeps the confirmed transfer across a resize from pane to sheet and back", async () => {
    const viewport = new EventTarget();
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches:
        window.innerWidth >= 1024
          ? query.includes("min-width")
          : query.includes("max-width"),
      addEventListener: viewport.addEventListener.bind(viewport),
      removeEventListener: viewport.removeEventListener.bind(viewport),
    }));

    const resize = async (width: number) => {
      vi.stubGlobal("innerWidth", width);
      await act(async () => {
        viewport.dispatchEvent(new Event("change"));
      });
    };

    openForTransfer();
    await transferSelected();
    const name = "This conversation was transferred";
    requests.fetchSupport.mockClear();

    await resize(375);
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading", { name })).toBeTruthy();
    await resize(1280);

    const pane = screen.getByRole("complementary", {
      name: "Conversation detail",
    });

    expect(within(pane).getByRole("heading", { name })).toBeTruthy();
    expect(observed.selectedConversationId).toBe("one");
    const reads = requests.fetchSupport.mock.calls.map(([path]) => path);
    expect(reads).not.toContain(detail);
    expect(reads).not.toContain(`${detail}/messages`);
    expect(document.body.textContent).not.toContain("Receipt question");
  });

  function withdraw(status: 404 | 410, id = "one") {
    const pathToThread = `/api/admin/support/conversations/${id}`;
    fixture.rows = ROWS.filter((row) => row.id !== id);
    requests.fetchSupport.mockImplementation(async (path, init) =>
      path === pathToThread || path === `${pathToThread}/messages`
        ? Response.json({ error: "No longer in Support" }, { status })
        : await answer(path, init),
    );
  }

  async function transferElsewhere(id = "one") {
    withdraw(410, id);
    focusManager.setFocused(false);
    await act(async () => focusManager.setFocused(true));

    return await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });
  }

  it("drops the failed reply when another window transfers the conversation", async () => {
    await failReply();
    screen.getByRole("button", { name: "Retry" }).focus();
    const notice = await transferElsewhere();
    expect(screen.queryByText("Reply failed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(replyAttempts).toBe(1);
    await waitFor(() => expect(focused()).toBe(notice));
  });

  it("keeps the same reply retryable through a temporary refresh failure", async () => {
    await failReply();
    requests.fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Unavailable" }, { status: 503 }),
    );
    await act(() =>
      requests.client.refetchQueries({
        queryKey: keys.conversation("one"),
        exact: true,
      }),
    );
    await screen.findByText("Couldn’t refresh conversation");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(replyAttempts).toBe(2));
    expect(fixture.mutations[1]).toEqual(fixture.mutations[0]);
    await waitFor(() => expect(screen.queryByText("Reply failed")).toBeNull());
  });

  it("blocks Retry even before the withdrawn conversation leaves the screen", async () => {
    await failReply();
    const retry = screen.getByRole("button", { name: "Retry" });
    withdraw(404);

    await act(async () => {
      await requests.client.refetchQueries({
        queryKey: keys.conversation("one"),
        exact: true,
      });
      expect(retry.isConnected).toBe(true);
      fireEvent.click(retry);
    });
    await screen.findByText("Conversation not found");
    expect(replyAttempts).toBe(1);
    expect(screen.queryByText("Reply failed")).toBeNull();
  });

  it("ignores a draft that fails after withdrawal", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const late = holdMessageWrite(`${detail}/replies`);
    const error = vi.spyOn(toast, "error");

    try {
      await submitComposer("Save draft", "Private draft");
      await waitFor(() =>
        expect(requests.fetchSupport).toHaveBeenCalledWith(
          `${detail}/replies`,
          expect.objectContaining({ method: "POST" }),
        ),
      );
      await transferElsewhere();
    } finally {
      await act(async () => late.resolve(refused()));
    }

    expect(screen.queryByText("Draft save failed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(error).not.toHaveBeenCalledWith("Could not save this message");
  });

  it("drops an inactive conversation's retry when an assignment confirms it is gone", async () => {
    await failReply();
    const late = holdMessageWrite(`${detail}/assign`);

    try {
      fireEvent.click(screen.getByRole("button", { name: "Assigned to Me" }));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Unassign" }),
      );
      await waitFor(() =>
        expect(requests.fetchSupport).toHaveBeenCalledWith(
          `${detail}/assign`,
          expect.objectContaining({ method: "PATCH" }),
        ),
      );
      fireEvent.click(boardCard("Address update"));
      await waitFor(() => expect(observed.selectedConversationId).toBe("two"));
      expect(screen.getByText("Reply failed")).toBeTruthy();
      fixture.rows = ROWS.slice(1);
    } finally {
      await act(async () => late.resolve(missingMessage()));
    }

    expect(screen.queryByText("Reply failed")).toBeNull();
    expect(
      requests.client.getQueryData(keys.conversation("one")),
    ).toBeUndefined();
    expect(observed.selectedConversationId).toBe("two");
  });

  it("withdraws an inactive thread on its note's confirmed 404 and preserves the current draft retry", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const late = holdMessageWrite(`${detail}/notes`);
    let draftRequests = 0;

    try {
      await submitComposer("Add internal note", "A private note");
      await screen.findByRole("button", { name: "Saving internal note" });
      fireEvent.click(boardCard("Address update"));
      await waitFor(() => expect(observed.selectedConversationId).toBe("two"));
      requests.fetchSupport.mockImplementation(async (path, init) => {
        if (path === otherReplies) {
          draftRequests++;

          return draftRequests === 1
            ? refused()
            : Response.json({
                message: { id: "draft-2", conversationId: "two" },
              });
        }

        return await answer(path, init);
      });
      fireEvent.click(await screen.findByRole("tab", { name: "Reply" }));
      await submitComposer("Save draft", "Keep this draft");
      await screen.findByText("Draft save failed");
      fixture.rows = ROWS.slice(1);
    } finally {
      await act(async () => late.resolve(missingMessage()));
    }

    expect(screen.queryByText("Internal note failed")).toBeNull();
    expect(screen.getByText("Draft save failed")).toBeTruthy();
    expect(
      requests.client.getQueryData(keys.conversation("one")),
    ).toBeUndefined();
    expect(
      requests.client
        .getMutationCache()
        .getAll()
        .map(({ state }) => state.variables),
    ).toEqual([expect.objectContaining({ conversationId: "two" })]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(draftRequests).toBe(2));
    await waitFor(() =>
      expect(screen.queryByText("Draft save failed")).toBeNull(),
    );
  });

  it("rereads the open thread after a confirmed missing draft write", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const late = holdMessageWrite(`${detail}/replies`);
    const error = vi.spyOn(toast, "error");

    try {
      await submitComposer("Save draft", "No longer available");
      await screen.findByRole("button", { name: "Saving draft" });
      withdraw(410);
    } finally {
      await act(async () => late.resolve(missingMessage()));
    }

    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });
    expect(screen.queryByText("Draft save failed")).toBeNull();
    expect(error).not.toHaveBeenCalledWith("Not found.");
  });

  it("keeps the draft and the unconfirmed outcome for an unmarked 404", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    requests.fetchSupport.mockImplementation(async (path, init) =>
      path === `${detail}/replies`
        ? Response.json({ error: "Not found." }, { status: 404 })
        : await answer(path, init),
    );
    await submitComposer("Record reply", "Check before trying again");
    await screen.findByText("Reply not confirmed");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.getByRole("textbox", { name: "Reply message" }).textContent,
    ).toContain("Check before trying again");
  });

  it("keeps a pending draft retryable when another thread is withdrawn", async () => {
    initial = { selectedConversationId: "one" };
    renderInbox();
    const late = holdMessageWrite(`${detail}/replies`);

    try {
      await submitComposer("Save draft", "Still authorized");
      await screen.findByRole("button", { name: "Saving draft" });
      fireEvent.click(boardCard("Address update"));
      await waitFor(() => expect(observed.selectedConversationId).toBe("two"));
      await transferElsewhere("two");
    } finally {
      await act(async () => late.resolve(refused()));
    }

    expect(screen.getByText("Draft save failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("keeps a different thread’s retry usable when the selected conversation is withdrawn", async () => {
    await failReply();
    fireEvent.click(boardCard("Address update"));
    await waitFor(() => expect(observed.selectedConversationId).toBe("two"));
    const late = holdMessageWrite(otherReplies);

    try {
      await submitComposer("Save draft", "Another thread");
      await screen.findByRole("button", { name: "Saving draft" });
      await transferElsewhere("two");
    } finally {
      await act(async () =>
        late.resolve(
          Response.json({ message: { id: "draft-2", conversationId: "two" } }),
        ),
      );
    }

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(replyAttempts).toBe(2));
    expect(fixture.mutations[1]).toEqual(fixture.mutations[0]);
    await waitFor(() => expect(screen.queryByText("Reply failed")).toBeNull());
  });

  it("lets staff retry another thread while a withdrawn retry is still pending", async () => {
    await failReply();
    const late = holdMessageWrite(`${detail}/replies`);
    const authorized = pendingSupportResponse();
    let draftRequests = 0;

    try {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByRole("button", { name: "Recording reply" });
      await transferElsewhere();
      fireEvent.click(boardCard("Address update"));
      await screen.findByRole("textbox", { name: "Reply message" });
      requests.fetchSupport.mockImplementation(async (path, init) => {
        if (path === otherReplies) {
          draftRequests++;

          return draftRequests === 1 ? refused() : await authorized.promise;
        }

        return await answer(path, init);
      });
      await submitComposer("Save draft", "Still authorized");
      await screen.findByText("Draft save failed");
      const retry = screen.getByRole("button", { name: "Retry" });
      retry.focus();
      fireEvent.click(retry);
      await screen.findByRole("button", { name: "Saving draft" });
      await act(async () => late.resolve(refused()));
      expect(draftRequests).toBe(2);
      expect(focused()).toBe(retry);
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByText("Draft save failed")).toBeTruthy();
      expect(screen.queryByText("Reply failed")).toBeNull();
    } finally {
      await act(async () => {
        late.resolve(refused());
        authorized.resolve(
          Response.json({ message: { id: "draft-2", conversationId: "two" } }),
        );
      });
    }

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
  });
});

describe("support inbox: self-removing buttons hand focus on", () => {
  it("moves focus to the search box when the empty state's Reset filters goes", () => {
    initial = { q: "no such donor" };
    renderInbox();

    const empty = screen
      .getByText("No conversations match your filters")
      .closest<HTMLElement>('[role="status"]');

    assert.isNotNull(empty);

    const reset = within(empty).getByRole("button", { name: "Reset filters" });
    reset.focus();
    fireEvent.click(reset);

    expect(
      screen.queryByText("No conversations match your filters"),
    ).toBeNull();
    expect(focused()).toBe(
      screen.getByRole("textbox", { name: "Search conversations" }),
    );
  });

  it("moves focus to the Mine view when Show mine opens it", () => {
    renderInbox();
    const showMine = screen.getByRole("button", { name: "Show mine" });
    showMine.focus();
    fireEvent.click(showMine);

    expect(observed.view).toBe("mine");
    expect(screen.queryByRole("button", { name: "Show mine" })).toBeNull();
    expect(focused()).not.toBe(document.body);
    expect(focused()?.textContent).toMatch(/^Mine/);
  });

  it("moves focus to the active view when the failure banner is dismissed", async () => {
    await checkAssignmentFailure("Dismiss");
    await failReply();
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    dismiss.focus();
    fireEvent.click(dismiss);

    await waitFor(() => expect(screen.queryByText("Reply failed")).toBeNull());
    expect(focused()).not.toBe(document.body);
    expect(focused()?.textContent).toMatch(/^All/);
  });

  it("moves focus to the active view once Retry succeeds", async () => {
    await checkAssignmentFailure("Retry");
    await failReply();
    const retry = screen.getByRole("button", { name: /Retry/ });
    retry.focus();
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(replyAttempts).toBe(2);
    expect(fixture.mutations[1]).toEqual(fixture.mutations[0]);

    await waitFor(() => expect(screen.queryByText("Reply failed")).toBeNull());
    expect(focused()?.textContent).toMatch(/^All/);
  });

  it("moves focus to the active view once Try again reloads the inbox", async () => {
    fixture.isError = true;
    renderInbox();
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    tryAgain.focus();
    fireEvent.click(tryAgain);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    expect(focused()?.textContent).toMatch(/^All/);
  });

  it("leaves focus alone when the inbox recovers long after a failed Try again", async () => {
    fixture.isError = true;
    fixture.refetchFails = true;
    renderInbox();
    const tryAgain = await screen.findByRole("button", { name: "Try again" });
    tryAgain.focus();
    await act(async () => {
      fireEvent.click(tryAgain);
    });
    await waitFor(() => expect(listReads).toBeGreaterThan(1));
    const again = await screen.findByRole("button", { name: "Try again" });
    await waitFor(() => expect(focused()).toBe(again));

    // The agent clicks empty page space; a later refresh then succeeds.
    again.blur();
    fixture.refetchFails = false;
    fixture.isError = false;
    await act(async () => {
      await requests.client.refetchQueries({
        queryKey: keys.conversations,
        exact: true,
      });
    });

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    expect(focused()).toBe(document.body);
  });
});

describe("support inbox: Try again across a slow retry", () => {
  const LOAD_FAILED = "The inbox could not load";
  const REFRESH_FAILED = "The inbox could not refresh";

  function failureAlert(title: string) {
    return screen.getByText(title).closest<HTMLElement>('[role="alert"]');
  }

  function retryButton(title: string) {
    const alert = failureAlert(title);

    assert.isNotNull(alert);

    return within(alert).getByRole("button", { name: /^Try(ing)? again/ });
  }

  async function startSlowRetry(title: string) {
    const tryAgain = await waitFor(() => retryButton(title));
    tryAgain.focus();
    listReply = pendingSupportResponse();
    await act(async () => {
      fireEvent.click(tryAgain);
    });
    await waitFor(() => expect(listReads).toBe(2));

    return tryAgain;
  }

  async function settle(response: Response) {
    await act(async () => {
      listReply?.resolve(response);
      await listReply?.promise;
    });
  }

  const failure = () =>
    Response.json({ error: "Network down" }, { status: 503 });

  it("holds focus on Try again while a slow retry fails, and announces the failure again", async () => {
    fixture.isError = true;
    renderInbox();
    const tryAgain = await startSlowRetry(LOAD_FAILED);
    const firstAlert = failureAlert(LOAD_FAILED);

    expect(failureAlert(LOAD_FAILED)).toBe(firstAlert);
    expect(focused()).toBe(tryAgain);
    expect(tryAgain.getAttribute("aria-disabled")).toBe("true");
    expect(tryAgain.textContent).toBe("Trying again…");
    expect(screen.queryByText("No conversations yet")).toBeNull();

    fireEvent.click(tryAgain);
    expect(listReads).toBe(2);

    await settle(failure());

    await waitFor(() => expect(failureAlert(LOAD_FAILED)).not.toBe(firstAlert));
    const again = retryButton(LOAD_FAILED);
    expect(again.textContent).toBe("Try again");
    expect(again.getAttribute("aria-disabled")).not.toBe("true");
    expect(focused()).toBe(again);
    expect(screen.queryByText("No conversations yet")).toBeNull();
  });

  it("keeps the last list and focus on Try again when a slow refresh retry fails", async () => {
    initial = { layout: "table" };
    renderInbox();
    fixture.isError = true;
    fixture.refetchFails = true;
    await act(async () => {
      await requests.client.refetchQueries({
        queryKey: keys.conversations,
        exact: true,
      });
    });
    listReads = 1;
    const tryAgain = await startSlowRetry(REFRESH_FAILED);

    expect(focused()).toBe(tryAgain);
    expect(screen.getByText("Receipt question")).toBeTruthy();

    await settle(failure());

    await waitFor(() =>
      expect(retryButton(REFRESH_FAILED).textContent).toBe("Try again"),
    );
    expect(focused()).toBe(retryButton(REFRESH_FAILED));
    expect(screen.getByText("Receipt question")).toBeTruthy();
  });

  it("leaves focus the agent moved while a slow retry fails", async () => {
    fixture.isError = true;
    renderInbox();
    await startSlowRetry(LOAD_FAILED);

    const search = screen.getByRole("textbox", {
      name: "Search conversations",
    });

    search.focus();

    await settle(failure());

    await waitFor(() =>
      expect(retryButton(LOAD_FAILED).textContent).toBe("Try again"),
    );
    expect(focused()).toBe(search);
  });

  it("leaves focus the agent moved while a slow retry succeeds", async () => {
    fixture.isError = true;
    renderInbox();
    await startSlowRetry(LOAD_FAILED);

    const search = screen.getByRole("textbox", {
      name: "Search conversations",
    });

    search.focus();

    await settle(Response.json({ conversations: ROWS }));

    await waitFor(() => expect(screen.queryByText(LOAD_FAILED)).toBeNull());
    expect(focused()).toBe(search);
  });

  it("leaves focus on the page body if Try again was blurred before a slow retry fails", async () => {
    fixture.isError = true;
    renderInbox();
    const tryAgain = await startSlowRetry(LOAD_FAILED);
    const firstAlert = failureAlert(LOAD_FAILED);
    tryAgain.blur();
    expect(focused()).toBe(document.body);

    await settle(failure());

    await waitFor(() => expect(failureAlert(LOAD_FAILED)).not.toBe(firstAlert));
    expect(retryButton(LOAD_FAILED).textContent).toBe("Try again");
    expect(focused()).toBe(document.body);
  });

  it("leaves focus on the page body if Try again was blurred before a slow retry succeeds", async () => {
    fixture.isError = true;
    renderInbox();
    const tryAgain = await startSlowRetry(LOAD_FAILED);
    tryAgain.blur();
    expect(focused()).toBe(document.body);

    await settle(Response.json({ conversations: ROWS }));

    await waitFor(() => expect(screen.queryByText(LOAD_FAILED)).toBeNull());
    expect(focused()).toBe(document.body);
  });

  it("moves focus to the active view once a slow retry succeeds", async () => {
    fixture.isError = true;
    renderInbox();
    const tryAgain = await startSlowRetry(LOAD_FAILED);
    expect(focused()).toBe(tryAgain);

    await settle(Response.json({ conversations: ROWS }));

    await waitFor(() => expect(screen.queryByText(LOAD_FAILED)).toBeNull());
    expect(focused()?.textContent).toMatch(/^All/);
  });
});

test.each(["focus", "reconnect"] as const)(
  "shows a move made during absence even when an earlier detail poll is pending on %s",
  async (event) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const row = conversation("one", "Receipt question", 0, { messageCount: 0 });
    initial = { selectedConversationId: row.id };
    fixture.rows = [row];
    renderInbox();
    const path = "/api/admin/support/conversations/one";
    const old = pendingSupportResponse();
    const readBefore = vi.fn(() => old.promise);
    requests.fetchSupport.mockImplementation(async (url, init) =>
      url === path ? await readBefore() : await answer(url, init),
    );
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(readBefore).toHaveBeenCalledOnce();

    if (event === "focus") {
      focusManager.setFocused(false);
    } else {
      fireEvent(window, new Event("offline"));
    }

    const move = {
      id: "move-1",
      conversationId: row.id,
      source: "Donor care",
      destination: "Receipts",
      reason: "Review payment",
      postedAt: row.lastMessageAt,
    };

    const moved = { ...row, inboxId: "inbox-2" };
    fixture.rows = [moved];

    const readAfter = vi.fn(() =>
      Response.json({ conversation: { ...moved, moves: [move] } }),
    );

    requests.fetchSupport.mockImplementation(async (url, init) =>
      url === path ? readAfter() : await answer(url, init),
    );
    await act(async () => {
      if (event === "focus") {
        focusManager.setFocused(true);
      } else {
        fireEvent(window, new Event("online"));
      }
    });
    await act(async () => old.resolve(Response.json({ conversation: row })));
    await screen.findByText(move.reason);
    expect(readAfter).toHaveBeenCalledOnce();
    expect(requests.client.getQueryData(keys.conversations)).toMatchObject({
      conversations: [{ inboxId: moved.inboxId }],
    });
    expect(
      requests.client.getQueryData(keys.conversation(row.id)),
    ).toMatchObject({
      inboxId: moved.inboxId,
      moves: [move],
    });
  },
);
