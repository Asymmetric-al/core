// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageActivityDialogs } from "../../../../apps/missionary/app/donors/donors-page-dialogs";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const LOG_REASON =
  "Notes, calls and meetings are only for partners on your own list";

const EDIT_REASON = "Only partners on your own list can be edited here";
const TASK_REASON = "Tasks are only for partners on your own list";

const giver: Donor = {
  id: "giver",
  name: "Grace Giver",
  initials: "GG",
  type: "Individual",
  status: "Active",
  total_given: null,
  last_gift_date: "2026-12-01T00:00:00.000Z",
  last_gift_amount: null,
  has_gift_history: true,
  frequency: "",
  email: "grace@example.test",
  phone: "555-0100",
  preferred_contact: null,
  location: "",
  address: {},
  joined_date: "2026-12-01",
  tags: [],
  score: 0,
  activities: [],
  recurring_donations: [],
  has_active_pledge: false,
  is_anonymous: false,
  own_partner: false,
  can_edit: false,
  contact_wish: null,
};

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "missionary-1",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  if (request === "GET /api/missionary/recurring?donorId=giver") {
    return Response.json({
      support: [
        {
          donor_id: "00000000-0000-4000-8000-0000000000d1",
          amount_cents: 2500,
          currency: "usd",
          status: "active",
          next_date: "2027-01-15",
          invoice_status: "paid",
          end_date: "2028-01-31",
        },
      ],
      truncated: false,
    });
  }

  unexpected.push(request);
  throw new Error(request);
}

function Probe() {
  const view = useDonorsPageViewFields();

  return (
    <>
      <button type="button" onClick={() => view.donors.selectById("giver")}>
        Select giver
      </button>
      <button type="button" onClick={() => view.noteComposer.open("call")}>
        Open call log
      </button>
      <button type="button" onClick={view.editDialog.open}>
        Open edit
      </button>
      <output aria-label="Roster ready">
        {String(view.profile?.id === "missionary-1")}
      </output>
      <output aria-label="Composer open">
        {String(view.noteComposer.isOpen)}
      </output>
      <output aria-label="Edit open">{String(view.editDialog.isOpen)}</output>
    </>
  );
}

async function open(row: Donor) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(["donors", "missionary", "missionary-1", "redacted"], {
    pages: [{ donors: [row], hasMore: false, nextOffset: null }],
    pageParams: [0],
  });

  render(
    <QueryClientProvider client={client}>
      <DonorsPageViewProvider>
        <Probe />
        <DonorsPageDetail />
        <DonorsPageActivityDialogs />
      </DonorsPageViewProvider>
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("status", { name: "Roster ready" }).textContent,
    ).toBe("true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Select giver" }));
  await screen.findByRole("heading", { name: row.name });
}

function descriptionOf(element: HTMLElement) {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
    .join(" ");
}

function noteButton() {
  return screen
    .getAllByRole("button", { name: "Note" })
    .find((button) => !button.hasAttribute("aria-pressed"));
}

function expectBlocked(button: HTMLElement | undefined, reason: string) {
  expect(button?.getAttribute("aria-disabled")).toBe("true");
  expect(button && descriptionOf(button)).toBe(reason);
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
    offlineRequest(path, init),
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

describe("a partner who gave with a name but is not on the missionary's own list (AL-2671)", () => {
  it("shows the name with ways to call and email", async () => {
    await open(giver);
    expect(
      screen.getByRole("link", { name: "Call" }).getAttribute("href"),
    ).toBe("tel:555-0100");
    expect(
      screen.getByRole("link", { name: "Email" }).getAttribute("href"),
    ).toBe("mailto:grace@example.test");
  });

  it("offers no note, log or edit, and says why", async () => {
    await open(giver);
    expectBlocked(noteButton(), LOG_REASON);
    expectBlocked(screen.getByRole("button", { name: /Post/ }), LOG_REASON);
    expect(screen.getAllByText(LOG_REASON).length).toBeGreaterThan(1);

    fireEvent.click(screen.getByRole("button", { name: "Partner actions" }));
    await screen.findByRole("menuitem", { name: "Log a call" });

    for (const [name, reason] of [
      ["Edit partner", EDIT_REASON],
      ["Log a call", LOG_REASON],
      ["Log a meeting", LOG_REASON],
      ["Log an email", LOG_REASON],
    ] as const) {
      expectBlocked(screen.getByRole("menuitem", { name }), reason);
    }
  });

  it("opens neither the composer nor the edit dialog when asked anyway", async () => {
    await open(giver);
    fireEvent.click(screen.getByRole("button", { name: "Open call log" }));
    fireEvent.click(screen.getByRole("button", { name: "Open edit" }));
    expect(
      screen.getByRole("status", { name: "Composer open" }).textContent,
    ).toBe("false");
    expect(screen.getByRole("status", { name: "Edit open" }).textContent).toBe(
      "false",
    );
  });

  it("offers no task and reads none", async () => {
    await open(giver);
    fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
    await screen.findByText(TASK_REASON);
    expect(screen.queryByRole("button", { name: "Add task" })).toBeNull();
  });

  it("shows when a monthly gift ends", async () => {
    await open(giver);
    fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Monthly gifts" }),
    );
    await screen.findByText("Next scheduled date Jan 15, 2027");
    expect(screen.getByText("Ends on Jan 31, 2028")).toBeTruthy();
  });
});

describe("a partner's wish not to be contacted (AL-2671)", () => {
  it.each([
    ["no_contact", "Asked not to be contacted", false],
    ["no_email", "Asked not to be emailed", true],
  ] as const)(
    "%s is shown beside the details, which stay, and no link goes against it",
    async (contact_wish, label, callable) => {
      await open({
        ...giver,
        own_partner: true,
        can_edit: true,
        preferred_contact: "email",
        contact_wish,
      });

      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
      expect(screen.queryAllByRole("link", { name: "Call" })).toHaveLength(
        callable ? 1 : 0,
      );

      fireEvent.click(screen.getByRole("tab", { name: "Contact" }));
      await screen.findByText("grace@example.test");
      expect(screen.getByText("555-0100")).toBeTruthy();
      expect(screen.queryByText("Preferred")).toBeNull();
    },
  );
});

describe("a partner of the missionary's own whose details are named by a gift alone (AL-2671)", () => {
  it("can't be edited or logged, without blaming the list", async () => {
    await open({ ...giver, own_partner: true });
    expectBlocked(noteButton(), "Activity can’t be logged for this partner");
    expect(screen.queryByText(LOG_REASON)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Contact" }));
    expectBlocked(
      await screen.findByRole("button", { name: "Edit" }),
      "This partner’s details can’t be edited",
    );
  });
});
