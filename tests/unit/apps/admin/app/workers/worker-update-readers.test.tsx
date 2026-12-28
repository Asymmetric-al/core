// @vitest-environment jsdom
import {
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCProvider } from "@asym/lib/mission-control/context";
import { z } from "zod";

import type { UpdateReader } from "../../../../../../apps/admin/features/mission-control/workers/update-readers-api";
import { WorkerRecord } from "../../../../../../apps/admin/features/mission-control/workers/worker-record";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { updateReaderChangeSchema } from "../../../../../../packages/api/src/admin/workers/envelopes";

configure({ asyncUtilTimeout: 10_000 });

const WORKER = "00000000-0000-4000-8000-00000000c0c1";
const PATH = `/api/admin/workers/${WORKER}/update-readers`;
const HEADING = "Who can read partners-only updates";

const person = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const reader = (
  n: number,
  name: string,
  overrides: Partial<UpdateReader> = {},
): UpdateReader => ({
  donorId: person(n),
  name,
  state: "reads",
  hasSignIn: true,
  ...overrides,
});

type Reply = { status: number; body: unknown };

let capabilities: string[];
let client: QueryClient;
let readers: UpdateReader[];
let asked: URLSearchParams[];
let changes: z.infer<typeof updateReaderChangeSchema>[];
let failRead: boolean;
let pendingRead: Promise<Reply> | null;
let failWrite: Reply | null;
let withoutTie: number | null;

const PAGE = 2;

function listReply(query: URLSearchParams): Reply {
  if (failRead) {
    return { status: 500, body: { error: "Internal error" } };
  }

  const search = query.get("search")?.toLowerCase() ?? "";
  const start = Number(query.get("after") ?? 0);

  const found = readers.filter(({ name }) =>
    name.toLowerCase().includes(search),
  );

  return {
    status: 200,
    body: {
      readers: found.slice(start, start + PAGE),
      next: found.length > start + PAGE ? String(start + PAGE) : null,
    },
  };
}

function writeReply(body: unknown): Reply {
  const change = updateReaderChangeSchema.parse(body);
  changes.push(change);

  if (failWrite) {
    return failWrite;
  }

  const state: UpdateReader["state"] = change.removed ? "removed" : "reads";

  readers = readers
    .map((one) => (one.donorId === change.donorId ? { ...one, state } : one))
    .filter(
      (one) =>
        one.state === "removed" ||
        withoutTie === null ||
        one.donorId !== person(withoutTie),
    );

  return { status: 200, body: change };
}

beforeEach(() => {
  capabilities = ["updates.review"];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  readers = [
    reader(1, "Ada Giver"),
    reader(2, "Bo Follower", { state: "removed" }),
  ];
  asked = [];
  changes = [];
  failRead = false;
  pendingRead = null;
  failWrite = null;
  withoutTie = null;

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const url = new URL(path, "https://admin.example.test");
    let reply: Reply;

    if (url.pathname === "/api/auth/session") {
      reply = { status: 200, body: { user: null } };
    } else if (url.pathname !== PATH) {
      reply = {
        status: 200,
        body: {
          worker: {
            assignmentId: WORKER,
            partyId: person(90),
            displayName: "Worker Kestrel",
            publicAlias: null,
            securityLevel: "standard",
            securityLevelSource: "manual",
            doNotPublish: false,
            hasLegalIdentity: null,
            hasLogin: true,
            createdAt: "2026-11-26T00:00:00+00:00",
          },
        },
      };
    } else if (init?.method === "POST") {
      reply = writeReply(JSON.parse(z.string().parse(init.body)));
    } else {
      asked.push(url.searchParams);
      reply = pendingRead ? await pendingRead : listReply(url.searchParams);
    }

    return Response.json(reply.body, { status: reply.status });
  });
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
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show() {
  render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={{ role: "staff", user: null, tenant: null, capabilities }}
      >
        <PathParamsContext value={{ assignmentId: WORKER }}>
          <SearchParamsContext value={new URLSearchParams()}>
            <WorkerRecord />
          </SearchParamsContext>
        </PathParamsContext>
      </MCProvider>
    </QueryClientProvider>,
  );
}

const rows = async () => {
  const list = await screen.findByRole("list", { name: HEADING });

  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
};

const button = (name: string) => screen.findByRole("button", { name });

