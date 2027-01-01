// @vitest-environment jsdom
import type {
  Agent,
  AgentConnection,
  ProgramAddress,
} from "@asym/api/admin/agents/answers";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { hasOwnWords } from "../../../../../apps/admin/app/(app)/settings/agents/agent-text";
import { connectionsKey } from "../../../../../apps/admin/app/(app)/settings/agents/agents-api";
import AgentsPage from "../../../../../apps/admin/app/(app)/settings/agents/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { AGENT_CAPABILITIES } from "@asym/auth/capabilities";
import { getQueryClient } from "@asym/database/providers";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const BOOKS: Agent = {
  id: "62000000-0000-4000-8000-000000000001",
  name: "Books",
  isActive: true,
  isOwn: true,
  ownerName: "Anna",
  rights: [
    { capability: "accounting.view", isOffered: true, isHeldByOwner: true },
  ],
  expiresAt: new Date(2099, 2, 26).toISOString(),
  updatedAt: "2027-01-04T10:00:00.123456+00:00",
  stoppedAt: null,
  stopCause: null,
};

const BENS: Agent = {
  ...BOOKS,
  id: "62000000-0000-4000-8000-000000000002",
  name: "Letters",
  isOwn: false,
  ownerName: "Ben",
  rights: [
    { capability: "accounting.view", isOffered: true, isHeldByOwner: false },
  ],
};

const OLD: Agent = {
  ...BOOKS,
  id: "62000000-0000-4000-8000-000000000003",
  name: "Old",
  isActive: false,
  stoppedAt: "2027-01-05T10:00:00+00:00",
  stopCause: "owner_changed",
};

const PROGRAM: AgentConnection = {
  id: "64000000-0000-4000-8000-000000000001",
  clientId: "https://program.example/oauth/client.json",
  programHost: "program.example",
  programName: "Program",
  legalEntityName: "North",
  capabilities: ["accounting.view"],
  allowedBy: "Anna",
  connectedAt: "2027-01-04T10:00:00+00:00",
  expiresAt: "2027-04-04T10:00:00+00:00",
  refreshedAt: null,
  endedAt: null,
  endCause: null,
};

const ADDRESS = "https://give.sample-mission.org/api/mcp";

const made = z.looseObject({ agentId: z.uuid() });

const sent = vi.fn<(path: string, body: unknown) => void>();

const SAVED = () =>
  Response.json({ agentId: BOOKS.id, changed: true, stopped: 2 });

let reply: (path: string) => Response = SAVED;

let agents: Agent[] = [];
let connections: AgentConnection[] = [];
let connectionFailure: number | null = null;
let hasMore = false;
let canConnect = true;
let programAddress: ProgramAddress | null = null;
let rightsToGive: string[] = [];
let readable = true;

function answer(url: string, init?: RequestInit) {
  if (url === "/api/auth/session") {
    return Response.json({
      user: { id: "staff", email: "staff@example.test" },
    });
  }

  const path = url.replace("/api/admin/agents", "");

  if (init?.method === "POST") {
    sent(path, JSON.parse(z.string().parse(init.body)));

    return reply(path);
  }

  if (!readable) {
    return new Response("", { status: 503 });
  }

  if (path.startsWith("/connections")) {
    return connectionFailure === null
      ? Response.json({ connections, hasMore })
      : new Response("", { status: connectionFailure });
  }

  return Response.json({
    canConnect,
    programAddress,
    rightsToGive,
    agents: path === "" ? agents : [OLD],
    next: path === "" && agents.length === 50 ? "stopped~1~2" : null,
  });
}

function show(
  capabilities = ["people.manage_members", "accounting.view"],
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => answer(url, init)),
  );

  render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: "staff",
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: "staff@example.test",
          role: "admin",
          capabilities,
        })}
      >
        <AgentsPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });

async function openBooksRights() {
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Change rights of Books" }),
  );
}

async function openBooksPrograms() {
  const client = getQueryClient();
  show(undefined, client);
  fireEvent.click(
    await screen.findByRole("button", { name: "Programs of Books" }),
  );

  return client;
}

