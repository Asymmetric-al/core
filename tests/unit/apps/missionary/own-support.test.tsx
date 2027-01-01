// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SupportPage from "../../../../apps/missionary/app/support/page-client";
import { AppShell } from "../../../../apps/missionary/components/app-shell";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type { OwnSupportAccountsAnswer } from "@asym/api/field-accounts/own-answer";

const ROUTE = "/api/missionary/support";
const TITLE = "Missionary Dashboard";
const PAGE = "apps/missionary/app/support/page.tsx";
const NOT_STARTED = "Your support account hasn’t started yet";

const PROHIBITED =
  /\b(available|withdraw\w*|wallet|paid|payable|ready|synced|guaranteed|your money|phase|balance|zero|0\.00)\b|\$|field_account|not_started/iu;

const FOUND: OwnSupportAccountsAnswer = {
  state: "found",
  accounts: [
    {
      fieldAccountId: "f1",
      legalEntityName: "Quiet Org Inc.",
      currency: "usd",
      status: "not_started",
    },
  ],
  observedAt: "2026-12-23T10:05:00Z",
};

const none = () => Response.json({ state: "not_found" });

const broken = () =>
  Response.json({ error: "It couldn’t be read." }, { status: 503 });

let own: () => Response | Promise<Response>;
let asked: string[];
let client: QueryClient;

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "own-support-test",
};

beforeEach(() => {
  own = () => Response.json(FOUND);
  asked = [];
  client = new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: false } },
  });
  document.title = TITLE;
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", (route: string) => {
    asked.push(route);

    return Promise.resolve(
      route === ROUTE
        ? own()
        : Response.json({ error: "Not here" }, { status: 401 }),
    );
  });
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  client.clear();
  vi.unstubAllGlobals();
});

const show = (pathname = "/support") =>
  render(
    <AppRouterContext value={router}>
      <PathnameContext value={pathname}>
        <QueryClientProvider client={client}>
          <AppShell role="missionary">
            <SupportPage />
          </AppShell>
        </QueryClientProvider>
      </PathnameContext>
    </AppRouterContext>,
  );

const entry = { name: "Support account" };

