// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { Activity, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ResourcePage from "../../../../apps/missionary/app/resources/library/[resourceId]/page-client";
import ResourcesPage from "../../../../apps/missionary/app/resources/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import { rememberOpened } from "../../../../apps/missionary/components/resource-library-data";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  OfferedResource,
  OfferedResourcesAnswer,
} from "@asym/api/resource-library/answer";
import type { TaskCounts } from "@asym/database/missionary-tasks";

const LETTERS: OfferedResource = {
  id: "00000000-0000-4000-8000-00000000b0b1",
  title: "Writing home",
  description: "For your first letter.\nTakes ten minutes.",
  link: "https://help.example.org/letters",
  category: "Fundraising",
  language: "English",
  format: "Video",
  size: "",
};

const BUDGET: OfferedResource = {
  ...LETTERS,
  id: "00000000-0000-4000-8000-00000000b0b2",
  title: "Keeping a budget",
  link: "https://money.example.net/",
  category: "",
  language: "",
  format: "",
};

const FULL: OfferedResourcesAnswer = {
  offered: true,
  resources: [BUDGET, LETTERS],
  categories: ["Fundraising"],
  total: 2,
  next: null,
};

const NONE: OfferedResourcesAnswer = {
  offered: false,
  resources: [],
  categories: [],
  total: 0,
  next: null,
};

const broken = () =>
  Response.json({ error: "It couldn’t be read." }, { status: 503 });

type Answer = () => Response | Promise<Response>;

const answers: Record<"guide" | "entry" | "list" | "one", Answer> = {
  guide: () => Response.json({ state: "not_offered" }),
  entry: () => Response.json({ state: "offered" }),
  list: () => Response.json(FULL),
  one: () => Response.json({ state: "offered", resource: LETTERS }),
};

const FIRST = { ...answers };

const asked: string[] = [];
const unexpected: string[] = [];
const push = vi.fn<(href: string) => void>();
let client: QueryClient;

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push,
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "resource-library-test",
};

beforeEach(() => {
  Object.assign(answers, FIRST);
  asked.length = 0;
  unexpected.length = 0;
  push.mockReset();
  client = new QueryClient();
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", (route: string, init: RequestInit = {}) => {
    asked.push(route);

    if (
      route === "/api/missionary/expenses" &&
      init.method === "GET" &&
      new Headers(init.headers).get("x-asym-expense-view") === "entry"
    ) {
      return Promise.resolve(Response.json({ state: "not_found" }));
    }

    if (route === "/api/missionary/starting-guide/entry") {
      return Promise.resolve(answers.guide());
    }

    if (route === "/api/missionary/check-in/entry") {
      return Promise.resolve(Response.json({ state: "not_offered" }));
    }

    if (route === "/api/missionary/support") {
      return Promise.resolve(Response.json({ state: "not_found" }));
    }

    if (route === "/api/missionary/resources/entry") {
      return Promise.resolve(answers.entry());
    }

    if (/^\/api\/missionary\/resources(?:\?|$)/u.test(route)) {
      return Promise.resolve(answers.list());
    }

    if (route.startsWith("/api/missionary/resources/")) {
      return Promise.resolve(answers.one());
    }

    if (route === "/api/follower-requests?status=pending") {
      return Promise.resolve(Response.json({ requests: [] }));
    }

    if (route.startsWith("/api/missionary/tasks/counts?")) {
      const counts: TaskCounts = {
        by_status: {
          not_started: 0,
          in_progress: 0,
          waiting: 0,
          completed: 0,
          deferred: 0,
        },
        overdue: 0,
        due_today: 0,
        oldest_overdue: null,
      };

      return Promise.resolve(Response.json(counts));
    }

    if (
      route === "/api/missionary/portal" ||
      route === "/api/auth/session?profile=1"
    ) {
      return Promise.resolve(
        Response.json({ error: "Not here" }, { status: 401 }),
      );
    }

    unexpected.push(route);
    throw new Error(`Unexpected route ${route}`);
  });
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  client.clear();
  vi.unstubAllGlobals();
});

