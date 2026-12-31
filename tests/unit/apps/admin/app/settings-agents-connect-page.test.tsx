// @vitest-environment jsdom
import type { Agent, ConnectionRequest } from "@asym/api/admin/agents/answers";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import ConnectPage from "../../../../../apps/admin/app/(app)/settings/agents/connect/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const leave = vi.fn<(address: string) => void>();

const REQUEST = "61000000-0000-4000-3000-000000000001";
const NORTH = "63000000-0000-4000-8000-000000000001";
const SOUTH = "63000000-0000-4000-8000-000000000002";
const CLIENT = "https://program.example/oauth/client.json";
const BACK = "https://program.example/callback?code=one&state=a+b";

const ASKED = `response_type=code&client_id=${encodeURIComponent(CLIENT)}&state=a+b%26c`;

const BOOKS: Agent = {
  id: "62000000-0000-4000-8000-000000000001",
  name: "Books",
  isActive: true,
  isOwn: true,
  ownerName: "Anna",
  rights: [
    { capability: "accounting.view", isOffered: true, isHeldByOwner: true },
  ],
  expiresAt: null,
  updatedAt: "2027-01-04T10:00:00+00:00",
  stoppedAt: null,
  stopCause: null,
};

const LETTERS = {
  ...BOOKS,
  id: "62000000-0000-4000-8000-000000000002",
  name: "Letters",
};

const OPEN: ConnectionRequest = {
  requestId: REQUEST,
  isOpen: true,
  expiresAt: "2099-01-04T10:10:00+00:00",
  program: { clientId: CLIENT, host: "program.example", name: "Program" },
  goesTo: { kind: "website", host: "program.example" },
  address: "give.example",
  capabilitiesAsked: ["accounting.view"],
  legalEntities: [{ id: NORTH, name: "North" }],
};

const BOTH_ENTITIES: ConnectionRequest = {
  ...OPEN,
  legalEntities: [...OPEN.legalEntities, { id: SOUTH, name: "South" }],
};

const sent = vi.fn<(path: string, body: unknown) => void>();

let request: ConnectionRequest | null = OPEN;
let agents: Agent[] = [];
let agentsUnavailable = false;
let rightsToGive: string[] = [];
let decide: () => Response = () => Response.json({ location: BACK });

const starts = () => sent.mock.calls.filter(([path]) => path.endsWith("start"));

const make = vi.fn<() => Response>(() =>
  Response.json({ agentId: agents[0]?.id, changed: true }),
);

function answer(url: string, init?: RequestInit) {
  if (url === "/api/auth/session") {
    return Response.json({
      user: { id: "staff", email: "staff@example.test" },
    });
  }

  if (init?.method !== "POST") {
    if (agentsUnavailable) {
      return new Response("", { status: 503 });
    }

    return Response.json({
      canConnect: true,
      programAddress: null,
      rightsToGive,
      agents,
      next: null,
    });
  }

  const path = url.replace("/api/admin/agents", "");
  sent(path, JSON.parse(z.string().parse(init.body)));

  if (path === "/connections/start") {
    return request === null
      ? new Response("", { status: 500 })
      : Response.json(request);
  }

  return path === "" ? make() : decide();
}

function show(
  query = `${ASKED}&core_request=${REQUEST}`,
  capabilities = ["people.manage_members", "accounting.view"],
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { staleTime: 60_000, refetchOnWindowFocus: false, retry: false },
    },
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => answer(url, init)),
  );

  render(
    <SearchParamsContext value={new URLSearchParams(query)}>
      <QueryClientProvider client={queryClient}>
        <MCProvider
          initialState={createMCBootstrapState({
            userId: "staff",
            tenant: { id: NORTH, name: "Hope Missions", slug: "hope" },
            tenantId: NORTH,
            email: "staff@example.test",
            role: "admin",
            capabilities,
          })}
        >
          <ConnectPage leave={leave} />
        </MCProvider>
      </QueryClientProvider>
    </SearchParamsContext>,
  );
}

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });

const radio = (name: string, checked: boolean) =>
  screen.getByRole("radio", { name, checked });

const consent = {
  requestId: REQUEST,
  agentId: BOOKS.id,
  legalEntityId: NORTH,
  capabilities: ["accounting.view"],
};