describe("AL-1137: a missionary's own support account", () => {
  it("shows the legal entity, the currency and that it has not started, and a way in from the menu", async () => {
    const view = show();
    await expect(view.findByText(NOT_STARTED)).resolves.toBeTruthy();

    const item = view.getByRole("listitem", { name: "Quiet Org Inc." });
    expect(item.textContent).toContain("Kept in USD");
    expect(
      view.getByRole("heading", { level: 1, name: "Support account" }),
    ).toBeTruthy();
    expect(view.getByRole("link", entry).getAttribute("href")).toBe("/support");
    expect(asked.filter((route) => route === ROUTE)).toHaveLength(1);
    expect(view.container.textContent).not.toMatch(PROHIBITED);
    expect(document.title).toBe("Support account | Missionary Dashboard");
    view.unmount();
    expect(document.title).toBe(TITLE);
  });

  it("keeps its tab title when the workspace writes its own later, and hands the latest back", async () => {
    const view = show();
    await view.findByText(NOT_STARTED);
    document.title = "Missionary Dashboard | Quiet Org";
    await waitFor(() =>
      expect(document.title).toBe("Support account | Missionary Dashboard"),
    );
    view.unmount();
    expect(document.title).toBe("Missionary Dashboard | Quiet Org");
    document.title = "Partners";
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(document.title).toBe("Partners");
  });

  it("gives way to a title written in the same step in which the person leaves", async () => {
    const view = show();
    await view.findByText(NOT_STARTED);
    document.title = "Partners";
    view.unmount();
    expect(document.title).toBe("Partners");
  });

  it("makes no title of its own when the page has none yet, and takes over the one that comes", async () => {
    document.querySelector("title")?.remove();
    const view = show();
    await view.findByText(NOT_STARTED);
    expect(document.querySelectorAll("title")).toHaveLength(0);
    const late = document.createElement("title");
    late.textContent = TITLE;
    document.head.append(late);
    await waitFor(() =>
      expect(document.title).toBe("Support account | Missionary Dashboard"),
    );
    expect(document.querySelectorAll("title")).toHaveLength(1);
    view.unmount();
    expect(late.textContent).toBe(TITLE);
  });

  it("leaves the tab title alone while the answer is still open", async () => {
    const answer = Promise.withResolvers<Response>();
    own = () => answer.promise;
    const view = show();
    await view.findByText("Loading this page");
    expect(document.title).toBe(TITLE);
    answer.resolve(none());
    await view.findByText("Page not found");
    expect(document.title).toBe(TITLE);
  });

  it("asks again on return to the tab, for the page and for the menu entry", async () => {
    own = none;
    const view = show();
    await view.findByText("Page not found");

    const comeBack = () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    };

    own = () => Response.json(FOUND);
    comeBack();
    await expect(view.findByRole("link", entry)).resolves.toBeTruthy();
    expect(view.getByText(NOT_STARTED)).toBeTruthy();
    own = none;
    comeBack();
    await waitFor(() => expect(view.queryByText(NOT_STARTED)).toBeNull());
    expect(view.queryByRole("link", entry)).toBeNull();
    expect(document.title).toBe(TITLE);
  });

  it("keeps the account and the menu entry in place while it asks again", async () => {
    const view = show();
    const account = await view.findByText(NOT_STARTED);
    const answer = Promise.withResolvers<Response>();
    own = () => answer.promise;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() =>
      expect(asked.filter((route) => route === ROUTE)).toHaveLength(2),
    );
    expect(view.getByText(NOT_STARTED)).toBe(account);
    expect(view.getByRole("link", entry)).toBeTruthy();
    answer.resolve(none());
    await view.findByText("Page not found");
    expect(view.queryByText(NOT_STARTED)).toBeNull();
    expect(view.queryByRole("link", entry)).toBeNull();
  });

  it("gives a notice in place of accounts that look the same, and shows the account after a fresh read", async () => {
    own = () => Response.json({ state: "multiple" });
    const view = show();

    const notice = await view.findByText(
      "This page can’t show your support accounts separately yet. Contact the finance team at your organization for details.",
    );

    expect(notice.closest('[role="status"]')).toBeTruthy();
    expect(view.queryByRole("list", { name: "Support accounts" })).toBeNull();
    expect(view.container.textContent).not.toMatch(/Quiet Org Inc|USD|f1/u);
    expect(view.getByRole("link", entry)).toBeTruthy();
    own = () => Response.json(FOUND);
    await client.invalidateQueries();
    await view.findByText(NOT_STARTED);
    expect(notice.isConnected).toBe(false);
  });

  it("shows each of several accounts", async () => {
    own = () =>
      Response.json({
        ...FOUND,
        accounts: [
          ...FOUND.accounts,
          {
            ...FOUND.accounts[0],
            fieldAccountId: "f2",
            legalEntityName: "Quiet Org Canada",
            currency: "cad",
          },
        ],
      });
    const view = show();
    await expect(view.findAllByText(NOT_STARTED)).resolves.toHaveLength(2);
    expect(
      view.getByRole("listitem", { name: "Quiet Org Canada" }).textContent,
    ).toContain("Kept in CAD");
  });

  it("answers as any unknown page, with no menu entry and no hint, without access", async () => {
    own = none;
    const view = show();
    await expect(
      view.findByRole("heading", { level: 1, name: "Page not found" }),
    ).resolves.toBeTruthy();
    expect(view.getByRole("link", { name: "Return home" })).toBeTruthy();
    expect(view.queryByRole("link", entry)).toBeNull();
    expect(view.container.textContent).not.toMatch(/support/iu);
    expect(document.title).toBe(TITLE);
    expect(readFileSync(PAGE, "utf-8")).not.toMatch(/metadata|title/iu);
  });

  it("never says not found, and adds no menu entry, when it can’t tell", async () => {
    own = broken;
    const view = show();
    await expect(
      view.findByText("We couldn’t load this", {}, { timeout: 4000 }),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Page not found")).toBeNull();
    expect(view.queryByRole("link", entry)).toBeNull();
    expect(document.title).toBe(TITLE);
    own = () => Response.json(FOUND);
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await expect(view.findByText(NOT_STARTED)).resolves.toBeTruthy();
    expect(view.getByRole("link", entry)).toBeTruthy();
  });

  it("takes the account and the menu entry away at the next reading after access is withdrawn", async () => {
    const view = show();
    await view.findByText(NOT_STARTED);
    own = none;
    await client.invalidateQueries();
    await waitFor(() => expect(view.queryByText(NOT_STARTED)).toBeNull());
    expect(view.getByText("Page not found")).toBeTruthy();
    expect(view.queryByRole("link", entry)).toBeNull();
  });
});

