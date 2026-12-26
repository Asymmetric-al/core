// @vitest-environment jsdom

import { CrmNoteOutcomeUnknownError } from "@asym/database/hooks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * Save note on /crm/notes keeps keyboard focus: a natively disabled submit
 * button drops focus to the page, so focus waits on the busy composer, then
 * returns to Save after a failure or to the emptied Title after a save.
 */

const notes = vi.hoisted(() => ({
  configured: true,
  isCreatingNote: false,
  createNote:
    vi.fn<
      ReturnType<
        typeof import("@asym/database/hooks").useAdminCrmNotesGrid
      >["createNote"]
    >(),
}));

let Workspace: typeof import("../../../../../apps/admin/app/(app)/crm/notes/page-client").CrmNotesWorkspace;

function NotesPage() {
  return (
    <Workspace
      grid={{
        clearPendingNote: vi.fn<() => void>(),
        hasIncompleteRows: false,
        dataUpdatedAt: 0,
        listKey: "list",
        totalCount: null,
        configured: notes.configured,
        createNote: notes.createNote,
        createNoteError: null,
        isCreatingNote: notes.isCreatingNote,
        hasMore: false,
        isFetchingMore: false,
        isLoading: false,
        isUpdating: false,
        loadMore: vi.fn<() => void>(),
        missing: [],
        mode: "local",
        notes: [],
        onRefresh: vi.fn(),
        onRetry: vi.fn<() => void>(),
        onSearchChange: vi.fn<() => void>(),
        onSortingChange: vi.fn<() => void>(),
        refreshError: null,
        rollback: { existingCrmPath: "/crm" },
        search: "",
        sorting: [{ id: "updatedAt", desc: true }],
        tableError: null,
      }}
    />
  );
}

function deferred() {
  let complete: (receipt: { note: { id: string } }) => void;
  let fail: (error: Error) => void;

  const promise = new Promise<{ note: { id: string } }>((resolve, reject) => {
    complete = resolve;
    fail = reject;
  });

  return {
    promise,
    resolve: () => complete({ note: { id: "saved" } }),
    reject: (error: Error) => fail(error),
  };
}

function expectFocusKept() {
  const active = document.activeElement;
  expect(active).not.toBe(document.body);
  expect(active?.matches(":disabled")).toBe(false);
}

function startSave() {
  const request = deferred();
  notes.createNote.mockReturnValue(request.promise);
  const view = render(<NotesPage />);
  const composer = screen.getByRole("complementary", { name: "New note" });

  const title = within(composer).getByRole<HTMLInputElement>("textbox", {
    name: "Title",
  });

  fireEvent.change(title, { target: { value: "Gala follow-up" } });
  fireEvent.change(within(composer).getByRole("textbox", { name: "Body" }), {
    target: { value: "Thank the table hosts." },
  });
  const save = within(composer).getByRole("button", { name: "Save note" });
  const form = save.closest("form");

  if (!form) {
    throw new Error("composer form not found");
  }

  save.focus();
  fireEvent.click(save);
  expect(notes.createNote).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Gala follow-up",
    }),
  );

  const setPending = (isCreatingNote: boolean) => {
    notes.isCreatingNote = isCreatingNote;
    view.rerender(<NotesPage />);
  };

  setPending(true);

  return { form, request, save, setPending, title };
}