const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  agents = [BOOKS, BENS, OLD];
  connections = [PROGRAM];
  connectionFailure = null;
  hasMore = false;
  canConnect = true;
  programAddress = { state: "live", address: ADDRESS };
  rightsToGive = ["accounting.view"];
  readable = true;
  reply = SAVED;
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("shows whose agent it is, what it can do, until when, and what is not usable now", async () => {
  show();
  const books = await screen.findByRole("listitem", { name: "Books" });
  expect(books.textContent).toContain("Works for you.");
  expect(books.textContent).toContain("Read accounting reports");
  expect(books.textContent).toContain("Until the end of March 25, 2099.");

  const letters = screen.getByRole("listitem", { name: "Letters" });
  expect(letters.textContent).toContain("Works for Ben.");
  expect(letters.textContent).toContain(
    "not usable now: Ben doesn’t have this right any more.",
  );
  expect(
    within(letters).queryByRole("button", { name: /Change rights/ }),
  ).toBeNull();
  expect(
    within(letters).getByRole("button", { name: "Stop Letters" }),
  ).toBeTruthy();

  const old = screen.getByRole("listitem", { name: "Old" });
  expect(old.textContent).toContain(
    "Stopped because its owner’s role changed, ",
  );
  expect(within(old).queryByRole("button", { name: /Stop/ })).toBeNull();
});

test("makes an agent with the rights a person ticks, for 90 days unless they say otherwise", async () => {
  agents = [];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "New agent" }));
  fireEvent.click(button("Make agent"));
  expect(screen.getByText("Give the agent a name.")).toBeTruthy();
  expect(sent).not.toHaveBeenCalled();

  type(/^Name/, "Reports");
  expect(
    screen.getByText("Reports can’t do anything until you give it a right."),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Read accounting reports" }),
  );
  expect(
    screen.getByText(
      /^Reports can read the accounting reports you can read, until the end of /,
    ),
  ).toBeTruthy();
  type(/^Last day/, "2001-01-01");
  fireEvent.click(button("Make agent"));
  expect(screen.getByText(/^Choose a complete date, today or/)).toBeTruthy();
  expect(sent).not.toHaveBeenCalled();
  type(/^Last day/, "2099-03-25");
  fireEvent.click(button("Make agent"));

  await waitFor(() => expect(sent).toHaveBeenCalledOnce());

  const [path, body] = sent.mock.calls[0] ?? [];
  const { agentId, ...given } = made.parse(body);
  expect(path).toBe("");
  expect(agentId).not.toBe(BOOKS.id);
  expect(given).toEqual({
    name: "Reports",
    capabilities: ["accounting.view"],
    expiresAt: new Date(2099, 2, 26).toISOString(),
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("keeps the same agent when a person has to confirm who they are first", async () => {
  reply = () =>
    Response.json(
      { error: "Confirm your identity.", code: "FRESH_PROOF_REQUIRED" },
      { status: 403 },
    );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "New agent" }));
  type(/^Name/, "Reports");
  fireEvent.click(button("Make agent"));
  await expect(
    screen.findByText("When you have confirmed it, choose “Make agent” again."),
  ).resolves.toBeTruthy();
  reply = SAVED;
  fireEvent.click(button("Make agent"));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
  const [first, second] = sent.mock.calls;
  expect(second).toEqual(first);
});

test("shows the local expiry time in the list and while editing the original last day", async () => {
  agents = [
    { ...BOOKS, expiresAt: new Date(2099, 2, 26, 15).toISOString() },
    { ...BENS, expiresAt: new Date(2001, 2, 26, 15).toISOString() },
  ];
  show();
  const books = await screen.findByRole("listitem", { name: "Books" });
  expect(books.textContent).toContain("Until 3:00 PM on March 26, 2099.");
  expect(
    screen.getByRole("listitem", { name: "Letters" }).textContent,
  ).toContain("Its rights ended at 3:00 PM on March 26, 2001.");
  fireEvent.click(button("Change rights of Books"));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("until 3:00 PM on March 26, 2099.");
  expect(dialog.textContent).not.toContain("After this day");
  type(/^Last day/, "2099-03-27");
  expect(dialog.textContent).toContain("until the end of March 27, 2099.");
  type(/^Last day/, "2099-03-26");
  expect(dialog.textContent).toContain("until 3:00 PM on March 26, 2099.");
});

