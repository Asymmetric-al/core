/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DonorsPageHeader } from "../../../../apps/missionary/app/donors/donors-page-header";

const mocks = vi.hoisted(() => ({
  search: "",
  replace: vi.fn(),
  notSetUp: false,
  isLoading: false,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/donors",
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}));

vi.mock("@asym/missionary/components/add-partner-dialog", () => ({
  AddPartnerDialog: (props: { open?: boolean; trigger?: React.ReactNode }) => (
    <div>
      {props.trigger}
      {props.open ? <p>Add partner dialog is open</p> : null}
    </div>
  ),
}));

vi.mock("../../../../apps/missionary/app/donors/use-donors-page-view", () => ({
  useDonorsPageViewFields: () => ({
    profile: { id: "missionary-1" },
    actions: { refreshDonors: vi.fn() },
    donors: { filtered: [], hasMore: false },
    status: {
      refusedNotSetUp: vi.fn(),
      notSetUp: mocks.notSetUp,
      isLoading: mocks.isLoading,
    },
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.search = "";
  mocks.notSetUp = false;
});

describe("Partners page add link", () => {
  it("opens the add-partner dialog when a link asks for it, then clears the request", async () => {
    mocks.search = "add=1&view=monthly";
    render(<DonorsPageHeader />);
    await expect(
      screen.findByText("Add partner dialog is open"),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/donors?view=monthly", {
        scroll: false,
      }),
    );
  });

  it("WP7 1e, issue 2835 point 1: while the notice replaces Partners, an add link opens nothing and leaves the address; once Partners is back it is honoured", async () => {
    mocks.search = "add=1";
    mocks.notSetUp = true;
    const { rerender } = render(<DonorsPageHeader />);
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    expect(screen.queryByText("Add partner dialog is open")).toBeNull();
    expect(mocks.replace).not.toHaveBeenCalled();
    mocks.notSetUp = false;
    rerender(<DonorsPageHeader />);
    await expect(
      screen.findByText("Add partner dialog is open"),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(mocks.replace).toHaveBeenCalledWith("/donors", { scroll: false }),
    );
  });

  it("keeps the dialog closed on a plain visit", () => {
    render(<DonorsPageHeader />);
    expect(screen.queryByText("Add partner dialog is open")).toBeNull();
    expect(screen.getByRole("button", { name: "Add partner" })).toBeTruthy();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});

describe("WP7 1e fix round F6: a cold add link waits for the first read", () => {
  it("opens nothing while Partners is still loading, so a first read that meets the notice blocks it", async () => {
    mocks.search = "add=1";
    mocks.isLoading = true;

    try {
      render(<DonorsPageHeader />);
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
      expect(screen.queryByText("Add partner dialog is open")).toBeNull();
      expect(mocks.replace).not.toHaveBeenCalled();
    } finally {
      mocks.isLoading = false;
    }
  });
});