describe("CRM notes composer focus", () => {
  beforeAll(async () => {
    Workspace = (
      await import("../../../../../apps/admin/app/(app)/crm/notes/page-client")
    ).CrmNotesWorkspace;
  }, 120_000);

  beforeEach(() => {
    notes.configured = true;
    notes.isCreatingNote = false;
    notes.createNote.mockReset();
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

    if (
      Element.prototype.getAnimations === undefined ||
      Element.prototype.getAnimations === null
    ) {
      Object.defineProperty(Element.prototype, "getAnimations", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: () => [],
      });
    }
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("parks focus on the busy composer while the note saves", () => {
    const { form, save } = startSave();

    expect(save.hasAttribute("disabled")).toBe(true);
    expect(document.activeElement).toBe(form);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expectFocusKept();
  });

  it("protects the submitted text until the save settles and allows corrections after failure", async () => {
    const { form, request, setPending, title } = startSave();

    const body = within(form).getByRole<HTMLTextAreaElement>("textbox", {
      name: "Body",
    });

    expect(title.readOnly).toBe(true);
    expect(body.readOnly).toBe(true);
    fireEvent.submit(form);
    expect(notes.createNote).toHaveBeenCalledOnce();

    await act(async () => {
      request.reject(new Error("Network down"));
    });
    setPending(false);

    expect(title.readOnly).toBe(false);
    expect(body.readOnly).toBe(false);
    expect(title.value).toBe("Gala follow-up");
    expect(body.value).toBe("Thank the table hosts.");
  });

  it("returns focus to Save note when the save fails", async () => {
    const { form, request, save, setPending } = startSave();
    expect(document.activeElement).toBe(form);

    await act(async () => {
      request.reject(new Error("Network down"));
    });
    setPending(false);

    expect(save.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(save);
    expect(form.getAttribute("aria-busy")).not.toBe("true");
  });

  it("moves focus to the emptied Title after a save", async () => {
    const { form, request, setPending, title } = startSave();
    expect(document.activeElement).toBe(form);

    await act(async () => {
      request.resolve();
    });
    expect(title.value).toBe("");
    setPending(false);

    expect(document.activeElement).toBe(title);
  });

  it("moves focus to Title when the save settles before the composer clears", async () => {
    const { form, request, save, setPending, title } = startSave();
    expect(document.activeElement).toBe(form);

    setPending(false);
    expect(document.activeElement).toBe(save);
    await act(async () => {
      request.resolve();
    });

    expect(title.value).toBe("");
    expect(document.activeElement).toBe(title);
  });

  it("moves focus to the composer when writing becomes blocked while Save has focus", () => {
    const view = render(<NotesPage />);
    const composer = screen.getByRole("complementary", { name: "New note" });
    fireEvent.change(within(composer).getByRole("textbox", { name: "Title" }), {
      target: { value: "Gala follow-up" },
    });
    fireEvent.change(within(composer).getByRole("textbox", { name: "Body" }), {
      target: { value: "Thank the table hosts." },
    });
    const save = within(composer).getByRole("button", { name: "Save note" });
    const form = save.closest("form");
    save.focus();
    expect(document.activeElement).toBe(save);

    notes.configured = false;
    view.rerender(<NotesPage />);

    expect(save.hasAttribute("disabled")).toBe(true);
    // Title is disabled too, so focus waits on the composer form.
    expect(document.activeElement).toBe(form);
    expectFocusKept();
  });

  it("keeps focus on Try again when a save outcome is unknown and returns to Title on Clear draft", async () => {
    const { form, request, save, setPending, title } = startSave();

    const body = within(form).getByRole<HTMLTextAreaElement>("textbox", {
      name: "Body",
    });

    await act(async () => {
      request.reject(
        new CrmNoteOutcomeUnknownError(
          "The note may have been saved, but its answer couldn’t be read.",
        ),
      );
    });
    setPending(false);

    expect(title.readOnly).toBe(true);
    expect(body.readOnly).toBe(true);
    expect(document.activeElement).toBe(save);
    expect(save.textContent).toBe("Try again");

    fireEvent.click(within(form).getByRole("button", { name: "Clear draft" }));
    expect(title.readOnly).toBe(false);
    expect(body.readOnly).toBe(false);
    expect(document.activeElement).toBe(title);
  });

  it("disables Clear draft while a retry is in flight and keeps focus on the composer if Clear draft runs while writing is blocked", async () => {
    const { form, request, save, setPending } = startSave();

    await act(async () => {
      request.reject(
        new CrmNoteOutcomeUnknownError(
          "The note may have been saved, but its answer couldn’t be read.",
        ),
      );
    });
    setPending(false);

    const retry = deferred();
    notes.createNote.mockReturnValue(retry.promise);
    fireEvent.click(save);
    setPending(true);

    const clear = within(form).getByRole("button", { name: "Clear draft" });
    expect(clear.hasAttribute("disabled")).toBe(true);
    fireEvent.click(clear);
    expect(within(form).queryByRole("alert")).not.toBeNull();

    await act(async () => {
      retry.reject(
        new CrmNoteOutcomeUnknownError(
          "The note may have been saved, but its answer couldn’t be read.",
        ),
      );
    });
    notes.configured = false;
    setPending(false);

    const enabledClear = within(form).getByRole("button", {
      name: "Clear draft",
    });

    enabledClear.focus();
    fireEvent.click(enabledClear);
    expect(document.activeElement).toBe(form);
    expectFocusKept();
  });
});