test("keeps the exact expiry when replacing a right without changing the last day", async () => {
  const expiresAt = "2099-03-26T10:15:42.123456+05:30";
  agents = [
    {
      ...BOOKS,
      expiresAt,
      rights: [
        { capability: "retired.view", isOffered: false, isHeldByOwner: false },
      ],
    },
  ];
  await openBooksRights();
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Read accounting reports" }),
  );

  const localTime = new Intl.DateTimeFormat(undefined, {
    timeStyle: "medium",
  }).format(new Date("2099-03-26T04:45:42Z"));

  expect(screen.getByRole("dialog").textContent).toContain(
    `until ${localTime} on`,
  );
  fireEvent.click(button("Save rights"));

  await waitFor(() => expect(sent).toHaveBeenCalledOnce());
  expect(sent).toHaveBeenCalledWith("/rights", {
    agentId: BOOKS.id,
    capabilities: ["accounting.view"],
    expiresAt,
    updatedAt: BOOKS.updatedAt,
  });
});

test("does not count a fraction of a second after midnight as the previous day", async () => {
  const expiresAt = new Date(2099, 2, 26)
    .toISOString()
    .replace(".000Z", ".000001Z");

  agents = [{ ...BOOKS, expiresAt }];
  await openBooksRights();
  expect(screen.getByLabelText<HTMLInputElement>(/^Last day/).value).toBe(
    "2099-03-26",
  );
  expect(screen.getByRole("dialog").textContent).toContain(
    "until 12:00 AM on March 26, 2099.",
  );
  fireEvent.click(button("Save rights"));
  await waitFor(() => expect(sent).toHaveBeenCalledOnce());
  expect(sent.mock.lastCall?.[1]).toMatchObject({ expiresAt });
});

test.each([
  ["2099-03-26", new Date(2099, 2, 26, 15)],
  ["2099-03-27", new Date(2099, 2, 28)],
] as const)(
  "uses the next local midnight only for a different last day when entering %s",
  async (day, expected) => {
    agents = [{ ...BOOKS, expiresAt: new Date(2099, 2, 26, 15).toISOString() }];
    await openBooksRights();
    type(/^Last day/, "");
    type(/^Last day/, day);
    fireEvent.click(button("Save rights"));

    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(sent.mock.lastCall?.[1]).toMatchObject({
      expiresAt: expected.toISOString(),
    });
  },
);

test.each([
  {
    state: "expired rights",
    agent: { ...BOOKS, expiresAt: "2001-01-01T00:00:00Z" },
    day: "2027-04-01",
  },
  {
    state: "no rights",
    agent: { ...BOOKS, rights: [], expiresAt: null },
    day: "2027-04-01",
  },
  {
    state: "rights with no end",
    agent: { ...BOOKS, expiresAt: null },
    day: "",
  },
])("shows the right default last day for $state", async ({ agent, day }) => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 1, 12) });

  try {
    agents = [agent];
    await openBooksRights();
    expect(screen.getByLabelText<HTMLInputElement>(/^Last day/).value).toBe(
      day,
    );
  } finally {
    vi.useRealTimers();
  }
});

