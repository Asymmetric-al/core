// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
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
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { SupportInbox } from "../../../../../../../apps/admin/features/support-hub/components/SupportInbox";
import { forgetSupportWrites } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import type {
  SupportConversation,
  SupportSavedView,
} from "../../../../../../../apps/admin/features/support-hub/types";
import type { SupportCover } from "../../../../../../../packages/api/src/admin/support-hub/answers";
import {
  focusManager,
  onlineManager,
} from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { getQueryClient } from "../../../../../../../packages/database/providers/query-client";
import { supportConversation } from "../support-conversation";
import {
  isUnassignedRead,
  pendingSupportResponse,
  supportQueries,
  supportWriteBody,
  unassignedAnswer,
} from "../support-fixture";

configure({ asyncUtilTimeout: 10_000 });

const API = "/api/admin/support";
const LIST = `${API}/conversations`;
const NOW = new Date(2026, 3, 15, 12);

const me = {
  id: "agent-me",
  name: "Me",
  email: "staff@example.test",
  avatarUrl: null,
  title: null,
};

const access = { agentId: me.id, canManageAll: true };

const settings = new Map([
  [`${API}/agents`, { agents: [me] }],
  [`${API}/inbox-settings`, { settings: [] }],
  [`${API}/labels`, { labels: [] }],
  [`${API}/macros`, { macros: [] }],
  [`${API}/teams`, { teams: [] }],
  [`${API}/canned-responses`, { cannedResponses: [] }],
  [`${API}/notification-preferences`, { preferences: [], access }],
]);

const GIFTS = "inbox-gifts";

const DONOR_CARE = {
  id: supportConversation.inboxId,
  name: "Donor Care",
  people: [{ id: "user-ben", name: "Ben" }],
};

const COVERED_GIFTS = {
  id: GIFTS,
  name: "Gifts",
  people: [
    { id: "user-ben", name: "Ben" },
    { id: "staff-user", name: "Me" },
  ],
};

const savedChange = z.object({
  conversationId: z.string(),
  status: z.enum(["open", "pending", "snoozed", "resolved"]).optional(),
  snoozedUntil: z.string().optional(),
  assigneeAgentId: z.literal(me.id).optional(),
});

function conversation(
  id: string,
  subject: string,
  overrides: Partial<SupportConversation> = {},
): SupportConversation {
  return { ...supportConversation, id, subject, ...overrides };
}

const EVERYTHING = [
  conversation("mine", "Already mine", { assignee: me }),
  conversation("done", "Already resolved", {
    status: "resolved",
    resolvedAt: "2026-04-15T09:00:00.000Z",
  }),
  conversation("team", "Statement for Finance", {
    team: {
      id: "team-finance",
      name: "Finance",
      slug: "finance",
      description: null,
      initials: "FI",
    },
  }),
  conversation("pending", "Waiting for a form", { status: "pending" }),
  conversation("snoozed", "Call back about a visit", {
    status: "snoozed",
    snoozedUntil: new Date(2026, 3, 16, 8).toISOString(),
    labels: [
      {
        id: "label-visit",
        tenantId: supportConversation.tenantId,
        name: "Visit",
        slug: "visit",
        tone: "amber",
        description: null,
      },
    ],
  }),
  conversation("old", "Forgotten since January", {
    inboxId: GIFTS,
    updatedAt: "2026-01-05T09:00:00.000Z",
    lastMessageAt: "2026-01-05T09:00:00.000Z",
  }),
];

let rows: SupportConversation[];
let inboxes: SupportCover["inboxes"];
let savedViews: SupportSavedView[];
let address: string;
let newest: (row: SupportConversation) => boolean;
let refused: Map<string, number>;
let writes: string[];
let unassignedReads: string[];
let held: ReturnType<typeof pendingSupportResponse> | null;
let saving: Promise<unknown>;
let agentsRead: Promise<unknown>;

function save(path: string, init: RequestInit) {
  const change = savedChange.parse(supportWriteBody(init));
  const snoozed = change.snoozedUntil ? "snoozed" : undefined;
  writes.push(path);
  rows = rows.map((row) =>
    row.id === change.conversationId
      ? {
          ...row,
          status: change.status ?? snoozed ?? row.status,
          snoozedUntil: change.snoozedUntil ?? row.snoozedUntil,
          assignee: change.assigneeAgentId ? me : row.assignee,
        }
      : row,
  );

  return Response.json({
    conversation: rows.find((row) => row.id === change.conversationId),
  });
}

