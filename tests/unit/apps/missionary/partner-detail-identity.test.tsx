// @vitest-environment jsdom

import { getQueryClient } from "@asym/database/providers";
import { MotionProvider } from "@asym/lib/motion-provider";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import { OpenPartnerFromLink } from "../../../../apps/missionary/app/donors/open-partner-from-link";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { serveWorkspace } from "./layout-shell";
import { partner } from "./partner-rows";

function pledge(amount: number) {
  return {
    id: `pledge-${amount}`,
    amount,
    currency: "USD",
    frequency: "Monthly",
    status: "active",
    start_date: "2026-01-01",
    total_paid: amount,
    total_expected: amount * 2,
    payments_completed: 1,
    payments_remaining: 1,
  };
}

function activity(title: string) {
  return { id: title, title, type: "call", date: null, currency: null };
}

const avery = {
  ...partner,
  id: "avery",
  email: "avery@example.test",
  activities: [activity("Called Avery")],
  recurring_donations: [pledge(11_711)],
};

const blair = {
  ...partner,
  id: "blair",
  name: "Blair Lake",
  initials: "BL",
  email: "blair@example.test",
  activities: [activity("Called Blair")],
  recurring_donations: [pledge(22_822)],
};

function monthly(amount: number) {
  return Response.json({
    support: [
      {
        donor_id: null,
        amount_cents: amount,
        currency: "usd",
        status: "active",
        next_date: null,
        invoice_status: "paid",
      },
    ],
  });
}

function setLayout(width: "min-width" | "max-width") {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes(width),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
}

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(640);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(560);
  setLayout("min-width");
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
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
  bfcacheId: "partners",
};

function workspace(search = "") {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/donors">
        <SearchParamsContext value={new URLSearchParams(search)}>
          <QueryClientProvider client={getQueryClient()}>
            <MotionProvider>
              <DonorsPageViewProvider>
                <DonorsPageRoster />
                <DonorsPageDetail />
                <OpenPartnerFromLink />
              </DonorsPageViewProvider>
            </MotionProvider>
          </QueryClientProvider>
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

async function openPartners() {
  const roster = vi.fn(() =>
    Response.json({ donors: [avery, blair], hasMore: false, nextOffset: null }),
  );

  serveWorkspace("identity", (path) => {
    if (path === "/api/missionary/donors?limit=50&offset=0") {
      return roster();
    }

    if (path === "/api/missionary/recurring?donorId=avery") {
      return monthly(5123);
    }

    if (path === "/api/missionary/recurring?donorId=blair") {
      return monthly(8456);
    }

    throw new Error(`Unexpected request ${path}`);
  });

  const view = await act(async () => render(workspace()));
  fireEvent.click(await screen.findByRole("button", { name: /^Blair Lake/ }));
  await screen.findByRole("heading", { name: blair.name });

  return { view, roster };
}

function choose(name: string) {
  const row = screen.getByRole("button", { name: new RegExp(`^${name}`) });
  act(() => row.focus());
  fireEvent.click(row);
  expect(row.getAttribute("aria-current")).toBe("true");

  return row;
}

async function openGifts(name: string, amount: string) {
  await screen.findByRole("heading", { name });
  fireEvent.click(await screen.findByRole("button", { name: "Monthly gifts" }));
  await screen.findByText(`Last confirmed at ${amount} a month`);
}

function opacity(element: HTMLElement) {
  let node: HTMLElement | null = element;
  let value = 1;

  while (node) {
    value *= Number(node.style.opacity || 1);
    node = node.parentElement;
  }

  return value;
}

async function switchFrame(from: string, to: string) {
  const heading = screen.getByRole("heading", { name: from });
  await waitFor(() => expect(opacity(heading)).toBe(1));
  const row = choose(to);
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  });
  expect(document.activeElement).toBe(row);
  expect(heading.isConnected).toBe(true);
  expect(opacity(heading)).toBeGreaterThan(0);

  return heading;
}