test("changes the rights of one's own agent against the version it showed", async () => {
  reply = () => {
    agents = [{ ...BOOKS, rights: [], expiresAt: null }];

    return SAVED();
  };

  await openBooksRights();

  const right = screen.getByRole("checkbox", {
    name: "Read accounting reports",
  });

  expect(right.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(right);
  type(/^Last day/, "");
  fireEvent.click(button("Save rights"));
  await waitFor(() => expect(sent).toHaveBeenCalledOnce());
  expect(sent).toHaveBeenCalledWith("/rights", {
    agentId: BOOKS.id,
    capabilities: [],
    expiresAt: null,
    updatedAt: BOOKS.updatedAt,
  });
  await expect(
    screen.findByText("No rights. It can’t do anything."),
  ).resolves.toBeTruthy();
});

test("reads the agents again when a change of rights is refused, and lets the person look before the next try", async () => {
  const NEWER = "2027-01-04T11:00:00+00:00";

  reply = () => {
    agents = [{ ...BOOKS, rights: [], updatedAt: NEWER }];

    return Response.json(
      { error: "This agent was changed in the meantime. Look at it again." },
      { status: 409 },
    );
  };

  await openBooksRights();
  fireEvent.click(button("Save rights"));
  await expect(
    screen.findByText(
      "This agent was changed in the meantime. Look at it again.",
    ),
  ).resolves.toBeTruthy();
  fireEvent.click(button("Cancel"));
  await expect(
    screen.findByText("No rights. It can’t do anything."),
  ).resolves.toBeTruthy();

  reply = SAVED;
  fireEvent.click(button("Change rights of Books"));
  expect(
    screen
      .getByRole("checkbox", { name: "Read accounting reports" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  fireEvent.click(button("Save rights"));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
  expect(sent.mock.lastCall?.[1]).toMatchObject({ updatedAt: NEWER });
});

test("refuses an unrepresentable last day instead of removing the expiry", async () => {
  await openBooksRights();
  const lastDay = screen.getByLabelText<HTMLInputElement>(/^Last day/);
  type(/^Last day/, "20277-01-01");
  expect(lastDay.value).toBe("20277-01-01");
  expect(lastDay.validity.badInput).toBe(false);
  fireEvent.click(button("Save rights"));
  expect(screen.getByText(/^Choose a complete date/)).toBeTruthy();
  expect(document.activeElement).toBe(lastDay);
  expect(sent).not.toHaveBeenCalled();

  type(/^Last day/, "2099-03-26");
  fireEvent.click(button("Save rights"));
  await waitFor(() => expect(sent).toHaveBeenCalledOnce());
  expect(sent.mock.lastCall?.[1]).toMatchObject({
    expiresAt: new Date(2099, 2, 27).toISOString(),
  });
});

test("never takes half a date for no end", async () => {
  await openBooksRights();

  const lastDay = screen.getByLabelText<HTMLInputElement>(/^Last day/);
  const half = vi.spyOn(lastDay.validity, "badInput", "get");
  half.mockReturnValue(true);
  type(/^Last day/, "");
  expect(screen.getByText(/^Choose a complete date/)).toBeTruthy();
  expect(screen.queryByText(/until you stop it/)).toBeNull();
  fireEvent.click(button("Save rights"));
  expect(document.activeElement).toBe(lastDay);
  expect(sent).not.toHaveBeenCalled();

  half.mockReturnValue(false);
  fireEvent.blur(lastDay);
  expect(screen.getByText(/, until you stop it\.$/)).toBeTruthy();
  fireEvent.click(button("Save rights"));
  await waitFor(() => expect(sent).toHaveBeenCalledOnce());
  expect(sent.mock.lastCall?.[1]).toMatchObject({ expiresAt: null });
});

test("offers no right the person doesn't have", async () => {
  rightsToGive = [];
  show();
  fireEvent.click(await screen.findByRole("button", { name: "New agent" }));
  expect(
    screen.getByText("You don’t have a right that agents can have."),
  ).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("stops one agent, or every one, only after the person confirmed", async () => {
  reply = (path) => {
    const stops = path === "/stop" ? [BOOKS.id] : [BOOKS.id, BENS.id];

    agents = [BOOKS, BENS, OLD].map((agent) => ({
      ...agent,
      isActive: agent.isActive && !stops.includes(agent.id),
    }));

    return SAVED();
  };

  show();
  fireEvent.click(await screen.findByRole("button", { name: "Stop Books" }));
  const one = screen.getByRole("alertdialog", { name: "Stop Books?" });
  expect(sent).not.toHaveBeenCalled();
  fireEvent.click(within(one).getByRole("button", { name: "Stop agent" }));
  await waitFor(() =>
    expect(sent).toHaveBeenCalledWith("/stop", {
      agentId: BOOKS.id,
      reason: null,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  fireEvent.click(button("Stop all agents"));
  const all = screen.getByRole("alertdialog", { name: "Stop the one agent?" });
  fireEvent.click(within(all).getByRole("button", { name: "Stop all agents" }));
  await waitFor(() =>
    expect(sent).toHaveBeenCalledWith("/stop-all", { reason: null }),
  );
  await expect(screen.findByText("No agent works now")).resolves.toBeTruthy();
});

test("keeps the question open and says why when stopping fails", async () => {
  reply = () =>
    Response.json(
      { error: "Something else is changing this right now. Try again." },
      { status: 409 },
    );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Stop Books" }));
  fireEvent.click(button("Stop agent"));
  await expect(
    screen.findByText("Something else is changing this right now. Try again."),
  ).resolves.toBeTruthy();
  expect(screen.getByRole("alertdialog")).toBeTruthy();
});

test("shows an agent's programs by their host first, and disconnects one or all of a program", async () => {
  connections = [
    PROGRAM,
    {
      ...PROGRAM,
      id: BENS.id,
      endedAt: PROGRAM.connectedAt,
      endCause: "reuse",
    },
  ];
  reply = (path) =>
    Response.json(
      path === "/programs/end"
        ? { connections: 2, codes: 0 }
        : { changed: true, endedAt: null, endCause: "person" },
    );
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Programs of Books" }),
  );

  const programs = await screen.findByRole("list", {
    name: "Programs of Books",
  });

  const [live, ended] = within(programs).getAllByRole("listitem");
  expect(live?.textContent).toMatch(
    /^program\.exampleThe name it gives itself, which Core can’t check:Program/,
  );
  expect(live?.textContent).toContain(PROGRAM.clientId);
  expect(live?.querySelector("bdi")?.textContent).toBe("Program");
  expect(ended?.textContent).toContain("which can mean it was stolen");
  expect(ended?.querySelector("button")).toBeNull();

  fireEvent.click(button("Disconnect program.example"));
  expect(screen.getByRole("alertdialog").textContent).toContain(
    "This program can’t read anything new through this connection after this. It may still have what it already read. To end all its connections, use Disconnect everywhere.",
  );
  fireEvent.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Disconnect",
    }),
  );
  await waitFor(() =>
    expect(sent).toHaveBeenCalledWith("/connections/end", {
      connectionId: PROGRAM.id,
    }),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(button("Disconnect everywhere: program.example"));
  expect(screen.getByRole("alertdialog").textContent).toContain(
    "This program can’t read anything new after this, unless someone connects it again. It may still have what it already read.",
  );
  fireEvent.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Disconnect everywhere",
    }),
  );
  await waitFor(() =>
    expect(sent).toHaveBeenCalledWith("/programs/end", {
      clientId: PROGRAM.clientId,
    }),
  );
});

test("says which address to enter in a program, and copies it", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  show();
  await expect(screen.findByText(ADDRESS)).resolves.toBeTruthy();
  fireEvent.click(button("Copy address"));
  await expect(
    screen.findByRole("button", { name: "Copied" }),
  ).resolves.toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(ADDRESS);
});

test("doesn't call a new address copied when the one before it was", async () => {
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn(async () => {}) },
  });
  const client = getQueryClient();
  show(undefined, client);
  fireEvent.click(await screen.findByRole("button", { name: "Copy address" }));
  await screen.findByRole("button", { name: "Copied" });

  const next = "https://new.example/api/mcp";
  programAddress = { state: "live", address: next };
  await client.invalidateQueries();
  await expect(screen.findByText(next)).resolves.toBeTruthy();
  expect(button("Copy address")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
});

