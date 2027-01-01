// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getQueryClient, QueryProvider } from "@asym/database/providers";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageDetailContact } from "../../../../apps/missionary/app/donors/donors-page-detail-contact";
import { DonorsPageDetailOverview } from "../../../../apps/missionary/app/donors/donors-page-detail-overview";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const NOT_SET_UP = {
  error: "Your sign-in isn’t connected to a worker record yet.",
  code: "WORKER_RECORD_NOT_SET_UP",
};

function session(id: string) {
  const email = "staff@example.test";

  return Response.json({
    user: { id: "user-1", email },
    profile: {
      id,
      user_id: "user-1",
      email,
      first_name: null,
      last_name: null,
      display_name: null,
      avatar_url: null,
    },
  });
}

let rows: Donor[];
let readPartners: ((offset: number) => Response | Promise<Response>) | null;
let client: ReturnType<typeof getQueryClient>;

const transport = vi.fn(async (path: string, init: RequestInit) => {
  const offset = /^\/api\/missionary\/donors\?limit=50&offset=(\d+)$/.exec(
    path,
  )?.[1];

  if (readPartners && offset && (init.method ?? "GET") === "GET") {
    return await readPartners(Number(offset));
  }

  if (
    (init.method ?? "GET") === "GET" &&
    path === "/api/auth/session?profile=1"
  ) {
    return session("missionary-1");
  }

  if (
    (init.method ?? "GET") === "GET" &&
    path === "/api/missionary/donors?limit=50&offset=0"
  ) {
    return Response.json({ donors: rows, hasMore: false, nextOffset: null });
  }

  if (
    (init.method ?? "GET") === "GET" &&
    path === "/api/missionary/recurring?donorId=donor-1"
  ) {
    return Response.json({ support: [] });
  }

  throw new Error(`Unexpected partner request: ${path}`);
});

const ANSWER_LIMIT_MS = 30_000;

async function mount(content: React.ReactElement) {
  const view = render(content);
  await waitFor(
    () =>
      expect(
        client.getQueryData([
          "donors",
          "missionary",
          "missionary-1",
          "redacted",
        ]),
      ).toBeDefined(),
    { timeout: ANSWER_LIMIT_MS },
  );
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  return view;
}

function donor(index: number, anonymous = false): Donor {
  return {
    id: `donor-${index}`,
    name: `Partner ${String(index).padStart(2, "0")}`,
    initials: "PT",
    type: "Person",
    status: "Active",
    total_given: null,
    last_gift_date: null,
    last_gift_amount: null,
    frequency: "One-time",
    email: "partner@example.test",
    phone: "",
    preferred_contact: "email",
    location: "Test City",
    address: {},
    joined_date: "2026-01-01T00:00:00.000Z",
    tags: ["stored-tag"],
    score: 0,
    activities: [],
    recurring_donations: [],
    has_active_pledge: false,
    is_anonymous: anonymous,
    own_partner: true,
    can_edit: !anonymous,
  };
}

function ActionsProbe() {
  const view = useDonorsPageViewFields();

  return (
    <>
      <button type="button" onClick={() => view.donors.selectById("donor-1")}>
        Select first partner
      </button>
      <button type="button" onClick={() => view.donors.selectById("donor-2")}>
        Select second partner
      </button>
      <button type="button" onClick={view.editDialog.open}>
        Open profile
      </button>
      <output data-testid="profile-open">
        {String(view.editDialog.isOpen)}
      </output>
    </>
  );
}

function EditablePage() {
  return (
    <QueryProvider>
      <DonorsPageViewProvider>
        <ActionsProbe />
      </DonorsPageViewProvider>
    </QueryProvider>
  );
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(6000);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(6000);
  client = getQueryClient();
  client.clear();
  vi.stubGlobal("fetch", transport);
  rows = [donor(1)];
  readPartners = null;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: !query.includes("max-width"),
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
  vi.restoreAllMocks();
  client.clear();

  for (const result of transport.mock.settledResults) {
    if (result.type === "rejected") {
      throw result.value;
    }
  }
});

