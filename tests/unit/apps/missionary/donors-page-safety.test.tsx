// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Use the app public ESM entry: Bun peer isolation gives the root a different context.
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageDetailContact } from "../../../../apps/missionary/app/donors/donors-page-detail-contact";
import { DonorsPageDetailOverview } from "../../../../apps/missionary/app/donors/donors-page-detail-overview";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const mocks = vi.hoisted(() => ({
  rows: [] as Donor[],
  invalidate: vi.fn(),
}));

vi.mock("@asym/database/hooks", () => ({
  useMissionaryDonorRows: () => ({
    data: [...mocks.rows],
    isLoading: false,
    error: null,
    hasMore: false,
    isLoadingMore: false,
    loadMore: async () => {},
  }),
}));

vi.mock("@asym/lib/hooks", () => ({
  useAuth: () => ({ profile: { id: "missionary-1" }, loading: false }),
  // Desktop layout: the roster and detail sit side by side.
  useMediaQuery: () => false,
}));

vi.mock("@asym/database/query-keys", () => ({
  invalidateSupabaseTableQuery: async () => {},
}));

vi.mock("../../../../apps/missionary/app/donors/donor-mutation-client", () => ({
  insertDonorActivity: vi.fn(),
}));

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
    <QueryClientProvider client={new QueryClient()}>
      <DonorsPageViewProvider>
        <ActionsProbe />
      </DonorsPageViewProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  mocks.rows = [donor(1)];
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: true,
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
});

describe("Partners roster safety", () => {
  it("selects one activity kind through an explicitly named group", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetailOverview />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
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
    mocks.rows = [donor(1)];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <DonorsPageViewProvider>
            <ActionsProbe />
            <DonorsPageDetail />
          </DonorsPageViewProvider>
        </QueryClientProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Select first partner" }),
      );
      fireEvent.click(screen.getByRole("tab", { name: "Contact" }));
      expect(
        screen.getByRole("tabpanel", { name: "Contact" }).textContent,
      ).toContain("Mailing address");
      fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
      expect(
        screen.getByRole("tabpanel", { name: "Recurring" }).textContent,
      ).toContain("No recurring donations");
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

  it("keeps partner type and an Unknown location in the selected partner header", () => {
    mocks.rows = [{ ...donor(1), type: "Church", location: "" }];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    expect(screen.getByText("Church")).toBeTruthy();
    expect(screen.getByText("Unknown")).toBeTruthy();
  });

  it("marks no channel Preferred for a partner with no stored preference, and marks the stored one (fix round F2 of 2859; guard: the readers now pass none through)", () => {
    mocks.rows = [
      { ...donor(1), email: "", preferred_contact: null },
      { ...donor(2), preferred_contact: "email" },
    ];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetailContact />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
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

  it("gives contact copy and external actions meaningful accessible names", () => {
    mocks.rows = [
      {
        ...donor(1),
        website: "https://example.test",
        address: { street: "10 Test Lane", city: "Test City" },
      },
    ];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetailContact />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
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

  it("keeps partners after the first ten reachable without a hidden client page", () => {
    mocks.rows = Array.from({ length: 15 }, (_, index) => donor(index + 1));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DonorsPageViewProvider>
          <DonorsPageRoster />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText("Partner 11")).toBeTruthy();
    expect(screen.getByText("Partner 15")).toBeTruthy();
  });

  it("does not open profile editing for an anonymous partner", () => {
    mocks.rows = [donor(1, true)];
    render(<EditablePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    expect(screen.getByTestId("profile-open").textContent).toBe("false");
  });

  it("keeps named partner profile edits available", () => {
    render(<EditablePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    expect(screen.getByTestId("profile-open").textContent).toBe("true");
  });

  it("closes the profile editor when a refreshed row becomes anonymous", () => {
    const view = render(<EditablePage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Select first partner" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open profile" }));
    mocks.rows = [donor(1, true)];
    view.rerender(<EditablePage />);
    expect(screen.getByTestId("profile-open").textContent).toBe("false");
  });
});

describe("Partner detail header", () => {
  function renderDetail() {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DonorsPageViewProvider>
          <ActionsProbe />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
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

  it("names the detail tab list for the open partner", () => {
    renderDetail();
    const tabs = screen.getByRole("tablist", { name: "Partner 01 details" });
    expect(tabs.querySelectorAll('[role="tab"]')).toHaveLength(5);
  });

  it("keeps Call focusable and explains it when no phone is on file", () => {
    renderDetail();
    expectExplainedDisabled("Call", "No phone number on file");
    const email = screen.getByRole("link", { name: "Email" });
    expect(email.getAttribute("href")).toBe("mailto:partner@example.test");
  });

  it("explains a missing email address", () => {
    mocks.rows = [{ ...donor(1), phone: "555-0100", email: "" }];
    renderDetail();
    expectExplainedDisabled("Email", "No email address on file");
    expect(
      screen.getByRole("link", { name: "Call" }).getAttribute("href"),
    ).toBe("tel:555-0100");
  });

  it("explains that anonymous partners can't be called or emailed", () => {
    mocks.rows = [{ ...donor(1, true), phone: "555-0100" }];
    renderDetail();
    expectExplainedDisabled("Call", "Anonymous partners can’t be called");
    expectExplainedDisabled("Email", "Anonymous partners can’t be emailed");
  });
});