test("asks the person to select the address when it can't be copied", async () => {
  vi.stubGlobal("navigator", {
    clipboard: { writeText: () => Promise.reject(new Error("denied")) },
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Copy address" }));
  await expect(
    screen.findByText("Select the address and copy it yourself."),
  ).resolves.toBeTruthy();
});

test("says what is missing while the organization has no website", async () => {
  programAddress = { state: "none" };
  show();
  await expect(
    screen.findByText("Programs need your own website address"),
  ).resolves.toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Go to Sites" }).getAttribute("href"),
  ).toContain("/settings/sites");
  expect(button("New agent")).toBeTruthy();
});

test("doesn't say that a website is missing when it couldn't be read", async () => {
  programAddress = { state: "unread" };
  show();
  await expect(
    screen.findByText("Core couldn’t read your website’s address"),
  ).resolves.toBeTruthy();
  expect(
    screen.queryByText("Programs need your own website address"),
  ).toBeNull();
});

test("marks partial history only when the server says it left connections out", async () => {
  connections = [
    PROGRAM,
    ...Array.from({ length: 99 }, (_, index) => ({
      ...PROGRAM,
      id: `64000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
      endedAt: PROGRAM.connectedAt,
      endCause: "person",
    })),
  ];
  const client = await openBooksPrograms();
  await screen.findByRole("list", { name: "Programs of Books" });
  expect(screen.queryByRole("note")).toBeNull();

  hasMore = true;
  await client.invalidateQueries();
  const note = await screen.findByRole("note");
  expect(note.textContent).toBe(
    "Showing 100 connections, with active ones first. Some connections that ended in the last 90 days aren’t shown.",
  );
  expect(button("Disconnect program.example")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

  connectionFailure = 503;
  await client.invalidateQueries();
  await screen.findByText("The programs didn’t load");
  expect(screen.queryByRole("note")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Disconnect/ })).toBeNull();
});

test("withdraws program details and controls when a reload is refused, then shows only the new result", async () => {
  const client = await openBooksPrograms();
  await screen.findByRole("button", { name: "Disconnect program.example" });
  expect(client.getQueryData(connectionsKey(BOOKS.id))).toMatchObject({
    connections: [PROGRAM],
  });

  connectionFailure = 403;
  await client.invalidateQueries();
  await screen.findByText("The programs didn’t load");
  expect(screen.queryByText(PROGRAM.clientId)).toBeNull();
  expect(screen.queryByRole("list", { name: "Programs of Books" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Disconnect/ })).toBeNull();
  expect(client.getQueryData(connectionsKey(BOOKS.id))).toBeUndefined();
  expect(
    screen.queryByText("No program is connected to this agent."),
  ).toBeNull();

  connectionFailure = null;
  connections = [];
  fireEvent.click(button("Try again"));
  await expect(
    screen.findByText("No program is connected to this agent."),
  ).resolves.toBeTruthy();
  expect(screen.queryByText("The programs didn’t load")).toBeNull();
  expect(screen.queryByText(PROGRAM.clientId)).toBeNull();
});

test("closes an open disconnect question when the program list is refused", async () => {
  const client = await openBooksPrograms();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Disconnect everywhere: program.example",
    }),
  );
  expect(
    screen.getByRole("alertdialog", {
      name: "Disconnect program.example everywhere?",
    }),
  ).toBeTruthy();

  connectionFailure = 403;
  await client.invalidateQueries();
  await screen.findByText("The programs didn’t load");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText(/program\.example/)).toBeNull();
  expect(sent).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(document.activeElement).toBe(button("Programs of Books")),
  );

  connectionFailure = null;
  fireEvent.click(button("Try again"));
  await screen.findByRole("button", { name: "Disconnect program.example" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("withdraws a previous empty result when the programs fail to reload", async () => {
  connections = [];
  const client = await openBooksPrograms();
  await screen.findByText("No program is connected to this agent.");

  connectionFailure = 503;
  await client.invalidateQueries();
  await screen.findByText("The programs didn’t load");
  expect(
    screen.queryByText("No program is connected to this agent."),
  ).toBeNull();
  expect(button("Try again")).toBeTruthy();
});

test("says that Core's own command line has no address to go by", async () => {
  connections = [
    {
      ...PROGRAM,
      clientId: "asym",
      programHost: "asym",
      programName: "asym",
    },
  ];
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Programs of Books" }),
  );

  const programs = await screen.findByRole("list", {
    name: "Programs of Books",
  });

  expect(programs.textContent).toMatch(
    /^asymCore’s own command line\. It has no web address, so Core can’t check that it is the real one\.Read accounting reports/,
  );
});

test("while connecting is off it makes no agent, and still stops what is there", async () => {
  canConnect = false;
  programAddress = null;
  show();
  await expect(
    screen.findByText("Connecting programs is switched off"),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("button", { name: "New agent" })).toBeNull();
  expect(button("Stop Books")).toBeTruthy();
  expect(button("Stop all agents")).toBeTruthy();
});

test("says that the organization has all the agents it can have", async () => {
  agents = Array.from({ length: 50 }, (_, index) => ({
    ...BOOKS,
    id: `62000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
    name: `Agent ${index}`,
  }));
  show();
  await expect(
    screen.findByText("Your organization has 50 agents"),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("button", { name: "New agent" })).toBeNull();
  fireEvent.click(button("Show more"));
  await expect(
    screen.findByRole("listitem", { name: "Old" }),
  ).resolves.toBeTruthy();
});

test("tells apart none yet, none working, a failed read and somebody who may not see it", async () => {
  agents = [];
  show();
  await expect(screen.findByText("No agents yet")).resolves.toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop all agents" })).toBeNull();
  cleanup();

  agents = [OLD];
  show();
  await expect(screen.findByText("No agent works now")).resolves.toBeTruthy();
  cleanup();

  readable = false;
  show();
  await expect(
    screen.findByText("The agents didn’t load"),
  ).resolves.toBeTruthy();
  readable = true;
  fireEvent.click(button("Try again"));
  await expect(screen.findByText("No agent works now")).resolves.toBeTruthy();
  cleanup();

  show(["accounting.view"]);
  expect(
    screen.getByText("Only an administrator can manage agents"),
  ).toBeTruthy();
  expect(fetch).not.toHaveBeenCalledWith(
    "/api/admin/agents",
    expect.anything(),
  );
});

test.each(AGENT_CAPABILITIES)(
  "says in its own words what %s lets an agent do",
  (capability) => {
    expect(hasOwnWords(capability)).toBe(true);
  },
);