describe("Partners roster safety", () => {
  it("selects one activity kind through an explicitly named group", async () => {
    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetailOverview />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    expect(screen.getByLabelText("Activity type")).toBeTruthy();
    const call = screen.getByRole("button", { name: "Call" });
    fireEvent.click(call);
    expect(call.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Meeting" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("switches real detail panels without duplicate React child identities", async () => {
    rows = [donor(1)];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await mount(
        <QueryProvider>
          <DonorsPageViewProvider>
            <ActionsProbe />
            <DonorsPageDetail />
          </DonorsPageViewProvider>
        </QueryProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Select first partner" }),
      );
      fireEvent.click(screen.getByRole("tab", { name: "Contact" }));
      expect(
        screen.getByRole("tabpanel", { name: "Contact" }).textContent,
      ).toContain("Mailing address");
      fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
      const recurring = screen.getByRole("tabpanel", { name: "Recurring" });
      expect(recurring.textContent).toContain("No recurring pledges to show.");
      fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
      await waitFor(
        () =>
          expect(recurring.textContent).toContain(
            "No automatic monthly gifts to show.",
          ),
        { timeout: ANSWER_LIMIT_MS },
      );
      await waitFor(() =>
        expect(screen.queryByRole("tabpanel", { name: "Contact" })).toBeNull(),
      );
      expect(
        errors.mock.calls.filter(([message]) =>
          String(message).includes("same key"),
        ),
      ).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  it("keeps partner type and an Unknown location in the selected partner header", async () => {
    rows = [{ ...donor(1), type: "Church", location: "" }];
    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    expect(screen.getByText("Church")).toBeTruthy();
    expect(screen.getByText("Unknown")).toBeTruthy();
  });

  it("marks no channel Preferred for a partner with no stored preference, and marks the stored one (fix round F2 of 2859; guard: the readers now pass none through)", async () => {
    rows = [
      { ...donor(1), email: "", preferred_contact: null },
      { ...donor(2), preferred_contact: "email" },
    ];
    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetailContact />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    expect(screen.queryByText("Preferred")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Select second partner" }),
    );
    expect(screen.getAllByText("Preferred")).toHaveLength(1);
  });

  it("gives contact copy and external actions meaningful accessible names", async () => {
    rows = [
      {
        ...donor(1),
        website: "https://example.test",
        address: { street: "10 Test Lane", city: "Test City" },
      },
    ];
    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetailContact />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    expect(screen.getByRole("button", { name: "Copy Email" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open partner website" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open partner address in maps" }),
    ).toBeTruthy();
  });

  it.each([
    ["named", false],
    ["anonymous", true],
  ])(
    "says a %s partner's mailing address isn't shown, never that none is on file (AL-3535)",
    async (_kind, anonymous) => {
      rows = [donor(1, anonymous)];
      await mount(
        <QueryProvider>
          <DonorsPageViewProvider>
            <ActionsProbe />
            <DonorsPageDetailContact />
          </DonorsPageViewProvider>
        </QueryProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Select first partner" }),
      );
      expect(
        screen.getByText("Mailing addresses aren’t shown here"),
      ).toBeTruthy();
      expect(screen.queryByText(/address on file/i)).toBeNull();
    },
  );

  it("keeps partners after the first ten reachable without a hidden client page", async () => {
    rows = Array.from({ length: 15 }, (_, index) => donor(index + 1));
    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <DonorsPageRoster />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    await expect(screen.findByText("Partner 11")).resolves.toBeTruthy();
    expect(screen.getByText("Partner 15")).toBeTruthy();
  });

  it("does not open profile editing for an anonymous partner", async () => {
    rows = [donor(1, true)];
    await mount(<EditablePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    expect(screen.getByTestId("profile-open").textContent).toBe("false");
  });

  it("keeps named partner profile edits available", async () => {
    await mount(<EditablePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    expect(screen.getByTestId("profile-open").textContent).toBe("true");
  });

  it("closes the profile editor when a refreshed row becomes anonymous", async () => {
    const view = await mount(<EditablePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    rows = [donor(1, true)];
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["donors", "missionary", "missionary-1", "redacted"],
      });
    });
    view.rerender(<EditablePage />);
    expect(screen.getByTestId("profile-open").textContent).toBe("false");
  });
});

describe("Partner detail header", () => {
  async function renderDetail() {
    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
  }

  /** A dimmed action that stays in the tab order and says why. */
  function expectExplainedDisabled(name: string, reason: string) {
    const action = screen.getByRole("button", { name, description: reason });
    expect(action.getAttribute("aria-disabled")).toBe("true");
    expect(action.hasAttribute("disabled")).toBe(false);
    expect(action.tabIndex).toBe(0);

    return action;
  }

  it("names the detail tab list for the open partner", async () => {
    await renderDetail();
    const tabs = screen.getByRole("tablist", { name: "Partner 01 details" });
    expect(tabs.querySelectorAll('[role="tab"]')).toHaveLength(5);
  });

  it("keeps Call focusable and explains it when no phone is on file", async () => {
    await renderDetail();
    expectExplainedDisabled("Call", "No phone number on file");
    const email = screen.getByRole("link", { name: "Email" });
    expect(email.getAttribute("href")).toBe("mailto:partner@example.test");
  });

  it("explains a missing email address", async () => {
    rows = [{ ...donor(1), phone: "555-0100", email: "" }];
    await renderDetail();
    expectExplainedDisabled("Email", "No email address on file");
    expect(
      screen.getByRole("link", { name: "Call" }).getAttribute("href"),
    ).toBe("tel:555-0100");
  });

  it("explains that anonymous partners can't be called or emailed", async () => {
    rows = [{ ...donor(1, true), phone: "555-0100" }];
    await renderDetail();
    expectExplainedDisabled("Call", "Anonymous partners can’t be called");
    expectExplainedDisabled("Email", "Anonymous partners can’t be emailed");
    expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
  });

  it("keeps a monthly pledge distinct when the partner has no automatic gifts", async () => {
    rows = [
      {
        ...donor(1),
        has_active_pledge: true,
        recurring_donations: [
          {
            id: "monthly-pledge",
            amount: 2000,
            currency: "USD",
            frequency: "Monthly",
            status: "active",
            start_date: "2026-01-01",
            total_paid: 0,
            total_expected: 12_000,
            payments_completed: 0,
            payments_remaining: 6,
          },
        ],
      },
    ];

    await renderDetail();
    fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));

    const panel = screen.getByRole("tabpanel", { name: "Recurring" });
    await waitFor(() => expect(panel.textContent).toMatch(/No .*gifts/));
    expect(panel.textContent).toContain("$20.00");
    expect(panel.textContent).toContain("/ monthly");
    expect(panel.textContent).not.toContain("No monthly gifts.");
    expect(panel.textContent).toContain("No automatic monthly gifts to show.");
    expect(screen.getByRole("heading", { name: "Pledges" })).toBeTruthy();
  });

  it("does not date an undated activity or pledge at the Unix epoch", async () => {
    rows = [
      {
        ...donor(1),
        activities: [
          {
            id: "a",
            type: "note",
            title: "Legacy note",
            date: null,
            currency: null,
          },
        ],
        recurring_donations: [
          {
            id: "p",
            amount: 2000,
            currency: "USD",
            frequency: "Monthly",
            status: "active",
            start_date: null,
            total_paid: 0,
            total_expected: 12_000,
            payments_completed: 0,
            payments_remaining: 6,
          },
        ],
      },
    ];

    await renderDetail();
    await expect(screen.findByText("Legacy note")).resolves.toBeTruthy();
    expect(screen.getByText("Date unavailable")).toBeTruthy();
    expect(screen.queryByText(/1969|1970/)).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
    await expect(
      screen.findByText("Start date unavailable"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/1969|1970/)).toBeNull();
  });

  it("preserves non-standard recurring pledge statuses and activity types verbatim", async () => {
    rows = [
      {
        ...donor(1),
        has_active_pledge: true,
        activities: [
          {
            id: "act-custom",
            type: "sms_followup",
            date: "2026-01-10T00:00:00.000Z",
            title: "Text check-in",
            currency: null,
          },
        ],
        recurring_donations: [
          {
            id: "rec-past-due",
            amount: 5000,
            currency: "USD",
            frequency: "Monthly",
            status: "past_due",
            start_date: "2026-01-01T00:00:00.000Z",
            total_paid: 5000,
            total_expected: 60_000,
            payments_completed: 1,
            payments_remaining: 11,
          },
          {
            id: "rec-mixed",
            amount: 2500,
            currency: "USD",
            frequency: "Monthly",
            status: "Active",
            start_date: "2026-01-01T00:00:00.000Z",
            total_paid: 2500,
            total_expected: 30_000,
            payments_completed: 1,
            payments_remaining: 11,
          },
        ],
      },
    ];

    function RawDonorProbe() {
      const view = useDonorsPageViewFields();
      const first = view.donors.all[0];

      return (
        <>
          <output data-testid="pledge-statuses">
            {(first?.recurring_donations ?? [])
              .map((entry) => entry.status)
              .join(",")}
          </output>
          <output data-testid="activity-types">
            {(first?.activities ?? []).map((entry) => entry.type).join(",")}
          </output>
        </>
      );
    }

    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <RawDonorProbe />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );

    expect(screen.getByTestId("pledge-statuses").textContent).toBe(
      "past_due,Active",
    );
    expect(screen.getByTestId("activity-types").textContent).toBe(
      "sms_followup",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
    expect(screen.getByText("past_due")).toBeTruthy();
    expect(screen.getAllByText("Active")).toHaveLength(1);
    expect(screen.queryByText("cancelled")).toBeNull();
  });

  it("reports clipboard rejections via reportError instead of swallowing them", async () => {
    const clipboardError = new Error("Clipboard denied");
    const reportErrorSpy = vi.fn();
    vi.stubGlobal("reportError", reportErrorSpy);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(clipboardError),
      },
    });

    function CopyProbe() {
      const view = useDonorsPageViewFields();

      return (
        <button
          type="button"
          onClick={() => view.actions.copyToClipboard("a@example.org", "Email")}
        >
          Trigger copy
        </button>
      );
    }

    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <CopyProbe />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Trigger copy" }));

    await waitFor(() => {
      expect(reportErrorSpy).toHaveBeenCalledWith(clipboardError);
    });
  });
});

