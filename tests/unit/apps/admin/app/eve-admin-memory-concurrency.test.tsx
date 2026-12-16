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
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { EveAdminMemoryAdminView } from "../../../../../packages/api/src/eve/admin-memory/types";

let EveAdminMemoryPanel: React.ComponentType;

beforeAll(async () => {
  const module =
    await import("../../../../../apps/admin/app/(app)/settings/eve/admin-memory-panel");

  EveAdminMemoryPanel = module.EveAdminMemoryPanel;
});

const queryKey = ["admin", "eve", "admin-memory"] as const;
const timestamp = "2026-07-19T12:00:00.000Z";

function createView(version: number): EveAdminMemoryAdminView & {
  requestId: string;
} {
  return {
    requestId: `request-${version}`,
    entries: [
      {
        category: "preference",
        content: `Content version ${version}`,
        createdAt: timestamp,
        id: "entry-1",
        isDeleted: false,
        ownerProfileId: "profile-1",
        scopeType: "admin_private",
        source: "manual",
        tenantId: "tenant-1",
        title: `Title version ${version}`,
        updatedAt: timestamp,
        version,
      },
    ],
    history: [],
    settings: [],
  };
}

function response<T>(body: T) {
  return {
    ok: true,
    json: async () => body,
  };
}

function written(method: string, view: ReturnType<typeof createView>) {
  return response({
    ...view,
    mutation:
      method === "DELETE"
        ? { deleted: true }
        : { stored: true, entry: view.entries[0] },
  });
}

function answering(view: () => ReturnType<typeof createView>) {
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method ? written(init.method, view()) : response(view()),
  );
}

function getMutationBodies(fetchMock: {
  mock: { calls: [RequestInfo | URL, RequestInit?][] };
}) {
  return fetchMock.mock.calls
    .map(([, init]) => init)
    .filter((init) => init?.method)
    .map((init) => {
      const body = init?.body;

      if (body === undefined || body === null || body instanceof Object) {
        throw new TypeError("Expected a JSON mutation body");
      }

      const parsed: unknown = JSON.parse(body);

      return parsed;
    });
}

function renderPanel() {
  return render(
    <QueryProvider>
      <EveAdminMemoryPanel />
    </QueryProvider>,
  );
}

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("Eve admin-memory concurrency intents", () => {
  it("announces a pending read and the genuine empty result", async () => {
    let finishRead: (value: ReturnType<typeof response>) => void = () => {};

    vi.stubGlobal(
      "fetch",
      () =>
        new Promise<ReturnType<typeof response>>((resolve) => {
          finishRead = resolve;
        }),
    );
    renderPanel();
    expect(screen.getByRole("status").textContent).toContain(
      "Loading private memory…",
    );
    expect(screen.getByRole("status").closest('[aria-busy="true"]')).toBeNull();
    await act(async () =>
      finishRead(response({ ...createView(1), entries: [] })),
    );
    const empty = await screen.findByText("No matching private memory.");
    expect(empty.closest('[role="status"]')).not.toBeNull();
  });

  it("keeps an edit version immutable across refetches and recaptures after cancel", async () => {
    let currentView = createView(1);
    const fetchMock = answering(() => currentView);
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: /^Edit: / }));
    currentView = createView(2);
    act(() => {
      getQueryClient().setQueryData(queryKey, currentView);
    });
    fireEvent.click(screen.getByRole("button", { name: "Save new version" }));

    await waitFor(() => {
      expect(getMutationBodies(fetchMock)).toContainEqual(
        expect.objectContaining({
          action: "edit",
          entryId: "entry-1",
          expectedVersion: 1,
        }),
      );
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Edit: / }));
    currentView = createView(3);
    act(() => {
      getQueryClient().setQueryData(queryKey, currentView);
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: /^Edit: / }));
    fireEvent.click(screen.getByRole("button", { name: "Save new version" }));

    await waitFor(() => {
      expect(getMutationBodies(fetchMock).at(-1)).toEqual(
        expect.objectContaining({
          action: "edit",
          entryId: "entry-1",
          expectedVersion: 3,
        }),
      );
    });
  });

  it("keeps a delete version immutable across refetches and recaptures after cancel", async () => {
    let currentView = createView(1);
    const fetchMock = answering(() => currentView);
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: /^Delete: / }));
    const firstDialog = await screen.findByRole("alertdialog");
    currentView = createView(2);
    act(() => {
      getQueryClient().setQueryData(queryKey, currentView);
    });
    fireEvent.click(
      within(firstDialog).getByRole("button", { name: "Confirm delete" }),
    );

    await waitFor(() => {
      expect(getMutationBodies(fetchMock)).toContainEqual({
        entryId: "entry-1",
        expectedVersion: 1,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    fireEvent.click(await screen.findByRole("button", { name: /^Delete: / }));
    const canceledDialog = await screen.findByRole("alertdialog");
    currentView = createView(3);
    act(() => {
      getQueryClient().setQueryData(queryKey, currentView);
    });
    fireEvent.click(
      within(canceledDialog).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: /^Delete: / }));
    const secondDialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(secondDialog).getByRole("button", { name: "Confirm delete" }),
    );

    await waitFor(() => {
      expect(getMutationBodies(fetchMock).at(-1)).toEqual({
        entryId: "entry-1",
        expectedVersion: 3,
      });
    });
  });
});

