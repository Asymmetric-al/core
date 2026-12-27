// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { CrmNoteRow } from "@asym/database/types";
import type { ComponentType } from "react";

/**
 * CRM notes (/crm/notes): every returned note renders in the ReUI grid, a
 * note opens to its full body, linked donors open in CRM, and the composer
 * keeps its save contract.
 */

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { toast } from "sonner";

import { isString } from "../../../helpers/workflow-values";

function makeNote(
  index: number,
  overrides: Partial<CrmNoteRow> = {},
): CrmNoteRow {
  const number = String(index + 1).padStart(2, "0");

  return {
    id: `note-${number}`,
    tenantId: "tenant-1",
    title: `Follow-up note ${number}`,
    body: `Body for note ${number}.`,
    bodyPreview: `Body for note ${number}.`,
    authorName: "Joel Ramirez",
    linkedRecordId: null,
    linkedRecordLabel: null,
    linkedRecordType: null,
    visibility: "standard",
    source: "local",
    createdAt: "2026-10-01T12:00:00.000Z",
    updatedAt: "2026-10-02T12:00:00.000Z",
    ...overrides,
  };
}

const FIFTY_NOTES = Array.from({ length: 50 }, (_, index) => makeNote(index));

function notesState(
  overrides: {
    notes?: CrmNoteRow[];
    totalCount?: number;
    missing?: string[];
    configured?: boolean;
    tableError?: Error;
    isLoading?: boolean;
    hasMore?: boolean;
    search?: string;
  } = {},
) {
  return {
    configured: true,
    hasMore: false,
    isLoading: false,
    missing: [],
    mode: "local",
    notes: FIFTY_NOTES,
    rollback: { existingCrmPath: "/crm" },
    search: "",
    sorting: [{ id: "updatedAt", desc: true }],
    tableError: null,
    totalCount: undefined,
    ...overrides,
  };
}

const client = getQueryClient();
let pending: ReturnType<typeof Promise.withResolvers<Response>>;
let response: Response;

const transport = vi.fn(async (path: string, init: RequestInit) => {
  if (path === "/api/admin/crm/notes" && init.method === "POST") {
    return Response.json({ note: makeNote(50) });
  }

  if (
    (init.method ?? "GET") === "GET" &&
    path.startsWith("/api/admin/crm/notes?")
  ) {
    return (await pending.promise).clone();
  }

  throw new Error(`Unexpected CRM request: ${path}`);
});

function seed(
  state: Omit<ReturnType<typeof notesState>, "notes"> & {
    notes: { id: string }[];
  },
) {
  const {
    notes: rows,
    isLoading,
    tableError,
    sorting,
    search,
    ...rest
  } = state;

  const queryKey = ["admin", "crm", "notes", { search, sorting }];

  const page = {
    ...rest,
    rows,
    nextCursor: state.hasMore ? "next-page" : null,
  };

  response = Response.json(page);

  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey }));

  if (isLoading) {
    query.reset();

    return;
  }

  client.setQueryData(queryKey, { pages: [page], pageParams: [null] });

  if (tableError) {
    query.setState({
      status: "error",
      error: tableError,
      errorUpdatedAt: Date.now(),
      errorUpdateCount: 1,
    });
  }
}

let NotesPage: ComponentType;

