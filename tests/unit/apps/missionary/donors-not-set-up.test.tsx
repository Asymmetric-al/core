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
  test,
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

import { partner } from "./partner-rows";

const key = ["donors", "missionary", "unset-missionary", "redacted"];
const read = vi.fn<() => Response | Promise<Response>>();

function loaded() {
  return { donors: [partner], hasMore: false, nextOffset: null };
}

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

const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

function refuse() {
  return Response.json(NOT_SET_UP_BODY, { status: 409 });
}

function fail() {
  return Response.json({ error: "Fixture load failure" }, { status: 500 });
}

async function focusPage() {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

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
    name: "Export avatar URLs",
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
  read.mockReset().mockImplementation(refuse);
  client.setQueryData(key, { pages: [loaded()], pageParams: [0] });
  client.setQueryDefaults(key, { refetchOnMount: false, staleTime: Infinity });
  client.setQueryData(["missionary", "portal"], {});
  client.setQueryDefaults(["missionary", "portal"], { staleTime: Infinity });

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

      if (request === "GET /api/missionary/donors?limit=50&offset=0") {
        try {
          return await read();
        } catch (error) {
          unexpected.push(request);
          throw error;
        }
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
  client.clear();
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

test("Partners includes organizations alongside people and churches on the roster and the setup notice", async () => {
  render(page(<DonorsPageContent />));
  await waitFor(() =>
    expect(currentView().profile?.id).toBe("unset-missionary"),
  );

  const header = () =>
    screen.getByRole("heading", { level: 1, name: "Partners" }).parentElement;

  const types = /people.*churches.*organizations/i;
  expect(header()?.textContent).toMatch(types);
  await act(() => currentView().actions.refreshDonors());
  await screen.findByTestId("worker-record-not-set-up");
  expect(header()?.textContent).toMatch(types);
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
    expect(read).not.toHaveBeenCalled();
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
    fireEvent.click(
      screen.getByRole("combobox", { name: "Expected giving frequency" }),
    );

    const frequency = await screen.findByRole("option", { name: "Annually" });

    fireEvent.pointerDown(frequency, { pointerType: "mouse" });
    fireEvent.click(frequency);

    const kind = screen.getByRole("combobox", { name: "Who is this partner?" });
    fireEvent.click(kind);
    const person = await screen.findByRole("option", { name: "Person" });
    fireEvent.pointerDown(person, { pointerType: "mouse" });
    fireEvent.click(person);
    await waitFor(() => expect(kind.textContent).toContain("Person"));

    const add = screen.getByRole("button", {
      name: "Add Partner",
    });

    await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false));
    const refresh = Promise.withResolvers<Response>();
    read.mockReturnValueOnce(refresh.promise);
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
    expect(read).toHaveBeenCalledOnce();
    await act(async () => refresh.resolve(refuse()));
    await waitFor(() => expect(client.isFetching({ queryKey: key })).toBe(0));
    expect(screen.getByTestId("worker-record-not-set-up")).toBe(notice);
  });

  it("a Try again that meets the not-set-up answer gives the notice focus (red: focus is left on nothing)", async () => {
    client.removeQueries({ queryKey: key });
    read.mockImplementationOnce(fail);
    render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const notice = await screen.findByTestId("worker-record-not-set-up");
    await waitFor(() => expect(document.activeElement).toBe(notice));
  });
});