describe("Eve admin-memory category controls", () => {
  it("submits the selected category when creating private memory", async () => {
    const fetchMock = answering(() => createView(1));
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    const category = await screen.findByRole("combobox", { name: /Category/ });
    fireEvent.click(category);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.pointerDown(
      screen.getByRole("option", { name: "Project context" }),
      { pointerType: "mouse" },
    );
    fireEvent.click(screen.getByRole("option", { name: "Project context" }));
    await waitFor(() => expect(document.activeElement).toBe(category));
    expect(category.textContent).toContain("Project context");
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Project convention" },
    });
    fireEvent.change(screen.getByLabelText("Advisory context"), {
      target: { value: "Use the shared design system." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add private memory" }));
    await waitFor(() =>
      expect(getMutationBodies(fetchMock)).toContainEqual({
        category: "project_context",
        title: "Project convention",
        content: "Use the shared design system.",
      }),
    );
  });

  it("changes an existing category and preserves its version intent", async () => {
    const fetchMock = answering(() => createView(1));
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit: / }));
    const category = screen.getAllByRole("combobox", { name: /Category/ })[1];

    if (!category) {
      throw new Error("An editing category control is required");
    }

    category.focus();
    fireEvent.click(category);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("option", { name: "Decisions" }), {
      pointerType: "mouse",
    });
    fireEvent.click(screen.getByRole("option", { name: "Decisions" }));
    await waitFor(() => expect(category.textContent).toContain("Decisions"));
    await waitFor(() => expect(document.activeElement).toBe(category));
    fireEvent.click(screen.getByRole("button", { name: "Save new version" }));
    await waitFor(() =>
      expect(getMutationBodies(fetchMock)).toContainEqual({
        action: "edit",
        entryId: "entry-1",
        expectedVersion: 1,
        category: "decision",
        title: "Title version 1",
        content: "Content version 1",
      }),
    );
  });
});

test.each(["success", "failure"] as const)(
  "announces a pending memory mutation and its %s without losing the draft",
  async (outcome) => {
    type MutationResponse =
      | ReturnType<typeof written>
      | ReturnType<typeof response<{ error: string }>>;

    let finishMutation: (value: MutationResponse) => void = () => {};

    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method
        ? new Promise<MutationResponse>((resolve) => {
            finishMutation = resolve;
          })
        : Promise.resolve(response(createView(1))),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    await screen.findByRole("button", { name: /^Edit: / });
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "Project convention" },
    });
    fireEvent.change(screen.getByLabelText("Advisory context"), {
      target: { value: "Use the shared design system." },
    });
    const add = screen.getByRole("button", { name: "Add private memory" });
    add.focus();
    fireEvent.click(add);
    const status = await screen.findByText("Saving private memory change…");
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(add.hasAttribute("disabled")).toBe(false);
    fireEvent.click(add);
    expect(getMutationBodies(fetchMock)).toHaveLength(1);
    await act(async () =>
      finishMutation(
        outcome === "success"
          ? written("POST", createView(2))
          : { ok: false, json: async () => ({ error: "Memory save failed" }) },
      ),
    );

    const saved = outcome === "success";

    const message = saved
      ? "Private memory change saved."
      : "Memory save failed";

    const announcement = await screen.findByText(message);
    expect(
      announcement.closest(saved ? '[aria-live="polite"]' : '[role="alert"]'),
    ).not.toBeNull();
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe(
      saved ? "" : "Project convention",
    );
    expect(add.getAttribute("aria-disabled")).toBeNull();
    expect(add.hasAttribute("disabled")).toBe(false);
  },
);

test("blocks duplicate delete requests while preserving the captured version", async () => {
  let finishDelete: (value: ReturnType<typeof response>) => void = () => {};

  const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method
      ? new Promise<ReturnType<typeof response>>((resolve) => {
          finishDelete = resolve;
        })
      : Promise.resolve(response(createView(1))),
  );

  vi.stubGlobal("fetch", fetchMock);
  renderPanel();
  const trigger = await screen.findByRole("button", { name: /^Delete: / });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("alertdialog");

  const confirm = within(dialog).getByRole("button", {
    name: "Confirm delete",
  });

  fireEvent.click(confirm);
  await screen.findByText("Saving private memory change…");
  await waitFor(() => {
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  expect(trigger.getAttribute("aria-disabled")).toBe("true");
  expect(trigger.hasAttribute("disabled")).toBe(false);
  fireEvent.click(trigger);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(getMutationBodies(fetchMock)).toEqual([
    { entryId: "entry-1", expectedVersion: 1 },
  ]);
  await act(async () =>
    finishDelete(written("DELETE", { ...createView(2), entries: [] })),
  );
  await screen.findByText("Private memory change saved.");
  expect(screen.queryByRole("button", { name: /^Delete: / })).toBeNull();
});