beforeEach(() => {
  request = OPEN;
  agents = [BOOKS];
  agentsUnavailable = false;
  rightsToGive = ["accounting.view"];
  decide = () => Response.json({ location: BACK });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test("says who asks, in the order a person can trust it, before anything is allowed", async () => {
  show();
  await screen.findByRole("button", { name: "Allow" });
  const program = screen.getByRole("region", { name: "The program" });
  const text = program.textContent ?? "";

  const places = [
    "program.example",
    "The name it gives itself, which Core can’t check",
    "Program",
    CLIENT,
    "To program.example.",
    "Hope Missions, give.example",
  ].map((part) => text.indexOf(part));

  expect(places).not.toContain(-1);
  expect(places).toEqual(places.toSorted((one, other) => one - other));
  expect(within(program).getByText("Program").tagName).toBe("BDI");

  for (const role of ["heading", "button"] as const) {
    for (const element of screen.getAllByRole(role)) {
      expect(element.textContent).not.toMatch(/\bProgram\b/);
    }
  }

  expect(sent.mock.calls).toEqual([
    ["/connections/start", { requestId: REQUEST, query: `?${ASKED}` }],
  ]);
  expect(leave).not.toHaveBeenCalled();
});

test("allows exactly what it showed, and goes back to the program", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
  await waitFor(() => expect(leave).toHaveBeenCalledExactlyOnceWith(BACK));
  expect(sent).toHaveBeenLastCalledWith("/connections/allow", consent);
  expect(screen.getByText("Allowed")).toBeTruthy();
  expect(document.body.innerHTML).not.toContain("code=one");
  fireEvent.click(button("Go back to the program"));
  expect(leave).toHaveBeenCalledTimes(2);
});

async function chooseLettersAndSouth() {
  agents = [BOOKS, LETTERS];
  request = BOTH_ENTITIES;
  show();
  await screen.findByRole("button", { name: "Allow" });
  expect(button("Allow").disabled).toBe(true);
  fireEvent.click(radio("Letters", false));
  expect(button("Allow").disabled).toBe(true);
  fireEvent.click(radio("South", false));
  expect(button("Allow").disabled).toBe(false);
}

test("lets the person choose between agents and between Legal Entities, and chooses for nobody", async () => {
  await chooseLettersAndSouth();
  expect(
    screen.getByRole("radiogroup", {
      name: "Which of your agents it works as",
    }),
  ).toBeTruthy();
  expect(
    screen.getByRole("radiogroup", { name: "Whose books it can read" }),
  ).toBeTruthy();
  fireEvent.click(button("Allow"));
  await waitFor(() =>
    expect(sent).toHaveBeenLastCalledWith("/connections/allow", {
      ...consent,
      agentId: LETTERS.id,
      legalEntityId: SOUTH,
    }),
  );
});

test("requires a new agent if the chosen one stops while the person is away", async () => {
  await chooseLettersAndSouth();
  agents = [BOOKS, { ...LETTERS, isActive: false }];
  window.dispatchEvent(new Event("visibilitychange"));
  await waitFor(() =>
    expect(screen.queryByRole("radio", { name: "Letters" })).toBeNull(),
  );
  expect(button("Allow").disabled).toBe(true);
  expect(radio("Books", false)).toBeTruthy();
  expect(radio("South", true)).toBeTruthy();

  agents = [{ ...BOOKS, name: "Books today" }];
  window.dispatchEvent(new Event("visibilitychange"));

  const books = await screen.findByRole("radio", {
    name: "Books today",
    checked: false,
  });

  expect(button("Allow").disabled).toBe(true);
  expect(starts()).toHaveLength(1);
  fireEvent.click(books);
  fireEvent.click(button("Allow"));
  await waitFor(() => expect(leave).toHaveBeenCalledExactlyOnceWith(BACK));
  expect(sent).toHaveBeenLastCalledWith("/connections/allow", {
    ...consent,
    legalEntityId: SOUTH,
  });
});

test("requires a new Legal Entity when a failed Allow reloads the books without the chosen one", async () => {
  await chooseLettersAndSouth();
  request = OPEN;
  decide = () => Response.json({ error: "Access changed." }, { status: 409 });
  fireEvent.click(button("Allow"));
  await screen.findByText("The program wasn’t allowed");
  expect(screen.queryByRole("radio", { name: "South" })).toBeNull();
  expect(button("Allow").disabled).toBe(true);
  expect(radio("North", false)).toBeTruthy();
  expect(radio("Letters", true)).toBeTruthy();
  expect(button("Refuse").disabled).toBe(false);

  request = BOTH_ENTITIES;
  fireEvent.click(button("Refuse"));
  await screen.findByText("This didn’t work");
  expect(starts()).toHaveLength(3);
  expect(radio("South", false)).toBeTruthy();
  expect(button("Allow").disabled).toBe(true);
  decide = () => Response.json({ location: BACK });
  fireEvent.click(radio("North", false));
  fireEvent.click(button("Allow"));
  await waitFor(() => expect(leave).toHaveBeenCalledExactlyOnceWith(BACK));
  expect(sent).toHaveBeenLastCalledWith("/connections/allow", {
    ...consent,
    agentId: LETTERS.id,
  });
});

test("keeps the surviving choice when reading the request fails and the person tries again", async () => {
  await chooseLettersAndSouth();
  request = null;
  decide = () => new Response("", { status: 500 });
  fireEvent.click(button("Allow"));
  const retry = await screen.findByRole("button", { name: "Try again" });
  request = OPEN;
  fireEvent.click(retry);
  await screen.findByRole("radio", { name: "North", checked: false });
  expect(screen.queryByRole("radio", { name: "South" })).toBeNull();
  expect(button("Allow").disabled).toBe(true);
  expect(radio("Letters", true)).toBeTruthy();

  decide = () => Response.json({ location: null });
  fireEvent.click(button("Refuse"));
  await screen.findByText("Refused");
  expect(sent).toHaveBeenLastCalledWith("/connections/refuse", {
    requestId: REQUEST,
  });
  expect(leave).not.toHaveBeenCalled();
});

test("refuses back to the program, or stays here when Core doesn't know where to go", async () => {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Refuse" }));
  await waitFor(() => expect(leave).toHaveBeenCalledWith(BACK));
  expect(sent).toHaveBeenLastCalledWith("/connections/refuse", {
    requestId: REQUEST,
  });
  cleanup();
  leave.mockClear();

  decide = () => Response.json({ location: null });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Refuse" }));
  await expect(screen.findByText("Refused")).resolves.toBeTruthy();
  expect(document.activeElement?.textContent).toMatch(/^Refused/);
  expect(leave).not.toHaveBeenCalled();
});

test("reads the request again when refusing it fails", async () => {
  decide = () => {
    request = { ...OPEN, isOpen: false };

    return new Response("", { status: 500 });
  };

  show();
  fireEvent.click(await screen.findByRole("button", { name: "Refuse" }));
  await expect(screen.findByText("This request is over")).resolves.toBeTruthy();
  expect(document.activeElement?.textContent).toMatch(/^This request is over/);
});

test("distinguishes the connection limit from the agent’s renewable rights", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2027, 0, 4, 12) });

  try {
    agents = [
      { ...BOOKS, expiresAt: new Date(2027, 0, 12, 15).toISOString() },
      { ...LETTERS, expiresAt: new Date(2027, 0, 13).toISOString() },
    ];
    show();
    fireEvent.click(await screen.findByRole("radio", { name: "Books" }));
    const rights = screen.getByRole("region", { name: "What it can do" });
    expect(rights.textContent).toContain("stay connected for up to 90 days");
    expect(rights.textContent).toContain(
      "only while you and the agent both have it",
    );
    expect(rights.textContent).toContain(
      "The agent’s current rights expire at 3:00 PM on January 12, 2027. Renewing them can extend the program’s access.",
    );
    expect(rights.textContent).not.toContain("at the latest");
    expect(rights.textContent).not.toContain("after January 12");
    expect(rights.textContent).toContain(
      "In Agents, open Programs and choose Disconnect",
    );

    fireEvent.click(screen.getByRole("radio", { name: "Letters" }));
    expect(rights.textContent).toContain(
      "The agent’s current rights expire at the end of January 12, 2027.",
    );
    expect(rights.textContent).not.toContain("3:00 PM");
    agents = [BOOKS, LETTERS];
    window.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(rights.textContent).not.toContain("January 12"));
    expect(rights.textContent).toContain("stay connected for up to 90 days");
    expect(rights.textContent).not.toContain("at the latest");
  } finally {
    vi.useRealTimers();
  }
});

