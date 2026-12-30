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

  it("replaces the single account with a notice for several and restores it after a fresh read", async () => {
    const view = show();
    await view.findByText(NOT_STARTED);
    const next = Promise.withResolvers<Response>();
    own = () => next.promise;
    const reading = client.invalidateQueries();
    await waitFor(() => expect(view.queryByText(NOT_STARTED)).toBeNull());
    expect(view.queryByText("Quiet Org Inc.")).toBeNull();
    next.resolve(Response.json({ state: "multiple" }));
    await reading;

    const notice = await view.findByText(
      "This page can’t show your support accounts separately yet. Contact the finance team at your organization for details.",
    );

    expect(notice.closest('[role="status"]')).toBeTruthy();
    expect(view.queryByText(NOT_STARTED)).toBeNull();
    expect(view.queryByRole("list", { name: "Support accounts" })).toBeNull();
    expect(view.container.textContent).not.toMatch(/Quiet Org Inc|USD|f1/u);
    expect(view.getByRole("link", entry)).toBeTruthy();
    own = () => Response.json(FOUND);
    await client.invalidateQueries();
    await view.findByText(NOT_STARTED);
    expect(notice.isConnected).toBe(false);
  });

  it("discards the previous account when the new authorization check fails", async () => {
    const view = show();
    await view.findByText(NOT_STARTED);
    own = broken;
    await client.invalidateQueries();
    await view.findByText("We couldn’t load this");
    expect(view.queryByText("Quiet Org Inc.")).toBeNull();
    expect(view.queryByRole("link", entry)).toBeNull();
    expect(document.title).toBe(TITLE);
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
