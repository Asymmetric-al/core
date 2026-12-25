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
let client: ReturnType<typeof getQueryClient>;

const transport = vi.fn(async (path: string, init: RequestInit) => {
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

async function mount(content: React.ReactElement) {
  const view = render(content);

  const partnersArrived = () =>
    client.getQueryData([
      "donors",
      "missionary",
      "missionary-1",
      "redacted",
    ]) !== undefined;

  do {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  } while (!partnersArrived());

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
    type: "Individual",
    status: "Active",
    total_given: 100,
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
      expect(recurring.textContent).toContain("No other recurring pledges");
      fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
      await waitFor(() =>
        expect(recurring.textContent).toContain("No monthly gifts."),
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
