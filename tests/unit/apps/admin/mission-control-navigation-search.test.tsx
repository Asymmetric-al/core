// @vitest-environment jsdom

import { setPlatform } from "../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { MissionControlNavigationSearch } from "../../../../apps/admin/features/mission-control/components/navigation-search";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { clearScopedBrowserStorage } from "@asym/database/document-storage";
import { renderDocumentScope } from "../../packages/database/scope-fixture";

import type { StaffPersonaName } from "../../../fixtures/staff-personas";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";

let client: QueryClient;

const ignoreNavigation = () => {};

function Search({
  persona,
  onNavigate = ignoreNavigation,
}: {
  persona: StaffPersonaName;
  onNavigate?: (href: string) => void;
}) {
  const { role, capabilities } = STAFF_PERSONAS[persona];

  return (
    <QueryClientProvider client={client}>
      <MissionControlNavigationSearch
        role={role}
        capabilities={capabilities}
        onNavigate={onNavigate}
      />
    </QueryClientProvider>
  );
}

const scrollDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

beforeEach(() => {
  setPlatform("other");
  client = new QueryClient({
    defaultOptions: { queries: { enabled: false } },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (scrollDescriptor) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      scrollDescriptor,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

async function openAdminSearch() {
  const navigate = vi.fn<(url: string) => void>();

  const view = render(<Search persona="tenant_admin" onNavigate={navigate} />);

  const trigger = view.getAllByRole("button", {
    name: "Search pages in Mission Control",
  })[0];

  assert.isDefined(trigger);
  fireEvent.click(trigger);

  const search = await view.findByRole("combobox", {
    name: "Search Mission Control pages",
  });

  return { view, navigate, search };
}

describe("Mission Control navigation search", () => {
  it("FR-75 (e): names the header search with the words it shows, so speaking them reaches it (WCAG 2.5.3)", () => {
    const view = render(
      <MissionControlNavigationSearch
        role="admin"
        onNavigate={vi.fn<() => void>()}
      />,
    );

    const shown = view.getByText("Search pages…");
    const entry = shown.closest("button");
    assert.isNotNull(entry);

    const words = (shown.textContent ?? "").replace("…", "");

    expect(words).toBe("Search pages");
    expect(view.getAllByRole("button", { name: /^Search pages/ })).toContain(
      entry,
    );
    expect(view.getAllByRole("button", { name: /Search pages/ })).toHaveLength(
      view.getAllByRole("button").length,
    );
  });

  it("matches module and page aliases without exposing restricted destinations", async () => {
    const view = render(<Search persona="tenant_admin" />);

    const entry = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry);
    fireEvent.click(entry);

    const input = await view.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    fireEvent.change(input, { target: { value: "donations" } });
    await expect(
      view.findByRole("option", { name: "Contributions" }),
    ).resolves.toBeTruthy();
    fireEvent.change(input, { target: { value: "contact memos" } });
    await expect(
      view.findByRole("option", { name: "CRM › Notes" }),
    ).resolves.toBeTruthy();
    cleanup();

    const restricted = render(
      <MissionControlNavigationSearch
        role="staff"
        capabilities={["admin.dashboard.access"]}
        onNavigate={vi.fn<() => void>()}
      />,
    );

    const entry1 = restricted.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry1);
    fireEvent.click(entry1);
    fireEvent.change(await restricted.findByRole("combobox"), {
      target: { value: "donations" },
    });
    expect(
      restricted.queryByRole("option", { name: "Contributions" }),
    ).toBeNull();
  });

  it("finds Tasks by its follow-up queue and skips retired team work", async () => {
    const navigate = vi.fn<() => void>();

    const view = render(<Search persona="mobilizer" onNavigate={navigate} />);

    const trigger = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(trigger);
    fireEvent.click(trigger);

    const search = await view.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    for (const value of ["calls", "to-dos"]) {
      fireEvent.change(search, { target: { value } });
      expect(view.queryByRole("option", { name: "Tasks" }), value).toBeNull();
    }

    fireEvent.change(search, { target: { value: "follow-ups" } });
    expect(view.getByRole("option", { name: "Tasks" })).toBeTruthy();
    fireEvent.change(search, { target: { value: "Needs attention" } });
    fireEvent.click(view.getByRole("option", { name: "Tasks" }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/tasks");
  });

  it("preserves another modal's keyboard ownership", async () => {
    const view = render(
      <>
        <Search persona="tenant_admin" />
        <Dialog open>
          <DialogContent>
            <DialogTitle>Edit record</DialogTitle>
            <DialogDescription>Review changes before saving.</DialogDescription>
            <button type="button">Save record</button>
          </DialogContent>
        </Dialog>
      </>,
    );

    const save = await view.findByRole("button", { name: "Save record" });
    save.focus();
    fireEvent.keyDown(save, { key: "k", ctrlKey: true });
    expect(
      view.queryByRole("dialog", { name: "Mission Control navigation" }),
    ).toBeNull();
    expect(document.activeElement).toBe(save);
  });

  it("toggles an open palette when its non-editing control owns focus", async () => {
    const view = render(<Search persona="tenant_admin" />);

    const entry2 = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry2);
    fireEvent.click(entry2);
    const close = await view.findByRole("button", { name: "Close" });
    close.focus();
    fireEvent.keyDown(close, { key: "k", ctrlKey: true });
    await waitFor(() =>
      expect(
        view.queryByRole("dialog", { name: "Mission Control navigation" }),
      ).toBeNull(),
    );
  });

  it("advertises and runs this platform's own shortcut", async () => {
    setPlatform("apple");

    const view = render(<Search persona="tenant_admin" />);

    const trigger = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(trigger);

    await waitFor(() =>
      expect(trigger.getAttribute("aria-keyshortcuts")).toBe("Meta+K"),
    );
    expect(trigger.textContent).toContain("⌘K");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "k", ctrlKey: true });
    expect(view.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(trigger, { key: "k", metaKey: true });
    await view.findByRole("dialog", { name: "Mission Control navigation" });
    setPlatform("other");
  });

  it("opens advertised keyboard search with only the role's permitted routes", async () => {
    const view = render(<Search persona="finance" />);

    const trigger = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(trigger);

    trigger.focus();
    fireEvent.keyDown(trigger, { key: "k", ctrlKey: true });
    await view.findByRole("dialog", { name: "Mission Control navigation" });
    expect(view.getByRole("option", { name: "Web Studio" })).toBeTruthy();
    expect(view.getByRole("option", { name: "CRM" })).toBeTruthy();
    expect(view.getByRole("option", { name: "Contributions" })).toBeTruthy();

    for (const name of ["Member Care", "Email Studio", "Administration"]) {
      expect(view.queryByRole("option", { name }), name).toBeNull();
    }
  });

  it("runs a real navigation command and restores trigger focus on dismissal", async () => {
    const navigate = vi.fn<() => void>();

    const view = render(
      <Search persona="tenant_admin" onNavigate={navigate} />,
    );

    const trigger = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(trigger);

    fireEvent.click(trigger);

    const search = await view.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    fireEvent.change(search, { target: { value: "contributions" } });
    fireEvent.click(await view.findByRole("option", { name: "Contributions" }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/contributions");
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it.each([
    ["follow-ups", "Reports", "Reports", "/reports"],
    ["contact memos", "notes", "CRM › Notes", "/crm/notes"],
  ])(
    "selects the best match and opens it with Enter when replacing %s with %s",
    async (previous, query, label, href) => {
      const { view, navigate, search } = await openAdminSearch();
      fireEvent.change(search, { target: { value: previous } });
      expect(view.getByRole("option", { selected: true })).toBeTruthy();
      fireEvent.change(search, { target: { value: query } });

      const selected = view.getByRole("option", {
        name: label,
        selected: true,
      });

      expect(view.getAllByRole("option")[0]).toBe(selected);
      expect(search.getAttribute("aria-activedescendant")).toBe(selected.id);
      fireEvent.keyDown(search, { key: "Enter" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith(href);
    },
  );

  it("identifies the option Enter will open from idle through typing and pasting", async () => {
    const { view, navigate, search } = await openAdminSearch();

    for (const value of ["", "R", "Re", "Reports", "notes", "", "Reports"]) {
      fireEvent.change(search, { target: { value } });
      const selected = view.getByRole("option", { selected: true });
      expect(search.getAttribute("aria-activedescendant"), value).toBe(
        selected.id,
      );
    }

    fireEvent.keyDown(search, { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/reports");
  });

  it("keeps arrow-key selection after replacing an empty result", async () => {
    const { view, navigate, search } = await openAdminSearch();
    fireEvent.change(search, { target: { value: "Reports" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.change(search, { target: { value: "qqqqqqqq" } });
    expect(
      view.getByText("No matching pages. Try another page name."),
    ).toBeTruthy();
    expect(search.hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.keyDown(search, { key: "Enter" });
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: "Reports" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });

    const selected = view.getByRole("option", {
      name: "Support Hub › Reports",
      selected: true,
    });

    expect(search.getAttribute("aria-activedescendant")).toBe(selected.id);
    fireEvent.keyDown(search, { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/support/reports");
  });

  it("finds the pages inside a module", async () => {
    const navigate = vi.fn<() => void>();

    const view = render(
      <Search persona="tenant_admin" onNavigate={navigate} />,
    );

    const entry3 = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry3);
    fireEvent.click(entry3);

    const search = await view.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    fireEvent.change(search, { target: { value: "notes" } });
    fireEvent.click(await view.findByRole("option", { name: "CRM › Notes" }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/crm/notes");
  });

  it.each(["Organization updates", "Org updates"])(
    "opens Organization updates when staff search for %s",
    async (query) => {
      const navigate = vi.fn<(href: string) => void>();
      const view = render(<Search persona="finance" onNavigate={navigate} />);

      const trigger = view.getAllByRole("button", {
        name: "Search pages in Mission Control",
      })[0];

      assert.isDefined(trigger);
      fireEvent.click(trigger);

      const search = await view.findByRole("combobox", {
        name: "Search Mission Control pages",
      });

      fireEvent.change(search, { target: { value: query } });
      await view.findByRole("option", {
        name: "Ministry Updates › Org updates",
        selected: true,
      });
      fireEvent.keyDown(search, { key: "Enter" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/feed/org-updates");
    },
  );

  it.each(["all records", "records"])(
    "opens /crm when staff search for %s without duplicating the sub-page",
    async (query) => {
      const { view, navigate, search } = await openAdminSearch();
      fireEvent.change(search, { target: { value: query } });

      const selected = await view.findByRole("option", {
        name: "CRM",
        selected: true,
      });

      expect(view.getAllByRole("option")[0]).toBe(selected);
      expect(view.queryByRole("option", { name: /All records/ })).toBeNull();
      fireEvent.keyDown(search, { key: "Enter" });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/crm");
    },
  );

  it("does not intercept typing, composition, repeats, or a scoped handled shortcut", () => {
    const view = render(
      <>
        <input aria-label="Message" />
        <Search persona="tenant_admin" />
      </>,
    );

    // A real key press goes to the focused element.
    const message = view.getByRole("textbox", { name: "Message" });
    message.focus();
    fireEvent.keyDown(message, { key: "k", ctrlKey: true });
    message.blur();
    fireEvent.keyDown(document.body, {
      key: "k",
      ctrlKey: true,
      isComposing: true,
    });
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true, repeat: true });

    const handled = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });

    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(view.queryByRole("dialog")).toBeNull();
  });
});

test("debounces record lookups, cancels stale reads and remembers only scoped IDs under current rights", async () => {
  const tenantId = "50000000-0000-4000-8000-000000000001";
  const userId = "50000000-0000-4000-8000-000000000002";
  const assignmentId = "50000000-0000-4000-8000-000000000003";
  const id = "50000000-0000-4000-8000-000000000004";
  const donorId = "50000000-0000-4000-8000-000000000005";
  const otherId = "50000000-0000-4000-8000-000000000006";
  const workerId = crypto.randomUUID();
  const key = `asym.crm.recent::${userId}::${tenantId}`;
  const familyPrefix = `John & Mary${"𐐀".repeat(89)}`;
  localStorage.setItem(
    `asym.crm.recent::${userId}::${otherId}`,
    JSON.stringify([otherId]),
  );
  localStorage.setItem(
    `asym.crm.recent::${otherId}::${tenantId}`,
    JSON.stringify([otherId]),
  );
  history.replaceState(null, "", `/${tenantId}/`);
  const navigate = vi.fn<(href: string) => void>();
  const requests: { url: string; signal?: AbortSignal | null }[] = [];

  const fetchRecords = vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, signal: init?.signal });

    if (url.endsWith("q=jo")) {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    }

    if (url.includes("?recent=")) {
      return Response.json({ groups: [] });
    }

    return Response.json({
      groups: [
        {
          kind: "people",
          records: [
            {
              id,
              donorId,
              workerId: null,
              canOpenList: true,
              matchedBy: "email",
              displayName: "John Vale",
              lifecycleStatus: "archived",
              isRecent: url.includes("&recent="),
            },
            {
              id: workerId,
              donorId: null,
              workerId,
              canOpenList: false,
              matchedBy: "name",
              displayName: "Orchid Area",
              lifecycleStatus: "active",
              isRecent: false,
            },
            {
              id: assignmentId,
              donorId: null,
              workerId: null,
              canOpenList: false,
              matchedBy: "name",
              displayName: "Orchid Team",
              lifecycleStatus: "active",
              isRecent: false,
            },
          ],
        },
        {
          kind: "households",
          records: [
            {
              id: otherId,
              donorId: null,
              workerId: null,
              canOpenList: true,
              matchedBy: "name",
              displayName: `${familyPrefix} Family`,
              lifecycleStatus: "active",
              isRecent: false,
            },
            {
              id: "99999999-9999-4999-8999-999999999999",
              donorId: null,
              workerId: null,
              canOpenList: true,
              matchedBy: "name",
              displayName: "Old Oak Household",
              lifecycleStatus: "archived",
              isRecent: false,
            },
          ],
        },
      ],
    });
  });

  vi.stubGlobal("fetch", fetchRecords);

  const tree = (allowed: boolean) => (
    <DocumentScopeProvider
      scope={{ tenantId, userId, assignmentId, addressPrefix: `/${tenantId}` }}
    >
      <QueryClientProvider client={client}>
        <MissionControlNavigationSearch
          role="admin"
          capabilities={allowed ? ["admin.crm.manage"] : []}
          onNavigate={navigate}
        />
      </QueryClientProvider>
    </DocumentScopeProvider>
  );

  const view = render(tree(true));

  const open = async (allowed = true) => {
    const entry = view.getAllByRole("button", {
      name: allowed
        ? "Search pages and records in Mission Control"
        : "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry);
    fireEvent.click(entry);

    return await view.findByRole("combobox", {
      name: allowed
        ? "Search Mission Control pages and records"
        : "Search Mission Control pages",
    });
  };

  const search = await open();

  const type = (value: string) =>
    fireEvent.change(search, { target: { value } });

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  try {
    type("j");
    await act(() => vi.advanceTimersByTimeAsync(300));
    type("jo");
    await act(() => vi.advanceTimersByTimeAsync(199));
    expect(requests).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requests[0]?.url).toBe("/api/admin/crm/search?q=jo");
    type("jhon");
    expect(requests[0]?.signal?.aborted).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(200));
    await act(() => vi.advanceTimersByTimeAsync(1));
  } finally {
    vi.useRealTimers();
  }

  const record = await view.findByRole("option", { name: /John Vale/ });
  expect(record.textContent).toContain("Email");
  expect(view.getByRole("option", { name: /John Vale.*Archived/ })).toBe(
    record,
  );
  const options = view.getAllByRole("option");
  expect(options.indexOf(record)).toBeGreaterThan(
    options.indexOf(view.getByRole("option", { name: /John & Mary/ })),
  );
  expect(view.getByText("Archived people")).toBeDefined();
  expect(view.getByText("Households")).toBeDefined();
  const unavailable = view.getByRole("option", { name: "Orchid Team" });
  expect(unavailable.getAttribute("aria-disabled")).not.toBe("true");
  fireEvent.click(unavailable);
  expect(navigate).toHaveBeenCalledWith(
    `/crm/relationships?party=${assignmentId}`,
  );
  expect(localStorage.getItem(key)).toBe(JSON.stringify([assignmentId]));
  localStorage.removeItem(key);
  navigate.mockClear();
  const reopened = await open();
  fireEvent.change(reopened, { target: { value: "jo" } });
  expect(view.queryByText("John Vale")).toBeNull();
  await waitFor(() =>
    expect(requests.at(-1)?.url).toBe("/api/admin/crm/search?q=jo"),
  );
  expect(view.queryByText("John Vale")).toBeNull();
  expect(view.queryByText("Households")).toBeNull();
  fireEvent.change(reopened, { target: { value: "jhon" } });
  fireEvent.click(await view.findByRole("option", { name: /John Vale/ }));
  expect(navigate).toHaveBeenCalledWith(`/crm?donor=${donorId}`);
  expect(localStorage.getItem(key)).toBe(JSON.stringify([id]));
  const again = await open();
  await waitFor(() =>
    expect(requests.at(-1)?.url).toBe(`/api/admin/crm/search?recent=${id}`),
  );
  expect(view.queryByText("John Vale")).toBeNull();
  fireEvent.change(again, { target: { value: "jhon" } });
  const family = await view.findByRole("option", { name: /John & Mary/ });
  expect(requests.at(-1)?.url).toBe(
    `/api/admin/crm/search?q=jhon&recent=${id}`,
  );

  const promoted = view.getByRole("option", {
    name: /John Vale.*Archived.*Recent/,
  });

  const matches = view.getAllByRole("option");
  expect(matches.indexOf(promoted)).toBeLessThan(matches.indexOf(family));
  fireEvent.click(family);
  expect(navigate).toHaveBeenLastCalledWith(
    `/crm/relationships?party=${otherId}`,
  );
  expect(localStorage.getItem(key)).toBe(JSON.stringify([otherId, id]));
  const archivedSearch = await open();
  fireEvent.change(archivedSearch, { target: { value: "jhon" } });

  const archivedHousehold = await view.findByRole("option", {
    name: /Old Oak Household.*Archived/,
  });

  fireEvent.click(archivedHousehold);
  expect(navigate).toHaveBeenLastCalledWith(
    "/crm/relationships?party=99999999-9999-4999-8999-999999999999",
  );
  const aliasSearch = await open();
  fireEvent.change(aliasSearch, { target: { value: "orchid" } });
  fireEvent.click(await view.findByRole("option", { name: "Orchid Area" }));
  expect(navigate).toHaveBeenLastCalledWith(`/workers/${workerId}`);
  view.rerender(tree(false));
  const count = requests.length;
  const denied = await open(false);

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  try {
    fireEvent.change(denied, { target: { value: "jhon" } });
    await act(() => vi.advanceTimersByTimeAsync(300));
  } finally {
    vi.useRealTimers();
  }

  expect(view.queryByText("John Vale")).toBeNull();
  expect(requests).toHaveLength(count);
  clearScopedBrowserStorage({ explicitSignOut: true });
  expect(localStorage.getItem(key)).toBeNull();
});

test("keeps the last twenty distinct records separately for each staff member and organization", async () => {
  const userId = crypto.randomUUID();
  const tenantId = crypto.randomUUID();
  const ids = Array.from({ length: 21 }, () => crypto.randomUUID());

  const openRecords = async (
    user: string,
    tenant: string,
    records: string[],
  ) => {
    vi.resetModules();

    const view = await renderDocumentScope({
      tenantId: tenant,
      userId: user,
      assignmentId: crypto.randomUUID(),
      addressPrefix: `/${tenant}`,
    });

    const { rememberCrmRecord } =
      await import("../../../../packages/database/hooks/admin-crm-search");

    for (const id of records) {
      rememberCrmRecord(id);
    }

    view.unmount();

    return localStorage.getItem(`asym.crm.recent::${user}::${tenant}`);
  };

  const latest = ids.slice(1).reverse();
  await expect(openRecords(userId, tenantId, ids)).resolves.toBe(
    JSON.stringify(latest),
  );
  await expect(
    openRecords(crypto.randomUUID(), tenantId, ids.slice(0, 1)),
  ).resolves.toBe(JSON.stringify(ids.slice(0, 1)));
  await expect(
    openRecords(userId, crypto.randomUUID(), []),
  ).resolves.toBeNull();
  await expect(
    openRecords(
      userId,
      tenantId,
      ids.slice(1, 2).map((id) => id.toUpperCase()),
    ),
  ).resolves.toBe(JSON.stringify([...ids.slice(1, 2), ...latest.slice(0, -1)]));
  clearScopedBrowserStorage({ explicitSignOut: true });
});
