// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EveAdminMemoryPanel } from "../../../../../apps/admin/app/(app)/settings/eve/admin-memory-panel";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { EveAdminMemoryAdminView } from "../../../../../packages/api/src/eve/admin-memory/types";

const timestamp = "2026-11-01T12:00:00.000Z";

type View = EveAdminMemoryAdminView & { requestId: string };

function createView(
  overrides: Partial<View["entries"][number]> = {},
  version = 1,
): View {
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
        title: "Project convention",
        updatedAt: timestamp,
        version,
        ...overrides,
      },
    ],
    history: [],
    settings: [],
  };
}

function ok(body: unknown) {
  return { ok: true, json: async () => body };
}

function receipt(init: RequestInit, view: View) {
  if (init.method === "DELETE") {
    return { ...view, mutation: { deleted: true } };
  }

  const body = z
    .looseObject({ action: z.string().optional() })
    .parse(JSON.parse(z.string().parse(init.body)));

  return body.action === "set_auto_save"
    ? { ...view, mutation: { stored: true } }
    : { ...view, mutation: { stored: true, entry: view.entries[0] } };
}

function stubFetch(onMutation: () => View = () => createView({}, 2)) {
  let view = createView();

  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method) {
        view = onMutation();

        return ok(receipt(init, view));
      }

      return ok(view);
    },
  );

  vi.stubGlobal("fetch", fetchMock);

  return fetchMock;
}

function mutationBodies(fetchMock: ReturnType<typeof stubFetch>) {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method)
    .map(([, init]) =>
      z.json().parse(JSON.parse(z.string().parse(init?.body))),
    );
}

function fieldDescription(field: HTMLElement) {
  const id = field.getAttribute("aria-describedby");

  return [...document.querySelectorAll("[id]")].find(
    (element) => element.id === id,
  );
}

function renderPanel() {
  return render(
    <QueryProvider>
      <EveAdminMemoryPanel />
    </QueryProvider>,
  );
}

beforeEach(() => getQueryClient().clear());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("Eve current memory pages", () => {
  function paramsFor(input: RequestInfo | URL) {
    return new URL(
      input instanceof Request ? input.url : input,
      "https://admin.example.test",
    ).searchParams;
  }

  const cursor = {
    id: "00000000-0000-4000-8000-000000000100",
    updatedAt: "2026-12-01T12:00:00.123456+00:00",
  };

  it("reaches the older page, starts a fresh search and edits and deletes the matched version", async () => {
    const first = { ...createView(), nextCursor: cursor };
    const older = createView({ id: "older", title: "Earlier convention" }, 7);
    const reads: URLSearchParams[] = [];

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH") {
          const edited = createView(
            { id: "older", title: "Earlier convention revised" },
            8,
          );

          older.entries = edited.entries;

          return ok({
            ...first,
            mutation: { stored: true, entry: edited.entries[0] },
          });
        }

        if (init?.method === "DELETE") {
          older.entries = [];

          return ok({ ...first, mutation: { deleted: true } });
        }

        const searchParams = paramsFor(input);

        reads.push(searchParams);

        return ok(
          searchParams.has("afterId") || searchParams.has("query")
            ? older
            : first,
        );
      },
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: "Older entries" }),
    );
    await screen.findByText("Earlier convention");
    expect(reads.at(-1)?.get("afterId")).toBe(cursor.id);
    expect(reads.at(-1)?.get("afterUpdatedAt")).toBe(cursor.updatedAt);
    expect(screen.queryByText("Project convention")).toBeNull();

    const search = screen.getByLabelText<HTMLInputElement>(
      "Search private memory",
    );

    expect(search.maxLength).toBe(100);
    fireEvent.change(search, { target: { value: " Earlier " } });
    await waitFor(() => expect(reads.at(-1)?.get("query")).toBe("Earlier"));
    expect(reads.at(-1)?.get("match")).toBe("contains");
    expect(reads.at(-1)?.has("afterId")).toBe(false);
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit: Earlier convention" }),
    );
    const title = screen.getByDisplayValue("Earlier convention");
    fireEvent.change(title, {
      target: { value: "Earlier convention revised" },
    });
    fireEvent.submit(title);

    const remove = await screen.findByRole("button", {
      name: "Delete: Earlier convention revised",
    });

    expect(screen.queryByText("Project convention")).toBeNull();
    fireEvent.click(remove);
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm delete" }),
    );
    await screen.findByText("No matching private memory.");
    expect(mutationBodies(fetchMock)).toEqual([
      expect.objectContaining({
        action: "edit",
        entryId: "older",
        expectedVersion: 7,
      }),
      { entryId: "older", expectedVersion: 8 },
    ]);
    expect(reads.at(-1)?.get("query")).toBe("Earlier");
  });

  it("resets the cursor when including deleted entries and keeps them read-only", async () => {
    const first = { ...createView(), nextCursor: cursor };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const searchParams = paramsFor(input);

      if (searchParams.has("afterId")) {
        return ok(createView({ id: "older", title: "Older entry" }));
      }

      return ok(
        searchParams.get("includeDeleted") === "true"
          ? createView({ title: "Old decision", isDeleted: true })
          : first,
      );
    });
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: "Older entries" }),
    );
    await screen.findByText("Older entry");
    const newer = screen.getByRole("button", { name: "Newer entries" });
    newer.focus();
    fireEvent.click(newer);
    await screen.findByText("Project convention");
    expect(document.activeElement).not.toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Older entries" }));
    await screen.findByText("Older entry");
    fireEvent.click(screen.getByRole("button", { name: "Show deleted" }));
    await screen.findByText("Old decision");
    expect(
      screen.queryByRole("button", { name: /^(Edit|Delete):/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hide deleted" }));
    await screen.findByText("Project convention");
  });
});

