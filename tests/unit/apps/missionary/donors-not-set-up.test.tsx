/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DonorsPageContent } from "../../../../apps/missionary/app/donors/donors-page-content";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const fixture = vi.hoisted(() => ({
  rows: [] as unknown[],
  isLoading: false,
  error: null as Error | null,
  invalidate: vi.fn(async () => {}),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@asym/database/hooks", () => ({
  useMissionaryDonorRows: () => ({
    data: fixture.rows,
    isLoading: fixture.isLoading,
    error: fixture.error,
    hasMore: false,
    isLoadingMore: false,
    loadMore: async () => {},
  }),
  useMissionaryPortalSnapshot: () => ({ data: undefined }),
}));
vi.mock("@asym/lib/hooks", () => ({
  useAuth: () => ({ profile: { id: "unset-missionary" }, loading: false }),
  useMediaQuery: (query: string) => window.matchMedia(query).matches,
}));
vi.mock("@asym/database/query-keys", () => ({
  invalidateSupabaseTableQuery: fixture.invalidate,
}));
vi.mock("@asym/database/own-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/database/own-api")>()),
  ownApiFetch: (path: string, init?: RequestInit) =>
    globalThis.fetch(path, init),
}));
vi.mock("sonner", () => ({ toast: fixture.toast }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/donors",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../apps/missionary/app/donors/donors-page-stats", () => ({
  DonorsPageStats: () => null,
}));
vi.mock("../../../../apps/missionary/app/donors/donors-page-detail", () => ({
  DonorsPageDetail: () => null,
}));
vi.mock("../../../../apps/missionary/app/donors/donors-page-dialogs", () => ({
  DonorsPageActivityDialogs: () => null,
}));
vi.mock(
  "../../../../apps/missionary/app/donors/open-partner-from-link",
  () => ({
    OpenPartnerFromLink: () => null,
  }),
);

const NOT_SET_UP_BODY = {
  error:
    "Your sign-in isn’t connected to a worker record in this organization yet.",
  code: "WORKER_RECORD_NOT_SET_UP",
};

const partner = {
  id: "unset-a",
  name: "Avery Stone",
  initials: "AS",
  type: "Individual",
  status: "Active",
  total_given: 100,
  last_gift_date: null,
  last_gift_amount: null,
  frequency: "One-time",
  email: "unset-a@example.test",
  phone: "555-0100",
  preferred_contact: "email",
  location: "Fixture City",
  address: {},
  joined_date: "2026-01-01T12:00:00Z",
  tags: ["monthly"],
  score: 0,
  activities: [],
  recurring_donations: [],
  has_active_pledge: false,
} as unknown as Donor;

const seen = {
  current: null as ReturnType<typeof useDonorsPageViewFields> | null,
};
function Probe() {
  seen.current = useDonorsPageViewFields();
  return null;
}

const client = new QueryClient();
const page = (children: React.ReactNode) => (
  <QueryClientProvider client={client}>
    <DonorsPageViewProvider>
      {children}
      <Probe />
    </DonorsPageViewProvider>
  </QueryClientProvider>
);

beforeEach(() => {
  fixture.rows = [partner];
  fixture.isLoading = false;
  fixture.error = null;
  fixture.invalidate.mockReset().mockImplementation(async () => {});
  for (const fn of Object.values(fixture.toast)) fn.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(NOT_SET_UP_BODY, { status: 409 })),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a write on Partners that meets the not-set-up answer (WP7 1d, issue 2835 items 2 and 4)", () => {
  it("a note's save turns the page to the notice with no toast, and keeps the note (red: 'Failed to add activity' and the page stays)", async () => {
    render(page(null));
    act(() => seen.current!.donors.selectById("unset-a"));
    act(() => seen.current!.noteComposer.open("call"));
    act(() => seen.current!.noteComposer.setNoteInput("Called to thank"));
    await act(() => seen.current!.noteComposer.save());
    expect(seen.current!.status.notSetUp).toBe(true);
    expect(fixture.toast.error).not.toHaveBeenCalled();
    expect(seen.current!.noteComposer.noteInput).toBe("Called to thank");
  });

  it("a tag change's save turns the page to the notice with no toast, and keeps the chosen tags (red: 'Failed to update tags' and the page stays)", async () => {
    render(page(null));
    act(() => seen.current!.donors.selectById("unset-a"));
    act(() => seen.current!.tagEditor.open());
    act(() => seen.current!.tagEditor.toggleTag("prayer"));
    await act(() => seen.current!.tagEditor.save());
    expect(seen.current!.status.notSetUp).toBe(true);
    expect(fixture.toast.error).not.toHaveBeenCalled();
    expect(seen.current!.tagEditor.selectedTags).toEqual(["monthly", "prayer"]);
  });

  it("Add partner's refusal shows the notice in place of the page, with focus, and keeps the page and its typed partner mounted under it (red: a toast saying the form was already used)", async () => {
    render(page(<DonorsPageContent />));
    fireEvent.click(screen.getByRole("button", { name: "Add partner" }));
    const dialog = await screen.findByRole("dialog", { name: "Add partner" });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Unconnected partner" },
    });
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "Fixture City" },
    });
    const add = screen.getByRole("button", {
      name: "Add Partner",
      exact: true,
    });
    await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
    fireEvent.click(add);
    const notice = await screen.findByTestId("worker-record-not-set-up");
    await waitFor(() => expect(document.activeElement).toBe(notice));
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(fixture.toast.error).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Add partner", hidden: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add partner" })).toBeNull();
  });

  it("a Try again that meets the not-set-up answer gives the notice focus (red: focus is left on nothing)", async () => {
    fixture.rows = [];
    fixture.error = new Error("Fixture load failure");
    const view = render(page(<DonorsPageContent />));
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    fixture.error = Object.assign(new Error("not set up"), {
      status: 409,
      code: "WORKER_RECORD_NOT_SET_UP",
    });
    view.rerender(page(<DonorsPageContent />));
    const notice = await screen.findByTestId("worker-record-not-set-up");
    await waitFor(() => expect(document.activeElement).toBe(notice));
  });
});