describe("AL-3534: who can read a worker's partners-only updates, on the worker's page", () => {
  it("announces the first load and shows decorative reader rows until the list arrives", async () => {
    const pending = Promise.withResolvers<Reply>();
    pendingRead = pending.promise;
    show();
    const region = await screen.findByRole("region", { name: HEADING });
    const list = within(region);

    expect(list.getByRole("status").textContent).toBe(
      "Loading who can read them…",
    );
    expect(list.queryByRole("list")).toBeNull();
    const placeholders = list.getAllByRole("listitem", { hidden: true });

    expect(placeholders.length).toBeGreaterThan(1);

    for (const row of placeholders) {
      expect(row.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
    }

    pending.resolve({ status: 200, body: { readers, next: null } });
    await expect(rows()).resolves.toHaveLength(2);
    expect(region.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(list.getByRole("status").textContent).toBe("2 people shown");
  });

  it("lists the people by name with a link to their record, says who was removed and who has no sign-in", async () => {
    readers = [
      reader(1, "Ada Giver", { hasSignIn: false }),
      reader(2, "Bo Follower", { state: "removed" }),
    ];
    show();

    await expect(rows()).resolves.toEqual([
      "Ada GiverNo sign-in yetRemove",
      "Bo FollowerRemovedLet back in",
    ]);
    expect(
      screen.getByRole("link", { name: "Ada Giver" }).getAttribute("href"),
    ).toBe(`/crm?donor=${person(1)}`);
    expect(screen.getByText("2 people shown")).toBeTruthy();
  });

  it("is only for staff who review updates", async () => {
    capabilities = ["web_studio.edit"];
    show();

    await screen.findByRole("heading", { name: "Worker Kestrel" });
    expect(screen.queryByRole("heading", { name: HEADING })).toBeNull();
    expect(asked).toEqual([]);
  });

  it("asks before it removes a person; Cancel changes nothing", async () => {
    show();
    const remove = await button("Remove Ada Giver");
    fireEvent.click(remove);

    const dialog = await screen.findByRole("alertdialog", {
      name: "Remove Ada Giver from Worker Kestrel’s partners-only updates?",
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(changes).toEqual([]);

    fireEvent.click(remove);
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Remove",
      }),
    );

    await button("Let back in Ada Giver");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(changes).toEqual([{ donorId: person(1), removed: true }]);
  });

  it("lets a person back in without a question", async () => {
    show();
    fireEvent.click(await button("Let back in Bo Follower"));

    await button("Remove Bo Follower");
    expect(changes).toEqual([{ donorId: person(2), removed: false }]);
  });

  it("moves the focus to the heading when the person let back in leaves the list", async () => {
    withoutTie = 2;
    show();
    const back = await button("Let back in Bo Follower");
    back.focus();
    fireEvent.click(back);

    await waitFor(() => expect(rows()).resolves.toHaveLength(1));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(HEADING),
    );
  });

  it("keeps the question open with the reason when a removal is refused", async () => {
    failWrite = { status: 403, body: { error: "Internal words" } };
    show();
    fireEvent.click(await button("Remove Ada Giver"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "This couldn’t be saved. Please try again.",
    );
    expect(readers[0]?.state).toBe("reads");
  });

  it("never says that a change without an answer was made, and reads the list again", async () => {
    failWrite = { status: 500, body: { error: "Internal error" } };
    show();
    await rows();
    const before = asked.length;
    fireEvent.click(await button("Remove Ada Giver"));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Remove",
      }),
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Core couldn’t confirm the change for Ada Giver. Check this list before you try again.",
    );
    expect(asked.length).toBeGreaterThan(before);
  });

  it("finds a person by name and says when nobody has it", async () => {
    show();
    await rows();
    const field = screen.getByRole("searchbox", { name: "Find a person" });
    fireEvent.change(field, { target: { value: " bo " } });
    await waitFor(() => expect(rows()).resolves.toHaveLength(1));
    expect(asked.at(-1)?.get("search")).toBe("bo");

    fireEvent.change(field, { target: { value: "nobody" } });
    await screen.findByText("Nobody in this list has that name.");
  });

  it("shows the next page below the first, with the focus on its first person", async () => {
    readers.push(reader(3, "Cy Giver"));
    show();
    fireEvent.click(await button("Show more"));

    await waitFor(() => expect(rows()).resolves.toHaveLength(3));
    expect(document.activeElement?.textContent).toContain("Cy Giver");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("offers another try when the list cannot be read, and says when nobody is in it", async () => {
    failRead = true;
    readers = [];
    show();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The people who can read them could not be loaded.",
    );

    failRead = false;
    fireEvent.click(await button("Try again"));
    await screen.findByText("Nobody is in this list yet.");
  });
});
