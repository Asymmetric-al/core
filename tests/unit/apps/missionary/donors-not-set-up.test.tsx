// @vitest-environment jsdom

import { toast } from "../../../../packages/ui/node_modules/sonner";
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
  within,
} from "@testing-library/react";
import { createRef, useImperativeHandle } from "react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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

const fixture = vi.hoisted(() => {
  const rows: Donor[] = [];

  return {
    rows,
    isLoading: false,
    error: null as Error | null,
    updatedAt: 1,
    refetch: vi.fn(async () => {}),
    refetchInBackground: vi.fn(async () => {}),
  };
});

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

let toastStart = 0;

function errorToasts() {
  return toast
    .getHistory()
    .slice(toastStart)
    .filter((item) => "type" in item && item.type === "error");
}

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "partners",
};

const NOT_SET_UP_BODY = {
  error:
    "Your sign-in isn’t connected to a worker record in this organization yet.",
  code: "WORKER_RECORD_NOT_SET_UP",
};

const partner: Donor = {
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
};

const seen = createRef<ReturnType<typeof useDonorsPageViewFields>>();

function currentView() {
  const view = seen.current;
  assert.isNotNull(view);

  return view;
}

function Probe() {
  const view = useDonorsPageViewFields();
  useImperativeHandle(seen, () => view, [view]);

  return null;
}

const client = new QueryClient();

const page = (children: React.ReactNode) => (
  <AppRouterContext value={router}>
    <PathnameContext value="/donors">
      <SearchParamsContext value={new URLSearchParams()}>
        <QueryClientProvider client={client}>
          <DonorsPageViewProvider>
            {children}
            <Probe />
          </DonorsPageViewProvider>
        </QueryClientProvider>
      </SearchParamsContext>
    </PathnameContext>
  </AppRouterContext>
);

function addPartner() {
  const actions = screen.getByRole("button", {
    name: "Export CSV",
  }).parentElement;

  assert.isNotNull(actions);

  return within(actions).getByRole("button", { name: "Add partner" });
}

const unexpected: string[] = [];

const scroll = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  fixture.rows = [partner];
  fixture.isLoading = false;
  fixture.error = null;
  fixture.updatedAt = 1;
  fixture.refetch.mockReset().mockImplementation(async () => {});

  toastStart = toast.getHistory().length;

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
    vi.fn(async (path: string, init?: RequestInit) => {
      const request = `${init?.method ?? "GET"} ${path}`;

      if (request === "GET /api/auth/session?profile=1") {
        return Response.json({
          user: { id: "user-fixture", email: null },
          profile: {
            id: "unset-missionary",
            user_id: "user-fixture",
            email: null,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
          },
        });
      }

      if (
        request === "POST /api/missionary/donors" ||
        request === "POST /api/missionary/donors/unset-a/activities"
      ) {
        return Response.json(NOT_SET_UP_BODY, { status: 409 });
      }

      unexpected.push(request);
      throw new Error(request);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();

  if (scroll) {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }

  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

describe("a write on Partners that meets the not-set-up answer (WP7 1d, issue 2835 items 2 and 4)", () => {
  it("a note's save turns the page to the notice with no toast, and keeps the note (red: 'Failed to add activity' and the page stays)", async () => {
    render(page(null));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    act(() => currentView().donors.selectById("unset-a"));
    act(() => currentView().noteComposer.open("call"));
    act(() => currentView().noteComposer.setNoteInput("Called to thank"));
    await act(() => currentView().noteComposer.save());
    expect(currentView().status.notSetUp).toBe(true);
    expect(errorToasts()).toEqual([]);
    expect(currentView().noteComposer.noteInput).toBe("Called to thank");
  });

  it("Add partner's refusal shows the notice in place of the page, with focus, and keeps the page and its typed partner mounted under it (red: a toast saying the form was already used)", async () => {
    const logged = vi.spyOn(console, "error");
    render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    const trigger = addPartner();
    fireEvent.click(trigger);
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
    expect(errorToasts()).toEqual([]);
    expect(
      screen.getAllByRole("button", { name: "Add partner", hidden: true }),
    ).toContain(trigger);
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
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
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
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    fireEvent.click(addPartner());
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
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
      "Typed while loading",
    );
  });

  it("F6: after a refusal the page asks the server again by itself and the notice offers nothing (fix round C5; the not-set-up journey); an answer older than the refusal leaves the notice, a newer one brings the page back (red: the notice stayed for the page's lifetime)", async () => {
    const view = render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    act(() => currentView().donors.selectById("unset-a"));
    act(() => currentView().noteComposer.open("call"));
    act(() => currentView().noteComposer.setNoteInput("Called to thank"));
    await act(() => currentView().noteComposer.save());
    expect(currentView().status.notSetUp).toBe(true);
    await waitFor(() => expect(fixture.refetch).toHaveBeenCalledOnce());
    view.rerender(page(<DonorsPageContent />));
    expect(currentView().status.notSetUp).toBe(true);
    expect(screen.getByTestId("worker-record-not-set-up")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fixture.updatedAt = Date.now() + 60_000;
    view.rerender(page(<DonorsPageContent />));
    await waitFor(() => expect(currentView().status.notSetUp).toBe(false));
    expect(screen.queryByTestId("worker-record-not-set-up")).toBeNull();
    expect(currentView().noteComposer.noteInput).toBe("Called to thank");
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
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    await screen.findByTestId("worker-record-not-set-up");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    expect(fixture.refetchInBackground).toHaveBeenCalledWith();
    fixture.error = null;
    fixture.rows = [partner];
    fixture.updatedAt = Date.now();
    view.rerender(page(<DonorsPageContent />));
    await waitFor(() => expect(currentView().status.notSetUp).toBe(false));
    expect(screen.queryByTestId("worker-record-not-set-up")).toBeNull();
  });

  it("F3: a read that fails for another reason after the first one met the notice keeps the notice", async () => {
    fixture.rows = [];
    fixture.updatedAt = 0;
    fixture.error = refused();
    const view = render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    await screen.findByTestId("worker-record-not-set-up");
    fixture.error = new Error("Fixture load failure");
    view.rerender(page(<DonorsPageContent />));
    expect(currentView().status.notSetUp).toBe(true);
    expect(screen.getByTestId("worker-record-not-set-up")).toBeTruthy();
  });
});
