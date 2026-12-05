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
  updatedAt: 1,
  refetch: vi.fn(async () => {}),
  refetchInBackground: vi.fn(async () => {}),
  invalidate: vi.fn(async () => {}),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@asym/database/hooks", () => ({
  useMissionaryDonorRows: () => ({
    data: fixture.rows,
    isLoading: fixture.isLoading,
    error: fixture.error,
    dataUpdatedAt: fixture.updatedAt,
    refetch: fixture.refetch,
    refetchInBackground: fixture.refetchInBackground,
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
  fixture.updatedAt = 1;
  fixture.refetch.mockReset().mockImplementation(async () => {});
  fixture.invalidate.mockReset().mockImplementation(async () => {});
  for (const fn of Object.values(fixture.toast)) fn.mockReset();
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
    const logged = vi.spyOn(console, "error");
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
    expect(logged).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ status: 409, code: NOT_SET_UP_BODY.code }),
    );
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

describe("the fix round of pull request 2884 on Partners (F5, F6)", () => {
  const NOT_SET_UP_ERROR = () =>
    Object.assign(new Error("not set up"), {
      status: 409,
      code: "WORKER_RECORD_NOT_SET_UP",
    });

  it("F5: the first read refused while Add partner is open hides the dialog under the notice and keeps the typed partner for when the page comes back (red: the page unmounted and the partner was lost)", async () => {
    fixture.rows = [];
    fixture.isLoading = true;
    const view = render(page(<DonorsPageContent />));
    fireEvent.click(screen.getByRole("button", { name: "Add partner" }));
    await screen.findByRole("dialog", { name: "Add partner" });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Typed while loading" },
    });
    fixture.isLoading = false;
    fixture.error = NOT_SET_UP_ERROR();
    view.rerender(page(<DonorsPageContent />));
    await screen.findByTestId("worker-record-not-set-up");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fixture.error = null;
    fixture.rows = [partner];
    fixture.updatedAt = Date.now();
    view.rerender(page(<DonorsPageContent />));
    await screen.findByRole("dialog", { name: "Add partner" });
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Typed while loading",
    );
  });

  it("F5: the tag editor opened again after the notice shows the tags that were chosen (red: opening it reset them)", async () => {
    render(page(null));
    act(() => seen.current!.donors.selectById("unset-a"));
    act(() => seen.current!.tagEditor.open());
    act(() => seen.current!.tagEditor.toggleTag("prayer"));
    await act(() => seen.current!.tagEditor.save());
    expect(seen.current!.status.notSetUp).toBe(true);
    act(() => seen.current!.tagEditor.open());
    expect(seen.current!.tagEditor.selectedTags).toEqual(["monthly", "prayer"]);
  });

  it("F6: after a refusal the page asks the server again by itself and the notice offers nothing (fix round C5; the not-set-up journey); an answer older than the refusal leaves the notice, a newer one brings the page back (red: the notice stayed for the page's lifetime)", async () => {
    const view = render(page(<DonorsPageContent />));
    act(() => seen.current!.donors.selectById("unset-a"));
    act(() => seen.current!.noteComposer.open("call"));
    act(() => seen.current!.noteComposer.setNoteInput("Called to thank"));
    await act(() => seen.current!.noteComposer.save());
    expect(seen.current!.status.notSetUp).toBe(true);
    await waitFor(() => expect(fixture.refetch).toHaveBeenCalledTimes(1));
    view.rerender(page(<DonorsPageContent />));
    expect(seen.current!.status.notSetUp).toBe(true);
    expect(screen.getByTestId("worker-record-not-set-up")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fixture.updatedAt = Date.now() + 60_000;
    view.rerender(page(<DonorsPageContent />));
    await waitFor(() => expect(seen.current!.status.notSetUp).toBe(false));
    expect(screen.queryByTestId("worker-record-not-set-up")).toBeNull();
    expect(seen.current!.noteComposer.noteInput).toBe("Called to thank");
  });
});

describe("WP7 1e fix round: Partners after a first read met the notice (F3, F6, F8)", () => {
  const refused = () =>
    Object.assign(new Error("not set up"), {
      status: 409,
      code: "WORKER_RECORD_NOT_SET_UP",
    });

  it("F8: Partners asks again by itself, without cancelling a read under way, and comes back once a read succeeds after the repair", async () => {
    fixture.rows = [];
    fixture.updatedAt = 0;
    fixture.error = refused();
    const view = render(page(<DonorsPageContent />));
    await screen.findByTestId("worker-record-not-set-up");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fixture.refetchInBackground).toHaveBeenCalledWith(
      (await import("@asym/database/own-api")).backgroundApiFetch,
    );
    fixture.error = null;
    fixture.rows = [partner];
    fixture.updatedAt = Date.now();
    view.rerender(page(<DonorsPageContent />));
    await waitFor(() => expect(seen.current!.status.notSetUp).toBe(false));
    expect(screen.queryByTestId("worker-record-not-set-up")).toBeNull();
  });

  it("F3: a read that fails for another reason after the first one met the notice keeps the notice", async () => {
    fixture.rows = [];
    fixture.updatedAt = 0;
    fixture.error = refused();
    const view = render(page(<DonorsPageContent />));
    await screen.findByTestId("worker-record-not-set-up");
    fixture.error = new Error("Fixture load failure");
    view.rerender(page(<DonorsPageContent />));
    expect(seen.current!.status.notSetUp).toBe(true);
    expect(screen.getByTestId("worker-record-not-set-up")).toBeTruthy();
  });
});