describe("CRM notes workspace", () => {
  // jsdom has no layout: give the virtualized grid body a tall viewport so
  // every loaded row is inside the rendered window (as the records test).
  const clientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );

  beforeAll(async () => {
    NotesPage = (
      await import("../../../../../apps/admin/app/(app)/crm/notes/page-client")
    ).default;
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 6000,
    });
  }, 120_000);

  beforeEach(() => {
    pending = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", transport);
    seed(notesState());
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    if (!("getAnimations" in Element.prototype)) {
      Object.defineProperty(Element.prototype, "getAnimations", {
        configurable: true,
        writable: true,
        value: () => [],
      });
    }
  });

  afterEach(() => {
    cleanup();
    client.clear();
    pending.resolve(response.clone());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    toast.dismiss();

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw result.value;
      }
    }
  });

  afterAll(() => {
    if (clientHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        "clientHeight",
        clientHeight,
      );
    }
  });

  it("reports an incomplete CRM note without treating missing visibility as standard", () => {
    seed({
      ...notesState(),
      notes: [{ id: "n1" }],
    });
    render(<NotesPage />, { wrapper: QueryProvider });
    expect(screen.getByText("Couldn't load CRM notes")).toBeTruthy();
    expect(screen.queryByText("No CRM notes")).toBeNull();
  });

  it("renders every loaded note and says when all are loaded", () => {
    render(<NotesPage />, { wrapper: QueryProvider });
    expect(
      screen.getAllByRole("button", { name: /^Follow-up note \d+/ }),
    ).toHaveLength(50);
    expect(screen.getByRole("region", { name: "CRM notes" })).toBeTruthy();
    // The hook pages by cursor; with nothing left to load the list says so.
    expect(screen.getByText("All 50 notes loaded")).toBeTruthy();
    expect(screen.getByText("50 notes")).toBeTruthy();
    expect(screen.queryByText(/showing the first/i)).toBeNull();
  });

  it("offers a skip link that lands on the first note", () => {
    render(<NotesPage />, { wrapper: QueryProvider });
    const link = screen.getByRole("link", { name: "Skip to notes" });
    // Invisible until focused, so it never moves the layout.
    expect(link.className.split(" ")).toEqual(
      expect.arrayContaining(["opacity-0", "focus:opacity-100"]),
    );
    fireEvent.click(link);

    const first = document.querySelector<HTMLElement>(
      "[data-grid-row-primary]",
    );

    expect(first).toBeTruthy();
    expect(document.activeElement).toBe(first);
  });

  describe("below the md breakpoint", () => {
    const innerWidth = window.innerWidth;
    beforeEach(() => {
      window.innerWidth = 390;
    });
    afterEach(() => {
      window.innerWidth = innerWidth;
    });

    it("offers server sorting on phones, where the table headers are gone", async () => {
      const state = notesState();
      seed(state);
      render(<NotesPage />, { wrapper: QueryProvider });
      const sort = screen.getByRole("combobox", { name: "Sort notes" });
      expect(sort.textContent).toContain("Updated: newest");
      fireEvent.click(sort);
      const option = await screen.findByRole("option", { name: "Title: A–Z" });
      fireEvent.pointerDown(option, { pointerType: "mouse" });
      fireEvent.click(option);
      expect(transport).toHaveBeenCalledExactlyOnceWith(
        "/api/admin/crm/notes?limit=50&sort=title&dir=asc",
        expect.anything(),
      );
      pending.resolve(response.clone());
      await waitFor(() => expect(client.isFetching()).toBe(0));
      // Refresh stays on phones as a named icon button beside the search.
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      expect(transport).toHaveBeenCalledTimes(2);
      expect(transport).toHaveBeenLastCalledWith(
        "/api/admin/crm/notes?limit=50&sort=title&dir=asc",
        expect.anything(),
      );
    });

    it("gives a card's linked record its own line instead of clipping it", () => {
      seed(
        notesState({
          notes: [
            makeNote(0, {
              title: "Year-end call plan",
              linkedRecordId: "donor-9",
              linkedRecordLabel: "Margaret Okonkwo-Hale",
              linkedRecordType: "donor_profile",
            }),
          ],
        }),
      );
      render(<NotesPage />, { wrapper: QueryProvider });

      const linked = screen.getByText("Margaret Okonkwo-Hale", {
        exact: false,
      });

      expect(linked.textContent).toBe("Linked to Margaret Okonkwo-Hale");
      expect(linked.className.split(" ")).not.toContain("truncate");
      // The author and date line no longer carries it.
      const meta = screen.getByText(/Joel Ramirez/);
      expect(meta.textContent).not.toContain("Margaret");
    });

    it("continues past the first page from Load more", () => {
      const state = notesState({ hasMore: true });
      seed(state);
      render(<NotesPage />, { wrapper: QueryProvider });
      fireEvent.click(screen.getByRole("button", { name: "Load more" }));
      expect(transport).toHaveBeenCalledExactlyOnceWith(
        "/api/admin/crm/notes?limit=50&after=next-page&sort=updatedAt&dir=desc",
        expect.anything(),
      );
    });
  });

  it("counts notes below the page limit", () => {
    seed(notesState({ notes: FIFTY_NOTES.slice(0, 25) }));
    render(<NotesPage />, { wrapper: QueryProvider });
    expect(screen.getByText("25 notes")).toBeTruthy();
  });

  it("counts every note of the listing, not only the loaded page: the exact total the page function states (AL-2678 WP5 rest r6, plan line 999)", () => {
    seed(notesState({ hasMore: true, totalCount: 1500 }));
    render(<NotesPage />, { wrapper: QueryProvider });
    expect(screen.getByText("1500 notes")).toBeTruthy();
  });

  it("shows the data source only when it needs attention", () => {
    const view = render(<NotesPage />, { wrapper: QueryProvider });
    const region = screen.getByRole("region", { name: "CRM notes" });
    // Working normally, a provenance chip is only noise.
    expect(
      within(region).queryByRole("group", { name: "Data sources" }),
    ).toBeNull();
    view.unmount();

    seed(notesState({ configured: false }));
    render(<NotesPage />, { wrapper: QueryProvider });
    const notConfigured = screen.getByRole("region", { name: "CRM notes" });

    const sources = within(notConfigured).getByRole("group", {
      name: "Data sources",
    });

    expect(within(sources).getByText("Mission Control")).toBeTruthy();
    // The API's rollback contract ("/crm") is not a data source.
    expect(sources.textContent).not.toMatch(/rollback/i);
  });

  it("opens a note to read its full body", async () => {
    seed(
      notesState({
        notes: [
          makeNote(0, {
            title: "Year-end call plan",
            body: "Margaret asked for a call the week of Dec 8 to finalize her pledge. She prefers mornings and wants the vision dinner recap first.",
            bodyPreview: "Margaret asked for a call the week of Dec 8...",
          }),
        ],
      }),
    );
    render(<NotesPage />, { wrapper: QueryProvider });
    fireEvent.click(
      screen.getByRole("button", { name: /^Year-end call plan/ }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Year-end call plan",
    });

    expect(dialog.textContent).toContain(
      "She prefers mornings and wants the vision dinner recap first.",
    );
    // Notes run to 10,000 characters: the dialog stays inside the viewport
    // and scrolls, while the title, author, linked record and both Close
    // controls stay pinned however long the note is.
    expect(dialog.className).toContain("overflow-y-auto");
    expect(dialog.className).toMatch(/max-h-/);

    const header = dialog.querySelector<HTMLElement>(
      '[data-slot="crm-note-dialog-header"]',
    );

    assert.isNotNull(header);

    const footer = dialog.querySelector<HTMLElement>(
      '[data-slot="crm-note-dialog-footer"]',
    );

    assert.isNotNull(footer);

    expect(header.className.split(" ")).toEqual(
      expect.arrayContaining(["sticky", "-top-6", "bg-background"]),
    );
    expect(footer.className.split(" ")).toEqual(
      expect.arrayContaining(["sticky", "-bottom-6", "bg-background"]),
    );

    for (const pinned of [
      within(dialog).getByRole("heading", { name: "Year-end call plan" }),
      within(dialog).getByText(/^Joel Ramirez · Updated/),
      within(dialog).getByText("Linked record"),
      within(dialog).getByText("Visibility"),
    ]) {
      expect(header.contains(pinned)).toBe(true);
    }

    const [closeIcon, closeButton] = within(dialog).getAllByRole("button", {
      name: "Close",
    });

    assert.isDefined(closeIcon);
    assert.isDefined(closeButton);
    expect(header.contains(closeIcon)).toBe(true);
    expect(footer.contains(closeButton)).toBe(true);
    const body = within(dialog).getByText(/She prefers mornings/);
    expect(header.contains(body) || footer.contains(body)).toBe(false);
  });

  it.each([
    {
      outcome: "saved",
      answer: () => Response.json({ note: makeNote(50) }),
      message: "CRM note saved",
    },
    {
      outcome: "refused",
      answer: () => Response.json({ error: "Not now" }, { status: 422 }),
      message: "CRM note was not saved",
    },
  ])(
    "clears only the note's own $outcome message when a note opens, so it never covers the note",
    async ({ answer, message }) => {
      seed(
        notesState({ notes: [makeNote(0, { title: "Year-end call plan" })] }),
      );
      pending.resolve(response.clone());
      transport.mockImplementationOnce(async () => answer());
      toast.warning("Refund gift needs checking", { duration: Infinity });
      render(<NotesPage />, { wrapper: QueryProvider });

      const shown = () =>
        toast.getToasts().map((item) => "title" in item && item.title);

      fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
        target: { value: "Gala follow-up" },
      });
      fireEvent.change(screen.getByRole("textbox", { name: "Body" }), {
        target: { value: "Thank the table hosts." },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save note" }));
      await waitFor(() => expect(shown()).toContain(message));

      fireEvent.click(
        screen.getByRole("button", { name: /^Year-end call plan/ }),
      );
      await screen.findByRole("dialog", { name: "Year-end call plan" });
      expect(shown()).toEqual(["Refund gift needs checking"]);
    },
  );

  it("links notes on CRM records back to the record drawer", () => {
    seed(
      notesState({
        notes: [
          makeNote(0, {
            linkedRecordId: "donor-9",
            linkedRecordLabel: "Margaret Okonkwo-Hale",
            linkedRecordType: "donor_profile",
          }),
          makeNote(1, {
            linkedRecordId: "missionary-3",
            linkedRecordLabel: "Daniel & Grace Okafor",
            linkedRecordType: "missionary_profile",
          }),
        ],
      }),
    );
    render(<NotesPage />, { wrapper: QueryProvider });
    expect(
      screen
        .getByRole("link", { name: "Margaret Okonkwo-Hale" })
        .getAttribute("href"),
    ).toBe("/crm?donor=donor-9");
    // Long linked names wrap to a second line rather than cutting off.
    const linked = screen.getByRole("link", { name: "Margaret Okonkwo-Hale" });
    expect(linked.className).toContain("line-clamp-2");
    expect(linked.className.split(" ")).not.toContain("truncate");
    // Missionary profiles are not CRM records; the label stays plain text.
    expect(screen.getByText("Daniel & Grace Okafor")).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Daniel & Grace Okafor" }),
    ).toBeNull();
  });

  it("opens the person's record from a note by the usual spelling of the ID, in the list and in the opened note, however the stored ID is spelled", async () => {
    const stored = [
      "3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
      "3F2A9C1E-7B4D-4E8A-9C6F-0D1E2A3B4C5D",
      "{3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d}",
      "3f2a9c1e7b4d4e8a9c6f0d1e2a3b4c5d",
    ];

    seed(
      notesState({
        notes: [
          ...stored.map((linkedRecordId, index) =>
            makeNote(index, {
              linkedRecordId,
              linkedRecordLabel: `Person ${index + 1}`,
              linkedRecordType: index === 3 ? "organization" : "donor_profile",
            }),
          ),
          makeNote(4, {
            linkedRecordId: "{3F2A9C1E7B4D4E8A9C6F0D1E2A3B4C5D}",
            linkedRecordLabel: "A worker",
            linkedRecordType: "missionary_profile",
          }),
          makeNote(5, {
            linkedRecordId: "{3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
            linkedRecordLabel: "Not an ID",
            linkedRecordType: "donor_profile",
          }),
        ],
      }),
    );
    render(<NotesPage />, { wrapper: QueryProvider });

    const opens = (name: string) =>
      screen.getByRole("link", { name }).getAttribute("href");

    expect(stored.map((_, index) => opens(`Person ${index + 1}`))).toEqual([
      "/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
      "/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
      "/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
      "/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
    ]);
    expect(screen.getByText("A worker")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "A worker" })).toBeNull();
    expect(opens("Not an ID")).toBe(
      "/crm?donor=%7B3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d",
    );

    fireEvent.click(screen.getByRole("button", { name: /^Follow-up note 03/ }));

    const opened = within(
      await screen.findByRole("dialog", { name: "Follow-up note 03" }),
    );

    expect(
      opened.getByRole("link", { name: "Person 3" }).getAttribute("href"),
    ).toBe("/crm?donor=3f2a9c1e-7b4d-4e8a-9c6f-0d1e2a3b4c5d");
  });

  it("shows no link and 'Not set' for a note the list has no name for, whatever link is stored", () => {
    seed(
      notesState({
        notes: [
          makeNote(0, {
            linkedRecordId: "donor-9",
            linkedRecordType: "donor_profile",
          }),
          makeNote(1, {
            linkedRecordId: "missionary-3",
            linkedRecordType: "missionary_profile",
          }),
          makeNote(2),
        ],
      }),
    );
    render(<NotesPage />, { wrapper: QueryProvider });

    const linkedCell = (title: string) => {
      const row = screen.getByText(title).closest("tr");

      assert.isNotNull(row);

      return within(row);
    };

    for (const title of [
      "Follow-up note 01",
      "Follow-up note 02",
      "Follow-up note 03",
    ]) {
      expect(linkedCell(title).queryByRole("link")).toBeNull();
      expect(linkedCell(title).getByText("Not set")).toBeTruthy();
    }

    expect(screen.queryByText("Unnamed record")).toBeNull();
  });

  it("marks restricted notes", () => {
    seed(
      notesState({
        notes: [makeNote(0, { visibility: "restricted" })],
      }),
    );
    render(<NotesPage />, { wrapper: QueryProvider });
    const table = screen.getByRole("table");
    expect(within(table).getByText("Restricted")).toBeTruthy();
  });

  it("saves a note through the composer and clears it", async () => {
    const state = notesState();
    seed(state);
    pending.resolve(response.clone());
    render(<NotesPage />, { wrapper: QueryProvider });
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "Gala follow-up" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Body" }), {
      target: { value: "Thank the table hosts." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() =>
      expect(transport).toHaveBeenCalledWith(
        "/api/admin/crm/notes",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            body: "Thank the table hosts.",
            title: "Gala follow-up",
          }),
        }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: "Title" }).value,
      ).toBe(""),
    );
  });

  it("explains what a new note needs before it can be saved", () => {
    render(<NotesPage />, { wrapper: QueryProvider });
    const composer = screen.getByRole("complementary", { name: "New note" });
    const title = within(composer).getByRole("textbox", { name: "Title" });
    const body = within(composer).getByRole("textbox", { name: "Body" });
    expect(title.hasAttribute("required")).toBe(true);
    expect(body.hasAttribute("required")).toBe(true);
    expect(within(composer).getAllByText("(required)")).toHaveLength(2);
    // Both fields count characters against their limits.
    expect(composer.textContent).toContain("0 / 160 characters");

    const save = within(composer).getByRole("button", { name: "Save note" });
    expect(save.hasAttribute("disabled")).toBe(true);

    const hintId = save.getAttribute("aria-describedby");
    assert.isNotNull(hintId);
    const hint = document.querySelector(`[id="${hintId}"]`);

    expect(hint?.textContent).toBe("Add a title and note to save.");
    expect(composer.textContent).not.toContain("Saved to your organization");

    fireEvent.change(body, { target: { value: "   " } });
    fireEvent.change(title, { target: { value: "Gala follow-up" } });
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(hint?.textContent).toBe("Add the note body to save.");

    fireEvent.change(title, { target: { value: "" } });
    fireEvent.change(body, { target: { value: "Thank the hosts." } });
    expect(save.hasAttribute("disabled")).toBe(true);
    expect(hint?.textContent).toBe("Add a title to save.");

    fireEvent.change(title, { target: { value: "Gala follow-up" } });
    expect(save.hasAttribute("disabled")).toBe(false);
    expect(composer.textContent).not.toContain("Add a title and note to save.");
    expect(
      within(composer).getByRole("button", {
        name: "Save note",
        description: /staff with CRM access.*as soon as you save/i,
      }),
    ).toBe(save);
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    [
      "notes are not set up here",
      { configured: false, missing: ["crm_notes"], notes: [] },
      "CRM notes are not available in this environment.",
    ],
    [
      "the viewer lacks CRM access",
      {
        notes: [],
        tableError: new Error("Forbidden: staff CRM access required"),
      },
      "You need staff CRM access to add notes.",
    ],
    [
      "access is still being checked",
      { isLoading: true, notes: [] },
      "Checking your CRM access…",
    ],
  ])("turns writing off when %s, and says why", (_case, overrides, reason) => {
    seed(notesState(overrides));
    render(<NotesPage />, { wrapper: QueryProvider });
    const composer = screen.getByRole("complementary", { name: "New note" });
    expect(
      within(composer)
        .getByRole("textbox", { name: "Title" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(composer)
        .getByRole("textbox", { name: "Body" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(composer)
        .getByRole("button", { name: "Save note", description: reason })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(composer.textContent).toContain(reason);
    expect(composer.textContent).not.toContain("Saved to your organization");
    // The phone jump to the composer is off too.
    expect(
      screen.getByRole("button", { name: "New note" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps writing on after a load failure that is not an access denial", () => {
    seed(notesState({ notes: [], tableError: new Error("Gateway timeout") }));
    render(<NotesPage />, { wrapper: QueryProvider });
    const composer = screen.getByRole("complementary", { name: "New note" });
    expect(
      within(composer)
        .getByRole("textbox", { name: "Title" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("shows an empty state that keeps the e2e copy", () => {
    seed(notesState({ notes: [] }));
    render(<NotesPage />, { wrapper: QueryProvider });
    expect(screen.getByText("No CRM notes")).toBeTruthy();
  });

  it("leaves no blank footer band under an empty list", () => {
    seed(notesState({ notes: [] }));
    render(<NotesPage />, { wrapper: QueryProvider });
    const panel = screen.getByRole("region", { name: "CRM notes" });
    const last = panel.lastElementChild;
    expect(last?.textContent?.trim()).not.toBe("");
  });

  it("explains a staff-access denial once, without a Retry that cannot help", () => {
    const state = notesState({
      notes: [],
      tableError: new Error("Forbidden: staff CRM access required"),
    });

    seed(state);
    render(<NotesPage />, { wrapper: QueryProvider });
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    const alert = alerts[0];
    assert.isDefined(alert);
    expect(alert.textContent).toContain("Access required");
    const alert1 = alerts[0];
    assert.isDefined(alert1);
    expect(alert1.textContent).toContain(
      "Your account doesn't have staff access to this organization's CRM. Ask an administrator for access.",
    );
    expect(screen.queryByText("Couldn't load CRM notes")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps Retry for a load failure that is not an access denial", () => {
    const state = notesState({
      notes: [],
      tableError: new Error("Gateway timeout"),
    });

    seed(state);
    render(<NotesPage />, { wrapper: QueryProvider });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      "/api/admin/crm/notes?limit=50&sort=updatedAt&dir=desc",
      expect.anything(),
    );
  });

  describe("while a new search loads over the previous results (ISM-05)", () => {
    it("never counts the previous results as matches of the new search", async () => {
      render(<NotesPage />, { wrapper: QueryProvider });
      expect(screen.getByText("50 notes")).toBeTruthy();

      fireEvent.change(
        screen.getByRole("searchbox", { name: "Search CRM notes" }),
        { target: { value: "zzz" } },
      );

      expect(screen.queryByText(/match this search/)).toBeNull();
      await waitFor(() =>
        expect(transport).toHaveBeenCalledWith(
          "/api/admin/crm/notes?limit=50&sort=updatedAt&dir=desc&q=zzz",
          expect.anything(),
        ),
      );
      expect(screen.queryByText(/match this search/)).toBeNull();
      expect(screen.queryByText("50 notes")).toBeNull();
      expect(screen.getByText("Updating notes…").getAttribute("role")).toBe(
        "status",
      );
      expect(
        screen
          .getByRole("button", { name: /Refresh$/ })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getAllByRole("button", { name: /^Follow-up note \d+/ }),
      ).toHaveLength(50);

      seed(notesState({ notes: FIFTY_NOTES.slice(0, 2), search: "zzz" }));
      pending.resolve(response.clone());
      await screen.findByText("2 notes match this search");
      expect(screen.queryByText("Updating notes…")).toBeNull();
    });

    it("does not say there are no notes while clearing a search that found none", async () => {
      seed(notesState({ notes: [], search: "zzz" }));
      render(<NotesPage />, { wrapper: QueryProvider });

      const searchBox = screen.getByRole("searchbox", {
        name: "Search CRM notes",
      });

      fireEvent.change(searchBox, { target: { value: "zzz" } });
      await screen.findByText("No notes match this search.");

      client.removeQueries({
        queryKey: ["admin", "crm", "notes", { search: "" }],
      });
      fireEvent.change(searchBox, { target: { value: "" } });

      await waitFor(() =>
        expect(transport).toHaveBeenCalledWith(
          "/api/admin/crm/notes?limit=50&sort=updatedAt&dir=desc",
          expect.anything(),
        ),
      );
      expect(screen.queryByText("Notes you save appear here.")).toBeNull();
      expect(screen.queryByText("No CRM notes")).toBeNull();
    });
  });

  it("starts at the first note and can load more after a sort returns the same rows mid-load", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    seed(notesState({ hasMore: true }));
    render(<NotesPage />, { wrapper: QueryProvider });

    const table = screen.getByRole("table");
    const scroller = table.closest('div[style*="overflow: auto"]');
    assert.isNotNull(scroller);

    const nextPages = () =>
      transport.mock.calls.filter(([path]) => path.includes("after="));

    const scrollToEnd = () =>
      fireEvent.scroll(scroller, { target: { scrollTop: 100_000 } });

    scrollToEnd();
    expect(nextPages()).toHaveLength(1);

    const header = within(table).getByRole("button", { name: /^Updated/ });
    header.focus();
    fireEvent.click(header);
    pending.resolve(response.clone());
    await waitFor(() => expect(scroller.scrollTop).toBe(0));
    expect(document.activeElement).toBe(header);
    expect(nextPages()).toHaveLength(1);

    scrollToEnd();
    expect(nextPages()).toHaveLength(2);
  });

  it.each([
    {
      name: "a lost connection",
      fail: () => Promise.reject(new TypeError("Failed to fetch")),
    },
    {
      name: "a 503 server error",
      fail: () =>
        Promise.resolve(
          Response.json({ error: "Unavailable" }, { status: 503 }),
        ),
    },
  ])(
    "treats $name as unconfirmed, locks editing so retries reuse the same key, and refreshes notes",
    async ({ fail }) => {
      seed(notesState({ notes: [makeNote(0)] }));
      pending.resolve(response.clone());

      const posts: { key: string | null; body: string }[] = [];
      let getCount = 0;

      vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string, init: RequestInit) => {
          if (path === "/api/admin/crm/notes" && init.method === "POST") {
            posts.push({
              key: new Headers(init.headers).get("idempotency-key"),
              body: isString(init.body) ? init.body : "",
            });

            if (posts.length === 1) {
              return await fail();
            }

            return Response.json(
              { note: makeNote(50), duplicate: true },
              { status: 201 },
            );
          }

          getCount += 1;

          return response.clone();
        }),
      );

      render(<NotesPage />, { wrapper: QueryProvider });

      const composer = screen.getByRole("complementary", { name: "New note" });

      const title = within(composer).getByRole<HTMLInputElement>("textbox", {
        name: "Title",
      });

      const body = within(composer).getByRole<HTMLTextAreaElement>("textbox", {
        name: "Body",
      });

      fireEvent.change(title, { target: { value: "Gala follow-up" } });
      fireEvent.change(body, { target: { value: "Thank the table hosts." } });
      fireEvent.click(
        within(composer).getByRole("button", { name: "Save note" }),
      );

      const alert = await within(composer).findByRole("alert");
      expect(alert.textContent).toContain("CRM note may have been saved");
      expect(alert.textContent).not.toContain("was not saved");

      const toastTitles = toast
        .getToasts()
        .map((item) => ("title" in item ? item.title : null));

      expect(toastTitles).toContain("CRM note may have been saved");
      expect(toastTitles).not.toContain("CRM note was not saved");
      await waitFor(() => expect(getCount).toBeGreaterThanOrEqual(1));

      expect(title.readOnly).toBe(true);
      expect(body.readOnly).toBe(true);
      fireEvent.change(title, { target: { value: "Edited duplicate" } });
      fireEvent.change(body, { target: { value: "Edited body" } });
      expect(title.value).toBe("Gala follow-up");
      expect(body.value).toBe("Thank the table hosts.");

      fireEvent.click(
        within(composer).getByRole("button", { name: "Try again" }),
      );

      await waitFor(() => expect(posts).toHaveLength(2));
      expect(posts[1]?.key).toBe(posts[0]?.key);
      expect(posts[1]?.body).toBe(posts[0]?.body);
      await waitFor(() => expect(title.value).toBe(""));
      expect(within(composer).queryByRole("alert")).toBeNull();
      expect(title.readOnly).toBe(false);
    },
  );

  it("lets staff clear an unconfirmed draft after checking the list and mints a fresh key if they later write the same text", async () => {
    seed(notesState({ notes: [makeNote(0)] }));
    pending.resolve(response.clone());

    const postKeys: (string | null)[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        if (path === "/api/admin/crm/notes" && init.method === "POST") {
          postKeys.push(new Headers(init.headers).get("idempotency-key"));

          if (postKeys.length === 1) {
            return await Promise.reject(new TypeError("Failed to fetch"));
          }

          return Response.json({ note: makeNote(51) }, { status: 201 });
        }

        return response.clone();
      }),
    );

    render(<NotesPage />, { wrapper: QueryProvider });

    const composer = screen.getByRole("complementary", { name: "New note" });

    const title = within(composer).getByRole<HTMLInputElement>("textbox", {
      name: "Title",
    });

    const body = within(composer).getByRole<HTMLTextAreaElement>("textbox", {
      name: "Body",
    });

    fireEvent.change(title, { target: { value: "Gala follow-up" } });
    fireEvent.change(body, { target: { value: "Thank the table hosts." } });
    fireEvent.click(
      within(composer).getByRole("button", { name: "Save note" }),
    );

    await within(composer).findByRole("alert");
    fireEvent.click(
      within(composer).getByRole("button", { name: "Clear draft" }),
    );

    expect(postKeys).toHaveLength(1);
    expect(within(composer).queryByRole("alert")).toBeNull();
    expect(title.value).toBe("");
    expect(body.value).toBe("");
    expect(title.readOnly).toBe(false);
    expect(document.activeElement).toBe(title);

    fireEvent.change(title, { target: { value: "Gala follow-up" } });
    fireEvent.change(body, { target: { value: "Thank the table hosts." } });
    fireEvent.click(
      within(composer).getByRole("button", { name: "Save note" }),
    );

    await waitFor(() => expect(postKeys).toHaveLength(2));
    expect(postKeys[1]).not.toBe(postKeys[0]);
  });

  it("shows a Refresh notes recovery action when the automatic refresh fails and restores focus when it succeeds", async () => {
    const previousDefaults = client.getDefaultOptions();
    client.setDefaultOptions({
      ...previousDefaults,
      queries: { ...previousDefaults.queries, retry: false },
    });

    try {
      seed(notesState({ notes: [makeNote(0)] }));
      pending.resolve(response.clone());

      let failRefresh = true;

      vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string, init: RequestInit) => {
          if (path === "/api/admin/crm/notes" && init.method === "POST") {
            return await Promise.reject(new TypeError("Failed to fetch"));
          }

          if (failRefresh) {
            return Response.json({ error: "Read failed" }, { status: 503 });
          }

          return response.clone();
        }),
      );

      render(<NotesPage />, { wrapper: QueryProvider });
      await screen.findByText("Follow-up note 01");

      const composer = screen.getByRole("complementary", { name: "New note" });

      fireEvent.change(
        within(composer).getByRole("textbox", { name: "Title" }),
        { target: { value: "Gala follow-up" } },
      );
      fireEvent.change(
        within(composer).getByRole("textbox", { name: "Body" }),
        { target: { value: "Thank the table hosts." } },
      );
      fireEvent.click(
        within(composer).getByRole("button", { name: "Save note" }),
      );

      const refreshButton = await within(composer).findByRole("button", {
        name: "Refresh notes",
      });

      expect(within(composer).getByRole("alert").textContent).toContain(
        "The notes list couldn’t be refreshed either, so this note is still not confirmed.",
      );

      failRefresh = false;
      refreshButton.focus();
      fireEvent.click(refreshButton);

      await waitFor(() =>
        expect(
          within(composer).queryByRole("button", { name: "Refresh notes" }),
        ).toBeNull(),
      );
      expect(document.activeElement).toBe(
        within(composer).getByRole("button", { name: "Try again" }),
      );
    } finally {
      client.setDefaultOptions(previousDefaults);
    }
  });

  it("keeps the unconfirmed warning when a retry gets a 4xx refusal instead of saying it was not saved", async () => {
    seed(notesState({ notes: [makeNote(0)] }));
    pending.resolve(response.clone());

    let postCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        if (path === "/api/admin/crm/notes" && init.method === "POST") {
          postCount += 1;

          if (postCount === 1) {
            return await Promise.reject(new TypeError("Failed to fetch"));
          }

          return Response.json(
            { error: "You need staff CRM access to add notes." },
            { status: 403 },
          );
        }

        return response.clone();
      }),
    );

    render(<NotesPage />, { wrapper: QueryProvider });

    const composer = screen.getByRole("complementary", { name: "New note" });

    fireEvent.change(within(composer).getByRole("textbox", { name: "Title" }), {
      target: { value: "Gala follow-up" },
    });
    fireEvent.change(within(composer).getByRole("textbox", { name: "Body" }), {
      target: { value: "Thank the table hosts." },
    });
    fireEvent.click(
      within(composer).getByRole("button", { name: "Save note" }),
    );

    await within(composer).findByRole("alert");
    fireEvent.click(
      within(composer).getByRole("button", { name: "Try again" }),
    );

    await waitFor(() => expect(postCount).toBe(2));

    const toastTitles = toast
      .getToasts()
      .map((item) => ("title" in item ? item.title : null));

    expect(toastTitles).toContain("CRM note may have been saved");
    expect(toastTitles).not.toContain("CRM note was not saved");
    expect(within(composer).getByRole("alert").textContent).toContain(
      "CRM note may have been saved",
    );
  });
});
