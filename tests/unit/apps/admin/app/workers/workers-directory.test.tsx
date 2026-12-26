// @vitest-environment jsdom
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { MCProvider } from "@asym/lib/mission-control/context";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { READ_FAILED_TOO } from "../../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { WorkersDirectory } from "../../../../../../apps/admin/features/mission-control/workers/workers-directory";
import type { Worker } from "../../../../../../apps/admin/features/mission-control/workers/workers-api";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const caps: string[] = [];

const state = { search: "", caps };

const ORGANIZATION = "00000000-0000-4000-8000-0000000000f1";

function worker(id: string, overrides: Partial<Worker> = {}): Worker {
  return {
    assignmentId: id,
    partyId: `${id.slice(0, -4)}d0d1`,
    displayName: `Worker ${id.slice(-4)}`,
    publicAlias: null,
    securityLevel: "standard",
    securityLevelSource: "manual",
    doNotPublish: false,
    hasLegalIdentity: null,
    hasLogin: false,
    createdAt: "2026-11-26T00:00:00+00:00",
    ...overrides,
  };
}

const A = "00000000-0000-4000-8000-00000000aaaa";

const ENTITY_ONE = {
  id: "00000000-0000-4000-8000-0000000000e1",
  name: "Give Hope US",
};

const ENTITY_TWO = {
  id: "00000000-0000-4000-8000-0000000000e2",
  name: "Give Hope UK",
};

const B = "00000000-0000-4000-8000-00000000bbbb";

type WorkerReply = ReturnType<typeof reply>;

const fetchMock =
  vi.fn<(url: string, init?: RequestInit) => Promise<WorkerReply>>();

const staff = { id: "staff-user", email: "staff@example.test" };
let client: QueryClient;

function reply(status: number, body: unknown) {
  return { ok: status < 300, status, json: async () => body };
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.search = "";
  state.caps = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/api/auth/session"
      ? Promise.resolve(Response.json({ user: staff }))
      : fetchMock(url, init),
  );
  fetchMock.mockReset();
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
    addListener() {},
    removeListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: staff.id,
          email: staff.email,
          tenantId: ORGANIZATION,
          role: "staff",
          capabilities: state.caps,
          tenant: { id: ORGANIZATION, name: "Give Hope", slug: "give-hope" },
        })}
      >
        <SearchParamsContext value={new URLSearchParams(state.search)}>
          <WorkersDirectory />
        </SearchParamsContext>
      </MCProvider>
    </QueryClientProvider>,
  );
}