test("shows what the person changed in the other tab when they come back", async () => {
  show();
  await screen.findByRole("button", { name: "Allow" });
  expect(screen.getAllByRole("radio")).toHaveLength(2);
  agents = [BOOKS, LETTERS];
  window.dispatchEvent(new Event("visibilitychange"));
  await expect(
    screen.findByRole("radio", { name: "Letters" }),
  ).resolves.toBeTruthy();
  expect(starts()).toHaveLength(1);
});

test("cannot allow a connection when the agent’s rights have expired", async () => {
  agents = [{ ...BOOKS, expiresAt: new Date(2001, 2, 26, 15).toISOString() }];
  show();
  await screen.findByRole("button", { name: "Change its rights" });
  expect(button("Allow").disabled).toBe(true);
  expect(button("Refuse").disabled).toBe(false);
  expect(screen.queryByText(/current rights expire/)).toBeNull();
});

test("goes nowhere when the answer names something else than a web address", async () => {
  decide = () =>
    Response.json({ location: ["javascript", "alert(1)"].join(":") });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
  await expect(
    screen.findByText("The program wasn’t allowed"),
  ).resolves.toBeTruthy();
  expect(leave).not.toHaveBeenCalled();
});

test("warns that a program on this computer gets the key", async () => {
  request = { ...OPEN, goesTo: { kind: "this_computer" } };
  show();
  await expect(
    screen.findByText(
      "To a program on this computer. Only continue if you just started it.",
    ),
  ).resolves.toBeTruthy();
});

