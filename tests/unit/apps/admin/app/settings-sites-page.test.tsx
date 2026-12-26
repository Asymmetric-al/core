// @vitest-environment jsdom
import { toast } from "sonner";
import { MCProvider } from "@asym/lib/mission-control/context";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import {
  act,
  cleanup,
  fireEvent,
  render,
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

import SitesPage from "../../../../../apps/admin/app/(app)/settings/sites/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const h = {
  capabilities: ["sites.manage"],
  fetch:
    vi.fn<
      (url: string, init?: RequestInit) => Promise<ReturnType<typeof respond>>
    >(),
};

type Site = {
  id: string;
  name: string;
  is_default: boolean;
  status: "active" | "inactive";
  primary_domain: string | null;
  footer_credit: boolean;
};

type Settings = { sites: Site[]; brand: { display_name: string } | null };

type Reply = { status: number; body: unknown };

const DEFAULT_SITE: Site = {
  id: "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8",
  name: "GiveHope",
  is_default: true,
  status: "active",
  primary_domain: "give-hope-demo.localhost",
  footer_credit: false,
};

const SPANISH: Site = {
  id: "00000000-0000-4000-8000-00000000c0c1",
  name: "Spanish site",
  is_default: false,
  status: "active",
  primary_domain: null,
  footer_credit: false,
};

const OLD: Site = {
  id: "00000000-0000-4000-8000-00000000c0c2",
  name: "Old site",
  is_default: false,
  status: "inactive",
  primary_domain: null,
  footer_credit: false,
};

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    sites: [DEFAULT_SITE, OLD, SPANISH],
    brand: { display_name: "GiveHope" },
    ...overrides,
  };
}

function deferred<T>() {
  let settle!: (value: T) => void;

  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, resolve: settle };
}

type SiteServer = {
  reads: (Reply | Promise<Reply>)[];
  lastRead: Reply;
  posts: Record<string, (Reply | Promise<Reply>)[]>;
};

const server: SiteServer = {
  reads: [],
  lastRead: { status: 200, body: settings() },
  posts: {},
};

const NOT_JSON = Symbol("a body that is not JSON");

function respond(reply: Reply) {
  return reply.body === NOT_JSON
    ? new Response("<html>", { status: reply.status })
    : Response.json(reply.body, { status: reply.status });
}

function posts(path?: string) {
  return h.fetch.mock.calls.filter(
    ([url, init]) =>
      init?.method === "POST" && (path === undefined || url === path),
  );
}

function reads() {
  return h.fetch.mock.calls.filter(
    ([url, init]) =>
      url === "/api/admin/sites" && (init?.method ?? "GET") === "GET",
  );
}

function postBody(index = 0, path?: string) {
  const entry = posts(path)[index];
  assert.isDefined(entry);

  const body = entry[1]?.body;
  const payload: unknown = JSON.parse(z.string().parse(body));
  assert(payload instanceof Object && !Array.isArray(payload));

  return payload;
}

const staff = { id: "staff-user", email: "staff@example.test" };
let client: QueryClient;

const notificationId: unknown = expect.any(Number);
let toastStart = 0;

beforeEach(() => {
  toastStart = toast.getHistory().length;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === "/api/auth/session"
      ? Promise.resolve(Response.json({ user: staff }))
      : h.fetch(url, init),
  );
  h.capabilities = ["sites.manage"];
  server.reads = [];
  server.lastRead = { status: 200, body: settings() };
  server.posts = {};
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  h.fetch
    .mockReset()
    .mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") {
        if (url === "/api/admin/domains") {
          return respond({
            status: 200,
            body: {
              onboarding_enabled: false,
              home_primary_domain: null,
              domains: [],
              attempts: [],
            },
          });
        }

        const next = server.reads.shift();

        if (next) {
          const reply = await next;

          if (reply.status === 200) {
            server.lastRead = reply;
          }

          return respond(reply);
        }

        return respond(server.lastRead);
      }

      const queue = server.posts[url] ?? [];
      const next = queue.shift();

      return respond(next ? await next : { status: 500, body: {} });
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
  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: staff.id,
          email: staff.email,
          tenantId: "tenant-1",
          role: "admin",
          capabilities: h.capabilities,
        })}
      >
        <SitesPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

async function loaded() {
  const view = show();
  await view.findByRole("table", { name: "Sites in this organization" });

  return view;
}

function nameField(view: ReturnType<typeof show>) {
  const field = view.getByRole("textbox", { name: "Donor account name" });
  assert.instanceOf(field, HTMLInputElement);

  return field;
}

function siteButton(view: ReturnType<typeof show>, name: string) {
  const button = view.getByRole("button", { name });
  assert.instanceOf(button, HTMLButtonElement);

  return button;
}

function rowOf(view: ReturnType<typeof show>, name: string) {
  const table = view.getByRole("table", { name: "Sites in this organization" });

  const match = within(table)
    .getAllByRole("row")
    .find((row) => row.querySelector("td > span")?.textContent === name);

  assert.isDefined(match);

  return match;
}