describe("Partners already loaded when a later read fails (AL-3339, ISM-04)", () => {
  const key = ["donors", "missionary", "missionary-1", "redacted"];

  const unavailable = () =>
    Response.json({ error: "Partners are unavailable" }, { status: 500 });

  const refused = () =>
    Response.json({ error: "Not your partners" }, { status: 403 });

  const firstPage = (hasMore = false) =>
    Response.json({
      donors: [donor(1)],
      hasMore,
      nextOffset: hasMore ? 50 : null,
    });

  beforeEach(() => {
    const defaults = client.getQueryDefaults(key);
    client.setQueryDefaults(key, { ...defaults, retry: false });
  });

  afterEach(() => client.setQueryDefaults(key, { retry: undefined }));

  async function renderRoster() {
    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageRoster />
          <DonorsPageDetailOverview />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    await screen.findByText("Partner 01");
  }

  async function refresh() {
    await act(async () => {
      await client.refetchQueries({ queryKey: key });
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  }

  it.each([
    ["the server fails", unavailable],
    ["the server is busy", () => Response.json({}, { status: 429 })],
    ["the answer is not JSON", () => new Response("<html>")],
    ["the answer has another shape", () => Response.json({ donors: "none" })],
  ])(
    "hides them behind a Try again that works when %s during a refresh",
    async (_case, failure) => {
      await renderRoster();
      readPartners = failure;
      await refresh();

      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn’t load partners",
      );
      expect(screen.queryByText("Partner 01")).toBeNull();

      readPartners = null;
      rows = [donor(1), donor(2)];
      const retry = screen.getByRole("button", { name: "Try again" });
      retry.focus();
      fireEvent.click(retry);
      await expect(screen.findByText("Partner 02")).resolves.toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: /All partners/ }),
      );
    },
  );

  it.each(["refresh", "load more"])(
    "shares overlapping retry clicks after a failed %s so a refusal is kept",
    async (source) => {
      readPartners = () => firstPage(true);
      await renderRoster();
      readPartners = unavailable;

      if (source === "refresh") {
        await refresh();
      } else {
        fireEvent.click(
          screen.getByRole("button", { name: "Load more partners" }),
        );
      }

      await screen.findByRole("alert");

      const retry = screen.getByRole("button", {
        name: source === "refresh" ? "Try again" : "Retry",
      });

      const answer = vi.fn(unavailable).mockImplementationOnce(refused);
      readPartners = answer;
      act(() => {
        fireEvent.click(retry);
        fireEvent.click(retry);
      });
      await waitFor(() => expect(client.isFetching({ queryKey: key })).toBe(0));
      expect(answer).toHaveBeenCalledOnce();
      await expect(
        screen.findByText("Not your partners"),
      ).resolves.toBeTruthy();
      expect(screen.queryByText("Partner 01")).toBeNull();
      expect(client.getQueryData(key)).toBeUndefined();
    },
  );

  it("hides them when the connection drops during a refresh", async () => {
    await renderRoster();
    vi.stubGlobal("fetch", () =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    await refresh();

    expect(screen.getByRole("alert").textContent).toContain(
      "Your connection was lost.",
    );
    expect(screen.queryByText("Partner 01")).toBeNull();
  });

  it("explains an unreadable first answer in plain words", async () => {
    readPartners = () => Response.json({ donors: "none" });
    render(
      <QueryProvider>
        <DonorsPageViewProvider>
          <DonorsPageRoster />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not read your partners.");
    expect(screen.queryByText(/may be out of date/)).toBeNull();
  });

  it("keeps the first page when Load more fails, and Retry loads the next one", async () => {
    const offsets: number[] = [];
    let failing = true;
    readPartners = (offset) => {
      offsets.push(offset);

      if (offset === 0) {
        return firstPage(true);
      }

      return failing
        ? unavailable()
        : Response.json({
            donors: [donor(2)],
            hasMore: false,
            nextOffset: null,
          });
    };

    await renderRoster();
    fireEvent.click(screen.getByRole("button", { name: "Load more partners" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn’t load more partners");
    expect(alert.textContent).toContain("may be out of date");
    expect(screen.getByText("Partner 01")).toBeTruthy();
    expect(screen.queryByText("Something went wrong")).toBeNull();

    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect(screen.findByText("Partner 02")).resolves.toBeTruthy();
    expect(screen.getByText("Partner 01")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(offsets).toEqual([0, 50, 50]);
  });

  it.each([
    ["a refresh", false],
    ["Load more", true],
  ])(
    "removes them when %s is refused, and a later failure does not bring them back",
    async (_case, more) => {
      readPartners = () => firstPage(more);
      await renderRoster();
      readPartners = refused;

      if (more) {
        fireEvent.click(
          screen.getByRole("button", { name: "Load more partners" }),
        );
      } else {
        await refresh();
      }

      await expect(
        screen.findByText("Not your partners"),
      ).resolves.toBeTruthy();
      expect(screen.queryByText("Partner 01")).toBeNull();
      expect(client.getQueryData(key)).toBeUndefined();

      readPartners = unavailable;
      await refresh();
      await expect(
        screen.findByText("Partners are unavailable"),
      ).resolves.toBeTruthy();
      expect(screen.queryByText("Partner 01")).toBeNull();
      expect(screen.queryByText(/may be out of date/)).toBeNull();
    },
  );

  it.each(["roster", "action"])(
    "does not show old partners after setup refusal during %s, a failed check and a remount",
    async (source) => {
      function VisibleRoster() {
        const { status } = useDonorsPageViewFields();

        return status.notSetUp ? (
          <p>Setup required</p>
        ) : (
          <>
            <button type="button" onClick={status.refusedNotSetUp}>
              Refuse action
            </button>
            <DonorsPageRoster />
          </>
        );
      }

      const page = (
        <QueryProvider>
          <DonorsPageViewProvider>
            <VisibleRoster />
          </DonorsPageViewProvider>
        </QueryProvider>
      );

      const view = await mount(page);
      await screen.findByText("Partner 01");

      if (source === "roster") {
        readPartners = () => Response.json(NOT_SET_UP, { status: 409 });
        await refresh();
      } else {
        readPartners = unavailable;
        fireEvent.click(screen.getByRole("button", { name: "Refuse action" }));
      }

      await screen.findByText("Setup required");

      readPartners = unavailable;
      await refresh();
      expect(screen.getByText("Setup required")).toBeTruthy();
      view.unmount();
      render(page);
      await refresh();
      expect(screen.queryByText("Partner 01")).toBeNull();
      expect(screen.queryByText(/may be out of date/)).toBeNull();
      expect(client.getQueryData(key)).toBeUndefined();

      readPartners = null;
      rows = [donor(2)];
      await refresh();
      await screen.findByText("Partner 02");
      expect(screen.queryByText("Partner 01")).toBeNull();
    },
  );

  it("does not read an earlier setup refusal into a later 403", async () => {
    function SetupProbe() {
      const { status } = useDonorsPageViewFields();

      return (
        <>
          <button type="button" onClick={status.refusedNotSetUp}>
            Refuse
          </button>
          <output data-testid="set-up">{status.notSetUp ? "no" : "yes"}</output>
        </>
      );
    }

    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <SetupProbe />
          <DonorsPageRoster />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Refuse" }));
    expect(screen.getByTestId("set-up").textContent).toBe("no");
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });
    });
    await refresh();
    await waitFor(() =>
      expect(screen.getByTestId("set-up").textContent).toBe("yes"),
    );

    readPartners = refused;
    await refresh();
    await expect(screen.findByText("Not your partners")).resolves.toBeTruthy();
    expect(screen.getByTestId("set-up").textContent).toBe("yes");
  });

  function NoteProbe() {
    const { donors, noteComposer, status } = useDonorsPageViewFields();

    return (
      <>
        <button type="button" onClick={status.refusedNotSetUp}>
          Refuse action
        </button>
        <button
          type="button"
          onClick={() => noteComposer.setNoteInput("Called today")}
        >
          Type note
        </button>
        <output data-testid="note">
          {`${donors.selected?.id ?? "none"}: ${noteComposer.noteInput}`}
        </output>
        <output data-testid="set-up">{status.notSetUp ? "no" : "yes"}</output>
      </>
    );
  }

  async function pauseDraft(page: number, source = "roster") {
    const loaded = (offset: number) => {
      const current = offset / 50 + 1;

      return Response.json({
        donors: [donor(current)],
        hasMore: current < page,
        nextOffset: current < page ? offset + 50 : null,
      });
    };

    readPartners = loaded;

    await mount(
      <QueryProvider>
        <DonorsPageViewProvider>
          <NoteProbe />
          <DonorsPageRoster />
        </DonorsPageViewProvider>
      </QueryProvider>,
    );

    for (let next = 2; next <= page; next += 1) {
      fireEvent.click(
        await screen.findByRole("button", { name: "Load more partners" }),
      );
      await screen.findByText(`Partner 0${next}`);
    }

    fireEvent.click(await screen.findByText(`Partner 0${page}`));
    fireEvent.click(screen.getByRole("button", { name: "Type note" }));
    const note = `donor-${page}: Called today`;
    expect(screen.getByTestId("note").textContent).toBe(note);

    if (source === "action") {
      readPartners = unavailable;
      fireEvent.click(screen.getByRole("button", { name: "Refuse action" }));
    } else {
      readPartners = () => Response.json(NOT_SET_UP, { status: 409 });
      await refresh();
    }

    await waitFor(() => expect(client.isFetching({ queryKey: key })).toBe(0));
    expect(screen.getByTestId("set-up").textContent).toBe("no");
    expect(screen.getByTestId("note").textContent).toBe(note);
    expect(client.getQueryData(key)).toBeUndefined();

    return { loaded, note };
  }

  it.each([
    ["roster", 1],
    ["roster", 2],
    ["action", 2],
    ["refresh", 2],
    ["refresh", 3],
  ] as const)(
    "keeps the open partner and draft through setup recovery (%s, page %i)",
    async (source, page) => {
      const { loaded, note } = await pauseDraft(page, source);
      readPartners = loaded;

      if (source === "refresh") {
        await refresh();
      } else {
        fireEvent.focus(window);
      }

      await waitFor(() =>
        expect(screen.getByTestId("set-up").textContent).toBe("yes"),
      );
      expect(screen.getByTestId("note").textContent).toBe(note);
    },
  );

  it("drops the draft if the repaired roster ends before the selected partner", async () => {
    await pauseDraft(2);
    readPartners = () => firstPage();
    fireEvent.focus(window);
    await waitFor(() =>
      expect(screen.getByTestId("set-up").textContent).toBe("yes"),
    );
    expect(screen.getByTestId("note").textContent).toBe("none: ");
  });

  it("drops the hidden draft if a setup check denies access", async () => {
    await pauseDraft(2);
    readPartners = refused;
    await refresh();
    expect(screen.queryByText("Partner 02")).toBeNull();
    expect(screen.getByTestId("note").textContent).toBe("none: ");
    expect(client.getQueryData(key)).toBeUndefined();
  });
});