describe("Eve memory entry inline edit focus", () => {
  it("moves focus into the editor and back to the entry's Edit button on cancel", async () => {
    stubFetch();
    renderPanel();

    const edit = await screen.findByRole("button", {
      name: "Edit: Project convention",
    });

    edit.focus();
    fireEvent.click(edit);

    const title = await screen.findByDisplayValue("Project convention");
    await waitFor(() => expect(document.activeElement).toBe(title));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit: Project convention" }),
      ),
    );
  });

  it("returns focus to the entry's Edit button after a successful save", async () => {
    const fetchMock = stubFetch(() =>
      createView({ title: "Renamed convention" }, 2),
    );

    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit: Project convention" }),
    );
    const title = await screen.findByDisplayValue("Project convention");
    fireEvent.change(title, { target: { value: "Renamed convention" } });
    fireEvent.submit(title);

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit: Renamed convention" }),
      ),
    );
    expect(mutationBodies(fetchMock)).toHaveLength(1);
  });

  it("keeps focus on the deleted entry after the delete confirmation closes", async () => {
    stubFetch(() => createView({ isDeleted: true }, 2));
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: "Show deleted" }),
    );

    const remove = await screen.findByRole("button", {
      name: "Delete: Project convention",
    });

    remove.focus();
    fireEvent.click(remove);
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm delete" }),
    );

    await screen.findByText("Deleted");
    await waitFor(() => {
      const active = document.activeElement;
      expect(active).not.toBe(document.body);
      expect(active?.textContent).toContain("Project convention");
      expect(active?.textContent).toContain("Deleted");
    });
  });

  it("keeps focus on the Delete button while the delete is pending and after it fails", async () => {
    let resolveDelete: (value: unknown) => void = () => {};

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "DELETE"
          ? await new Promise((resolve) => {
              resolveDelete = resolve;
            })
          : ok(createView()),
      ),
    );
    renderPanel();

    const remove = await screen.findByRole("button", {
      name: "Delete: Project convention",
    });

    remove.focus();
    fireEvent.click(remove);
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm delete" }),
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(remove));

    await act(async () => {
      resolveDelete({
        ok: false,
        json: async () => ({ error: "Synthetic delete failure" }),
      });
    });
    await expect(
      screen.findByText("Synthetic delete failure"),
    ).resolves.toBeTruthy();
    expect(document.activeElement).toBe(remove);
  });

  it("moves focus to the memory search when the deleted entry is hidden", async () => {
    stubFetch(() => ({ ...createView(), entries: [] }));
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete: Project convention" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm delete" }),
    );

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Search private memory" }),
      ),
    );
  });
});

describe("Eve memory forms", () => {
  it("submits a new private memory with Enter from the title field", async () => {
    const fetchMock = stubFetch(() => createView());
    renderPanel();
    await screen.findByRole("button", { name: "Edit: Project convention" });
    const title = screen.getByRole("textbox", { name: "Title" });
    fireEvent.change(title, { target: { value: "Release notes" } });
    fireEvent.change(
      screen.getByRole("textbox", { name: "Advisory context" }),
      { target: { value: "Keep them short." } },
    );
    expect(title.closest("form")).not.toBeNull();
    fireEvent.submit(title);

    await waitFor(() =>
      expect(mutationBodies(fetchMock)).toEqual([
        {
          category: "preference",
          content: "Keep them short.",
          title: "Release notes",
        },
      ]),
    );
  });

  it("keeps Add private memory reachable and reports missing fields on the inputs", async () => {
    const fetchMock = stubFetch();
    renderPanel();
    await screen.findByRole("button", { name: "Edit: Project convention" });
    const add = screen.getByRole("button", { name: "Add private memory" });
    expect(add.hasAttribute("disabled")).toBe(false);
    expect(add.getAttribute("type")).toBe("submit");

    fireEvent.click(add);

    const title = screen.getByRole("textbox", { name: "Title" });
    const content = screen.getByRole("textbox", { name: "Advisory context" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(content.getAttribute("aria-invalid")).toBe("true");

    const titleError = fieldDescription(title);

    expect(titleError?.textContent).toBe("Enter a title.");

    const contentError = fieldDescription(content);

    expect(contentError?.textContent).toBe("Enter the advisory context.");
    expect(mutationBodies(fetchMock)).toHaveLength(0);

    fireEvent.change(title, { target: { value: "Release notes" } });
    expect(title.hasAttribute("aria-invalid")).toBe(false);
    expect(content.getAttribute("aria-invalid")).toBe("true");
  });

  it("reports a blank edit on the editor's fields instead of a disabled save", async () => {
    const fetchMock = stubFetch();
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit: Project convention" }),
    );
    const title = await screen.findByDisplayValue("Project convention");
    fireEvent.change(title, { target: { value: "  " } });
    const save = screen.getByRole("button", { name: "Save new version" });
    expect(save.hasAttribute("disabled")).toBe(false);

    await act(async () => {
      fireEvent.click(save);
    });

    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(fieldDescription(title)?.textContent).toBe("Enter a title.");
    expect(document.activeElement).toBe(title);
    expect(mutationBodies(fetchMock)).toHaveLength(0);
  });

  it("caps the editor's fields at the lengths the memory API accepts", async () => {
    stubFetch();
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit: Project convention" }),
    );

    // updateEveAdminMemorySchema: title up to 120 characters, content up to 4,000.
    const title =
      await screen.findByDisplayValue<HTMLInputElement>("Project convention");

    expect(title.maxLength).toBe(120);
    const editor = title.closest("form");
    const content = editor?.querySelector("textarea");
    expect(content?.maxLength).toBe(4000);
  });
});