describe("Mission Control's Sites screen (T4)", () => {
  it("shows the no-access note and calls no own API without sites.manage", async () => {
    h.capabilities = [];
    const view = show();
    expect(view.getByRole("heading", { level: 1, name: "Sites" })).toBeTruthy();
    const note = view.getByRole("note");
    expect(within(note).getByText("No access to Sites")).toBeTruthy();
    expect(
      within(note).getByText(
        "Your active assignment can't manage Sites. Ask an administrator of this organization.",
      ),
    ).toBeTruthy();
    expect(
      within(note)
        .getByRole("link", { name: "Go to home" })
        .getAttribute("href"),
    ).toBe("/");
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("shows the no-access note when the context grants other capabilities but not sites.manage", () => {
    h.capabilities = ["safety.restrict_publication"];
    const view = show();
    expect(view.getByText("No access to Sites")).toBeTruthy();
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("shows the no-access note when the read answers 403 with no code", async () => {
    server.reads.push({ status: 403, body: { error: "Forbidden" } });
    const view = show();
    await expect(view.findByText("No access to Sites")).resolves.toBeTruthy();
    expect(view.queryByRole("table")).toBeNull();
  });

  it("shows the no-access note when the read answers 403 NOT_PERMITTED", async () => {
    server.reads.push({
      status: 403,
      body: {
        error: "You can't manage Sites in this organization.",
        code: "NOT_PERMITTED",
      },
    });
    const view = show();
    await expect(view.findByText("No access to Sites")).resolves.toBeTruthy();
  });

  it("shows a busy region while the read loads", async () => {
    const pending = deferred<Reply>();
    server.reads.push(pending.promise);
    const view = show();
    const busy = await view.findByText("Loading Sites…");
    expect(busy.closest("[aria-busy='true']")).not.toBeNull();
    await act(async () => {
      pending.resolve({ status: 200, body: settings() });
    });
    await view.findByRole("table", { name: "Sites in this organization" });
  });

  it("offers Try again when the read fails, and loads on retry", async () => {
    server.reads.push({ status: 500, body: { code: "SITES_UNAVAILABLE" } });
    const view = show();
    await expect(
      view.findByText("Sites can't be loaded right now."),
    ).resolves.toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByRole("table", { name: "Sites in this organization" });
    expect(reads()).toHaveLength(2);
  });

  it("shows the empty state and an empty donor account name when there is neither", async () => {
    server.lastRead = { status: 200, body: { sites: [], brand: null } };
    const view = show();
    await expect(view.findByText("No Sites yet")).resolves.toBeTruthy();
    expect(view.getByRole("button", { name: "Create Site" })).toBeTruthy();

    const field = nameField(view);

    expect(field.value).toBe("");
    expect(siteButton(view, "Save").disabled).toBe(true);
  });

  it("uses one donor account name heading to label the field", async () => {
    const view = await loaded();
    const name = "Donor account name";
    const section = within(view.getByRole("region", { name }));
    expect(section.getAllByText(name)).toHaveLength(1);
    expect(section.getByRole("heading", { level: 2, name })).toBeTruthy();
    expect(section.getByLabelText(name)).toBe(nameField(view));
  });

  it("distinguishes the list of all Sites from the page heading", async () => {
    const view = await loaded();
    expect(view.getByRole("heading", { level: 1, name: "Sites" })).toBeTruthy();
    const list = within(view.getByRole("region", { name: "All Sites" }));
    expect(
      list.getByRole("heading", { level: 2, name: "All Sites" }),
    ).toBeTruthy();
    expect(
      list.getByRole("table", { name: "Sites in this organization" }),
    ).toBeTruthy();
  });

  it("lists every Site with its status, domain and an action named for it, none on the default", async () => {
    const view = await loaded();
    const defaultRow = rowOf(view, "GiveHope");
    expect(within(defaultRow).getByText("Default")).toBeTruthy();
    expect(within(defaultRow).getByText("Active")).toBeTruthy();
    expect(
      within(defaultRow).getByText("give-hope-demo.localhost"),
    ).toBeTruthy();
    expect(within(defaultRow).getByText("Always active")).toBeTruthy();
    expect(
      within(defaultRow).getByText("Domain give-hope-demo.localhost"),
    ).toBeTruthy();
    expect(within(defaultRow).getByText("Footer credit off")).toBeTruthy();
    expect(
      within(defaultRow).getByRole("button", { name: "Edit GiveHope" }),
    ).toBeTruthy();
    expect(
      within(defaultRow).queryByRole("button", {
        name: /Deactivate|Reactivate/,
      }),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: /Deactivate GiveHope/ }),
    ).toBeNull();
    const spanish = rowOf(view, "Spanish site");
    expect(within(spanish).getByText("Not connected")).toBeTruthy();
    expect(
      within(spanish).getByRole("button", { name: "Deactivate Spanish site" }),
    ).toBeTruthy();
    const old = rowOf(view, "Old site");
    expect(within(old).getByText("Inactive")).toBeTruthy();
    expect(
      within(old).getByRole("button", { name: "Reactivate Old site" }),
    ).toBeTruthy();
    expect(view.getByRole("region", { name: "Domains" })).toBeTruthy();
    expect(view.queryByRole("button", { name: /domain/i })).toBeNull();
  });

  it("creates a Site once for two clicks, sends the stripped name, and shows what the refetched read holds", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "Create Site" }));
    const dialog = await view.findByRole("dialog", { name: "Create a Site" });

    const field = within(dialog).getByLabelText("Site name");
    assert.instanceOf(field, HTMLInputElement);

    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.change(field, { target: { value: "  Typed site​ " } });
    const pending = deferred<Reply>();
    server.posts["/api/admin/sites"] = [pending.promise];
    server.reads.push({
      status: 200,
      body: settings({
        sites: [
          DEFAULT_SITE,
          OLD,
          SPANISH,
          {
            ...SPANISH,
            id: "00000000-0000-4000-8000-00000000c0c3",
            name: "Refetched site",
          },
        ],
      }),
    });
    const submit = within(dialog).getByRole("button", { name: "Create Site" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(posts("/api/admin/sites")).toHaveLength(1);
    expect(postBody(0, "/api/admin/sites")).toEqual({ name: "Typed site" });
    expect(field.value).toBe("Typed site");
    assert.instanceOf(submit, HTMLButtonElement);
    expect(submit.disabled).toBe(true);
    await act(async () => {
      pending.resolve({
        status: 201,
        body: {
          site: {
            ...SPANISH,
            id: "00000000-0000-4000-8000-00000000c0c3",
            name: "Answered site",
          },
        },
      });
    });
    await waitFor(() =>
      expect(view.queryByRole("dialog", { name: "Create a Site" })).toBeNull(),
    );
    await expect(
      view.findByText("Refetched site", { selector: "td > span" }),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Answered site")).toBeNull();
    expect(view.queryByText("Typed site")).toBeNull();

    const answeredSite: unknown = expect.stringContaining("Answered site");

    expect(toast.getHistory().slice(toastStart)).toContainEqual({
      type: "success",
      title: answeredSite,
      dismissible: true,
      id: notificationId,
    });
    expect(posts()).toHaveLength(1);
  });

  it("creates a Site once for two Enters", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "Create Site" }));
    const dialog = await view.findByRole("dialog", { name: "Create a Site" });
    const field = within(dialog).getByLabelText("Site name");
    fireEvent.change(field, { target: { value: "Spanish site" } });
    const pending = deferred<Reply>();
    server.posts["/api/admin/sites"] = [pending.promise];
    const form = field.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(posts("/api/admin/sites")).toHaveLength(1);
    await act(async () => {
      pending.resolve({ status: 201, body: { site: SPANISH } });
    });
  });

  it("keeps the create dialog open on a refusal, shows INVALID_NAME as the field's error, and refetches", async () => {
    const view = await loaded();
    const before = reads().length;
    fireEvent.click(view.getByRole("button", { name: "Create Site" }));
    const dialog = await view.findByRole("dialog", { name: "Create a Site" });
    fireEvent.change(within(dialog).getByLabelText("Site name"), {
      target: { value: "a\u0001b" },
    });
    server.posts["/api/admin/sites"] = [
      {
        status: 400,
        body: {
          error:
            "Use 1 to 160 characters, with nothing invisible and no spaces at the start or end.",
          code: "INVALID_NAME",
        },
      },
    ];
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Create Site" }),
    );
    await expect(
      within(dialog).findByText(
        "Use 1 to 160 characters, with nothing invisible and no spaces at the start or end.",
      ),
    ).resolves.toBeTruthy();
    expect(view.getByRole("dialog", { name: "Create a Site" })).toBeTruthy();
    await waitFor(() => expect(reads()).toHaveLength(before + 1));
  });

  it("asks before deactivating: Cancel and Escape send nothing, confirm sends one POST and stays open while pending", async () => {
    const view = await loaded();

    const opener = view.getByRole("button", {
      name: "Deactivate Spanish site",
    });

    fireEvent.click(opener);

    let dialog = await view.findByRole("alertdialog", {
      name: "Deactivate Spanish site?",
    });

    expect(
      within(dialog).getByText(
        "While it's inactive, its pages aren't shown to visitors. You can reactivate it at any time, and its pages come back without republishing.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));

    fireEvent.click(opener);
    dialog = await view.findByRole("alertdialog", {
      name: "Deactivate Spanish site?",
    });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(posts()).toHaveLength(0);

    fireEvent.click(opener);
    dialog = await view.findByRole("alertdialog", {
      name: "Deactivate Spanish site?",
    });
    const pending = deferred<Reply>();
    server.posts["/api/admin/sites/status"] = [pending.promise];
    server.reads.push({
      status: 200,
      body: settings({
        sites: [DEFAULT_SITE, OLD, { ...SPANISH, status: "inactive" }],
      }),
    });
    const confirm = within(dialog).getByRole("button", { name: "Deactivate" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(posts("/api/admin/sites/status")).toHaveLength(1);
    expect(postBody(0, "/api/admin/sites/status")).toEqual({
      siteId: SPANISH.id,
      status: "inactive",
    });
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(
      view.getByRole("alertdialog", { name: "Deactivate Spanish site?" }),
    ).toBeTruthy();
    assert.instanceOf(confirm, HTMLButtonElement);
    expect(confirm.disabled).toBe(true);
    await act(async () => {
      pending.resolve({
        status: 200,
        body: { site: { ...SPANISH, status: "inactive" } },
      });
    });
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());

    const reactivate = await view.findByRole("button", {
      name: "Reactivate Spanish site",
    });

    await waitFor(() => expect(document.activeElement).toBe(reactivate));
    expect(
      within(rowOf(view, "Spanish site")).getByText("Inactive"),
    ).toBeTruthy();
    expect(toast.getHistory().slice(toastStart)).toContainEqual({
      type: "success",
      title: "Spanish site is now inactive.",
      dismissible: true,
      id: notificationId,
    });
  });

  it("shows a refused deactivation inside the dialog and keeps it open", async () => {
    const view = await loaded();
    fireEvent.click(
      view.getByRole("button", { name: "Deactivate Spanish site" }),
    );

    const dialog = await view.findByRole("alertdialog", {
      name: "Deactivate Spanish site?",
    });

    server.posts["/api/admin/sites/status"] = [
      {
        status: 404,
        body: {
          error:
            "This Site isn't in this organization any more. Reload to see the current list.",
          code: "SITE_NOT_FOUND",
        },
      },
    ];
    fireEvent.click(within(dialog).getByRole("button", { name: "Deactivate" }));
    await expect(
      within(dialog).findByText(
        "This Site isn't in this organization any more. Reload to see the current list.",
      ),
    ).resolves.toBeTruthy();
    expect(view.getByRole("alertdialog")).toBeTruthy();
  });

  it("reactivates without asking, once for two clicks", async () => {
    const view = await loaded();
    const pending = deferred<Reply>();
    server.posts["/api/admin/sites/status"] = [pending.promise];
    server.reads.push({
      status: 200,
      body: settings({
        sites: [DEFAULT_SITE, { ...OLD, status: "active" }, SPANISH],
      }),
    });
    const button = view.getByRole("button", { name: "Reactivate Old site" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(posts("/api/admin/sites/status")).toHaveLength(1);
    expect(postBody(0, "/api/admin/sites/status")).toEqual({
      siteId: OLD.id,
      status: "active",
    });
    await act(async () => {
      pending.resolve({
        status: 200,
        body: { site: { ...OLD, status: "active" } },
      });
    });
    await expect(
      view.findByRole("button", { name: "Deactivate Old site" }),
    ).resolves.toBeTruthy();
    expect(toast.getHistory().slice(toastStart)).toContainEqual({
      type: "success",
      title: "Old site is now active.",
      dismissible: true,
      id: notificationId,
    });
  });

  it("saves the donor account name once for two clicks and two Enters, enabled only when it changes", async () => {
    const view = await loaded();

    const field = nameField(view);

    const save = siteButton(view, "Save");

    expect(field.value).toBe("GiveHope");
    expect(save.disabled).toBe(true);
    fireEvent.change(field, { target: { value: " GiveHope​" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(field, { target: { value: " Hope Givers " } });
    expect(save.disabled).toBe(false);

    const first = deferred<Reply>();
    server.posts["/api/admin/sites/brand"] = [first.promise];
    server.reads.push({
      status: 200,
      body: settings({ brand: { display_name: "Hope Givers (stored)" } }),
    });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(posts("/api/admin/sites/brand")).toHaveLength(1);
    expect(postBody(0, "/api/admin/sites/brand")).toEqual({
      displayName: "Hope Givers",
    });
    await act(async () => {
      first.resolve({
        status: 200,
        body: { brand: { display_name: "Hope Givers (answered)" } },
      });
    });
    await waitFor(() =>
      expect(nameField(view).value).toBe("Hope Givers (stored)"),
    );

    const answeredBrand: unknown = expect.stringContaining(
      "Hope Givers (answered)",
    );

    expect(toast.getHistory().slice(toastStart)).toContainEqual({
      type: "success",
      title: answeredBrand,
      dismissible: true,
      id: notificationId,
    });

    const again = nameField(view);

    fireEvent.change(again, { target: { value: "Second name" } });
    const second = deferred<Reply>();
    server.posts["/api/admin/sites/brand"] = [second.promise];
    const form = again.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(posts("/api/admin/sites/brand")).toHaveLength(2);
    await act(async () => {
      second.resolve({
        status: 200,
        body: { brand: { display_name: "Second name" } },
      });
    });
  });

  it("lets a cleared donor account name be sent and shows INVALID_NAME as the field's error", async () => {
    const view = await loaded();
    const field = view.getByRole("textbox", { name: "Donor account name" });
    fireEvent.change(field, { target: { value: "" } });

    const save = siteButton(view, "Save");

    expect(save.disabled).toBe(false);
    server.posts["/api/admin/sites/brand"] = [
      {
        status: 400,
        body: {
          error:
            "Use 1 to 160 characters, with nothing invisible and no spaces at the start or end.",
          code: "INVALID_NAME",
        },
      },
    ];
    fireEvent.click(save);
    await expect(
      view.findByText(
        "Use 1 to 160 characters, with nothing invisible and no spaces at the start or end.",
      ),
    ).resolves.toBeTruthy();
    expect(postBody(0, "/api/admin/sites/brand")).toEqual({ displayName: "" });
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });

  it("reads under the key [admin, site-settings] through ownApiFetch only", async () => {
    await loaded();
    expect(client.getQueryData(["admin", "site-settings"])).toEqual(settings());
    const firstCall = h.fetch.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[0]).toBe("/api/admin/sites");
  });
});

const INVALID_NAME_TEXT =
  "Use 1 to 160 characters, with nothing invisible and no spaces at the start or end.";

const INVALID_NAME_REPLY: Reply = {
  status: 400,
  body: { error: INVALID_NAME_TEXT, code: "INVALID_NAME" },
};

const UNAVAILABLE_TEXT =
  "Sites can't be loaded or changed right now. Try again.";

const BRAND = "/api/admin/sites/brand";
const STATUS = "/api/admin/sites/status";

async function refreshWithBrand(displayName: string) {
  server.reads.push({
    status: 200,
    body: settings({ brand: { display_name: displayName } }),
  });
  const before = reads().length;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["admin", "site-settings"] });
  });
  expect(reads()).toHaveLength(before + 1);
  expect(client.getQueryData(["admin", "site-settings"])).toMatchObject({
    brand: { display_name: displayName },
  });
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

describe("Mission Control's Sites screen, the fix round of pull request 2827", () => {
  it("keeps the draft and field mounted through a failed refresh and retry", async () => {
    const view = await loaded();
    const field = nameField(view);
    fireEvent.change(field, { target: { value: "Unsaved name" } });
    server.reads.push({ status: 500, body: { code: "SITES_UNAVAILABLE" } });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["admin", "site-settings"] });
    });
    const retry = await view.findByRole("button", { name: "Try again" });
    expect(nameField(view)).toBe(field);
    expect(field.value).toBe("Unsaved name");
    server.reads.push({ status: 200, body: settings() });
    fireEvent.click(retry);
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    expect(nameField(view)).toBe(field);
    expect(field.value).toBe("Unsaved name");
  });

  it.each([401, 403])(
    "hides cached settings when a refresh returns %d",
    async (status) => {
      const view = await loaded();
      server.reads.push({ status, body: {} });
      await act(async () => {
        await client.invalidateQueries({
          queryKey: ["admin", "site-settings"],
        });
      });
      await waitFor(() =>
        expect(
          view.queryByRole("textbox", { name: "Donor account name" }),
        ).toBeNull(),
      );
      expect(
        view.queryByRole("table", { name: "Sites in this organization" }),
      ).toBeNull();
    },
  );

  it("F1: shows what the database holds after a save whose refetch returns the earlier name", async () => {
    const view = await loaded();
    fireEvent.change(nameField(view), { target: { value: "Hope Givers" } });
    server.posts[BRAND] = [
      { status: 200, body: { brand: { display_name: "Hope Givers" } } },
    ];
    server.reads.push({ status: 200, body: settings() });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(reads()).toHaveLength(2));
    await waitFor(() => expect(nameField(view).value).toBe("GiveHope"));
  });

  it("F1: keeps the same field, and focus in the form, across a successful save", async () => {
    const view = await loaded();
    const field = nameField(view);
    field.focus();
    fireEvent.change(field, { target: { value: "Hope Givers" } });
    server.posts[BRAND] = [
      { status: 200, body: { brand: { display_name: "Hope Givers" } } },
    ];
    server.reads.push({
      status: 200,
      body: settings({ brand: { display_name: "Hope Givers" } }),
    });
    const form = field.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "success",
        title: "Donor account name saved as Hope Givers.",
        dismissible: true,
        id: notificationId,
      }),
    );
    await waitFor(() => expect(reads()).toHaveLength(2));
    await waitFor(() => expect(siteButton(view, "Save").disabled).toBe(true));
    expect(nameField(view)).toBe(field);
    expect(field.value).toBe("Hope Givers");
    expect(form.contains(document.activeElement)).toBe(true);
  });

  it("F1: sends no second save while one is in flight, though a refresh changes the stored name", async () => {
    const view = await loaded();
    const first = deferred<Reply>();
    server.posts[BRAND] = [
      first.promise,
      { status: 200, body: { brand: { display_name: "Third name" } } },
    ];
    fireEvent.change(nameField(view), { target: { value: "Hope Givers" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    expect(posts(BRAND)).toHaveLength(1);
    await refreshWithBrand("Renamed elsewhere");
    fireEvent.change(nameField(view), { target: { value: "Third name" } });
    const form = nameField(view).closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    expect(posts(BRAND)).toHaveLength(1);
    await act(async () => {
      first.resolve({
        status: 200,
        body: { brand: { display_name: "Hope Givers" } },
      });
    });
  });

  it("F1: shows the first save's refusal after a refresh replaced the stored name", async () => {
    const view = await loaded();
    const first = deferred<Reply>();
    server.posts[BRAND] = [first.promise];
    fireEvent.change(nameField(view), { target: { value: "a\u0001b" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await refreshWithBrand("Renamed elsewhere");
    await act(async () => {
      first.resolve(INVALID_NAME_REPLY);
    });
    await expect(view.findByText(INVALID_NAME_TEXT)).resolves.toBeTruthy();
    expect(nameField(view).getAttribute("aria-invalid")).toBe("true");
  });

  it("F1: keeps an unsaved draft when a refetch changes the stored name", async () => {
    const view = await loaded();
    const field = nameField(view);
    fireEvent.change(field, { target: { value: "My draft" } });
    await refreshWithBrand("Renamed elsewhere");
    expect(nameField(view)).toBe(field);
    expect(nameField(view).value).toBe("My draft");
    expect(siteButton(view, "Save").disabled).toBe(false);
  });

  it("F2: disables every Reactivate while one reactivation runs, and a click on another sends nothing", async () => {
    const OLDER: Site = {
      ...OLD,
      id: "00000000-0000-4000-8000-00000000c0c4",
      name: "Older site",
    };

    server.lastRead = {
      status: 200,
      body: settings({ sites: [DEFAULT_SITE, OLD, OLDER, SPANISH] }),
    };
    const view = await loaded();
    const pending = deferred<Reply>();
    server.posts[STATUS] = [pending.promise];
    fireEvent.click(view.getByRole("button", { name: "Reactivate Old site" }));

    const other = siteButton(view, "Reactivate Older site");

    expect(other.disabled).toBe(true);
    fireEvent.click(other);
    expect(posts(STATUS)).toHaveLength(1);
    await act(async () => {
      pending.resolve({
        status: 200,
        body: { site: { ...OLD, status: "active" } },
      });
    });
    await waitFor(() =>
      expect(siteButton(view, "Reactivate Older site").disabled).toBe(false),
    );
    expect(siteButton(view, "Reactivate Old site").disabled).toBe(false);
  });

  it("F4: moves focus to the donor account name, described by its error, when the name is refused", async () => {
    const view = await loaded();
    fireEvent.change(nameField(view), { target: { value: "" } });
    server.posts[BRAND] = [INVALID_NAME_REPLY];
    const save = view.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    const error = await view.findByText(INVALID_NAME_TEXT);
    await waitFor(() => expect(document.activeElement).toBe(nameField(view)));
    expect(
      nameField(view).getAttribute("aria-describedby")?.split(" "),
    ).toContain(error.id);
  });

  it("F4: moves focus to Site name, described by its error, when the name is refused", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "Create Site" }));
    const dialog = await view.findByRole("dialog", { name: "Create a Site" });

    const field = within(dialog).getByLabelText("Site name");
    assert.instanceOf(field, HTMLInputElement);

    fireEvent.change(field, { target: { value: "a\u0001b" } });
    server.posts["/api/admin/sites"] = [INVALID_NAME_REPLY];
    const submit = within(dialog).getByRole("button", { name: "Create Site" });
    submit.focus();
    fireEvent.click(submit);
    const error = await within(dialog).findByText(INVALID_NAME_TEXT);
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(
      error.id,
    );
  });

  it.each([
    ["a body that is not JSON", NOT_JSON],
    ["null", null],
    ["an object without sites", { brand: null }],
    [
      "a Site without its status",
      {
        sites: [
          {
            id: SPANISH.id,
            name: "Spanish site",
            is_default: false,
            primary_domain: null,
          },
        ],
        brand: null,
      },
    ],
  ])(
    "F5: shows the read-failed state for a 200 with %s, and never throws",
    async (_what, body) => {
      server.reads.push({ status: 200, body });
      const view = show();
      await expect(
        view.findByText("Sites can't be loaded right now."),
      ).resolves.toBeTruthy();
      expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(view.queryByRole("table")).toBeNull();
    },
  );

  it.each([
    ["a body that is not JSON", NOT_JSON],
    ["an object without a site", {}],
    ["a Site without its fields", { site: { id: SPANISH.id } }],
  ])(
    "F5: keeps Create open with the unavailable alert for a 201 with %s",
    async (_what, body) => {
      const view = await loaded();
      fireEvent.click(view.getByRole("button", { name: "Create Site" }));
      const dialog = await view.findByRole("dialog", { name: "Create a Site" });
      fireEvent.change(within(dialog).getByLabelText("Site name"), {
        target: { value: "Spanish site" },
      });
      server.posts["/api/admin/sites"] = [{ status: 201, body }];
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Create Site" }),
      );
      await expect(
        within(dialog).findByText(UNAVAILABLE_TEXT),
      ).resolves.toBeTruthy();
      expect(view.getByRole("dialog", { name: "Create a Site" })).toBeTruthy();
      expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
        expect.objectContaining({ type: "success" }),
      );
    },
  );

  it("F5: shows the unavailable alert, not a success, for a brand answer without its name", async () => {
    const view = await loaded();
    fireEvent.change(nameField(view), { target: { value: "Hope Givers" } });
    server.posts[BRAND] = [{ status: 200, body: { brand: {} } }];
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await expect(view.findByText(UNAVAILABLE_TEXT)).resolves.toBeTruthy();
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
      expect.objectContaining({ type: "success" }),
    );
  });

  it("F5: keeps Deactivate open with the unavailable alert for an answer that is not a Site", async () => {
    const view = await loaded();
    fireEvent.click(
      view.getByRole("button", { name: "Deactivate Spanish site" }),
    );

    const dialog = await view.findByRole("alertdialog", {
      name: "Deactivate Spanish site?",
    });

    server.posts[STATUS] = [
      { status: 200, body: { site: { id: SPANISH.id } } },
    ];
    fireEvent.click(within(dialog).getByRole("button", { name: "Deactivate" }));
    await expect(
      within(dialog).findByText(UNAVAILABLE_TEXT),
    ).resolves.toBeTruthy();
    expect(view.getByRole("alertdialog")).toBeTruthy();
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
      expect.objectContaining({ type: "success" }),
    );
  });

  it("F5: shows the unavailable alert, not a success, for a reactivation answer that is not a Site", async () => {
    const view = await loaded();
    server.posts[STATUS] = [{ status: 200, body: { site: { id: OLD.id } } }];
    fireEvent.click(view.getByRole("button", { name: "Reactivate Old site" }));
    await expect(view.findByText(UNAVAILABLE_TEXT)).resolves.toBeTruthy();
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
      expect.objectContaining({ type: "success" }),
    );
  });
});

