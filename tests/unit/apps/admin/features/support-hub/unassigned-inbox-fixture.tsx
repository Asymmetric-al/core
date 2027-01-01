import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { vi } from "vitest";
import { z } from "zod";

import { SupportInbox } from "../../../../../../apps/admin/features/support-hub/components/SupportInbox";
import { forgetSupportWrites } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import type {
  SupportConversation,
  SupportSavedView,
} from "../../../../../../apps/admin/features/support-hub/types";
import type { SupportCover } from "../../../../../../packages/api/src/admin/support-hub/answers";
import {
  focusManager,
  onlineManager,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { supportConversation } from "./support-conversation";
import {
  isUnassignedRead,
  supportQueries,
  supportWriteBody,
  unassignedAnswer,
} from "./support-fixture";
import type { pendingSupportResponse } from "./support-fixture";

configure({ asyncUtilTimeout: 10_000 });

export const API = "/api/admin/support";
export const LIST = `${API}/conversations`;
const NOW = new Date(2026, 3, 15, 12);

export const me = {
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

export const GIFTS = "inbox-gifts";

export const DONOR_CARE = {
  id: supportConversation.inboxId,
  name: "Donor Care",
  people: [{ id: "user-ben", name: "Ben" }],
};

export const COVERED_GIFTS = {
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

export function conversation(
  id: string,
  subject: string,
  overrides: Partial<SupportConversation> = {},
): SupportConversation {
  return { ...supportConversation, id, subject, ...overrides };
}

export const EVERYTHING = [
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

type World = {
  rows: SupportConversation[];
  inboxes: SupportCover["inboxes"];
  savedViews: SupportSavedView[];
  address: string;
  newest: (row: SupportConversation) => boolean;
  refused: Map<string, number>;
  writes: string[];
  unassignedReads: string[];
  held: ReturnType<typeof pendingSupportResponse> | null;
  saving: Promise<unknown>;
  agentsRead: Promise<unknown>;
};

const newWorld = (): World => ({
  rows: EVERYTHING,
  inboxes: [],
  savedViews: [],
  address: "",
  newest: ({ id }) => id !== "old",
  refused: new Map(),
  writes: [],
  unassignedReads: [],
  held: null,
  saving: Promise.resolve(),
  agentsRead: Promise.resolve(),
});

export const world = newWorld();

function save(path: string, init: RequestInit) {
  const change = savedChange.parse(supportWriteBody(init));
  const snoozed = change.snoozedUntil ? "snoozed" : undefined;
  world.writes.push(path);
  world.rows = world.rows.map((row) =>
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
    conversation: world.rows.find((row) => row.id === change.conversationId),
  });
}

async function answer(path: string, init: RequestInit) {
  const [pathname = ""] = path.split("?");
  const status = world.refused.get(pathname);

  if (isUnassignedRead(path)) {
    world.unassignedReads.push(path);

    if (world.held) {
      return (await world.held.promise).clone();
    }
  }

  if (status !== undefined) {
    return Response.json({ error: "Not now" }, { status });
  }

  if ((init.method ?? "GET") !== "GET") {
    await world.saving;

    return save(path, init);
  }

  if (isUnassignedRead(path)) {
    return unassignedAnswer(path, world.rows);
  }

  if (pathname === LIST) {
    return Response.json({
      conversations: world.rows.filter(world.newest),
      restOfMine: world.rows.filter(
        (row) =>
          !world.newest(row) &&
          row.assignee?.id === me.id &&
          row.status !== "resolved",
      ),
      truncated: true,
      limit: 2000,
    });
  }

  if (pathname === `${API}/inboxes/cover`) {
    return Response.json({
      inboxes: world.inboxes,
      agents: [me.id],
      staff: null,
    });
  }

  if (pathname === `${API}/saved-views`) {
    return Response.json({ savedViews: world.savedViews, access });
  }

  if (pathname === `${API}/agents`) {
    await world.agentsRead;
  }

  const setting = settings.get(pathname);

  if (setting) {
    return Response.json(setting);
  }

  const [id, part] = pathname.slice(LIST.length + 1).split("/");
  const found = world.rows.find((row) => row.id === id);

  if (!found) {
    throw new Error(`Unexpected request to ${path}`);
  }

  return Response.json(
    part === "messages" ? { messages: [] } : { conversation: found },
  );
}

export function openInbox(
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
        world.address = queryString;
      }}
    >
      <SupportInbox />
    </NuqsTestingAdapter>,
    { wrapper: Staff },
  );

  return queries;
}

export function manyOpen(howMany: number) {
  return Array.from({ length: howMany }, (_, index) => {
    const place = String(index).padStart(3, "0");
    const at = new Date(NOW.getTime() - index * 60_000).toISOString();

    return conversation(`row-${place}`, `Request ${place}`, {
      updatedAt: at,
      lastMessageAt: at,
    });
  });
}

export const withOld = (change: Partial<SupportConversation>) =>
  world.rows.map((row) => (row.id === "old" ? { ...row, ...change } : row));

export const lane = async (name: string) =>
  within(await screen.findByRole("region", { name }));

export const card = (name: RegExp) => screen.getByRole("button", { name });

export const tab = (name: RegExp) =>
  within(screen.getByRole("tablist", { name: "Inbox views" })).getByRole(
    "tab",
    { name },
  );

export const spoken = () =>
  document.querySelector('[aria-live="polite"]')?.textContent ?? "";

export function pressKey(key: string, options: { ctrlKey?: boolean } = {}) {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key,
    ...options,
  });
}

export function openWorld() {
  vi.setSystemTime(NOW);
  Object.assign(world, newWorld());
  document.querySelector('[aria-live="polite"]')?.replaceChildren();
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn<() => void>();
      unobserve = vi.fn<() => void>();
      disconnect = vi.fn<() => void>();
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener: vi.fn<() => void>(),
    removeEventListener: vi.fn<() => void>(),
  }));
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn<() => void>(),
  });
}

export function closeWorld() {
  cleanup();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  forgetSupportWrites();
  toast.dismiss();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.useRealTimers();
  vi.unstubAllGlobals();
}
