// @vitest-environment jsdom

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect } from "react";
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

const mocks = vi.hoisted(() => ({
  rows: [] as Donor[],
  viewKeys: [] as string[],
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
  useMediaQuery: () => false,
}));

vi.mock("@asym/database/query-keys", () => ({
  invalidateSupabaseTableQuery: async () => {},
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function partner(anonymous: boolean): Donor {
  return {
    id: "donor-1",
    name: "Partner One",
    initials: "PO",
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
    tags: [],
    score: 0,
    activities: [],
    recurring_donations: [],
    has_active_pledge: false,
    is_anonymous: anonymous,
  };
}

function Probe() {
  const view = useDonorsPageViewFields();
  useLayoutEffect(() => {
    mocks.viewKeys = Object.keys(view);
  }, [view]);

  return (
    <button type="button" onClick={() => view.donors.selectById("donor-1")}>
      Select partner
    </button>
  );
}

async function renderSelectedPartner() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DonorsPageViewProvider>
        <Probe />
        <DonorsPageDetail />
        <DonorsPageActivityDialogs />
      </DonorsPageViewProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Select partner" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Partner actions" }),
  );
  await screen.findByRole("menuitem", { name: "Edit partner" });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);

    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }

    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

beforeEach(() => {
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
});

describe("Audit C1 G2: the missionary partners page offers no tag editor until the owner rules on tag edits", () => {
  it.each([
    ["a named partner", false],
    ["an anonymous partner", true],
  ])(
    "%s: no Manage tags action, no Add tag button, no tag dialog and no Save Tags",
    async (_label, anonymous) => {
      mocks.rows = [partner(anonymous)];
      await renderSelectedPartner();

      expect(screen.queryByRole("menuitem", { name: /tag/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /tag/i })).toBeNull();
      expect(screen.queryByRole("dialog", { name: /tag/i })).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(document.body.textContent ?? "").not.toMatch(
        /Manage tags|Add tag|Save Tags|Partner tags|can’t be tagged/,
      );
      expect(mocks.viewKeys).not.toContain("tagEditor");
    },
  );

  it("shows no success message about tags anywhere in the missionary app", () => {
    const offending = sourceFiles(join(process.cwd(), "apps/missionary/app"))
      .filter((path) => /Tags? updated/i.test(readFileSync(path, "utf-8")))
      .map((path) => path.slice(process.cwd().length + 1));

    expect(offending).toEqual([]);
  });
});