describe("Mission Control's Sites screen, the last round of pull request 2827", () => {
  it("L1: after a save that committed and a failed refresh, holds the saved name until a read succeeds", async () => {
    const view = await loaded();
    fireEvent.change(nameField(view), { target: { value: "Hope Givers" } });
    server.posts[BRAND] = [
      { status: 200, body: { brand: { display_name: "Hope Givers (saved)" } } },
    ];
    server.reads.push({ status: 500, body: { code: "SITES_UNAVAILABLE" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await expect(
      view.findByText(
        "Couldn’t refresh Sites. Showing the last loaded settings.",
      ),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "success",
        title: "Donor account name saved as Hope Givers (saved).",
        dismissible: true,
        id: notificationId,
      }),
    );
    await waitFor(() =>
      expect(nameField(view).value).toBe("Hope Givers (saved)"),
    );

    const save = siteButton(view, "Save");

    await waitFor(() => expect(save.disabled).toBe(true));

    server.reads.push({
      status: 200,
      body: settings({ brand: { display_name: "Third name" } }),
    });
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(nameField(view).value).toBe("Third name"));
    expect(
      view.queryByText(
        "Couldn’t refresh Sites. Showing the last loaded settings.",
      ),
    ).toBeNull();
    expect(siteButton(view, "Save").disabled).toBe(true);
  });

  it("L1: keeps an edit typed after the committed save through the failed refresh and the next read", async () => {
    const view = await loaded();
    fireEvent.change(nameField(view), { target: { value: "Hope Givers" } });
    server.posts[BRAND] = [
      { status: 200, body: { brand: { display_name: "Hope Givers" } } },
    ];
    server.reads.push({ status: 500, body: { code: "SITES_UNAVAILABLE" } });
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await view.findByText(
      "Couldn’t refresh Sites. Showing the last loaded settings.",
    );
    await waitFor(() => expect(nameField(view).value).toBe("Hope Givers"));
    fireEvent.change(nameField(view), { target: { value: "Typed after" } });
    server.reads.push({
      status: 200,
      body: settings({ brand: { display_name: "Hope Givers" } }),
    });
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(
        view.queryByText(
          "Couldn’t refresh Sites. Showing the last loaded settings.",
        ),
      ).toBeNull(),
    );
    expect(nameField(view).value).toBe("Typed after");
  });
});

