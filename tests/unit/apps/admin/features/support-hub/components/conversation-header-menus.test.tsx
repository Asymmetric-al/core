// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { supportQueries, supportWriteBody } from "../support-fixture";
import { forgetSupportWrites } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { checkPattern } from "../../../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import {
  assert,
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { toast } from "sonner";
import { z } from "zod";

import { ConversationAssigneeMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationAssigneeMenu";
import { ConversationLabelMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationLabelMenu";
import { ConversationPriorityMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationPriorityMenu";
import { ConversationStatusMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationStatusMenu";

import type {
  SupportConversation,
  SupportLabel,
} from "../../../../../../../apps/admin/features/support-hub/types";

const mocks = {
  setStatus: vi.fn(),
  setPriority: vi.fn(),
  assign: vi.fn(),
  toggleLabel: vi.fn(),
  readAgain: vi.fn(),
};

let unexpected: Error | undefined;
let currentAgentId: string | null;
let loseAssignment = false;
let takenBy: string | null = null;
let assignable = ["agent-1", "agent-2"];
let requestIds: unknown[] = [];

function render(ui: React.ReactElement) {
  const { client, staffWrapper, fetchSupport } = supportQueries();

  const agents = [
    {
      id: "agent-1",
      name: "Ada Agent",
      avatarUrl: null,
      title: null,
      email:
        currentAgentId === "agent-1"
          ? "staff@example.test"
          : "ada@example.test",
    },
    {
      id: "agent-2",
      name: "Ben Agent",
      avatarUrl: null,
      title: null,
      email: "ben@example.test",
    },
  ];

  client.setQueryData(keys.agents, agents);
  client.setQueryData(keys.labels, LABELS);
  client.setQueryData(keys.conversations, { conversations: [conversation] });
  fetchSupport.mockImplementation(async (path, init) => {
    if ((init.method ?? "GET") === "GET") {
      if (path === "/api/admin/support/agents") {
        return Response.json({ agents });
      }

      if (path === "/api/admin/support/inboxes/cover") {
        return Response.json({ inboxes: [], agents: assignable, staff: null });
      }

      if (path === "/api/admin/support/labels") {
        return Response.json({ labels: LABELS });
      }

      if (path === "/api/admin/support/conversations") {
        mocks.readAgain();

        return loseAssignment
          ? Response.json({ error: "Read failed" }, { status: 500 })
          : Response.json({ conversations: [conversation] });
      }
    }

    if (init.method === "PATCH") {
      const routes = new Map([
        [
          "/api/admin/support/conversations/conversation-1/assign",
          mocks.assign,
        ],
        [
          "/api/admin/support/conversations/conversation-1/priority",
          mocks.setPriority,
        ],
        [
          "/api/admin/support/conversations/conversation-1/status",
          mocks.setStatus,
        ],
        [
          "/api/admin/support/conversations/conversation-1/labels",
          mocks.toggleLabel,
        ],
      ]);

      const send = routes.get(path);

      if (send) {
        const { requestId, ...change } = supportWriteBody(init);
        send(change);
        requestIds.push(requestId);

        if (loseAssignment) {
          throw new Error("Lost assignment response");
        }

        return takenBy
          ? Response.json(
              {
                error: `${takenBy} already has this conversation.`,
                code: "assignment_changed",
              },
              { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
            )
          : Response.json({ conversation });
      }
    }

    unexpected = new Error(`Unexpected request: ${path}`);

    throw unexpected;
  });

  return renderBase(ui, { wrapper: staffWrapper });
}

const LABELS: SupportLabel[] = [
  {
    id: "label-a",
    tenantId: "tenant-1",
    description: null,
    slug: "urgent",
    name: "Urgent",
    tone: "rose",
  },
  {
    id: "label-b",
    tenantId: "tenant-1",
    description: null,
    slug: "follow-up",
    name: "Follow Up",
    tone: "blue",
  },
];

const [urgent] = LABELS;

assert.isDefined(urgent);

const AT = "2026-01-01T00:00:00.000Z";

const conversation: SupportConversation = {
  id: "conversation-1",
  tenantId: "tenant-1",
  inboxId: "inbox-1",
  subject: "",
  status: "open",
  priority: "high",
  channel: "email",
  assignee: {
    id: "agent-2",
    name: "Ben Agent",
    avatarUrl: null,
    email: "ben@example.test",
    title: null,
  },
  team: null,
  externalContactEmail: "maria@example.test",
  externalContactName: "Maria",
  contact: null,
  labels: [urgent],
  unreadCount: 0,
  messageCount: 1,
  firstMessageAt: AT,
  lastMessageAt: AT,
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
  createdAt: AT,
  updatedAt: AT,
};

const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);

beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  currentAgentId = "agent-1";
  loseAssignment = false;
  takenBy = null;
  assignable = ["agent-1", "agent-2"];
  requestIds = [];
});

afterEach(() => {
  cleanup();
  forgetSupportWrites();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

afterAll(() => {
  vi.unstubAllGlobals();

  if (scrollIntoViewDescriptor) {
    Object.defineProperty(
      Element.prototype,
      "scrollIntoView",
      scrollIntoViewDescriptor,
    );
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

function checked(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("menuitemradio")
    .filter((item) => item.getAttribute("aria-checked") === "true")
    .map((item) => item.textContent);
}

describe("conversation status menu", () => {
  it("exposes the current status as the checked radio item and sets another", async () => {
    render(<ConversationStatusMenu conversation={conversation} />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const menu = await screen.findByRole("menu");
    expect(
      within(menu).queryByRole("menuitemradio", { name: "Snoozed" }),
    ).toBeNull();
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(3);
    expect(checked(menu)).toEqual(["Open"]);

    fireEvent.click(
      within(menu).getByRole("menuitemradio", { name: "Resolved" }),
    );
    await waitFor(() =>
      expect(mocks.setStatus).toHaveBeenCalledWith({
        conversationId: "conversation-1",
        status: "resolved",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});

describe("conversation header menus", () => {
  it.each([
    ["status", ConversationStatusMenu, "Open"],
    ["priority", ConversationPriorityMenu, "Priority: High"],
    ["assignee", ConversationAssigneeMenu, "Assigned to Ben Agent"],
  ])("the %s menu meets the WAI-ARIA menu pattern", async (_, Menu, name) => {
    render(<Menu conversation={conversation} />);
    fireEvent.click(screen.getByRole("button", { name }));
    const menu = await screen.findByRole("menu");
    await waitFor(() =>
      expect(menu.contains(document.activeElement)).toBe(true),
    );
    await act(async () => {
      await checkPattern(menu, "menu");
    });
  });
});

describe("conversation priority menu", () => {
  it("exposes the current priority as the checked radio item and sets another", async () => {
    render(<ConversationPriorityMenu conversation={conversation} />);
    fireEvent.click(screen.getByRole("button", { name: "Priority: High" }));
    const menu = await screen.findByRole("menu");
    expect(checked(menu)).toEqual(["High"]);

    fireEvent.click(
      within(menu).getByRole("menuitemradio", { name: "Urgent" }),
    );
    await waitFor(() =>
      expect(mocks.setPriority).toHaveBeenCalledWith({
        conversationId: "conversation-1",
        priority: "urgent",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});

describe("conversation assignee menu", () => {
  it("exposes the current assignee as the checked agent and keeps actions as plain items", async () => {
    render(<ConversationAssigneeMenu conversation={conversation} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Assigned to Ben Agent" }),
    );
    const menu = await screen.findByRole("menu");

    for (const name of ["Assign to me", "Unassign", "Round-robin assign"]) {
      expect(within(menu).getByRole("menuitem", { name })).toBeTruthy();
    }

    expect(
      within(menu).queryByRole("menuitem", { name: "Read again" }),
    ).toBeNull();
    expect(
      within(menu)
        .getByRole("menuitemradio", { name: "Ben Agent" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(menu)
        .getByRole("menuitemradio", { name: "Ada Agent" })
        .getAttribute("aria-checked"),
    ).toBe("false");

    fireEvent.click(
      within(menu).getByRole("menuitemradio", { name: "Ada Agent" }),
    );
    await waitFor(() =>
      expect(mocks.assign).toHaveBeenCalledWith({
        conversationId: "conversation-1",
        assigneeAgentId: "agent-1",
        expectedAssigneeAgentId: "agent-2",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("says who already has the conversation when somebody else was first, and reads it again", async () => {
    takenBy = "Cara Agent";

    const prior = toast.getHistory().length;
    render(<ConversationAssigneeMenu conversation={conversation} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Assigned to Ben Agent" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: "Ada Agent" }),
    );

    await waitFor(() =>
      expect(
        toast
          .getHistory()
          .slice(prior)
          .map((shown) => ("title" in shown ? shown.title : null)),
      ).toStrictEqual(["Cara Agent already has this conversation."]),
    );
    await waitFor(() => expect(mocks.readAgain).toHaveBeenCalledOnce());
    expect(mocks.assign).toHaveBeenCalledOnce();
  });

  it("sends who had the conversation when the menu opened, not who took it since", async () => {
    const free = { ...conversation, assignee: null };
    const view = render(<ConversationAssigneeMenu conversation={free} />);
    fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));

    const mine = await screen.findByRole("menuitem", { name: "Assign to me" });
    view.rerender(<ConversationAssigneeMenu conversation={conversation} />);
    fireEvent.click(mine);

    await waitFor(() =>
      expect(mocks.assign).toHaveBeenCalledExactlyOnceWith({
        conversationId: "conversation-1",
        assigneeAgentId: "agent-1",
        expectedAssigneeAgentId: null,
      }),
    );
    expect(z.tuple([z.uuid()]).safeParse(requestIds).success).toBe(true);
  });

  it("offers only the agents who can take a conversation now, also in turn", async () => {
    assignable = ["agent-2"];
    render(<ConversationAssigneeMenu conversation={conversation} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Assigned to Ben Agent" }),
    );

    await screen.findByRole("menuitemradio", { name: "Ben Agent" });
    await waitFor(() =>
      expect(
        screen.queryByRole("menuitemradio", { name: "Ada Agent" }),
      ).toBeNull(),
    );
    expect(screen.queryByRole("menuitem", { name: "Assign to me" })).toBeNull();

    const prior = toast.getHistory().length;
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Round-robin assign" }),
    );
    await waitFor(() =>
      expect(
        toast
          .getHistory()
          .slice(prior)
          .map((shown) => ("title" in shown ? shown.title : null)),
      ).toStrictEqual(["No other agent is available."]),
    );
    expect(mocks.assign).not.toHaveBeenCalled();
  });

  it("checks no agent while unassigned and hides Assign to me without a current agent", async () => {
    currentAgentId = null;
    render(
      <ConversationAssigneeMenu
        conversation={{ ...conversation, assignee: null }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
    const menu = await screen.findByRole("menu");
    expect(checked(menu)).toEqual([]);
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(2);
    expect(
      within(menu).queryByRole("menuitem", { name: "Assign to me" }),
    ).toBeNull();
  });

  it("offers Read again while a lost assignment is held, and reads the conversation again without assigning (red: assigning again was the only way to read it again)", async () => {
    loseAssignment = true;
    render(<ConversationAssigneeMenu conversation={conversation} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Assigned to Ben Agent" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: "Ada Agent" }),
    );
    await waitFor(() => expect(mocks.readAgain).toHaveBeenCalledOnce());
    expect(mocks.assign).toHaveBeenCalledExactlyOnceWith({
      conversationId: "conversation-1",
      assigneeAgentId: "agent-1",
      expectedAssigneeAgentId: "agent-2",
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    loseAssignment = false;
    mocks.assign.mockClear();
    mocks.readAgain.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "Assigned to Ben Agent" }),
    );
    const menu = await screen.findByRole("menu");

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Read again" }));
    await waitFor(() => expect(mocks.readAgain).toHaveBeenCalledOnce());
    expect(mocks.assign).not.toHaveBeenCalled();
  });
});

describe("conversation label menu", () => {
  it("exposes which labels are applied and toggles the one pressed", async () => {
    render(<ConversationLabelMenu conversation={conversation} compact />);
    fireEvent.click(
      screen.getByRole("combobox", { name: "Edit labels, 1 applied" }),
    );
    const listbox = await screen.findByRole("listbox");
    expect(listbox.getAttribute("aria-multiselectable")).toBe("true");
    expect(
      screen
        .getByRole("option", { name: "Urgent" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen
        .getByRole("option", { name: "Follow Up" })
        .getAttribute("aria-selected"),
    ).toBe("false");

    fireEvent.click(screen.getByRole("option", { name: "Follow Up" }));
    await waitFor(() =>
      expect(mocks.toggleLabel).toHaveBeenLastCalledWith({
        conversationId: "conversation-1",
        labelId: "label-b",
      }),
    );
    fireEvent.click(screen.getByRole("option", { name: "Urgent" }));
    await waitFor(() =>
      expect(mocks.toggleLabel).toHaveBeenLastCalledWith({
        conversationId: "conversation-1",
        labelId: "label-a",
      }),
    );
    expect(mocks.toggleLabel).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("meets the WAI-ARIA combobox pattern", async () => {
    render(<ConversationLabelMenu conversation={conversation} compact />);
    const trigger = screen.getByRole("combobox", { name: /^Edit labels/ });
    fireEvent.click(trigger);
    await expect(screen.findByRole("listbox")).resolves.toBeTruthy();
    await act(async () => {
      await checkPattern(trigger, "combobox");
    });
  });

  it("searches labels by name and toggles from the keyboard", async () => {
    render(
      <ConversationLabelMenu conversation={{ ...conversation, labels: [] }} />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Edit labels" }));

    const search = await screen.findByRole("combobox", {
      name: "Search labels",
    });

    fireEvent.change(search, { target: { value: "foll" } });
    const option = await screen.findByRole("option", { name: "Follow Up" });
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: "Urgent" })).toBeNull(),
    );
    fireEvent.keyDown(search, { key: "ArrowDown" });
    await waitFor(() =>
      expect(search.getAttribute("aria-activedescendant")).toBe(option.id),
    );
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() =>
      expect(mocks.toggleLabel).toHaveBeenCalledWith({
        conversationId: "conversation-1",
        labelId: "label-b",
      }),
    );
  });
});