describe("AL-1153 recorded support", () => {
  const published = {
    ...FOUND.accounts[0],
    status: "published",
    exponent: 2,
    activity: [
      {
        kind: "gift_moved",
        occurredOn: "2026-12-22",
        amountMinor: "-100",
        supporter: null,
      },
      {
        kind: "gift_reversal",
        occurredOn: "2026-12-21",
        amountMinor: "-200",
        supporter: null,
      },
      {
        kind: "gift",
        occurredOn: "2026-12-20",
        amountMinor: "10000",
        supporter: "Ada Safe",
      },
    ],
  };

  it("keeps a published activity-only account free of any balance hint and clears failed rereads", async () => {
    own = () => Response.json({ ...FOUND, accounts: [published] });
    const view = show();
    await view.findByText("Gift reversal");
    expect(view.getByText("Moved to another purpose")).toBeTruthy();

    const details = view.getAllByText("View details");

    expect(details).toHaveLength(3);
    fireEvent.click(details[1] ?? view.container);
    expect(view.getByText(/The original gift stays on record/u)).toBeTruthy();
    expect(view.getAllByText("Private supporter")).toHaveLength(2);
    expect(view.getByText("Ada Safe")).toBeTruthy();
    expect(view.container.innerHTML).not.toMatch(
      /balance|pending|below zero|still being checked|hasn’t started/iu,
    );
    own = broken;
    await client.invalidateQueries();
    await view.findByText("We couldn’t load this");
    expect(view.queryByText("Ada Safe")).toBeNull();
    expect(view.queryByRole("link", entry)).toBeNull();
    expect(
      JSON.stringify(client.getQueryData(["missionary", "own-support"])),
    ).not.toContain("Ada Safe");
  });

  it.each([
    { pendingCount: "0", told: "" },
    {
      pendingCount: "1",
      told: "1 gift is still being checked, so this balance may change.",
    },
    {
      pendingCount: "1200",
      told: "1,200 gifts are still being checked, so this balance may change.",
    },
  ])(
    "says of $pendingCount undecided gifts only that the balance may change",
    async ({ pendingCount, told }) => {
      own = () =>
        Response.json({
          ...FOUND,
          accounts: [
            {
              ...published,
              balance: { amountMinor: "7500", pendingCount },
            },
          ],
        });
      const view = show();
      await view.findByText("Support balance");
      expect(
        view.queryByText(/being checked|being added/u)?.textContent ?? "",
      ).toBe(told);
    },
  );

  it("keeps separate ISO currencies, exact signed values, pending work and a missing reading distinct", async () => {
    own = () =>
      Response.json({
        ...FOUND,
        accounts: [
          {
            ...published,
            balance: { amountMinor: "-900719925474099312", pendingCount: "1" },
          },
          {
            ...published,
            fieldAccountId: "f2",
            currency: "jpy",
            exponent: 0,
            activity: [],
            balance: { amountMinor: "42", pendingCount: "0" },
          },
          {
            ...published,
            fieldAccountId: "f3",
            currency: "bhd",
            exponent: 3,
            activity: [],
            balance: null,
          },
        ],
      });
    const view = show();
    await view.findByText("Gift reversal");
    const text = view.container.textContent?.replaceAll(/\s/gu, " ");
    expect(text).toContain("-USD 9,007,199,254,740,993.12");
    expect(text).toContain("JPY 42");
    expect(text).toContain("Below zero");
    expect(text).toContain("1 gift is still being checked");
    expect(
      view.getByText(/1 gift is still being checked/u).getAttribute("dir"),
    ).toBe("auto");
    expect(text).toContain("The support balance couldn’t be read");
    expect(text).not.toMatch(
      /BHD 0|JPY 42\.00|payable|withdraw|available|combined/iu,
    );
    expect(view.getAllByText(/^As of/u)).toHaveLength(2);
    own = none;
    await client.invalidateQueries();
    await view.findByText("Page not found");
    expect(view.queryByText("Gift reversal")).toBeNull();
    expect(view.queryByRole("link", entry)).toBeNull();
    expect(client.getQueryData(["missionary", "own-support"])).toEqual({
      state: "not_found",
    });
  });
});