test("says that Core's own command line has no address to go by", async () => {
  request = {
    ...OPEN,
    program: { clientId: "asym", host: "asym", name: "asym" },
    goesTo: { kind: "this_computer" },
  };
  show();
  await screen.findByRole("button", { name: "Allow" });
  const program = screen.getByRole("region", { name: "The program" });
  expect(program.textContent).toMatch(
    /^asymwants to connect\.What it isCore’s own command line\. It has no web address, so Core can’t check that it is the real one\.Where the key goes/,
  );
  expect(within(program).getAllByText("asym")).toHaveLength(1);
});

test("sends the person back to Allow once they confirmed who they are", async () => {
  decide = () =>
    Response.json(
      {
        error: "Confirm your identity to continue.",
        code: "FRESH_PROOF_REQUIRED",
      },
      { status: 403 },
    );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
  const note = await screen.findByRole("alert");
  expect(note.textContent).toBe(
    "Core needs your password firstWhen you have confirmed it, choose “Allow” again.",
  );
  decide = () => Response.json({ location: BACK });
  fireEvent.click(button("Allow"));
  await waitFor(() => expect(leave).toHaveBeenCalledExactlyOnceWith(BACK));
});

async function fillInFirstAgent() {
  agents = [];
  show();
  await expect(
    screen.findByRole("button", { name: "New agent" }),
  ).resolves.toBeTruthy();
  expect(button("Allow").disabled).toBe(true);
  fireEvent.click(button("New agent"));
  fireEvent.change(screen.getByLabelText(/^Name/), {
    target: { value: "Books" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Read accounting reports" }),
  );
  agents = [BOOKS];
}

test("makes the first agent here and keeps the request", async () => {
  await fillInFirstAgent();
  fireEvent.click(button("Make agent"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(button("Allow"));
  await waitFor(() =>
    expect(sent).toHaveBeenLastCalledWith("/connections/allow", consent),
  );
});

test("keeps the new agent draft and retry identity across a failed focus refresh", async () => {
  await fillInFirstAgent();
  fireEvent.change(screen.getByLabelText(/^Last day/), {
    target: { value: "2099-03-25" },
  });
  agents = [];
  make.mockReturnValueOnce(
    Response.json({ error: "Please try again." }, { status: 409 }),
  );
  fireEvent.click(button("Make agent"));
  await screen.findByText("Please try again.");
  const creations = () => sent.mock.calls.filter(([path]) => path === "");

  const first = z.looseObject({ agentId: z.uuid() }).parse(creations()[0]?.[1]);

  expect(first).toMatchObject({
    name: "Books",
    capabilities: ["accounting.view"],
    expiresAt: new Date(2099, 2, 26).toISOString(),
  });

  agentsUnavailable = true;
  window.dispatchEvent(new Event("visibilitychange"));
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(retry.closest("[inert]")).toBeNull();
  expect(screen.queryByRole("button", { name: "Make agent" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  expect(creations()).toHaveLength(1);

  agentsUnavailable = false;
  fireEvent.click(retry);
  const dialog = await screen.findByRole("dialog", { name: "New agent" });
  expect(within(dialog).getByLabelText<HTMLInputElement>(/^Name/).value).toBe(
    "Books",
  );
  expect(
    within(dialog).getByLabelText<HTMLInputElement>(/^Last day/).value,
  ).toBe("2099-03-25");
  expect(
    within(dialog).getByRole("checkbox", {
      name: "Read accounting reports",
      checked: true,
    }),
  ).toBeTruthy();
  agents = [BOOKS];
  fireEvent.click(button("Make agent"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(creations()).toEqual([
    ["", first],
    ["", first],
  ]);
  expect(button("Allow").disabled).toBe(false);
  expect(leave).not.toHaveBeenCalled();
});

test("restores an unsaved draft without a right withdrawn during the failed refresh", async () => {
  await fillInFirstAgent();
  agents = [];
  agentsUnavailable = true;
  window.dispatchEvent(new Event("visibilitychange"));
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByRole("dialog")).toBeNull();
  rightsToGive = [];
  agentsUnavailable = false;
  fireEvent.click(retry);
  const dialog = await screen.findByRole("dialog", { name: "New agent" });
  expect(within(dialog).queryByRole("checkbox")).toBeNull();
  expect(dialog.textContent).toContain(
    "Books can’t do anything until you give it a right.",
  );
  agents = [{ ...BOOKS, rights: [] }];
  fireEvent.click(button("Make agent"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent).toHaveBeenCalledWith(
    "",
    expect.objectContaining({ name: "Books", capabilities: [] }),
  );
  expect(button("Allow").disabled).toBe(true);
});

test("offers a retry when the new agent was saved but the list could not be read", async () => {
  await fillInFirstAgent();
  agentsUnavailable = true;
  fireEvent.click(button("Make agent"));

  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByRole("button", { name: "New agent" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  agentsUnavailable = false;
  fireEvent.click(retry);
  fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(sent).toHaveBeenLastCalledWith("/connections/allow", consent),
  );
  expect(sent.mock.calls.filter(([path]) => path === "")).toHaveLength(1);
});

test("blocks stale consent on a failed refresh and keeps both choices on retry", async () => {
  await chooseLettersAndSouth();
  agentsUnavailable = true;
  window.dispatchEvent(new Event("visibilitychange"));

  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  agentsUnavailable = false;
  fireEvent.click(retry);
  await screen.findByRole("radio", { name: "Letters", checked: true });
  expect(radio("South", true)).toBeTruthy();
  expect(button("Allow").disabled).toBe(false);
  expect(leave).not.toHaveBeenCalled();
});

test("allows nothing when the agent can use none of the rights asked for", async () => {
  agents = [
    {
      ...BOOKS,
      rights: [
        {
          capability: "accounting.view",
          isOffered: true,
          isHeldByOwner: false,
        },
      ],
    },
  ];
  show();
  await expect(
    screen.findByText("Books can’t use any right this program asks for."),
  ).resolves.toBeTruthy();
  expect(button("Allow").disabled).toBe(true);
  fireEvent.click(button("Change its rights"));
  expect(screen.getByRole("dialog", { name: "Rights of Books" })).toBeTruthy();

  decide = () => {
    agents = [LETTERS];

    return Response.json(
      { error: "This isn't here any more. Load the page again." },
      { status: 404 },
    );
  };

  fireEvent.click(button("Save rights"));
  await expect(
    screen.findByText("This isn't here any more. Load the page again."),
  ).resolves.toBeTruthy();
  expect(screen.getByRole("dialog", { name: "Rights of Books" })).toBeTruthy();
  fireEvent.click(button("Cancel"));
  await expect(
    screen.findByRole("radio", { name: "Letters", checked: false }),
  ).resolves.toBeTruthy();
  expect(button("Allow").disabled).toBe(true);
});

test("offers only the person's own agents that still work", async () => {
  agents = [
    BOOKS,
    { ...LETTERS, isOwn: false },
    { ...LETTERS, id: NORTH, name: "Old", isActive: false },
  ];
  show();
  await expect(screen.findAllByRole("radio")).resolves.toHaveLength(2);
  expect(screen.getByRole("radio", { name: "Books" })).toBeTruthy();
});

test("says why, and reads the request again, when Core refuses or the answer is lost", async () => {
  decide = () =>
    Response.json(
      {
        error: "What this agent can use has changed. Look at its rights again.",
      },
      { status: 409 },
    );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Allow" }));
  await expect(
    screen.findByText(
      "What this agent can use has changed. Look at its rights again.",
    ),
  ).resolves.toBeTruthy();
  await waitFor(() => expect(starts()).toHaveLength(2));

  decide = () => {
    request = { ...OPEN, isOpen: false };

    return new Response("", { status: 500 });
  };

  fireEvent.click(button("Allow"));
  await expect(screen.findByText("This request is over")).resolves.toBeTruthy();
  expect(leave).not.toHaveBeenCalled();
});

test("asks nothing of Core for an incomplete link or for staff who can't allow", async () => {
  show(ASKED);
  expect(screen.getByText("This link isn’t complete")).toBeTruthy();
  cleanup();
  show(undefined, ["accounting.view"]);
  expect(
    screen.getByText("Only an administrator can connect a program"),
  ).toBeTruthy();
  expect(sent).not.toHaveBeenCalled();
});