async function answer(path: string, init: RequestInit) {
  const [pathname = ""] = path.split("?");
  const status = refused.get(pathname);

  if (isUnassignedRead(path)) {
    unassignedReads.push(path);

    if (held) {
      return (await held.promise).clone();
    }
  }

  if (status !== undefined) {
    return Response.json({ error: "Not now" }, { status });
  }

  if ((init.method ?? "GET") !== "GET") {
    await saving;

    return save(path, init);
  }

  if (isUnassignedRead(path)) {
    return unassignedAnswer(path, rows);
  }

  if (pathname === LIST) {
    return Response.json({
      conversations: rows.filter(newest),
      restOfMine: rows.filter(
        (row) =>
          !newest(row) &&
          row.assignee?.id === me.id &&
          row.status !== "resolved",
      ),
      truncated: true,
      limit: 2000,
    });
  }

  if (pathname === `${API}/inboxes/cover`) {
    return Response.json({ inboxes, agents: [me.id], staff: null });
  }

  if (pathname === `${API}/saved-views`) {
    return Response.json({ savedViews, access });
  }

  if (pathname === `${API}/agents`) {
    await agentsRead;
  }

  const setting = settings.get(pathname);

  if (setting) {
    return Response.json(setting);
  }

  const [id, part] = pathname.slice(LIST.length + 1).split("/");
  const found = rows.find((row) => row.id === id);

  if (!found) {
    throw new Error(`Unexpected request to ${path}`);
  }

  return Response.json(
    part === "messages" ? { messages: [] } : { conversation: found },
  );
}

function openInbox(
  search: string,
  queries: ReturnType<typeof supportQueries> = supportQueries(),
) {
  const { staffWrapper: Staff, fetchSupport } = queries;
  fetchSupport.mockImplementation(answer);
  render(
    <NuqsTestingAdapter
      hasMemory
      searchParams={search}
      onUrlUpdate={({ queryString }) => {
        address = queryString;
      }}
    >
      <SupportInbox />
    </NuqsTestingAdapter>,
    { wrapper: Staff },
  );

  return queries;
}

function manyOpen(howMany: number) {
  return Array.from({ length: howMany }, (_, index) => {
    const place = String(index).padStart(3, "0");
    const at = new Date(NOW.getTime() - index * 60_000).toISOString();

    return conversation(`row-${place}`, `Request ${place}`, {
      updatedAt: at,
      lastMessageAt: at,
    });
  });
}

const withOld = (change: Partial<SupportConversation>) =>
  rows.map((row) => (row.id === "old" ? { ...row, ...change } : row));

const lane = async (name: string) =>
  within(await screen.findByRole("region", { name }));

const card = (name: RegExp) => screen.getByRole("button", { name });

const tab = (name: RegExp) =>
  within(screen.getByRole("tablist", { name: "Inbox views" })).getByRole(
    "tab",
    { name },
  );

const spoken = () =>
  document.querySelector('[aria-live="polite"]')?.textContent ?? "";

function pressKey(key: string, options: { ctrlKey?: boolean } = {}) {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key,
    ...options,
  });
}