describe("AL-2678 r2b1: the workers' directory", () => {
  it("lists each worker with the alias beneath, the level as text, Do not publish, and Security level unreviewed only for an unreviewed worker; each name opens its record by id", async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        workers: [
          worker(A, {
            securityLevelSource: "unreviewed_default",
            hasLogin: true,
          }),
          worker(B, {
            securityLevel: "restricted",
            publicAlias: "Birch",
            doNotPublish: true,
          }),
        ],
      }),
    );
    show();
    const table = await screen.findByRole("table", { name: "Workers" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const row = rows[0];
    assert.isDefined(row);
    expect(within(row).getByText("Security level unreviewed")).toBeTruthy();
    const row1 = rows[0];
    assert.isDefined(row1);
    expect(within(row1).getByText("Standard")).toBeTruthy();
    const row2 = rows[0];
    assert.isDefined(row2);
    expect(within(row2).getByText("Linked")).toBeTruthy();
    const row3 = rows[1];
    assert.isDefined(row3);
    expect(within(row3).queryByText("Security level unreviewed")).toBeNull();
    const row4 = rows[1];
    assert.isDefined(row4);
    expect(within(row4).getByText("Restricted")).toBeTruthy();
    const row5 = rows[1];
    assert.isDefined(row5);
    expect(within(row5).getByText("Do not publish")).toBeTruthy();
    const row6 = rows[1];
    assert.isDefined(row6);
    expect(within(row6).getByText("Alias: Birch")).toBeTruthy();
    const row7 = rows[1];
    assert.isDefined(row7);
    expect(
      within(row7)
        .getByRole("link", { name: "Worker bbbb" })
        .getAttribute("href"),
    ).toBe(`/workers/${B}`);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/admin/workers");
  });

  it("filters to unreviewed workers from ?review=unreviewed, marks the current filter, and says when none is waiting", async () => {
    state.search = "review=unreviewed";
    fetchMock.mockResolvedValue(
      reply(200, {
        workers: [
          worker(A, { securityLevelSource: "unreviewed_default" }),
          worker(B),
        ],
      }),
    );
    const view = show();

    const table = await screen.findByRole("table", {
      name: "Unreviewed workers",
    });

    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(
      within(table)
        .getByRole("link", { name: "Worker aaaa" })
        .getAttribute("href"),
    ).toBe(`/workers/${A}?review=unreviewed`);
    const nav = screen.getByRole("navigation", { name: "Filter workers" });
    expect(
      within(nav)
        .getByRole("link", { name: "Unreviewed" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(nav)
        .getByRole("link", { name: "All workers" })
        .getAttribute("href"),
    ).toBe("/workers");
    expect(
      within(nav)
        .getByRole("link", { name: "Unreviewed" })
        .getAttribute("href"),
    ).toBe("/workers?review=unreviewed");
    view.unmount();
    client.clear();
    fetchMock.mockResolvedValue(reply(200, { workers: [worker(B)] }));
    show();
    await expect(
      screen.findByText("No worker's security level is waiting for review."),
    ).resolves.toBeTruthy();
  });

  it("keeps each worker's name, review state, alias and login available on a narrow screen", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: media.includes("max-width"),
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }));
    fetchMock.mockResolvedValue(
      reply(200, {
        workers: [
          worker(A, {
            securityLevelSource: "unreviewed_default",
            publicAlias: "ทีมภาคเหนือ",
            hasLogin: true,
          }),
        ],
      }),
    );
    show();
    await expect(
      screen.findByPlaceholderText("Search workers"),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Worker aaaa" }).getAttribute("href"),
    ).toBe(`/workers/${A}`);
    expect(screen.getByText("Security level unreviewed")).toBeTruthy();
    expect(screen.getByText(/ทีมภาคเหนือ/)).toBeTruthy();
    expect(screen.getByText(/Linked/)).toBeTruthy();
  });

  it("shows Not linked instead of None for workers without a linked login in the table and mobile cards", async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        workers: [worker(A, { hasLogin: true }), worker(B)],
      }),
    );
    const wide = show();
    const table = await screen.findByRole("table", { name: "Workers" });
    const [linked, unlinked] = within(table).getAllByRole("row").slice(1);
    assert.isDefined(linked);
    assert.isDefined(unlinked);
    expect(within(linked).getByText("Linked")).toBeTruthy();
    expect(within(unlinked).getByText("Not linked")).toBeTruthy();
    expect(within(table).queryByText("None")).toBeNull();
    wide.unmount();
    client.clear();

    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: media.includes("max-width"),
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }));
    show();
    const card = await screen.findByRole("link", { name: "Worker bbbb" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(card.textContent).toContain("Login: Not linked");
    expect(document.body.textContent).not.toContain("Login: None");
    expect(
      screen.getByRole("link", { name: "Worker aaaa" }).textContent,
    ).toContain("Login: Linked");
  });

  it("says when there are no workers, shows nothing but a skeleton while loading, and on a failed read offers Try again", async () => {
    let finishRead: ((value: WorkerReply) => void) | undefined;

    fetchMock.mockReturnValueOnce(
      new Promise<WorkerReply>((resolve) => {
        finishRead = resolve;
      }),
    );
    const view = show();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("No workers yet.")).toBeNull();
    assert.isDefined(finishRead);
    finishRead(reply(200, { workers: [] }));
    await expect(screen.findByText("No workers yet.")).resolves.toBeTruthy();
    view.unmount();
    client.clear();
    fetchMock.mockResolvedValue(reply(500, { error: "x" }));
    show();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Workers could not be loaded.",
    );
    fetchMock.mockResolvedValue(reply(200, { workers: [worker(A)] }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.getByRole("table", { name: "Workers" })).toBeTruthy(),
    );
  });

  it("a long directory is paged and searchable in the shared data table: of 30 workers a page shows 20 and the next page the other 10, and a search by name narrows it to the match (WP5 rest 2b, issue 2835 item 3; red: one table of every worker and no search)", async () => {
    const workers = Array.from({ length: 30 }, (_, i) =>
      worker(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`),
    );

    fetchMock.mockResolvedValue(reply(200, { workers }));
    show();

    const names = () =>
      screen
        .getAllByRole("link")
        .map((link) => link.textContent ?? "")
        .filter((text) => /^Worker \d{4}$/.test(text));

    await waitFor(() => expect(names()).toHaveLength(20));
    expect(names()[0]).toBe("Worker 0000");
    fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    await waitFor(() => expect(names()).toHaveLength(10));
    expect(names()).toContain("Worker 0029");
    fireEvent.change(screen.getByRole("textbox", { name: "Search workers" }), {
      target: { value: "0007" },
    });
    await waitFor(() => expect(names()).toEqual(["Worker 0007"]));
  });

  it("with the capability, Add worker opens a form that validates on submit (display name, legal name and reason marked, focus on the first), keeps the legal name out of Session Replay, sends the names and reason, closes and reads the list again; without the capability there is no Add worker (WP5 rest 2b, create_worker's form; red: no Add worker)", async () => {
    state.caps = ["safety.restrict_publication"];
    let posted: object | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body: unknown = JSON.parse(z.string().parse(init.body));
        assert(body instanceof Object && !Array.isArray(body));
        posted = body;

        return reply(201, { worker: worker(A) });
      }

      if (url.endsWith("/api/admin/workers/legal-entities")) {
        return reply(200, { legalEntities: [ENTITY_ONE] });
      }

      return reply(200, { workers: [] });
    });

    const reads = () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method !== "POST").length;

    const view = show();
    fireEvent.click(await screen.findByRole("button", { name: "Add worker" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    expect(
      within(dialog).queryByRole("radiogroup", { name: "Legal entity" }),
    ).toBeNull();
    const display = within(dialog).getByLabelText("Display name");
    await waitFor(() =>
      expect(display.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(document.activeElement).toBe(display);
    const legal = within(dialog).getByLabelText("Legal name");
    expect(legal.getAttribute("aria-invalid")).toBe("true");
    expect(
      within(dialog).getByLabelText("Reason").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(posted).toBeNull();
    expect(legal.getAttribute("autocomplete")).toBe("off");
    expect(legal.closest("[data-sentry-block]")).not.toBeNull();
    fireEvent.change(display, { target: { value: "Worker Heron" } });
    fireEvent.change(legal, { target: { value: "Legal Heron" } });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "New field worker" },
    });
    const before = reads();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posted).toEqual({
      displayName: "Worker Heron",
      legalName: "Legal Heron",
      reason: "New field worker",
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    view.unmount();
    client.clear();
    state.caps = [];
    show();
    await expect(screen.findByText("No workers yet.")).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add worker" })).toBeNull();
  });

  async function openFilledAddWorker(
    answer: (body: unknown) => { status: number; body: unknown },
    entities = [ENTITY_ONE, ENTITY_TWO],
  ) {
    state.caps = ["safety.restrict_publication"];
    const posted: unknown[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body: unknown = JSON.parse(z.string().parse(init.body));
        posted.push(body);
        const { status, body: replyBody } = answer(body);

        return reply(status, replyBody);
      }

      if (url.endsWith("/api/admin/workers/legal-entities")) {
        return reply(200, { legalEntities: entities });
      }

      return reply(200, { workers: [] });
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add worker" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Display name"), {
      target: { value: "Worker Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Legal name"), {
      target: { value: "Legal Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "New field worker" },
    });

    return { dialog, posted };
  }

  it("W1 (fix round of 2869): an organization with several legal entities offers them on Add worker; a submit without a choice marks the field with the server's sentence and focuses it, and the chosen entity's id is sent (red: no field, and the server refuses)", async () => {
    const { dialog, posted } = await openFilledAddWorker(() => ({
      status: 201,
      body: { worker: worker(A) },
    }));

    const group = await within(dialog).findByRole("radiogroup", {
      name: "Legal entity",
    });

    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await waitFor(() =>
      expect(group.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(
      within(dialog).getByText(
        "Choose the legal entity this worker serves under.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("radio", { name: "Give Hope US" }),
    );
    expect(posted).toEqual([]);
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Give Hope UK" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posted).toEqual([
      {
        displayName: "Worker Heron",
        legalName: "Legal Heron",
        legalEntityId: ENTITY_TWO.id,
        reason: "New field worker",
      },
    ]);
  });

  it("W1 (fix round of 2869): the server's legal-entity refusal is shown against the Legal entity field, not as the dialog's alert, and the dialog stays open (red: no field to show it against)", async () => {
    const { dialog } = await openFilledAddWorker(() => ({
      status: 404,
      body: {
        error: "That legal entity is not this organization's.",
        code: "LEGAL_ENTITY_NOT_FOUND",
      },
    }));

    fireEvent.click(
      await within(dialog).findByRole("radio", { name: "Give Hope US" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));

    const group = within(dialog).getByRole("radiogroup", {
      name: "Legal entity",
    });

    await waitFor(() =>
      expect(group.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(
      within(dialog).getByText("That legal entity is not this organization's."),
    ).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  async function openAddWorker(entitiesReply: () => Promise<WorkerReply>) {
    state.caps = ["safety.restrict_publication"];
    const posted: unknown[] = [];
    let entityReads = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted.push(JSON.parse(z.string().parse(init.body)));

        return reply(201, { worker: worker(A) });
      }

      if (url.endsWith("/api/admin/workers/legal-entities")) {
        entityReads += 1;

        return await entitiesReply();
      }

      return reply(200, { workers: [] });
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add worker" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Display name"), {
      target: { value: "Worker Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Legal name"), {
      target: { value: "Legal Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "New field worker" },
    });

    return { dialog, posted, reads: () => entityReads };
  }

  const refetchEntities = () =>
    act(() =>
      client.refetchQueries({ queryKey: ["admin", "worker-legal-entities"] }),
    );

  it("keeps the entered worker details and requires no entity choice when a delayed read finds one entity", async () => {
    let releaseEntities: ((value: WorkerReply) => void) | undefined;

    const entities = new Promise<WorkerReply>((resolve) => {
      releaseEntities = resolve;
    });

    const { dialog, posted } = await openAddWorker(() => entities);
    const form = within(dialog);
    const submit = form.getByRole("button", { name: "Add worker" });
    const reason = form.getByLabelText("Reason");

    fireEvent.click(submit);
    expect(
      form.getByText("Wait until the legal entities have loaded."),
    ).toBeTruthy();
    expect(posted).toEqual([]);
    expect(document.activeElement).toBe(reason);

    assert.isDefined(releaseEntities);
    releaseEntities(reply(200, { legalEntities: [ENTITY_ONE] }));
    await waitFor(() =>
      expect(form.queryByText("Loading the legal entities…")).toBeNull(),
    );
    expect(
      form.queryByText("Wait until the legal entities have loaded."),
    ).toBeNull();
    expect(form.queryByRole("radiogroup", { name: "Legal entity" })).toBeNull();
    expect(document.activeElement).toBe(reason);

    fireEvent.click(submit);
    await waitFor(() =>
      expect(posted).toEqual([
        {
          displayName: "Worker Heron",
          legalName: "Legal Heron",
          reason: "New field worker",
        },
      ]),
    );
  });

  it("issue 2835 item 1 (28 November): while the legal-entity list is loading Add worker says so and sends nothing; when the read failed it says so, offers Try again and sends nothing; Try again loads the list (red: the picker is hidden and the worker is sent with no entity)", async () => {
    let answer: (value: WorkerReply) => void = () => undefined;

    let next: () => Promise<WorkerReply> = () =>
      new Promise((resolve) => {
        answer = resolve;
      });

    const { dialog, posted } = await openAddWorker(() => next());
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await expect(
      within(dialog).findByText("Loading the legal entities…"),
    ).resolves.toBeTruthy();
    expect(posted).toEqual([]);
    await act(async () => answer(reply(500, { error: "down" })));
    await expect(
      within(dialog).findByText("The legal entities could not be loaded."),
    ).resolves.toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await act(async () => undefined);
    expect(posted).toEqual([]);
    next = async () => reply(200, { legalEntities: [ENTITY_ONE, ENTITY_TWO] });
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "Load the legal entities again",
      }),
    );
    await expect(
      within(dialog).findByRole("radiogroup", { name: "Legal entity" }),
    ).resolves.toBeTruthy();
  });

  it("issue 2835 item 1: a list that loaded and then failed to refresh shows no earlier list and sends nothing; a refusal naming the legal entity reads the list again (red: the stale list stays, and the refusal reads nothing)", async () => {
    let next: () => Promise<WorkerReply> = async () =>
      reply(200, { legalEntities: [ENTITY_ONE, ENTITY_TWO] });

    const { dialog, posted } = await openAddWorker(() => next());
    fireEvent.click(
      await within(dialog).findByRole("radio", { name: "Give Hope UK" }),
    );
    next = async () => reply(500, { error: "down" });
    await refetchEntities();
    await expect(
      within(dialog).findByText("The legal entities could not be loaded."),
    ).resolves.toBeTruthy();
    expect(
      within(dialog).queryByRole("radiogroup", { name: "Legal entity" }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await act(async () => undefined);
    expect(posted).toEqual([]);
  });

  it("issue 2835 item 1: the server's refusal naming the legal entity reads the list again and, once the form is enabled, focuses the field (items 1 and 7; red: no read, and focus is lost while the controls are disabled)", async () => {
    state.caps = ["safety.restrict_publication"];
    let reads = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return reply(422, {
          error: "Choose the legal entity this worker serves under.",
          code: "LEGAL_ENTITY_REQUIRED",
        });
      }

      if (url.endsWith("/api/admin/workers/legal-entities")) {
        reads += 1;

        return reply(200, {
          legalEntities: reads === 1 ? [ENTITY_ONE] : [ENTITY_ONE, ENTITY_TWO],
        });
      }

      return reply(200, { workers: [] });
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add worker" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(reads).toBe(1));
    fireEvent.change(within(dialog).getByLabelText("Display name"), {
      target: { value: "Worker Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Legal name"), {
      target: { value: "Legal Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "New field worker" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await waitFor(() => expect(reads).toBe(2));

    const first = await within(dialog).findByRole("radio", {
      name: "Give Hope US",
    });

    await waitFor(() => expect(document.activeElement).toBe(first));
  });

  it("issue 2835 items 2 and 4: after a refetch the choice is the current list's: a chosen entity that is gone is no longer selected, a notice says so and nothing is sent; a refetch that leaves only the chosen entity still sends it (red: the old id is sent, and the survivor is assigned without the choice being sent)", async () => {
    const entities = [ENTITY_ONE, ENTITY_TWO];

    const gone = await openAddWorker(async () =>
      reply(200, { legalEntities: [...entities] }),
    );

    fireEvent.click(
      await within(gone.dialog).findByRole("radio", { name: "Give Hope UK" }),
    );
    entities.splice(1, 1);
    await refetchEntities();
    await expect(
      within(gone.dialog).findByText(
        "The legal entity you chose is no longer listed. Choose one again.",
      ),
    ).resolves.toBeTruthy();
    expect(
      within(gone.dialog)
        .getByRole("radio", { name: "Give Hope US" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(
      within(gone.dialog).getByRole("button", { name: "Add worker" }),
    );
    await act(async () => undefined);
    expect(gone.posted).toEqual([]);
    cleanup();
    client.clear();

    const kept = [ENTITY_ONE, ENTITY_TWO];

    const survivor = await openAddWorker(async () =>
      reply(200, { legalEntities: [...kept] }),
    );

    fireEvent.click(
      await within(survivor.dialog).findByRole("radio", {
        name: "Give Hope UK",
      }),
    );
    kept.splice(0, 1);
    await refetchEntities();
    fireEvent.click(
      within(survivor.dialog).getByRole("button", { name: "Add worker" }),
    );
    await waitFor(() => expect(survivor.posted).toHaveLength(1));
    expect(survivor.posted[0]).toMatchObject({
      legalEntityId: ENTITY_TWO.id,
    });
  });

  it("issue 2835 item 2: the legal-entity list is cached per organization (red: one key for every organization)", async () => {
    const { dialog } = await openAddWorker(async () =>
      reply(200, { legalEntities: [ENTITY_ONE] }),
    );

    await waitFor(() =>
      expect(
        client.getQueryCache().findAll({
          queryKey: ["admin", "worker-legal-entities"],
        }),
      ).toHaveLength(1),
    );

    const [query] = client
      .getQueryCache()
      .findAll({ queryKey: ["admin", "worker-legal-entities"] });

    assert.isDefined(query);
    expect(query.queryKey).toContain(ORGANIZATION);
    await expect(
      within(dialog).findByText(ENTITY_ONE.name),
    ).resolves.toBeTruthy();
    expect(
      within(dialog).queryByRole("radiogroup", { name: "Legal entity" }),
    ).toBeNull();
  });

  it("issue 2835 item 7: the required fields say so: Display name and Legal name are required inputs and the Legal entity group is marked required (red: none is marked)", async () => {
    const { dialog } = await openAddWorker(async () =>
      reply(200, { legalEntities: [ENTITY_ONE, ENTITY_TWO] }),
    );

    const displayName = within(dialog).getByLabelText("Display name");
    assert.instanceOf(displayName, HTMLInputElement);
    expect(displayName.required).toBe(true);
    const legalName = within(dialog).getByLabelText("Legal name");
    assert.instanceOf(legalName, HTMLInputElement);
    expect(legalName.required).toBe(true);
    expect(
      (
        await within(dialog).findByRole("radiogroup", { name: "Legal entity" })
      ).getAttribute("aria-required"),
    ).toBe("true");
  });

  const RETRY = "Load the legal entities again";
  const NOT_HERS = "That legal entity is not this organization's.";

  function refusingAddWorker(lists: unknown[]) {
    state.caps = ["safety.restrict_publication"];
    const posted: unknown[] = [];
    let reads = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted.push(JSON.parse(z.string().parse(init.body)));

        return reply(404, { error: NOT_HERS, code: "LEGAL_ENTITY_NOT_FOUND" });
      }

      if (url.endsWith("/api/admin/workers/legal-entities")) {
        const answer = lists[Math.min(reads, lists.length - 1)];
        reads += 1;

        return answer === "fail"
          ? reply(500, { error: "down" })
          : reply(200, { legalEntities: answer });
      }

      return reply(200, { workers: [] });
    });

    return { posted, reads: () => reads };
  }

  async function fillAddWorker() {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add worker" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Display name"), {
      target: { value: "Worker Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Legal name"), {
      target: { value: "Legal Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "New field worker" },
    });

    return dialog;
  }

  it("fix round C4: a submit while the legal-entity list has failed shows the field's message beside Load the legal entities again, focuses that button and sends nothing (red: the message is set and nothing shows it)", async () => {
    const { posted } = refusingAddWorker(["fail"]);
    const dialog = await fillAddWorker();
    await within(dialog).findByText("The legal entities could not be loaded.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await expect(
      within(dialog).findByText(
        "Load the legal entities again before adding the worker.",
      ),
    ).resolves.toBeTruthy();
    const retry = within(dialog).getByRole("button", { name: RETRY });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    expect(posted).toEqual([]);
  });

  it("fix round C4: a refusal of the chosen legal entity, after which the list holds one, keeps the choice on screen with the refusal and focuses that one entity (red: the choice unmounts, the refusal's sentence goes and focus is lost)", async () => {
    const { reads } = refusingAddWorker([
      [ENTITY_ONE, ENTITY_TWO],
      [ENTITY_ONE],
    ]);

    const dialog = await fillAddWorker();
    fireEvent.click(
      await within(dialog).findByRole("radio", { name: "Give Hope UK" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await waitFor(() => expect(reads()).toBe(2));
    await expect(within(dialog).findByText(NOT_HERS)).resolves.toBeTruthy();

    const only = await within(dialog).findByRole("radio", {
      name: "Give Hope US",
    });

    await waitFor(() => expect(document.activeElement).toBe(only));
  });

  it("fix round C4: a refusal after which the list fails to load shows the refusal beside Load the legal entities again and focuses that button (red: no refusal shown, focus sent to an entity no longer on screen)", async () => {
    const { reads } = refusingAddWorker([[ENTITY_ONE, ENTITY_TWO], "fail"]);
    const dialog = await fillAddWorker();
    fireEvent.click(
      await within(dialog).findByRole("radio", { name: "Give Hope UK" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await waitFor(() => expect(reads()).toBe(2));
    await within(dialog).findByText("The legal entities could not be loaded.");
    expect(within(dialog).getByText(NOT_HERS)).toBeTruthy();
    const retry = within(dialog).getByRole("button", { name: RETRY });
    await waitFor(() => expect(document.activeElement).toBe(retry));
  });

  it("fix round C4: a list that comes back with no legal entity says so beside Load the legal entities again, never an empty choice; a submit marks it, focuses that button and sends nothing (red: an empty radio group)", async () => {
    const lists: unknown[] = [[ENTITY_ONE, ENTITY_TWO]];
    const { posted } = refusingAddWorker(lists);
    const dialog = await fillAddWorker();
    fireEvent.click(
      await within(dialog).findByRole("radio", { name: "Give Hope UK" }),
    );
    lists[0] = [];
    await refetchEntities();
    await expect(
      within(dialog).findByText(
        "No legal entity is listed for this organization.",
      ),
    ).resolves.toBeTruthy();
    expect(
      within(dialog).queryByRole("radiogroup", { name: "Legal entity" }),
    ).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add worker" }));
    await expect(
      within(dialog).findByText(
        "A worker needs a legal entity. Load the legal entities again once one is listed.",
      ),
    ).resolves.toBeTruthy();
    const retry = within(dialog).getByRole("button", { name: RETRY });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    expect(posted).toEqual([]);
  });
});

describe("AL-2674: Add worker reads its route's answer through the routes' schema", () => {
  const CHECK_LIST =
    "Check the worker list before trying again to avoid a duplicate.";

  const UNKNOWN =
    "The change may have been saved. Reload this worker before trying again.";

  it.each([
    ["a 500 the screen cannot read", { status: 500, body: { message: "x" } }],
    [
      "the route's own unknown answer",
      {
        status: 500,
        body: { error: UNKNOWN, code: "OUTCOME_UNKNOWN", requestId: "r" },
      },
    ],
  ])(
    "after %s, points to the worker list and holds Add worker until the list reloads",
    async (_case, answer) => {
      state.caps = ["safety.restrict_publication"];
      let posted = 0;
      let release = () => {};
      let gate = Promise.resolve();
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          posted += 1;
          gate = new Promise<void>((resolve) => {
            release = resolve;
          });

          return reply(answer.status, answer.body);
        }

        if (url.endsWith("/api/admin/workers/legal-entities")) {
          return reply(200, { legalEntities: [ENTITY_ONE] });
        }

        await gate;

        return reply(200, { workers: [] });
      });
      show();
      fireEvent.click(
        await screen.findByRole("button", { name: "Add worker" }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("Display name"), {
        target: { value: "Worker Heron" },
      });
      fireEvent.change(within(dialog).getByLabelText("Legal name"), {
        target: { value: "Legal Heron" },
      });
      fireEvent.change(within(dialog).getByLabelText("Reason"), {
        target: { value: "New field worker" },
      });
      await within(dialog).findByText(ENTITY_ONE.name);

      const submit = within(dialog).getByRole("button", {
        name: "Add worker",
      });

      assert.instanceOf(submit, HTMLButtonElement);

      fireEvent.click(submit);

      const alert = await within(dialog).findByRole("alert");
      expect(
        within(alert).getByText("Worker may have been added"),
      ).toBeTruthy();
      expect(within(alert).getByText(CHECK_LIST)).toBeTruthy();
      expect(within(alert).queryByText(/reload this worker/i)).toBeNull();
      await waitFor(() => expect(submit.disabled).toBe(true));
      release();
      await waitFor(() => expect(submit.disabled).toBe(false));
      expect(posted).toBe(1);
    },
  );

  it("keeps Add worker unavailable after an unknown outcome until the worker list reloads", async () => {
    state.caps = ["safety.restrict_publication"];
    let readable = true;
    let posted = 0;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posted += 1;
        readable = false;

        return reply(500, { message: "x" });
      }

      if (url.endsWith("/api/admin/workers/legal-entities")) {
        return reply(200, { legalEntities: [ENTITY_ONE] });
      }

      return readable
        ? reply(200, { workers: [] })
        : reply(500, { error: "down" });
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add worker" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Display name"), {
      target: { value: "Worker Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Legal name"), {
      target: { value: "Legal Heron" },
    });
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "New field worker" },
    });
    await within(dialog).findByText(ENTITY_ONE.name);

    const submit = within(dialog).getByRole("button", {
      name: "Add worker",
    });

    assert.instanceOf(submit, HTMLButtonElement);

    fireEvent.click(submit);

    await expect(
      within(dialog).findByText(READ_FAILED_TOO),
    ).resolves.toBeTruthy();
    const alert = within(dialog).getByRole("alert");
    expect(within(alert).getByText("Worker may have been added")).toBeTruthy();
    expect(within(alert).getByText(CHECK_LIST)).toBeTruthy();
    expect(within(alert).queryByText(/reload this worker/i)).toBeNull();
    expect(submit.disabled).toBe(true);

    readable = true;
    fireEvent.click(
      within(alert).getByRole("button", { name: "Reload worker list" }),
    );

    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(within(dialog).queryByText(READ_FAILED_TOO)).toBeNull();
    expect(posted).toBe(1);
  });
});

describe("AL-3338 UI-075: the workers' table footer", () => {
  it("pages a long roster and drops the dead pager when a search finds no worker", async () => {
    fetchMock.mockResolvedValue(
      reply(200, {
        workers: Array.from({ length: 25 }, (_, index) =>
          worker(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
        ),
      }),
    );
    show();
    await screen.findByRole("table", { name: "Workers" });
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Rows per page" }),
    ).toBeTruthy();

    fireEvent.change(screen.getByRole("textbox", { name: "Search workers" }), {
      target: { value: "nobody by this name" },
    });

    await waitFor(() =>
      expect(screen.queryByText(/^Page \d+ of \d+$/)).toBeNull(),
    );
    expect(
      screen.queryByRole("button", { name: /^Go to .* page$/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Rows per page" }),
    ).toBeNull();
  });
});