describe("AL-2671 N2 part 3 PR A: Site public identity and default-off footer credit", () => {
  const IDENTITY = "/api/admin/sites/identity";

  it("edits a Site name and toggles the default-off footer credit switch through /api/admin/sites/identity", async () => {
    const view = await loaded();
    const defaultRow = rowOf(view, "GiveHope");
    expect(within(defaultRow).getByText("Off")).toBeTruthy();

    fireEvent.click(
      within(defaultRow).getByRole("button", { name: "Edit GiveHope" }),
    );

    const dialog = await view.findByRole("dialog", {
      name: "Edit Site identity",
    });

    const nameInput = within(dialog).getByRole("textbox", {
      name: "Site name",
    });

    assert.instanceOf(nameInput, HTMLInputElement);

    expect(nameInput.value).toBe("GiveHope");

    const creditSwitch = within(dialog).getByRole("switch", {
      name: "Show Asymmetric.al credit in footer",
    });

    expect(creditSwitch.getAttribute("aria-checked")).toBe("false");

    const saveBtn = within(dialog).getByRole("button", {
      name: "Save changes",
    });

    assert.instanceOf(saveBtn, HTMLButtonElement);

    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(nameInput, { target: { value: "  GiveHope Global  " } });
    fireEvent.click(creditSwitch);
    expect(creditSwitch.getAttribute("aria-checked")).toBe("true");
    expect(saveBtn.disabled).toBe(false);

    server.posts[IDENTITY] = [
      {
        status: 200,
        body: {
          site: {
            ...DEFAULT_SITE,
            name: "GiveHope Global",
            footer_credit: true,
          },
        },
      },
    ];
    server.reads.push({
      status: 200,
      body: settings({
        sites: [
          { ...DEFAULT_SITE, name: "GiveHope Global", footer_credit: true },
          OLD,
          SPANISH,
        ],
      }),
    });

    fireEvent.click(saveBtn);
    await waitFor(() =>
      expect(
        view.queryByRole("dialog", { name: "Edit Site identity" }),
      ).toBeNull(),
    );
    expect(postBody(0, IDENTITY)).toEqual({
      siteId: DEFAULT_SITE.id,
      name: "GiveHope Global",
      footerCredit: true,
    });
    expect(toast.getHistory().slice(toastStart)).toContainEqual({
      type: "success",
      title: "GiveHope Global identity saved.",
      dismissible: true,
      id: notificationId,
    });
    const updatedRow = rowOf(view, "GiveHope Global");
    expect(within(updatedRow).getByText("On")).toBeTruthy();
  });

  it("sends only the changed field when renaming or toggling footer credit alone (N7)", async () => {
    const view = await loaded();

    fireEvent.click(
      within(rowOf(view, "GiveHope")).getByRole("button", {
        name: "Edit GiveHope",
      }),
    );

    const renameDialog = await view.findByRole("dialog", {
      name: "Edit Site identity",
    });

    fireEvent.change(
      within(renameDialog).getByRole("textbox", { name: "Site name" }),
      { target: { value: "GiveHope Renamed" } },
    );
    server.posts[IDENTITY] = [
      {
        status: 200,
        body: {
          site: {
            ...DEFAULT_SITE,
            name: "GiveHope Renamed",
            footer_credit: true,
          },
        },
      },
    ];
    server.reads.push({
      status: 200,
      body: settings({
        sites: [
          { ...DEFAULT_SITE, name: "GiveHope Renamed", footer_credit: true },
          OLD,
          SPANISH,
        ],
      }),
    });
    fireEvent.click(
      within(renameDialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(
        view.queryByRole("dialog", { name: "Edit Site identity" }),
      ).toBeNull(),
    );
    expect(postBody(0, IDENTITY)).toEqual({
      siteId: DEFAULT_SITE.id,
      name: "GiveHope Renamed",
    });

    fireEvent.click(
      within(rowOf(view, "GiveHope Renamed")).getByRole("button", {
        name: "Edit GiveHope Renamed",
      }),
    );

    const creditDialog = await view.findByRole("dialog", {
      name: "Edit Site identity",
    });

    fireEvent.click(
      within(creditDialog).getByRole("switch", {
        name: "Show Asymmetric.al credit in footer",
      }),
    );
    server.posts[IDENTITY] = [
      {
        status: 200,
        body: {
          site: {
            ...DEFAULT_SITE,
            name: "GiveHope Renamed",
            footer_credit: false,
          },
        },
      },
    ];
    server.reads.push({
      status: 200,
      body: settings({
        sites: [
          { ...DEFAULT_SITE, name: "GiveHope Renamed", footer_credit: false },
          OLD,
          SPANISH,
        ],
      }),
    });
    fireEvent.click(
      within(creditDialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(
        view.queryByRole("dialog", { name: "Edit Site identity" }),
      ).toBeNull(),
    );
    expect(postBody(1, IDENTITY)).toEqual({
      siteId: DEFAULT_SITE.id,
      footerCredit: false,
    });
  });

  it("locks both the Site name input and footer credit switch until save and refresh settle (N8)", async () => {
    const view = await loaded();
    fireEvent.click(
      within(rowOf(view, "GiveHope")).getByRole("button", {
        name: "Edit GiveHope",
      }),
    );

    const dialog = await view.findByRole("dialog", {
      name: "Edit Site identity",
    });

    const nameInput = within(dialog).getByRole("textbox", {
      name: "Site name",
    });

    assert.instanceOf(nameInput, HTMLInputElement);

    const creditSwitch = within(dialog).getByRole("switch", {
      name: "Show Asymmetric.al credit in footer",
    });

    fireEvent.change(nameInput, { target: { value: "GiveHope In Flight" } });

    const saveDeferred = deferred<Reply>();
    const refreshDeferred = deferred<Reply>();
    server.posts[IDENTITY] = [saveDeferred.promise];
    server.reads.push(refreshDeferred.promise);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => {
      expect(creditSwitch.getAttribute("aria-disabled")).toBe("true");
      expect(nameInput.disabled).toBe(true);
    });

    saveDeferred.resolve({
      status: 200,
      body: {
        site: {
          ...DEFAULT_SITE,
          name: "GiveHope In Flight",
          footer_credit: false,
        },
      },
    });

    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "success",
        title: "GiveHope In Flight identity saved.",
        dismissible: true,
        id: notificationId,
      }),
    );
    expect(nameInput.disabled).toBe(true);
    expect(creditSwitch.getAttribute("aria-disabled")).toBe("true");

    refreshDeferred.resolve({
      status: 200,
      body: settings({
        sites: [
          { ...DEFAULT_SITE, name: "GiveHope In Flight", footer_credit: false },
          OLD,
          SPANISH,
        ],
      }),
    });

    await waitFor(() =>
      expect(
        view.queryByRole("dialog", { name: "Edit Site identity" }),
      ).toBeNull(),
    );
  });

  it("shows an inline INVALID_NAME error, keeps the Edit Site identity dialog open, and focuses the enabled Site name input", async () => {
    const view = await loaded();
    fireEvent.click(view.getByRole("button", { name: "Edit Spanish site" }));

    const dialog = await view.findByRole("dialog", {
      name: "Edit Site identity",
    });

    const nameInput = within(dialog).getByRole("textbox", {
      name: "Site name",
    });

    assert.instanceOf(nameInput, HTMLInputElement);

    fireEvent.change(nameInput, { target: { value: "North\u202ESite" } });

    const saveButton = within(dialog).getByRole("button", {
      name: "Save changes",
    });

    saveButton.focus();
    expect(document.activeElement).toBe(saveButton);
    const pendingReply = deferred<Reply>();
    server.posts[IDENTITY] = [pendingReply.promise];
    fireEvent.click(saveButton);
    await waitFor(() => expect(nameInput.disabled).toBe(true));
    await act(async () => {
      pendingReply.resolve({
        status: 400,
        body: {
          code: "INVALID_NAME",
          error:
            "Use 1 to 160 characters, with nothing invisible and no spaces at the start or end.",
        },
      });
    });
    await expect(
      within(dialog).findByText(
        "Use 1 to 160 characters, with nothing invisible and no spaces at the start or end.",
      ),
    ).resolves.toBeTruthy();
    await waitFor(() => {
      expect(nameInput.disabled).toBe(false);
      expect(document.activeElement).toBe(nameInput);
    });
    expect(
      view.getByRole("dialog", { name: "Edit Site identity" }),
    ).toBeTruthy();
  });
});
