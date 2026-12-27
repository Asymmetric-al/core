// @vitest-environment jsdom

import { setPlatform } from "../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { MissionControlNavigationSearch } from "../../../../apps/admin/features/mission-control/components/navigation-search";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";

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