async function leavingPanel(from: string, to: string) {
  const heading = await switchFrame(from, to);
  const line = screen.getByText(/Last confirmed at/);
  expect(opacity(line)).toBeGreaterThan(0);

  return {
    heading: heading.textContent,
    monthly: line.textContent,
    pledge: screen.getByRole("heading", { level: 4, name: /^\$/ }).textContent,
  };
}

test("monthly gifts and pledges stay with the visible partner throughout a switch in either direction", async () => {
  await openPartners();
  fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
  await openGifts(blair.name, "$84.56");
  choose(avery.name);
  await openGifts(avery.name, "$51.23");

  const leavingAvery = await leavingPanel(avery.name, blair.name);
  await openGifts(blair.name, "$84.56");
  const leavingBlair = await leavingPanel(blair.name, avery.name);
  await openGifts(avery.name, "$51.23");

  expect([leavingAvery, leavingBlair]).toEqual([
    {
      heading: "Avery Stone",
      monthly: "Last confirmed at $51.23 a month",
      pledge: "$117.11",
    },
    {
      heading: "Blair Lake",
      monthly: "Last confirmed at $84.56 a month",
      pledge: "$228.22",
    },
  ]);
});

test("a refused roster refresh withdraws the open partner and amounts without waiting for the exit animation", async () => {
  const { roster } = await openPartners();
  fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
  await openGifts(blair.name, "$84.56");
  const heading = screen.getByRole("heading", { name: blair.name });
  await waitFor(() => expect(opacity(heading)).toBe(1));
  roster.mockReturnValueOnce(
    Response.json({ error: "Not your partners" }, { status: 403 }),
  );
  await act(async () => {
    await getQueryClient().refetchQueries({ queryKey: ["donors"] });
  });
  await screen.findByText("Not your partners");
  expect(screen.queryByText(/Last confirmed at/)).toBeNull();
  expect(screen.queryAllByText("$228.22")).toHaveLength(0);
  expect(heading.isConnected).toBe(false);
});

test("the outgoing partner keeps their own activity and contact details, and the new partner starts with a clean note", async () => {
  await openPartners();
  fireEvent.change(screen.getByLabelText("Activity note"), {
    target: { value: "Blair draft" },
  });
  await switchFrame(blair.name, avery.name);

  const oldNote = screen.getByLabelText("Activity note");
  expect(oldNote.closest("[inert]")).not.toBeNull();

  const activityText = screen.getByRole("tabpanel", {
    name: "Overview",
  }).textContent;

  await screen.findByRole("heading", { name: avery.name });
  const newNote = screen.getByLabelText("Activity note");
  expect(newNote.closest("[inert]")).toBeNull();
  expect(newNote).toHaveProperty("value", "");
  expect(screen.getByText("Called Avery")).toBeDefined();

  fireEvent.click(screen.getByRole("tab", { name: "Contact" }));
  const contact = await screen.findByRole("tabpanel", { name: "Contact" });
  expect(contact.textContent).toContain(avery.email);
  await switchFrame(avery.name, blair.name);
  const contactText = contact.textContent;
  await screen.findByRole("heading", { name: blair.name });
  expect(
    screen.getByRole("tabpanel", { name: "Contact" }).textContent,
  ).toContain(blair.email);

  expect.soft(activityText).toContain("Called Blair");
  expect.soft(activityText).not.toContain("Called Avery");
  expect.soft(contactText).toContain(avery.email);
  expect.soft(contactText).not.toContain(blair.email);
});

test("a partner link in the stacked layout moves focus to the new panel after the old one exits", async () => {
  setLayout("max-width");

  if (!Reflect.has(Element.prototype, "scrollIntoView")) {
    Element.prototype.scrollIntoView = () => {};

    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    });
  }

  const { view } = await openPartners();

  const back = () =>
    screen.getByRole("button", { name: "Back to partner list" });

  const previous = back();
  expect(document.activeElement).toBe(previous);
  view.rerender(workspace("partner=avery&from=home"));
  await screen.findByRole("heading", { name: avery.name });
  expect(previous.isConnected).toBe(false);
  expect(document.activeElement).toBe(back());
  expect(router.replace).toHaveBeenCalledExactlyOnceWith("/donors?from=home", {
    scroll: false,
  });
});