beforeEach(() => {
  vi.setSystemTime(NOW);
  rows = EVERYTHING;
  inboxes = [];
  savedViews = [];
  address = "";
  newest = ({ id }) => id !== "old";
  refused = new Map();
  writes = [];
  unassignedReads = [];
  held = null;
  saving = Promise.resolve();
  agentsRead = Promise.resolve();
  document.querySelector('[aria-live="polite"]')?.replaceChildren();
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn<() => void>(),
  });
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  forgetSupportWrites();
  toast.dismiss();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Support inbox: the Unassigned view", () => {
  it("shows all unfinished work that nobody has on the board: with only a team, waiting, snoozed, and older than the newest conversations", async () => {
    openInbox("?view=unassigned");

    const open = await lane("Open conversations, 2 items");
    const pending = await lane("Pending conversations, 1 item");
    const snoozed = await lane("Snoozed conversations, 1 item");
    const resolved = await lane("Resolved conversations, 0 items");

    expect(
      open.getByRole("button", { name: /^Statement for Finance/ }),
    ).toBeTruthy();
    expect(
      open.getByRole("button", { name: /^Forgotten since January/ }),
    ).toBeTruthy();
    expect(
      pending.getByRole("button", { name: /^Waiting for a form/ }),
    ).toBeTruthy();
    expect(
      snoozed.getByRole("button", {
        name: /^Call back about a visit.*status snoozed, Reminder: Tomorrow, 8:00/,
      }),
    ).toBeTruthy();
    expect(snoozed.getByText(/^Reminder: Tomorrow, 8:00/)).toBeTruthy();
    expect(resolved.getByText("No conversations")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Already/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more conversations" }),
    ).toBeNull();
  });

  it("shows the same work in the table, with each status, the reminder and how many there are", async () => {
    openInbox("?view=unassigned&layout=table");

    const table = within(await screen.findByRole("table"));

    const snoozed = within(
      (
        await table.findByRole("button", { name: /^Call back about a visit/ })
      ).closest("tr") ?? document.body,
    );

    expect(snoozed.getByText("Snoozed")).toBeTruthy();
    expect(snoozed.getByText(/^Reminder: Tomorrow, 8:00/)).toBeTruthy();
    expect(
      table.getByRole("button", { name: /^Forgotten since January/ }),
    ).toBeTruthy();
    expect(
      table.getByRole("button", { name: /^Statement for Finance/ }),
    ).toBeTruthy();
    expect(table.queryByRole("button", { name: /^Already/ })).toBeNull();
    expect(screen.getByText("4 conversations", { selector: "p" })).toBeTruthy();
  });

  it("counts the same work on its tab and card while another view is open", async () => {
    openInbox("?view=all");

    await screen.findByRole("tab", { name: "Unassigned, 4 conversations" });
    expect(tab(/^All, 5 conversations$/)).toBeTruthy();
    expect(tab(/^Mine, 1 conversation$/)).toBeTruthy();

    const summary = within(
      screen.getByRole("region", { name: "Inbox summary" }),
    );

    const total = summary
      .getByText("Unassigned")
      .closest<HTMLElement>('[data-slot="metric-card"]');

    expect(total?.textContent).toContain("4");
    expect(total?.textContent).toContain("Unfinished, no agent");
  });

  it.each([
    ["a search", "q=january", ["q=january"], /^Forgotten since January/],
    ["a label", "label=visit", ["label=visit"], /^Call back about a visit/],
    ["a status", "status=pending", ["status=pending"], /^Waiting for a form/],
    [
      "an inbox",
      `inbox=${GIFTS}`,
      [`inboxId=${GIFTS}`],
      /^Forgotten since January/,
    ],
  ])(
    "applies %s to all of it, not to the newest conversations only",
    async (_, search, asked, found) => {
      openInbox(`?view=unassigned&${search}`);

      await screen.findByRole("button", { name: found });
      await screen.findByRole("tab", { name: "Unassigned, 1 conversation" });
      expect(
        screen
          .getAllByRole("button", { name: /, from Anita Gonzalez, status/ })
          .map((button) => button.getAttribute("aria-current")),
      ).toEqual(["false"]);
      expect(
        unassignedReads
          .map((path) => path.split("?")[1])
          .filter((query) => query !== undefined),
      ).toEqual(asked);
    },
  );

  it.each(["assignee=me", "status=resolved"])(
    "is empty without asking when %s already leaves out unassigned work",
    async (search) => {
      openInbox(`?view=unassigned&${search}`);

      await screen.findByText("No conversations match your filters");
      expect(tab(/^Unassigned, 0 conversations$/)).toBeTruthy();
      expect(unassignedReads.every((path) => !path.includes("?"))).toBe(true);
    },
  );

  it("saves nothing when a conversation outside the newest ones is opened and read", async () => {
    openInbox("?view=unassigned");
    fireEvent.click(
      await screen.findByRole("button", { name: /^Forgotten since January/ }),
    );

    const pane = within(
      screen.getByRole("complementary", { name: "Conversation detail" }),
    );

    await pane.findByRole("button", { name: "Unassigned" });
    await waitFor(() =>
      expect(
        card(/^Forgotten since January/).getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(writes).toEqual([]);
    await expect(lane("Open conversations, 2 items")).resolves.toBeTruthy();
  });

  it("shows every loaded card, says how many are left, and loads the rest on request", async () => {
    rows = manyOpen(130);
    newest = () => false;
    openInbox("?view=unassigned");

    const open = await lane("Open conversations, 130 items");

    const cards = () =>
      open
        .getAllByRole("button", { name: /^Request \d+, from/ })
        .map((button) => button.getAttribute("aria-label")?.slice(8, 11));

    expect(cards()).toEqual(
      Array.from({ length: 100 }, (_, index) => String(index).padStart(3, "0")),
    );
    expect(
      open.getByText("+30 more, load more or refine your filter to see them."),
    ).toBeTruthy();

    const count = screen.getByText("100 of 130 conversations loaded");

    const more = screen.getByRole("button", {
      name: "Load more conversations",
    });

    act(() => more.focus());
    fireEvent.click(more);
    await screen.findByText("130 of 130 conversations loaded");
    expect(cards()).toHaveLength(130);
    expect(cards().at(-1)).toBe("129");
    expect(open.queryByText(/^\+/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more conversations" }),
    ).toBeNull();
    expect(document.activeElement).toBe(count);
    await waitFor(() =>
      expect(spoken()).toBe("130 of 130 conversations loaded"),
    );
  });

  it("keeps the loaded conversations and offers another try when the next ones fail to load", async () => {
    rows = manyOpen(230);
    newest = () => false;
    openInbox("?view=unassigned&layout=table");

    await screen.findByText("100 of 230 conversations loaded");
    expect(
      screen.getByText("230 conversations", { selector: "p" }),
    ).toBeTruthy();

    const more = screen.getByRole("button", {
      name: "Load more conversations",
    });

    refused.set(`${LIST}/unassigned`, 503);
    act(() => more.focus());
    fireEvent.click(more);

    const failure = await screen.findByText(
      "Couldn’t load more conversations. Try again.",
    );

    expect(failure.closest('[role="alert"]')).not.toBeNull();
    expect(screen.getByText("100 of 230 conversations loaded")).toBeTruthy();
    expect(screen.queryByText("The inbox could not refresh")).toBeNull();
    expect(screen.queryByText("The inbox could not load")).toBeNull();
    expect(document.activeElement).toBe(more);

    refused.clear();
    fireEvent.click(more);
    await screen.findByText("200 of 230 conversations loaded");
    expect(
      screen.queryByText("Couldn’t load more conversations. Try again."),
    ).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("shows neither a number nor an empty lane while it is still loading", async () => {
    const reply = pendingSupportResponse();
    held = reply;
    openInbox("?view=unassigned");

    await screen.findByRole("tab", { name: "All, 5 conversations" });
    expect(tab(/^Unassigned$/)).toBeTruthy();
    expect(
      screen.getByRole("status", { name: "Loading conversations" }),
    ).toBeTruthy();
    expect(screen.queryByText("No conversations")).toBeNull();
    expect(
      screen.queryByRole("region", { name: /conversations, 0 items$/ }),
    ).toBeNull();

    await act(async () =>
      reply.resolve(unassignedAnswer(`${LIST}/unassigned`, rows)),
    );
    await expect(lane("Open conversations, 2 items")).resolves.toBeTruthy();
    expect(tab(/^Unassigned, 4 conversations$/)).toBeTruthy();
  });

  it("says that it could not load instead of showing an empty list, and leaves the other views alone", async () => {
    refused.set(`${LIST}/unassigned`, 503);
    openInbox("?view=unassigned");

    await screen.findByText("The inbox could not load");
    expect(screen.queryByText(/^No conversations/)).toBeNull();
    expect(tab(/^Unassigned$/)).toBeTruthy();
    expect(tab(/^All, 5 conversations$/)).toBeTruthy();

    fireEvent.click(tab(/^Mine, 1 conversation$/));
    await screen.findByRole("button", { name: /^Already mine/ });
    expect(screen.queryByText("The inbox could not load")).toBeNull();

    fireEvent.click(tab(/^Unassigned$/));
    await screen.findByText("The inbox could not load");
    refused.clear();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(lane("Open conversations, 2 items")).resolves.toBeTruthy();
    expect(screen.queryByText("The inbox could not load")).toBeNull();
  });

  it("takes its conversations and its number away when access to the inbox ends", async () => {
    const queries = supportQueries(getQueryClient());
    openInbox("?view=unassigned", queries);
    await screen.findByRole("button", { name: /^Forgotten since January/ });
    await screen.findByRole("tab", { name: "Unassigned, 4 conversations" });

    refused.set(LIST, 403);
    await act(() =>
      queries.client.refetchQueries({
        queryKey: keys.conversations,
        exact: true,
      }),
    );

    await screen.findByText("The inbox could not load");
    expect(
      screen.queryByRole("button", { name: /^Forgotten since January/ }),
    ).toBeNull();
    expect(tab(/^Unassigned$/)).toBeTruthy();
  });

  it("drops a conversation that somebody else took at the next refresh", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    openInbox("?view=unassigned");
    await screen.findByRole("button", { name: /^Forgotten since January/ });
    const before = unassignedReads.length;
    rows = withOld({ assignee: me });

    await act(() => vi.advanceTimersByTimeAsync(60_000));

    await expect(lane("Open conversations, 1 item")).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Forgotten since January/ }),
    ).toBeNull();
    expect(tab(/^Unassigned, 3 conversations$/)).toBeTruthy();
    expect(unassignedReads.length - before).toBe(1);
  });

  it("steps through it with j and resolves with e, also outside the newest conversations", async () => {
    openInbox("?view=unassigned&id=team");
    await screen.findByRole("button", { name: /^Forgotten since January/ });
    act(() => card(/^Statement for Finance/).focus());

    pressKey("j");
    await waitFor(() =>
      expect(document.activeElement).toBe(card(/^Forgotten since January/)),
    );
    await act(async () => pressKey("e"));

    await waitFor(() => expect(writes).toEqual([`${LIST}/old/status`]));
    await lane("Open conversations, 1 item");
    await waitFor(() =>
      expect(document.activeElement).toBe(card(/^Statement for Finance/)),
    );
    expect(tab(/^Unassigned, 3 conversations$/)).toBeTruthy();
  });

  it("offers the open conversation's commands in the palette, also outside the newest conversations", async () => {
    openInbox("?view=unassigned&id=old");
    await screen.findByRole("button", { name: /^Forgotten since January/ });
    act(() => card(/^Forgotten since January/).focus());
    pressKey("k", { ctrlKey: true });

    const palette = within(
      await screen.findByRole("dialog", { name: "Support hub commands" }),
    );

    fireEvent.click(await palette.findByText("Assign to me"));

    await waitFor(() => expect(writes).toEqual([`${LIST}/old/assign`]));
    await lane("Open conversations, 1 item");
    expect(tab(/^Unassigned, 3 conversations$/)).toBeTruthy();
  });
});