describe("the fix round of pull request 2884 on Partners (F5, F6)", () => {
  it("F5: the first read refused while Add partner is open hides the dialog under the notice and keeps the typed partner for when the page comes back (red: the page unmounted and the partner was lost)", async () => {
    client.removeQueries({ queryKey: key });
    const first = Promise.withResolvers<Response>();
    read
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(Response.json(loaded()));
    render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    fireEvent.click(addPartner());
    await screen.findByRole("dialog", { name: "Add partner" });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Typed while loading" },
    });
    await act(async () => first.resolve(refuse()));
    await screen.findByTestId("worker-record-not-set-up");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await focusPage();
    await screen.findByRole("dialog", { name: "Add partner" });
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
      "Typed while loading",
    );
  });

  it("F6: after a refusal the page asks the server again by itself and the notice offers nothing (fix round C5; the not-set-up journey); an answer older than the refusal leaves the notice, a newer one brings the page back (red: the notice stayed for the page's lifetime)", async () => {
    const earlier = client.getQueryState(key)?.dataUpdatedAt;
    const pending = Promise.withResolvers<Response>();
    read.mockReturnValueOnce(pending.promise);
    render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    act(() => currentView().donors.selectById("unset-a"));
    act(() => currentView().noteComposer.open("call"));
    act(() => currentView().noteComposer.setNoteInput("Called to thank"));
    expect(read).not.toHaveBeenCalled();
    await act(() => currentView().noteComposer.save());
    expect(currentView().status.notSetUp).toBe(true);
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(client.getQueryData(key)).toBeUndefined();
    expect(currentView().noteComposer.noteInput).toBe("Called to thank");
    act(() => {
      client.setQueryData(
        key,
        { pages: [loaded()], pageParams: [0] },
        { updatedAt: earlier },
      );
    });
    await waitFor(() => expect(currentView().status.isLoading).toBe(false));
    expect(client.getQueryState(key)?.dataUpdatedAt).toBe(earlier);
    expect(currentView().status.notSetUp).toBe(true);
    expect(screen.getByTestId("worker-record-not-set-up")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(async () => {
      pending.resolve(Response.json(loaded()));
      await client.refetchQueries({ queryKey: key }, { cancelRefetch: false });
      client.setQueryData(
        key,
        { pages: [loaded()], pageParams: [0] },
        { updatedAt: Date.now() + 60_000 },
      );
    });
    await waitFor(() => expect(currentView().status.notSetUp).toBe(false));
    expect(screen.queryByTestId("worker-record-not-set-up")).toBeNull();
    expect(currentView().noteComposer.noteInput).toBe("Called to thank");
  });
});

describe("WP7 1e fix round: Partners after a first read met the notice (F3, F6, F8)", () => {
  it("F8: Partners asks again by itself, without cancelling a read under way, and comes back once a read succeeds after the repair", async () => {
    client.removeQueries({ queryKey: key });
    render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    await screen.findByTestId("worker-record-not-set-up");
    const next = Promise.withResolvers<Response>();
    read.mockReturnValueOnce(next.promise);
    await focusPage();
    expect(read).toHaveBeenCalledTimes(2);
    await focusPage();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => next.resolve(Response.json(loaded())));
    await waitFor(() => expect(currentView().status.notSetUp).toBe(false));
    expect(screen.queryByTestId("worker-record-not-set-up")).toBeNull();
  });

  it("F8: focus leaves an independent Partners refresh running after refusal", async () => {
    render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    await act(() => client.refetchQueries({ queryKey: key }));
    const notice = await screen.findByTestId("worker-record-not-set-up");
    expect(read).toHaveBeenCalledOnce();
    expect(currentView().donors.all.map((row) => row.id)).toEqual([partner.id]);

    const pending = Promise.withResolvers<Response>();
    read.mockReturnValueOnce(pending.promise);
    const refresh = client.refetchQueries({ queryKey: key });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await focusPage();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("worker-record-not-set-up")).toBe(notice);
    await act(async () => {
      pending.resolve(
        Response.json({
          ...loaded(),
          donors: [{ ...partner, name: "Updated partner" }],
          hasMore: false,
          nextOffset: null,
        }),
      );
      await refresh;
    });
    await waitFor(() => expect(currentView().status.notSetUp).toBe(false));
    expect(currentView().donors.all.map((row) => row.name)).toEqual([
      "Updated partner",
    ]);
    expect(screen.queryByTestId("worker-record-not-set-up")).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("F3: a read that fails for another reason after the first one met the notice keeps the notice", async () => {
    client.removeQueries({ queryKey: key });
    render(page(<DonorsPageContent />));
    await waitFor(() =>
      expect(currentView().profile?.id).toBe("unset-missionary"),
    );
    await screen.findByTestId("worker-record-not-set-up");
    read.mockImplementationOnce(fail);
    await focusPage();
    await waitFor(() =>
      expect(currentView().status.error).toBe("Fixture load failure"),
    );
    expect(currentView().status.notSetUp).toBe(true);
    expect(screen.getByTestId("worker-record-not-set-up")).toBeTruthy();
  });
});