const framed = (page: React.ReactNode, query: string, pathname: string) => (
  <AppRouterContext value={router}>
    <PathnameContext value={pathname}>
      <PathParamsContext value={{ resourceId: LETTERS.id }}>
        <SearchParamsContext value={new URLSearchParams(query)}>
          <QueryClientProvider client={client}>
            <main>{page}</main>
          </QueryClientProvider>
        </SearchParamsContext>
      </PathParamsContext>
    </PathnameContext>
  </AppRouterContext>
);

const show = (page: React.ReactNode, query = "", pathname = "/resources") =>
  render(framed(page, query, pathname));

const showOne = (query = "") =>
  show(<ResourcePage />, query, `/resources/library/${LETTERS.id}`);

describe("AL-2145: Resources in the missionary's menu", () => {
  const menuAfterResourceCheck = async () => {
    const view = show(
      <AppShell role="missionary">
        <p>Page</p>
      </AppShell>,
      "",
      "/",
    );

    await waitFor(() =>
      expect(asked).toContain("/api/missionary/resources/entry"),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(unexpected).toEqual([]);

    return view;
  };

  it("shows Resources when only the library offers something", async () => {
    const view = await menuAfterResourceCheck();
    await expect(
      view.findByRole("link", { name: "Resources" }, { timeout: 4000 }),
    ).resolves.toBeTruthy();
  });

  it("shows none when neither a guide nor a resource is offered", async () => {
    answers.entry = () => Response.json({ state: "not_offered" });
    const view = await menuAfterResourceCheck();
    expect(view.queryByRole("link", { name: "Resources" })).toBeNull();
  });

  it("keeps the way in when it cannot tell", async () => {
    answers.entry = broken;
    const view = await menuAfterResourceCheck();
    await expect(
      view.findByRole("link", { name: "Resources" }, { timeout: 4000 }),
    ).resolves.toBeTruthy();
  });
});

describe("AL-2145: finding a resource", () => {
  it("lists each resource with the facts staff entered and where it opens (AC28-C38-03, AC28-C38-04)", async () => {
    const view = show(<ResourcesPage />);
    const link = await view.findByRole("link", { name: /Writing home/ });
    expect(link.getAttribute("href")).toBe(`/resources/library/${LETTERS.id}`);
    expect(link.textContent).toContain("Fundraising · English · Video");
    expect(link.textContent).toContain("Opens help.example.org");
    const plain = view.getByRole("link", { name: /Keeping a budget/ });
    expect(plain.textContent).not.toMatch(/unknown|not given|·|undefined/iu);
    expect(view.getByText("2 resources")).toBeTruthy();
    expect(view.container.querySelector("img")).toBeNull();
  });

  it("keeps search, category and page in the address, and carries them into a resource", async () => {
    answers.list = () => Response.json({ ...FULL, total: 60, next: "bmV4dA" });

    const view = show(<ResourcesPage />, "q=home&category=Fundraising");
    const link = await view.findByRole("link", { name: /Writing home/ });
    expect(asked).toContain(
      "/api/missionary/resources?q=home&category=Fundraising",
    );
    expect(link.getAttribute("href")).toBe(
      `/resources/library/${LETTERS.id}?q=home&category=Fundraising`,
    );
    expect(view.getByText("60 resources found")).toBeTruthy();
    expect(
      view.getByRole("link", { name: "Next page" }).getAttribute("href"),
    ).toBe("/resources?q=home&category=Fundraising&after=bmV4dA");
    expect(view.getByRole("link", { name: "All" }).getAttribute("href")).toBe(
      "/resources?q=home",
    );
    expect(
      view
        .getByRole("link", { name: "Fundraising" })
        .getAttribute("aria-current"),
    ).toBe("true");

    const field = view.getByRole("searchbox", { name: "Search resources" });
    expect(field).toHaveProperty("value", "home");
    fireEvent.change(field, { target: { value: " budget & tax " } });
    fireEvent.submit(view.getByRole("search"));
    expect(push).toHaveBeenCalledWith(
      "/resources?q=budget+%26+tax&category=Fundraising",
    );
  });

  it("keeps the search field, and the focus in it, while a new search is read", async () => {
    const view = show(<ResourcesPage />);
    const field = await view.findByRole("searchbox");
    field.focus();
    const later = Promise.withResolvers<Response>();
    answers.list = () => later.promise;
    view.rerender(framed(<ResourcesPage />, "q=home", "/resources"));
    expect(document.activeElement).toBe(field);
    expect(field).toHaveProperty("value", "home");
    expect(view.queryByRole("link", { name: /Keeping a budget/ })).toBeNull();
    later.resolve(Response.json({ ...FULL, resources: [LETTERS], total: 1 }));
    await expect(view.findByText("1 resource found")).resolves.toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("says nothing was found, and offers the way back to everything", async () => {
    answers.list = () => Response.json({ ...FULL, resources: [], total: 0 });

    const view = show(<ResourcesPage />, "q=zebra");
    await expect(view.findByText("Nothing found")).resolves.toBeTruthy();
    expect(view.queryByText("Nothing here right now")).toBeNull();
    expect(
      view.getByRole("link", { name: "Show everything" }).getAttribute("href"),
    ).toBe("/resources");
  });

  it("says nothing is offered only when neither a guide nor a resource is", async () => {
    answers.list = () => Response.json(NONE);
    const view = show(<ResourcesPage />);
    await expect(
      view.findByText("Nothing here right now"),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("search")).toBeNull();
    cleanup();
    client.clear();
    answers.guide = () =>
      Response.json({ state: "offered", title: "Your first month" });
    const guided = show(<ResourcesPage />);
    await guided.findByRole("link", { name: /Getting started/ });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(guided.queryByText("Nothing here right now")).toBeNull();
    expect(guided.queryByRole("search")).toBeNull();
  });

  it("never says there is nothing when it could not read", async () => {
    answers.list = broken;
    const view = show(<ResourcesPage />);
    const again = await view.findByRole("button", { name: "Try again" });
    expect(view.queryByText("Nothing here right now")).toBeNull();
    expect(view.queryByText("Nothing found")).toBeNull();
    answers.list = FIRST.list;
    fireEvent.click(again);
    await expect(
      view.findByRole("link", { name: /Writing home/ }),
    ).resolves.toBeTruthy();
  });

  it("offers the first page again when a later page has emptied", async () => {
    answers.list = () => Response.json({ ...FULL, resources: [], total: 3 });
    const view = show(<ResourcesPage />, "after=bmV4dA");
    await view.findByText("Nothing more on this page");
    expect(
      view
        .getByRole("link", { name: "Back to the first page" })
        .getAttribute("href"),
    ).toBe("/resources");
  });

  it("returns to the resource that was open, with the list read again", async () => {
    window.history.replaceState(null, "", `/resources/library/${LETTERS.id}`);
    const one = showOne("q=home");
    await one.findByRole("heading", { level: 1, name: "Writing home" });
    window.history.replaceState(null, "", "/resources?q=home");
    one.unmount();
    const view = show(<ResourcesPage />, "q=home");
    const link = await view.findByRole("link", { name: /Writing home/ });
    await waitFor(() => expect(document.activeElement).toBe(link));
    view.unmount();
    const later = show(<ResourcesPage />, "q=home");
    const same = await later.findByRole("link", { name: /Writing home/ });
    expect(document.activeElement).not.toBe(same);
    expect(
      asked.filter((route) => route.startsWith("/api/missionary/resources?")),
    ).toHaveLength(2);
  });

  it("leaves the focus alone when another page came in between", async () => {
    window.history.replaceState(null, "", `/resources/library/${LETTERS.id}`);
    const one = showOne();
    await one.findByRole("heading", { level: 1, name: "Writing home" });
    window.history.replaceState(null, "", "/feed");
    one.unmount();
    window.history.replaceState(null, "", "/resources");
    const view = show(<ResourcesPage />);
    await view.findByRole("link", { name: /Writing home/ });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.activeElement).toBe(document.body);
  });

  it("shows the list after a link that names no resource", async () => {
    rememberOpened('not"a\\resource');
    const view = show(<ResourcesPage />);
    await expect(
      view.findByRole("link", { name: /Writing home/ }),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(view.getByRole("link", { name: /Writing home/ })).toBeTruthy();
  });
});

describe("AL-2145: returning to a list that was only hidden", () => {
  it("lands on the opened resource after the list was read again", async () => {
    const change = { hide(_hidden: boolean) {} };
    const list = <ResourcesPage />;

    function Kept() {
      const [hidden, setHidden] = useState(false);

      useEffect(() => {
        change.hide = setHidden;
      }, []);

      return <Activity mode={hidden ? "hidden" : "visible"}>{list}</Activity>;
    }

    const view = show(<Kept />);
    await view.findByRole("link", { name: /Writing home/ });
    act(() => change.hide(true));
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    rememberOpened(LETTERS.id);
    act(() => change.hide(false));
    await waitFor(() =>
      expect(
        asked.filter((route) => route === "/api/missionary/resources"),
      ).toHaveLength(2),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("link", { name: /Writing home/ }),
      ),
    );
  });
});

describe("AL-2145: opening a resource", () => {
  it("opens the other site in a new tab, named beforehand (AC28-C38-05)", async () => {
    const view = showOne("q=home");
    await view.findByRole("heading", { level: 1, name: "Writing home" });
    const link = view.getByRole("link", { name: /Open resource/ });
    expect(link.getAttribute("href")).toBe("https://help.example.org/letters");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(view.getByText("Opens help.example.org in a new tab.")).toBeTruthy();
    const facts = within(view.getByRole("main"));
    expect(facts.getByText("Format")).toBeTruthy();
    expect(facts.queryByText("Size")).toBeNull();
    expect(
      view.getByRole("link", { name: "Resources" }).getAttribute("href"),
    ).toBe("/resources?q=home");
  });

  it("asks for nothing back: no tick box, progress or required reading (AC28-C38-06)", async () => {
    const view = showOne();
    await view.findByRole("heading", { level: 1, name: "Writing home" });

    for (const role of ["checkbox", "progressbar", "meter", "button"]) {
      expect(view.queryByRole(role)).toBeNull();
    }

    expect(view.container.textContent).not.toMatch(
      /\b(complete|done|overdue|required|must|request access)\b/iu,
    );
  });

  it("says a withdrawn or unknown one is no longer available, without its name (AC28-C40-05)", async () => {
    answers.one = () => Response.json({ state: "not_available" });
    const view = showOne("category=Fundraising");
    await view.findByText("This resource isn’t available");
    expect(view.container.textContent).not.toContain("Writing home");
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByText(/request/iu)).toBeNull();
    expect(
      view.getByRole("link", { name: "Resources" }).getAttribute("href"),
    ).toBe("/resources?category=Fundraising");
  });

  it("tells a failed read apart, and tries again", async () => {
    answers.one = broken;
    const view = showOne();
    const again = await view.findByRole("button", { name: "Try again" });
    expect(view.queryByText("This resource isn’t available")).toBeNull();
    answers.one = FIRST.one;
    fireEvent.click(again);
    await expect(
      view.findByRole("heading", { level: 1, name: "Writing home" }),
    ).resolves.toBeTruthy();
  });

  it("never shows the text again after a withdrawal", async () => {
    const first = showOne();
    await first.findByRole("heading", { level: 1, name: "Writing home" });
    first.unmount();
    answers.one = broken;
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    const view = showOne();
    await view.findByRole("button", { name: "Try again" });
    expect(view.queryByText("Writing home")).toBeNull();
  });
});