describe("Support inbox: the Mine view", () => {
  it("keeps what a person takes from Unassigned, also outside the newest conversations", async () => {
    openInbox("?view=unassigned&id=old");
    await screen.findByRole("tab", { name: "Mine, 1 conversation" });

    fireEvent.click(await screen.findByRole("button", { name: "Unassigned" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Assign to me" }),
    );
    await waitFor(() => expect(writes).toEqual([`${LIST}/old/assign`]));

    fireEvent.click(
      await screen.findByRole("tab", { name: "Mine, 2 conversations" }),
    );
    await lane("Open conversations, 2 items");
    expect(card(/^Already mine/)).toBeTruthy();
    expect(card(/^Forgotten since January/)).toBeTruthy();
    expect(tab(/^All, 5 conversations$/)).toBeTruthy();
    expect(tab(/^Unassigned, 3 conversations$/)).toBeTruthy();
  });

  it("shows it with the reminder that has passed to a person who comes back", async () => {
    rows = withOld({
      assignee: me,
      status: "snoozed",
      snoozedUntil: new Date(2026, 3, 15, 8).toISOString(),
    });
    openInbox("?view=mine");

    const snoozed = await lane("Snoozed conversations, 1 item");

    expect(
      snoozed.getByRole("button", { name: /^Forgotten since January/ }),
    ).toBeTruthy();
    expect(snoozed.getByText(/^Reminder passed: Today, 8:00/)).toBeTruthy();
    expect(tab(/^Mine, 2 conversations$/)).toBeTruthy();
  });

  it.each([
    ["view=mine", "Mine"],
    ["view=all&assignee=me", "All"],
    [`view=all&assignee=${me.id}`, "All"],
  ])("finds it by a word with %s", async (search, name) => {
    rows = withOld({ assignee: me });
    openInbox(`?${search}&q=january`);

    await lane("Open conversations, 1 item");
    expect(card(/^Forgotten since January/)).toBeTruthy();
    expect(tab(new RegExp(`^${name}, 1 conversation$`))).toBeTruthy();
  });

  it.each([
    ["view=mine", "Mine", 4],
    ["view=all&assignee=me", "All", 0],
  ])(
    "says with %s that it could not load while Core can't tell who is looking, and shows it on another try",
    async (search, name, unassigned) => {
      refused.set(`${API}/agents`, 500);
      openInbox(`?${search}`);

      const again = await screen.findByRole("button", { name: "Try again" });

      expect(screen.getByText("The inbox could not load")).toBeTruthy();
      expect(screen.queryByText(/^No conversations/)).toBeNull();
      expect(
        tab(new RegExp(`^Unassigned, ${unassigned} conversations$`)),
      ).toBeTruthy();
      expect(
        screen.getByRole("tab", { selected: true, name }).textContent,
      ).toBe(name);

      refused.clear();
      again.focus();
      fireEvent.click(again);

      await screen.findByRole("button", { name: /^Already mine/ });
      expect(
        screen.getByRole("tab", {
          selected: true,
          name: `${name}, 1 conversation`,
        }),
      ).toBeTruthy();
      expect(screen.queryByText("The inbox could not load")).toBeNull();
    },
  );

  it.each([
    ["view=all", /^Already resolved/],
    ["view=unassigned", /^Statement for Finance/],
  ])(
    "leaves %s alone while Core can't tell who is looking",
    async (search, found) => {
      refused.set(`${API}/agents`, 500);
      openInbox(`?${search}`);

      await screen.findByRole("button", { name: found });
      expect(screen.queryByText(/^The inbox could not/)).toBeNull();
      expect(tab(/^All, 5 conversations$/)).toBeTruthy();
      expect(tab(/^Mine$/)).toBeTruthy();
    },
  );

  it("knows that nothing of theirs is unassigned while Core can't tell who is looking", async () => {
    refused.set(`${API}/agents`, 500);
    openInbox("?view=unassigned&assignee=me");

    await screen.findByRole("heading", {
      name: "No conversations match your filters",
    });
    expect(screen.queryByText(/^The inbox could not/)).toBeNull();
  });

  it("waits to hear who is looking before it says what is theirs, and shows the other views meanwhile", async () => {
    const named = Promise.withResolvers<null>();
    agentsRead = named.promise;
    refused.set(`${API}/saved-views`, 500);
    openInbox("?view=mine");

    await waitFor(() =>
      expect(tab(/^Unassigned, 4 conversations$/)).toBeTruthy(),
    );
    expect(
      screen.getByRole("status", { name: "Loading conversations" }),
    ).toBeTruthy();
    expect(tab(/^Mine$/)).toBeTruthy();

    fireEvent.click(tab(/^All, 5 conversations$/));
    await screen.findByRole("button", { name: /^Already resolved/ });
    fireEvent.click(tab(/^Mine$/));
    await screen.findByRole("status", { name: "Loading conversations" });

    named.resolve(null);

    await screen.findByRole("button", { name: /^Already mine/ });
    expect(tab(/^Mine, 1 conversation$/)).toBeTruthy();
  });

  it("counts nothing in the table either before it has heard that", async () => {
    const named = Promise.withResolvers<null>();
    agentsRead = named.promise;
    refused.set(`${API}/saved-views`, 500);
    openInbox("?view=mine&layout=table");

    await waitFor(() =>
      expect(tab(/^Unassigned, 4 conversations$/)).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: "Columns" })).toBeTruthy();
    expect(screen.queryByText(/^\d+ conversations?$/)).toBeNull();

    named.resolve(null);

    await expect(screen.findByText("1 conversation")).resolves.toBeTruthy();
  });

  it("keeps waiting to hear it on a device that went offline", async () => {
    const named = Promise.withResolvers<null>();
    agentsRead = named.promise;
    const { client } = openInbox("?view=mine");
    await waitFor(() =>
      expect(client.getQueryData(keys.conversations)).toBeTruthy(),
    );
    onlineManager.setOnline(false);
    named.reject(new TypeError("The connection was lost"));

    await waitFor(() => expect(tab(/^Unassigned/)).toBeTruthy());
    expect(client.getQueryState(keys.agents)?.fetchStatus).toBe("paused");
    expect(
      screen.getByRole("status", { name: "Loading conversations" }),
    ).toBeTruthy();
    expect(screen.queryByText("No conversations yet")).toBeNull();

    agentsRead = Promise.resolve();
    act(() => onlineManager.setOnline(true));

    await screen.findByRole("button", { name: /^Already mine/ });
  });

  it("moves on to the next one of theirs when it is resolved with e", async () => {
    rows = withOld({ assignee: me });
    newest = ({ id, status }) => id !== "old" || status === "resolved";
    openInbox("?view=mine&id=old");
    await lane("Open conversations, 2 items");
    act(() => card(/^Forgotten since January/).focus());

    await act(async () => pressKey("e"));

    await waitFor(() => expect(writes).toEqual([`${LIST}/old/status`]));
    await lane("Open conversations, 1 item");
    await lane("Resolved conversations, 1 item");
    await waitFor(() =>
      expect(document.activeElement).toBe(card(/^Already mine/)),
    );
  });

  it("moves on to the next one of theirs when it is snoozed with s, also after a refresh", async () => {
    rows = withOld({ assignee: me });
    newest = ({ id, status }) => id !== "old" || status === "snoozed";
    const menuClosed = Promise.withResolvers<true>();
    saving = menuClosed.promise;
    const { client } = openInbox("?view=mine&id=old");
    await lane("Open conversations, 2 items");
    act(() => card(/^Forgotten since January/).focus());

    await act(async () => pressKey("s"));
    const snooze = await screen.findByRole("menuitem", { name: /^In 1 hour/ });
    rows = [...rows, conversation("new", "Just came in")];
    await act(() =>
      client.refetchQueries({ queryKey: keys.conversations, exact: true }),
    );
    await screen.findByRole("tab", {
      name: "All, 6 conversations",
      hidden: true,
    });
    fireEvent.click(snooze);
    await waitFor(() =>
      expect(document.activeElement).toBe(card(/^Forgotten since January/)),
    );
    menuClosed.resolve(true);

    await waitFor(() => expect(writes).toEqual([`${LIST}/old/snooze`]));
    await lane("Open conversations, 1 item");
    await lane("Snoozed conversations, 1 item");
    await waitFor(() =>
      expect(document.activeElement).toBe(card(/^Already mine/)),
    );
  });
});

describe("Support inbox: the inbox filter", () => {
  const inboxFilter = () =>
    screen.getByRole("combobox", { name: "Inbox filter" });

  const inboxList = () => screen.getByRole("listbox", { name: "Inbox filter" });

  async function openFilter() {
    fireEvent.mouseDown(inboxFilter());

    return within(await screen.findByRole("listbox", { name: "Inbox filter" }));
  }

  function pick(option: HTMLElement) {
    fireEvent.pointerDown(option, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(option);
  }

  const namesIn = (group: HTMLElement) =>
    within(group)
      .getAllByRole("option")
      .map(({ textContent }) => textContent);

  beforeEach(() => {
    inboxes = [DONOR_CARE, COVERED_GIFTS];
    rows = [
      ...EVERYTHING,
      conversation("gift-new", "A gift in memory", { inboxId: GIFTS }),
      conversation("gift-mine", "A gift of stock", {
        inboxId: GIFTS,
        assignee: me,
      }),
    ];
  });

  it("offers the inbox a person covers first and narrows every list and count to it", async () => {
    openInbox("?view=unassigned");
    await lane("Open conversations, 3 items");
    expect(within(inboxFilter()).getByText("All inboxes")).toBeTruthy();

    const options = await openFilter();

    expect(namesIn(inboxList())).toEqual([
      "All inboxes",
      "Gifts",
      "Donor Care",
    ]);
    expect(namesIn(options.getByRole("group", { name: "You cover" }))).toEqual([
      "Gifts",
    ]);
    expect(
      namesIn(options.getByRole("group", { name: "Other inboxes" })),
    ).toEqual(["Donor Care"]);
    pick(options.getByRole("option", { name: "Gifts" }));

    const open = await lane("Open conversations, 2 items");
    expect(
      open.getByRole("button", { name: /^A gift in memory/ }),
    ).toBeTruthy();
    expect(
      open.getByRole("button", { name: /^Forgotten since January/ }),
    ).toBeTruthy();
    expect(within(inboxFilter()).getByText("Gifts")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(inboxFilter()));
    expect(address).toBe(`?view=unassigned&inbox=${GIFTS}`);
    expect(tab(/^Unassigned, 2 conversations$/)).toBeTruthy();
    expect(tab(/^Mine, 1 conversation$/)).toBeTruthy();
    expect(tab(/^All, 2 conversations$/)).toBeTruthy();
  });

  it("says on every card nobody has which inbox it is in, until one is chosen", async () => {
    openInbox("?view=unassigned");
    await lane("Open conversations, 3 items");

    expect(
      within(card(/^A gift in memory, .*, inbox Gifts, /)).getByText(
        "Inbox: Gifts",
      ),
    ).toBeTruthy();
    expect(
      within(card(/^Statement for Finance, .*, inbox Donor Care, /)).getByText(
        "Inbox: Donor Care",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText(/^Inbox: /)).toHaveLength(5);
    pick((await openFilter()).getByRole("option", { name: "Gifts" }));

    await lane("Open conversations, 2 items");
    expect(screen.queryByText(/^Inbox: /)).toBeNull();
    expect(card(/^A gift in memory/).getAttribute("aria-label")).not.toContain(
      "inbox",
    );
  });

  it("shows the inbox in the table in place of the assignee while several are mixed, unless the person hides it", async () => {
    openInbox("?view=unassigned&layout=table");
    const table = within(await screen.findByRole("table"));

    const inboxColumn = () =>
      table.queryByRole("columnheader", { name: "Inbox" });

    const assigneeColumn = () =>
      table.queryByRole("columnheader", { name: "Assignee" });

    await waitFor(() => expect(inboxColumn()).toBeTruthy());
    expect(assigneeColumn()).toBeNull();

    const gift = within(
      card(/^A gift in memory/).closest("tr") ?? document.body,
    );

    await expect(gift.findByText("Gifts")).resolves.toBeTruthy();
    pick((await openFilter()).getByRole("option", { name: "Donor Care" }));
    await waitFor(() => expect(inboxColumn()).toBeNull());
    expect(assigneeColumn()).toBeTruthy();
    pick((await openFilter()).getByRole("option", { name: "All inboxes" }));
    await waitFor(() => expect(inboxColumn()).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "Inbox" }),
    );
    await waitFor(() => expect(inboxColumn()).toBeNull());
  });

  it("still names the inbox there after somebody only looked at that column in another view", async () => {
    openInbox("?view=all&layout=table");
    const table = within(await screen.findByRole("table"));

    const column = (name: string) =>
      table.queryByRole("columnheader", { name });

    const toggle = async (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Columns" }));
      fireEvent.click(await screen.findByRole("menuitemcheckbox", { name }));
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };

    await waitFor(() => expect(column("Assignee")).toBeTruthy());
    await toggle("Inbox");
    expect(column("Inbox")).toBeTruthy();
    await toggle("Inbox");
    expect(column("Inbox")).toBeNull();
    await toggle("Assignee");
    expect(column("Assignee")).toBeNull();

    fireEvent.click(tab(/^Unassigned/));

    await waitFor(() => expect(column("Inbox")).toBeTruthy());
    await toggle("Waiting");
    fireEvent.click(tab(/^All/));

    await waitFor(() => expect(column("Inbox")).toBeNull());
    expect(column("Waiting")).toBeTruthy();
    expect(column("Assignee")).toBeNull();
  });

  it("does not offer to sort by inbox, so no other view keeps an order nobody sees", async () => {
    openInbox("?view=unassigned&layout=table");
    const table = within(await screen.findByRole("table"));

    const header = within(
      await table.findByRole("columnheader", { name: "Inbox" }),
    );

    expect(header.queryByRole("button")).toBeNull();
    expect(
      within(table.getByRole("columnheader", { name: "Subject" })).getByRole(
        "button",
      ),
    ).toBeTruthy();
  });

  it("offers the inboxes as they are to somebody who covers none", async () => {
    inboxes = [DONOR_CARE, { ...COVERED_GIFTS, people: [] }];
    openInbox("?view=unassigned");
    await lane("Open conversations, 3 items");

    const options = await openFilter();

    expect(namesIn(inboxList())).toEqual([
      "All inboxes",
      "Donor Care",
      "Gifts",
    ]);
    expect(options.queryByRole("group")).toBeNull();
  });

  it("is left out, like the names on the cards, where there is one inbox", async () => {
    inboxes = [DONOR_CARE];
    openInbox("?view=unassigned");

    await lane("Open conversations, 3 items");
    expect(screen.queryByRole("combobox", { name: "Inbox filter" })).toBeNull();
    expect(screen.queryByText(/^Inbox: /)).toBeNull();
  });

  it("goes back to every inbox with Reset filters", async () => {
    openInbox(`?view=unassigned&inbox=${GIFTS}`);
    await lane("Open conversations, 2 items");

    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));

    await lane("Open conversations, 3 items");
    expect(within(inboxFilter()).getByText("All inboxes")).toBeTruthy();
    expect(address).toBe("?view=unassigned");
  });

  it("goes back to every inbox from a list that is empty", async () => {
    openInbox("?view=unassigned&inbox=inbox-gone");

    const nothing = await screen.findByText(
      "No conversations match your filters",
    );

    fireEvent.click(
      within(
        nothing.closest<HTMLElement>('[role="status"]') ?? document.body,
      ).getByRole("button", { name: "Reset filters" }),
    );

    await lane("Open conversations, 4 items");
    expect(address).toBe("");
  });

  it("names no inbox on the cards of the other views", async () => {
    openInbox("?view=all");

    await lane("Open conversations, 4 items");
    expect(inboxFilter()).toBeTruthy();
    expect(screen.queryByText(/^Inbox: /)).toBeNull();
  });

  it("keeps a chosen inbox that is not there any more visible, and focus on it once it is dropped", async () => {
    inboxes = [DONOR_CARE];
    openInbox("?view=unassigned&inbox=inbox-gone");

    await screen.findByText("No conversations match your filters");
    expect(within(inboxFilter()).getByText("Inbox unavailable")).toBeTruthy();
    pick((await openFilter()).getByRole("option", { name: "All inboxes" }));

    await lane("Open conversations, 3 items");
    await waitFor(() => expect(document.activeElement).toBe(inboxFilter()));
    expect(address).toBe("?view=unassigned");
  });

  it("can still be dropped when the names of the inboxes don't load", async () => {
    refused.set(`${API}/inboxes/cover`, 500);
    openInbox(`?view=unassigned&inbox=${GIFTS}`);

    await lane("Open conversations, 2 items");
    await waitFor(() =>
      expect(within(inboxFilter()).getByText("Inbox unavailable")).toBeTruthy(),
    );
    pick((await openFilter()).getByRole("option", { name: "All inboxes" }));
    await lane("Open conversations, 3 items");
  });

  describe("with saved views", () => {
    const saved = (
      name: string,
      filter: Partial<SupportSavedView["filter"]>,
    ): SupportSavedView => ({
      id: name,
      tenantId: supportConversation.tenantId,
      ownerAgentId: me.id,
      name,
      slug: name,
      scope: "personal",
      filter: {
        view: "all",
        layout: "board",
        status: "all",
        q: "",
        labelSlugs: [],
        assignee: "",
        ...filter,
      },
      createdAt: supportConversation.createdAt,
      updatedAt: supportConversation.updatedAt,
    });

    const current = () =>
      screen
        .getAllByRole("button", { name: /^(Gifts to take|To take)$/ })
        .filter((button) => button.getAttribute("aria-current") === "true")
        .map(({ textContent }) => textContent);

    beforeEach(() => {
      savedViews = [
        saved("Gifts to take", { view: "unassigned", inboxId: GIFTS }),
        saved("To take", { view: "unassigned" }),
      ];
    });

    it("opens the inbox of one, and every inbox again with one from before", async () => {
      openInbox("?view=all");
      await lane("Open conversations, 4 items");

      fireEvent.click(screen.getByRole("button", { name: "Gifts to take" }));

      await lane("Open conversations, 2 items");
      expect(address).toBe(`?view=unassigned&inbox=${GIFTS}`);
      expect(current()).toEqual(["Gifts to take"]);

      fireEvent.click(screen.getByRole("button", { name: "To take" }));

      await lane("Open conversations, 3 items");
      expect(address).toBe("?view=unassigned");
      expect(current()).toEqual(["To take"]);
    });

    it.each([
      ["Gifts to take", "?view=all", `?view=unassigned&inbox=${GIFTS}`],
      ["To take", `?view=all&inbox=${GIFTS}`, "?view=unassigned"],
    ])(
      "opens %s from the commands too, with the inbox it was saved with",
      async (name, before, after) => {
        openInbox(before);
        await screen.findByRole("region", { name: /^Open conversations/ });
        act(() => inboxFilter().focus());
        act(() => pressKey("k", { ctrlKey: true }));
        const commands = within(await screen.findByRole("dialog"));

        fireEvent.click(await commands.findByRole("option", { name }));

        await waitFor(() => expect(address).toBe(after));
      },
    );
  });
});

describe("Support inbox: what is said about a list that is cut off", () => {
  it.each([
    [
      "view=unassigned",
      "Unassigned is complete",
      "Mine also has every unfinished conversation of yours. The other tabs and totals show only the 2,000 most recently updated conversations.",
    ],
    [
      "view=mine",
      "Mine: all your unfinished work",
      "Resolved ones, the other tabs and the totals show only the 2,000 most recently updated conversations. Unassigned is complete too.",
    ],
    [
      "view=all&assignee=me",
      "Mine: all your unfinished work",
      "Unassigned is complete too.",
    ],
    [
      "view=all",
      "Showing the 2,000 most recently updated conversations",
      "Older conversations are not in this list, its search, filters, tabs or totals. Only Unassigned and your own unfinished conversations under Mine are complete.",
    ],
  ])(
    "says which lists are complete with %s",
    async (search, title, description) => {
      openInbox(`?${search}`);

      const notice = await screen.findByText(title);

      expect(notice.closest('[role="note"]')?.textContent).toContain(
        description,
      );
    },
  );
});
