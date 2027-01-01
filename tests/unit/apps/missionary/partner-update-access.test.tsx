// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { useMissionaryDonorRows } from "@asym/database/hooks";
import { getQueryClient } from "@asym/database/providers";

import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { serveWorkspace } from "./layout-shell";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const REMOVE = "Remove from partners-only updates";
const LET_BACK = "Let back into partners-only updates";
const STANDING = "Removed from partners-only updates";

const UNKNOWN =
  "We couldn’t check whether this partner was removed from your partners-only updates. Reload the page to try again.";

const PATH = "/api/missionary/donors/donor-1/update-access";

const mocks = vi.hoisted(() => ({
  rows: new Array<Donor>(),
  read: vi.fn(
    (rows: Donor[], _init: RequestInit): Response | Promise<Response> =>
      Response.json({ donors: rows, hasMore: false, nextOffset: null }),
  ),
  monthly: vi.fn<() => Response>(),
  transport: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
}));

function wholeList(donors: Donor[]) {
  return { donors, hasMore: false, nextOffset: null };
}

function donor(change: Partial<Donor> = {}): Donor {
  return {
    id: "donor-1",
    name: "Partner One",
    initials: "PO",
    type: "Person",
    status: "Active",
    total_given: null,
    last_gift_date: null,
    last_gift_amount: null,
    has_gift_history: false,
    updates_removed: false,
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
    is_anonymous: false,
    own_partner: true,
    can_edit: true,
    ...change,
  };
}

function Probe() {
  const view = useDonorsPageViewFields();

  return (
    <>
      <button type="button" onClick={() => view.donors.selectById("donor-1")}>
        Select partner
      </button>
      <button type="button" onClick={() => view.donors.selectById("donor-2")}>
        Select second partner
      </button>
    </>
  );
}

async function renderPage(
  nextPage?: (init: RequestInit) => Promise<Response>,
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  onTestFinished(() => client.clear());
  serveWorkspace("missionary-1", (path, init) => {
    if (init.method === "PUT") {
      return mocks.transport(path, init);
    }

    if (path === "/api/missionary/recurring?donorId=donor-1") {
      return mocks.monthly();
    }

    if (path === "/api/missionary/donors?limit=50&offset=50") {
      return nextPage?.(init);
    }

    return path === "/api/missionary/donors?limit=50&offset=0"
      ? mocks.read(mocks.rows, init)
      : undefined;
  });

  async function openPartners() {
    const page = await act(async () =>
      render(
        <QueryClientProvider client={client}>
          <DonorsPageViewProvider>
            <Probe />
            {nextPage && <DonorsPageRoster />}
            <DonorsPageDetail />
          </DonorsPageViewProvider>
        </QueryClientProvider>,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Select partner" }));
    await screen.findByRole("button", { name: "Partner actions" });

    return page;
  }

  const page = await openPartners();

  return { client, leave: page.unmount, openPartners };
}

async function openMenu() {
  const trigger = await screen.findByRole("button", {
    name: "Partner actions",
  });

  fireEvent.click(trigger);

  return { menu: await screen.findByRole("menu"), trigger };
}

async function openRemoval() {
  const { menu, trigger } = await openMenu();
  fireEvent.click(within(menu).getByRole("menuitem", { name: REMOVE }));

  return {
    trigger,
    dialog: await screen.findByRole("alertdialog", {
      name: "Remove Partner One from your partners-only updates?",
    }),
  };
}

function answer(status: number, body: unknown, removed?: boolean) {
  mocks.transport.mockImplementationOnce(() => {
    if (removed !== undefined) {
      mocks.rows[0] = donor({ updates_removed: removed });
    }

    return Promise.resolve(Response.json(body, { status }));
  });
}

function holdReads() {
  const held = Promise.withResolvers<number>();
  mocks.read.mockImplementation(async () => {
    const status = await held.promise;

    return new Response(null, { status });
  });

  return {
    fail: (status = 503) => act(async () => held.resolve(status)),
  };
}

function shownPartners() {
  return screen.queryAllByRole("button", { name: "Partner actions" });
}

async function expectNobodyShown() {
  await waitFor(() => expect(shownPartners()).toHaveLength(0));
  expect(document.body.textContent).not.toMatch(/Partner (One|Two|Three)/);
  expect(document.body.innerHTML).not.toContain("partner@example.test");
  expect(screen.queryByText(STANDING)).toBeNull();
}

async function startChange(action: "remove" | "restore") {
  if (action === "restore") {
    const { menu } = await openMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: LET_BACK }));
  } else {
    const { dialog } = await openRemoval();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
  }
}

async function returnBeforeAnswer(
  action: "remove" | "restore" = "restore",
  nextPage?: (init: RequestInit) => Promise<Response>,
) {
  const original = Promise.withResolvers<Response>();
  mocks.rows[0] = donor({ updates_removed: action === "restore" });
  mocks.transport.mockReturnValueOnce(original.promise);
  const { client, leave, openPartners } = await renderPage(nextPage);
  await startChange(action);
  expect(mocks.transport).toHaveBeenCalledExactlyOnceWith(
    PATH,
    expect.objectContaining({
      body: JSON.stringify({ removed: action === "remove" }),
    }),
  );
  leave();
  mocks.rows[0] = donor();
  vi.setSystemTime(Date.now() + 31_000);
  await openPartners();
  await waitFor(() => expect(screen.queryByText(STANDING)).toBeNull());
  expect(mocks.read).toHaveBeenCalledTimes(2);

  return { client, original };
}

beforeEach(() => {
  mocks.rows = [donor(), donor({ id: "donor-2", name: "Partner Two" })];
  mocks.read.mockReset();
  mocks.monthly.mockReset();
  mocks.transport.mockReset();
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AL-3534 a missionary decides who reads their partners-only updates", () => {
  it("removes a partner after a question that says what changes, then shows it on the partner", async () => {
    answer(200, { ok: true }, true);
    await renderPage();
    expect(screen.queryByText(STANDING)).toBeNull();

    const { dialog } = await openRemoval();

    expect(dialog.textContent).toContain(
      "The account linked to this partner won’t be able to read them, even after a gift to you.",
    );
    expect(dialog.textContent).toContain(
      "If this person signs in with an account that isn’t linked to this partner, that account isn’t affected.",
    );
    expect(dialog.textContent).toContain(
      "They can still read your public updates, and you can let them back in at any time.",
    );
    expect(mocks.transport).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    });

    expect(mocks.transport).toHaveBeenCalledExactlyOnceWith(
      PATH,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ removed: true }),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await expect(screen.findByText(STANDING)).resolves.toBeDefined();
  });

  it("lets a removed partner back in at once", async () => {
    const success = vi.spyOn(toast, "success");
    mocks.rows[0] = donor({ updates_removed: true });
    answer(200, { ok: true }, false);
    await renderPage();
    await expect(screen.findByText(STANDING)).resolves.toBeDefined();

    const { menu } = await openMenu();
    expect(within(menu).queryByRole("menuitem", { name: REMOVE })).toBeNull();
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: LET_BACK }));
    });

    expect(mocks.transport).toHaveBeenCalledExactlyOnceWith(
      PATH,
      expect.objectContaining({ body: JSON.stringify({ removed: false }) }),
    );
    await waitFor(() => expect(screen.queryByText(STANDING)).toBeNull());
    expect(success).toHaveBeenCalledExactlyOnceWith(
      "Partner One is no longer removed",
    );
  });

  it.each(["remove", "restore"] as const)(
    "offers %s for a giver who is not on the missionary's own list, whose other changes stay blocked (AL-2671)",
    async (action) => {
      const removed = action === "remove";
      mocks.rows[0] = donor({
        own_partner: false,
        can_edit: false,
        updates_removed: !removed,
      });
      answer(200, { ok: true }, removed);
      await renderPage();

      const { menu } = await openMenu();
      expect(
        within(menu)
          .getByRole("menuitem", { name: "Edit partner" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

      await startChange(action);

      expect(mocks.transport).toHaveBeenCalledExactlyOnceWith(
        PATH,
        expect.objectContaining({ body: JSON.stringify({ removed }) }),
      );
      await waitFor(() =>
        expect(screen.queryAllByText(STANDING)).toHaveLength(removed ? 1 : 0),
      );
    },
  );

  it.each(["remove", "restore"] as const)(
    "follows the post-save read without announcing a contradictory %s",
    async (action) => {
      const success = vi.spyOn(toast, "success");
      const error = vi.spyOn(toast, "error");
      const refresh = Promise.withResolvers<Response>();
      const removed = action === "remove";
      mocks.rows[0] = donor({ updates_removed: !removed });
      await renderPage();
      mocks.read.mockReturnValueOnce(refresh.promise);
      answer(200, { ok: true });
      await startChange(action);
      await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.queryAllByText(STANDING)).toHaveLength(removed ? 1 : 0),
      );
      expect(success).not.toHaveBeenCalled();

      const current = donor({
        name: "Checked Partner",
        updates_removed: !removed,
      });

      await act(async () =>
        refresh.resolve(Response.json(wholeList([current]))),
      );
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await screen.findByRole("heading", { name: "Checked Partner" });
      expect(screen.queryAllByText(STANDING)).toHaveLength(removed ? 0 : 1);
      const { menu } = await openMenu();
      expect(
        within(menu).getByRole("menuitem", {
          name: removed ? REMOVE : LET_BACK,
        }),
      ).toBeDefined();
      expect(success).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      action: "remove",
      said: "This partner is removed from your partners-only updates",
    },
    { action: "restore", said: "This partner is no longer removed" },
  ] as const)(
    "shows the saved $action while the list is read again, and names nobody once that read fails",
    async ({ action, said }) => {
      const success = vi.spyOn(toast, "success");
      const removed = action === "remove";
      mocks.rows[0] = donor({ updates_removed: !removed });
      answer(200, { ok: true }, removed);
      const { client } = await renderPage();
      const reads = holdReads();
      await startChange(action);
      await waitFor(() =>
        expect(screen.queryAllByText(STANDING)).toHaveLength(removed ? 1 : 0),
      );
      expect(mocks.read).toHaveBeenCalledTimes(2);
      expect(shownPartners()).toHaveLength(1);
      expect(success).not.toHaveBeenCalled();

      await reads.fail();
      await expectNobodyShown();
      expect(success).toHaveBeenCalledExactlyOnceWith(said);

      mocks.read.mockImplementation((rows) => Response.json(wholeList(rows)));
      await act(() => client.refetchQueries({ queryKey: ["donors"] }));
      const { menu } = await openMenu();
      expect(
        within(menu).getByRole("menuitem", {
          name: removed ? LET_BACK : REMOVE,
        }),
      ).toBeDefined();
    },
  );

  it("shows nobody after a failed read, also after a change that was still being saved, until fresh partners arrive", async () => {
    const save = Promise.withResolvers<Response>();
    const refresh = Promise.withResolvers<Response>();
    mocks.rows[0] = donor({ updates_removed: true });
    mocks.transport.mockReturnValueOnce(save.promise);
    const { client } = await renderPage(() => refresh.promise);
    await startChange("restore");
    mocks.read.mockReturnValueOnce(new Response(null, { status: 500 }));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["donors"] });
    });
    const warning = await screen.findByRole("alert");
    expect(warning.textContent).toContain("partners");
    await expectNobodyShown();

    mocks.read.mockReturnValueOnce(refresh.promise);
    await act(async () => save.resolve(Response.json({ ok: true })));
    expect(mocks.read).toHaveBeenCalledTimes(3);
    await expectNobodyShown();
    expect(screen.queryAllByRole("alert")).toHaveLength(1);

    await act(async () => {
      refresh.resolve(
        Response.json(wholeList([donor({ name: "Updated Partner" })])),
      );
    });
    await screen.findByRole("heading", { name: "Updated Partner" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([200, 503])(
    "keeps the newer removal and its %i refresh when a restore answers after remount",
    async (status) => {
      const success = vi.spyOn(toast, "success");
      const { original: restore } = await returnBeforeAnswer();
      const recheck = Promise.withResolvers<Response>();
      mocks.read
        .mockReturnValueOnce(recheck.promise)
        .mockReturnValue(new Response(null, { status: 503 }));
      answer(200, { ok: true }, true);
      await startChange("remove");
      await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(3));
      expect(mocks.transport).toHaveBeenNthCalledWith(
        2,
        PATH,
        expect.objectContaining({ body: JSON.stringify({ removed: true }) }),
      );
      await screen.findByText(STANDING);
      const signal = mocks.read.mock.calls[2]?.[1].signal;
      expect(signal?.aborted).toBe(false);

      await act(async () => restore.resolve(Response.json({ ok: true })));
      expect(signal?.aborted).toBe(false);
      expect(mocks.read).toHaveBeenCalledTimes(3);
      expect(screen.getByText(STANDING)).toBeDefined();
      const updated = donor({ name: "Updated Partner", updates_removed: true });
      await act(async () =>
        recheck.resolve(Response.json(wholeList([updated]), { status })),
      );
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      const read = status === 200;
      await (read
        ? screen.findByRole("heading", { name: "Updated Partner" })
        : expectNobodyShown());
      expect(screen.queryAllByText(STANDING)).toHaveLength(read ? 1 : 0);

      const offered = read
        ? within((await openMenu()).menu).queryAllByRole("menuitem", {
            name: LET_BACK,
          })
        : [];

      expect(offered).toHaveLength(read ? 1 : 0);
      expect(success).toHaveBeenCalledExactlyOnceWith(
        `${read ? "Partner One" : "This partner"} is removed from your partners-only updates`,
      );
    },
  );

  it("keeps the newer roster and monthly gifts when a restore answers after the removal refresh", async () => {
    const { original: restore } = await returnBeforeAnswer();
    mocks.monthly.mockReturnValueOnce(
      Response.json({
        support: [
          {
            donor_id: null,
            amount_cents: 4235,
            currency: "usd",
            status: "active",
            next_date: null,
            invoice_status: "paid",
          },
        ],
      }),
    );
    fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await screen.findByText(/\$42\.35 a month/);

    const updated = donor({ name: "Updated Partner", updates_removed: true });
    mocks.read.mockReturnValueOnce(Response.json(wholeList([updated])));
    answer(200, { ok: true });
    await startChange("remove");
    await screen.findByRole("heading", { name: "Updated Partner" });
    await screen.findByText(STANDING);

    await act(async () => restore.resolve(Response.json({ ok: true })));
    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(
      screen.getByRole("heading", { name: "Updated Partner" }),
    ).toBeDefined();
    expect(screen.getByText(STANDING)).toBeDefined();
    expect(mocks.monthly).toHaveBeenCalledOnce();
    expect(screen.getByText(/\$42\.35 a month/)).toBeDefined();
  });

  it.each([
    { first: "restore", observed: true, notice: STANDING, action: LET_BACK },
    { first: "restore", observed: null, notice: UNKNOWN, action: REMOVE },
    { first: "remove", observed: null, notice: UNKNOWN, action: REMOVE },
  ] as const)(
    "keeps the recovered standing ($observed) and pledge when an older $first answers, until its read fails",
    async ({ first, observed, notice, action }) => {
      const success = vi.spyOn(toast, "success");
      const check = Promise.withResolvers<Response>();
      const { original } = await returnBeforeAnswer(first, () => check.promise);

      const recovered = donor({
        updates_removed: observed,
        has_active_pledge: true,
        recurring_donations: [
          {
            id: "new-pledge",
            amount: 4235,
            currency: "USD",
            frequency: "Monthly",
            status: "active",
            start_date: null,
            total_paid: 0,
            total_expected: 8470,
            payments_completed: 0,
            payments_remaining: 2,
          },
        ],
      });

      mocks.read
        .mockReturnValueOnce(Response.json(wholeList([recovered])))
        .mockReturnValueOnce(check.promise);
      answer(503, { error: "Removal uncertain" });
      await startChange("remove");
      const dialog = await screen.findByRole("alertdialog");
      await within(dialog).findByRole("alert");
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await screen.findByText(notice);
      fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));
      await screen.findByRole("heading", { name: "$42.35" });
      expect(mocks.read).toHaveBeenCalledTimes(3);

      await act(async () => original.resolve(Response.json({ ok: true })));
      expect(mocks.read).toHaveBeenCalledTimes(4);
      expect(screen.getByRole("heading", { name: "$42.35" })).toBeDefined();
      expect(screen.getByText(notice)).toBeDefined();
      const { menu } = await openMenu();
      expect(
        within(menu).getByRole("menuitem", { name: action }),
      ).toBeDefined();
      await act(async () => check.resolve(new Response(null, { status: 503 })));
      await screen.findByRole("alert");
      await expectNobodyShown();
      expect(document.body.textContent).not.toContain("$42.35");
      expect(success).not.toHaveBeenCalled();
    },
  );

  it.each([403, 503])(
    "checks the roster when a newer removal returns %i and an older restore succeeds",
    async (status) => {
      const success = vi.spyOn(toast, "success");
      const { client, original: restore } = await returnBeforeAnswer();
      const prior = Promise.withResolvers<Response>();
      const check = Promise.withResolvers<Response>();
      mocks.read
        .mockReturnValueOnce(prior.promise)
        .mockReturnValueOnce(check.promise);

      const reading =
        status === 403
          ? client.refetchQueries({ queryKey: ["donors"] })
          : Promise.resolve();

      answer(status, { error: "Removal failed" });
      await startChange("remove");
      const dialog = await screen.findByRole("alertdialog");
      await within(dialog).findByRole("alert");
      expect(mocks.read).toHaveBeenCalledTimes(3);
      await act(async () => restore.resolve(Response.json({ ok: true })));
      expect(mocks.read).toHaveBeenCalledTimes(4);
      expect(mocks.read.mock.calls[2]?.[1].signal?.aborted).toBe(true);
      expect(mocks.read.mock.calls[3]?.[1].signal?.aborted).toBe(false);
      expect(success).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(screen.queryByText(STANDING)).toBeNull();

      await act(async () => {
        prior.resolve(Response.json(wholeList([])));
        check.resolve(
          Response.json(
            wholeList([
              donor({ name: "Checked Partner", updates_removed: true }),
            ]),
          ),
        );
        await reading;
      });
      await screen.findByRole("heading", { name: "Checked Partner" });
      expect(screen.getByText(STANDING)).toBeDefined();
      expect(mocks.transport).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { action: "restore", status: 403, initialReads: 1 },
    { action: "restore", status: 503, initialReads: 1 },
    { action: "remove", status: 403, initialReads: 1 },
    { action: "remove", status: 503, initialReads: 1 },
    { action: "remove", status: 503, initialReads: 2 },
  ] as const)(
    "shows the original $action result after $initialReads reads when the retry returns $status, until the refresh fails",
    async ({ action, status, initialReads }) => {
      const success = vi.spyOn(toast, "success");
      const error = vi.spyOn(toast, "error");
      const original = Promise.withResolvers<Response>();
      const removed = action === "remove";
      mocks.rows[0] = donor({ updates_removed: !removed });
      mocks.transport.mockReturnValueOnce(original.promise);
      const { leave, openPartners } = await renderPage();
      await startChange(action);
      leave();

      if (initialReads === 2) {
        vi.setSystemTime(Date.now() + 31_000);
      }

      await openPartners();
      expect(mocks.read).toHaveBeenCalledTimes(initialReads);
      const reads = holdReads();
      answer(status, { error: "Retry failed" });
      await startChange(action);

      if (removed) {
        const dialog = await screen.findByRole("alertdialog");
        await within(dialog).findByRole("alert");
        fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      }

      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(error).toHaveBeenCalledTimes(removed ? 0 : 1);
      });
      expect(mocks.transport).toHaveBeenCalledTimes(2);
      await act(async () => original.resolve(Response.json({ ok: true })));
      expect(mocks.read).toHaveBeenCalledTimes(
        initialReads + (status === 403 ? 1 : 2),
      );
      expect(success).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(screen.queryAllByText(STANDING)).toHaveLength(removed ? 1 : 0),
      );
      const { menu } = await openMenu();
      expect(
        within(menu).getByRole("menuitem", {
          name: removed ? LET_BACK : REMOVE,
        }),
      ).toBeDefined();

      await reads.fail();
      await expectNobodyShown();
      expect(success).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      status: 403,
      initial: false,
      reads: 1,
      notice: STANDING,
      action: LET_BACK,
    },
    { status: 503, initial: null, reads: 2, notice: UNKNOWN, action: REMOVE },
  ] as const)(
    "keeps the original removal on page one unless the $status retry reread it before loading page two",
    async ({ status, initial, reads, notice, action }) => {
      const success = vi.spyOn(toast, "success");
      const original = Promise.withResolvers<Response>();
      mocks.rows[0] = donor({ updates_removed: initial });
      mocks.transport.mockReturnValueOnce(original.promise);
      mocks.read.mockImplementation((rows) =>
        Response.json({ donors: rows, hasMore: true, nextOffset: 50 }),
      );

      const nextPage = vi.fn(async () =>
        Response.json({
          donors: [donor({ id: "donor-3", name: "Partner Three" })],
          hasMore: false,
          nextOffset: null,
        }),
      );

      const { leave, openPartners } = await renderPage(nextPage);
      await startChange("remove");
      leave();
      await openPartners();
      answer(status, { error: "Removal failed" });
      await startChange("remove");
      const dialog = await screen.findByRole("alertdialog");
      await within(dialog).findByRole("alert");
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

      const more = screen.getByRole("button", { name: "Load more partners" });
      fireEvent.click(more);
      await waitFor(() => expect(more.isConnected).toBe(false));
      expect(nextPage).toHaveBeenCalledOnce();
      expect(mocks.read).toHaveBeenCalledTimes(reads);
      const held = holdReads();
      await act(async () => original.resolve(Response.json({ ok: true })));
      expect(mocks.read).toHaveBeenCalledTimes(reads + 1);
      expect(mocks.transport).toHaveBeenCalledTimes(2);
      expect(success).not.toHaveBeenCalled();
      await screen.findByText(notice);
      const { menu } = await openMenu();
      expect(
        within(menu).getByRole("menuitem", { name: action }),
      ).toBeDefined();
      expect(
        within(menu).queryByRole("menuitem", {
          name: action === LET_BACK ? REMOVE : LET_BACK,
        }),
      ).toBeNull();

      await held.fail();
      await screen.findByRole("alert");
      await expectNobodyShown();
    },
  );

  it("checks again when the original removal succeeds after an uncertain retry started a read", async () => {
    const first = Promise.withResolvers<Response>();
    const beforeSave = Promise.withResolvers<Response>();
    mocks.transport.mockReturnValueOnce(first.promise);
    const { leave, openPartners } = await renderPage();
    await startChange("remove");
    leave();
    await openPartners();
    mocks.read.mockReturnValueOnce(beforeSave.promise);
    answer(503, { error: "Retry failed" });
    await startChange("remove");
    const dialog = await screen.findByRole("alertdialog");
    await within(dialog).findByRole("alert");
    expect(mocks.read).toHaveBeenCalledTimes(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    mocks.rows[0] = donor({ updates_removed: true });
    await act(async () => first.resolve(Response.json({ ok: true })));
    await act(async () =>
      beforeSave.resolve(Response.json(wholeList([donor()]))),
    );
    expect(mocks.read).toHaveBeenCalledTimes(3);
    await screen.findByText(STANDING);
  });

  it("keeps both partners' successful restores across remounts until the read fails", async () => {
    const first = Promise.withResolvers<Response>();
    mocks.rows = mocks.rows.map((row) => ({ ...row, updates_removed: true }));
    mocks.transport.mockReturnValueOnce(first.promise);
    const { leave, openPartners } = await renderPage();
    await startChange("restore");
    leave();
    await openPartners();
    fireEvent.click(
      screen.getByRole("button", { name: "Select second partner" }),
    );
    await screen.findByRole("heading", { name: "Partner Two" });
    const reads = holdReads();
    answer(200, { ok: true });
    await startChange("restore");
    await waitFor(() => expect(screen.queryByText(STANDING)).toBeNull());
    expect(mocks.transport).toHaveBeenNthCalledWith(
      2,
      "/api/missionary/donors/donor-2/update-access",
      expect.objectContaining({ body: JSON.stringify({ removed: false }) }),
    );

    await act(async () => first.resolve(Response.json({ ok: true })));
    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("heading", { name: "Partner Two" })).toBeDefined();
    expect(screen.queryByText(STANDING)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Select partner" }));
    await screen.findByRole("heading", { name: "Partner One" });
    expect(screen.queryByText(STANDING)).toBeNull();
    await reads.fail();
    await expectNobodyShown();
  });

  it("does not apply an old save to a replacement roster with the same key", async () => {
    const success = vi.spyOn(toast, "success");
    const restore = Promise.withResolvers<Response>();
    mocks.rows[0] = donor({ updates_removed: true });
    mocks.transport.mockReturnValueOnce(restore.promise);
    const { client, leave, openPartners } = await renderPage();
    await startChange("restore");
    leave();
    client.removeQueries({ queryKey: ["donors"] });
    await openPartners();
    await screen.findByText(STANDING);
    const fresh = Promise.withResolvers<Response>();
    mocks.read.mockReturnValueOnce(fresh.promise);
    const reading = client.refetchQueries({ queryKey: ["donors"] });
    await act(async () => restore.resolve(Response.json({ ok: true })));
    expect(mocks.read.mock.calls[2]?.[1].signal?.aborted).toBe(false);
    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(screen.getByText(STANDING)).toBeDefined();
    expect(success).not.toHaveBeenCalled();
    await act(async () => {
      fresh.resolve(Response.json(wholeList([donor()])));
      await reading;
    });
    await waitFor(() => expect(screen.queryByText(STANDING)).toBeNull());
  });

  it("replaces a pending retry after a 403 without showing withdrawn partners before the post-save read", async () => {
    const client = getQueryClient();
    const key = ["donors", "missionary", "missionary-1", "redacted"];
    const defaults = client.getQueryDefaults(key);
    client.setQueryDefaults(key, {
      retry: false,
      meta: { withdrawOnRefusal: "partners" },
    });
    onTestFinished(() => client.setQueryDefaults(key, defaults));
    const success = vi.spyOn(toast, "success");
    const save = Promise.withResolvers<Response>();
    const refusal = Promise.withResolvers<Response>();
    const retry = Promise.withResolvers<Response>();
    const fresh = Promise.withResolvers<Response>();
    mocks.transport.mockReturnValueOnce(save.promise);

    const { leave, openPartners } = await renderPage(
      () => retry.promise,
      client,
    );

    await startChange("remove");
    leave();
    vi.setSystemTime(Date.now() + 31_000);
    mocks.read
      .mockReturnValueOnce(refusal.promise)
      .mockReturnValueOnce(retry.promise)
      .mockReturnValueOnce(fresh.promise);
    await openPartners();
    await act(async () => refusal.resolve(new Response(null, { status: 403 })));
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(client.getQueryData(key)).toBeUndefined();
    expect(
      screen.queryByRole("button", { name: "Partner actions" }),
    ).toBeNull();
    fireEvent.click(again);
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(3));
    const signal = mocks.read.mock.calls[2]?.[1].signal;
    expect(signal?.aborted).toBe(false);

    await act(async () => save.resolve(Response.json({ ok: true })));
    await act(async () => retry.resolve(Response.json(wholeList([donor()]))));
    expect(signal?.aborted).toBe(true);
    expect(mocks.read).toHaveBeenCalledTimes(4);
    expect(client.getQueryData(key)).toBeUndefined();
    expect(
      screen.queryByRole("button", { name: "Partner actions" }),
    ).toBeNull();
    await act(async () =>
      fresh.resolve(
        Response.json(wholeList([donor({ updates_removed: true })])),
      ),
    );
    await screen.findByText(STANDING);
    const { menu } = await openMenu();
    expect(
      within(menu).getByRole("menuitem", { name: LET_BACK }),
    ).toBeDefined();
    expect(success).toHaveBeenCalledExactlyOnceWith(
      "Partner One is removed from your partners-only updates",
    );
  });

  async function reconnectAfterChange(
    response: Response,
    action: "remove" | "restore" = "remove",
  ) {
    const removed = action === "remove";
    mocks.rows[0] = donor({ updates_removed: !removed });
    const client = getQueryClient();
    const key = ["donors", "missionary", "missionary-1", "redacted"];
    const defaults = client.getQueryDefaults(key);
    client.setQueryDefaults(key, { meta: { withdrawOnRefusal: "partners" } });
    onTestFinished(() => client.setQueryDefaults(key, defaults));
    onTestFinished(() => onlineManager.setOnline(true));
    const success = vi.spyOn(toast, "success");
    const refresh = Promise.withResolvers<Response>();
    await renderPage(undefined, client);
    mocks.read
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(response);
    answer(200, { ok: true });
    await startChange(action);
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    act(() => onlineManager.setOnline(false));
    await act(async () => refresh.resolve(new Response(null, { status: 503 })));
    await waitFor(
      () => expect(client.getQueryState(key)?.fetchStatus).toBe("paused"),
      { timeout: 3000 },
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await expectNobodyShown();
    await waitFor(() => expect(success).toHaveBeenCalledOnce());
    expect(success).toHaveBeenCalledWith(
      removed
        ? "This partner is removed from your partners-only updates"
        : "This partner is no longer removed",
    );

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(3));
    expect(mocks.transport).toHaveBeenCalledOnce();

    return { client, key, success };
  }

  it("reports the saved removal without a name while the refresh waits offline, and follows a contrary read on reconnect", async () => {
    const { success } = await reconnectAfterChange(
      Response.json(wholeList([donor({ name: "Checked Partner" })])),
    );

    await screen.findByRole("heading", { name: "Checked Partner" });
    expect(screen.queryByText(STANDING)).toBeNull();
    const { menu } = await openMenu();
    expect(within(menu).getByRole("menuitem", { name: REMOVE })).toBeDefined();
    expect(success).toHaveBeenCalledOnce();
  });

  it("reports the saved restore without a name while the refresh waits offline, and names the partner again on reconnect", async () => {
    const { success } = await reconnectAfterChange(
      Response.json(wholeList([donor({ name: "Checked Partner" })])),
      "restore",
    );

    await screen.findByRole("heading", { name: "Checked Partner" });
    expect(screen.queryByText(STANDING)).toBeNull();
    const { menu } = await openMenu();
    expect(within(menu).getByRole("menuitem", { name: REMOVE })).toBeDefined();
    expect(success).toHaveBeenCalledOnce();
  });

  it("reports the saved removal without a name while the refresh waits offline, and respects a 403 on reconnect", async () => {
    const { client, key, success } = await reconnectAfterChange(
      new Response(null, { status: 403 }),
    );

    await waitFor(() => expect(client.getQueryData(key)).toBeUndefined());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Partner actions" }),
      ).toBeNull(),
    );
    expect(screen.queryByText(STANDING)).toBeNull();
    expect(success).toHaveBeenCalledOnce();
  });

  it("shows nobody through reconnect and remount until a fresh read replaces the interrupted one", async () => {
    const save = Promise.withResolvers<Response>();
    const resumed = Promise.withResolvers<Response>();
    const replacement = Promise.withResolvers<Response>();
    mocks.rows[0] = donor({ updates_removed: true });
    mocks.transport.mockReturnValueOnce(save.promise);
    const { client, leave } = await renderPage();
    await startChange("restore");
    mocks.read
      .mockReturnValueOnce(resumed.promise)
      .mockReturnValueOnce(replacement.promise);
    onTestFinished(() => onlineManager.setOnline(true));
    act(() => onlineManager.setOnline(false));
    await act(async () => save.resolve(Response.json({ ok: true })));
    await expectNobodyShown();
    expect(mocks.read).toHaveBeenCalledOnce();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    leave();
    expect(mocks.read.mock.calls[1]?.[1].signal?.aborted).toBe(true);

    const { result } = renderHook(
      () => useMissionaryDonorRows("missionary-1"),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );

    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(3));
    await act(async () =>
      resumed.resolve(
        Response.json(wholeList([donor({ updates_removed: true })])),
      ),
    );
    expect(result.current.data).toEqual([]);
    expect(result.current.isOutdated).toBe(true);
    await act(async () =>
      replacement.resolve(
        Response.json(wholeList([donor({ name: "Fresh Partner" })])),
      ),
    );
    await waitFor(() =>
      expect(result.current.data[0]?.name).toBe("Fresh Partner"),
    );
    expect(result.current.isOutdated).toBe(false);
  });

  it("keeps a saved removal ahead of a background read while Partners is closed", async () => {
    const save = Promise.withResolvers<Response>();
    const prior = Promise.withResolvers<Response>();
    mocks.transport.mockReturnValueOnce(save.promise);
    const { client, leave, openPartners } = await renderPage();
    await startChange("remove");
    leave();
    mocks.read.mockReturnValueOnce(prior.promise);

    const reading = client.refetchQueries({
      queryKey: ["donors"],
      type: "inactive",
    });

    const signal = mocks.read.mock.calls[1]?.[1].signal;
    expect(signal?.aborted).toBe(false);
    await act(async () => save.resolve(Response.json({ ok: true })));
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      prior.resolve(Response.json(wholeList([donor()])));
      await reading;
    });
    const reads = holdReads();
    await openPartners();
    await screen.findByText(STANDING);
    expect(mocks.read).toHaveBeenCalledTimes(3);
    await reads.fail();
    await expectNobodyShown();
  });

  it.each([
    { change: "restore", removed: false, action: REMOVE },
    { change: "removal", removed: true, action: LET_BACK },
  ])(
    "keeps the saved $change when Load more arrives after leaving Partners",
    async ({ removed, action }) => {
      const success = vi.spyOn(toast, "success");
      const more = Promise.withResolvers<Response>();
      const save = Promise.withResolvers<Response>();
      const refresh = Promise.withResolvers<Response>();
      const nextPage = vi.fn((_init: RequestInit) => more.promise);
      mocks.rows[0] = donor({ updates_removed: !removed });
      mocks.read.mockReturnValueOnce(
        Response.json({ donors: mocks.rows, hasMore: true, nextOffset: 50 }),
      );
      mocks.transport.mockReturnValueOnce(save.promise);
      const { leave, openPartners } = await renderPage(nextPage);
      fireEvent.click(
        screen.getByRole("button", { name: "Load more partners" }),
      );
      expect(nextPage).toHaveBeenCalledOnce();
      await startChange(removed ? "remove" : "restore");
      expect(mocks.transport).toHaveBeenCalledOnce();
      leave();
      await act(async () => save.resolve(Response.json({ ok: true })));
      expect(success).toHaveBeenCalledOnce();
      await act(async () =>
        more.resolve(
          Response.json({ donors: [], hasMore: false, nextOffset: null }),
        ),
      );

      mocks.read.mockReturnValueOnce(refresh.promise);
      await openPartners();
      expect(screen.queryAllByText(STANDING)).toHaveLength(removed ? 1 : 0);
      expect(nextPage.mock.calls[0]?.[0].signal?.aborted).toBe(true);
      expect(mocks.read).toHaveBeenCalledTimes(2);
      const { menu } = await openMenu();
      expect(
        within(menu).getByRole("menuitem", { name: action }),
      ).toBeDefined();
      await act(async () =>
        refresh.resolve(new Response(null, { status: 500 })),
      );
      await screen.findByRole("button", { name: "Try again" });
      await expectNobodyShown();
    },
  );

  it("cancels an earlier refetch on restore and accepts the later server decision", async () => {
    const earlier = Promise.withResolvers<Response>();
    const later = Promise.withResolvers<Response>();
    mocks.rows[0] = donor({ updates_removed: true });
    const oldList = Response.json(wholeList(mocks.rows));
    const { client } = await renderPage();
    mocks.read
      .mockReturnValueOnce(earlier.promise)
      .mockReturnValueOnce(later.promise);
    const refetch = client.refetchQueries({ queryKey: ["donors"] });
    expect(mocks.read).toHaveBeenCalledTimes(2);

    answer(200, { ok: true }, false);
    await startChange("restore");
    await waitFor(() => expect(screen.queryByText(STANDING)).toBeNull());
    expect(mocks.read).toHaveBeenCalledTimes(3);
    expect(mocks.read.mock.calls[1]?.[1].signal?.aborted).toBe(true);
    await act(async () => earlier.resolve(oldList));
    expect(screen.queryByText(STANDING)).toBeNull();

    await act(async () => {
      const current = donor({ name: "Updated Partner", updates_removed: true });

      later.resolve(Response.json(wholeList([current])));
      await refetch;
    });
    await screen.findByRole("heading", { name: "Updated Partner" });
    expect(screen.getByText(STANDING)).toBeDefined();
  });

  it("keeps the question open with the reason when it can't be saved, and tries again", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    answer(500, { error: "Internal error" });
    answer(200, { ok: true }, true);
    await renderPage();
    const { dialog } = await openRemoval();
    const remove = within(dialog).getByRole("button", { name: "Remove" });

    await act(async () => {
      fireEvent.click(remove);
    });
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "This couldn’t be saved. Please try again.",
    );

    await act(async () => {
      fireEvent.click(remove);
    });
    expect(mocks.transport).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("sends one request however often Remove is pressed, and can't be closed while it is saving", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    mocks.transport.mockReturnValueOnce(promise);
    await renderPage();
    const { dialog } = await openRemoval();
    const remove = within(dialog).getByRole("button", { name: "Remove" });
    fireEvent.click(remove);
    fireEvent.click(remove);
    fireEvent.keyDown(dialog, { key: "Escape" });

    expect(mocks.transport).toHaveBeenCalledOnce();
    expect(screen.getByRole("alertdialog")).toBe(dialog);
    await act(async () => resolve(Response.json({ ok: true })));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("changes nothing on Cancel, and returns focus to Partner actions", async () => {
    await renderPage();
    const { dialog, trigger } = await openRemoval();
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("drops the question when another partner is opened", async () => {
    await renderPage();
    await openRemoval();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Select second partner",
        hidden: true,
      }),
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(
      screen.getByRole("button", { name: "Select partner", hidden: true }),
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([
    { change: "restore", restore: true, status: 200 },
    { change: "removal", restore: false, status: 200 },
    { change: "refused removal", restore: false, status: 403 },
  ])("blocks removal during another partner's $change", async (pending) => {
    const { restore, status } = pending;
    const { promise, resolve } = Promise.withResolvers<Response>();
    mocks.rows[0] = donor({ updates_removed: restore });
    mocks.transport.mockReturnValueOnce(promise);
    await renderPage();
    await startChange(restore ? "restore" : "remove");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Select second partner",
        hidden: true,
      }),
    );
    await screen.findByRole("heading", { name: "Partner Two" });
    const { menu } = await openMenu();
    const remove = within(menu).getByRole("menuitem", { name: REMOVE });

    expect(remove.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(remove);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mocks.transport).toHaveBeenCalledOnce();
    await act(async () => resolve(Response.json({}, { status })));
    await waitFor(() =>
      expect(remove.getAttribute("aria-disabled")).not.toBe("true"),
    );
    fireEvent.click(remove);

    const dialog = await screen.findByRole("alertdialog", {
      name: "Remove Partner Two from your partners-only updates?",
    });

    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Remove" }),
    ).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.transport).toHaveBeenCalledOnce();
  });

  it.each([
    {
      action: "remove",
      newest: "is anonymous",
      message: "This partner is removed from your partners-only updates",
    },
    {
      action: "restore",
      newest: "is anonymous",
      message: "This partner is no longer removed",
    },
    {
      action: "remove",
      newest: "is in the other version only",
      message: "This partner is removed from your partners-only updates",
    },
  ] as const)(
    "says that the $action is saved without a name when the list changed and the partner's newest answer $newest",
    async ({ action, newest, message }) => {
      const success = vi.spyOn(toast, "success");
      const removed = action === "remove";
      let saved = false;

      const third = donor({ id: "donor-3", name: "Partner Three" });
      const other = donor({ id: "donor-2", name: "Partner Two" });
      const before = donor({ updates_removed: !removed });
      const after = donor({ updates_removed: removed });

      const changed =
        newest === "is anonymous"
          ? {
              first: [after, other],
              second: [{ ...after, is_anonymous: true }, third],
            }
          : { first: [other], second: [after, third] };

      mocks.read.mockImplementation(() =>
        Response.json({
          donors: saved ? changed.first : [before, other],
          hasMore: true,
          nextOffset: 50,
          listMark: "older",
        }),
      );
      mocks.transport.mockImplementation(async () => {
        saved = true;

        return Response.json({ ok: true });
      });

      await renderPage(async () =>
        Response.json({
          donors: saved ? changed.second : [third],
          hasMore: false,
          nextOffset: null,
          listMark: saved ? "newer" : "older",
        }),
      );

      const more = screen.getByRole("button", { name: "Load more partners" });
      fireEvent.click(more);
      await waitFor(() => expect(more.isConnected).toBe(false));

      await startChange(action);
      await screen.findByRole("button", { name: "Load the list again" });
      expect(success).toHaveBeenCalledExactlyOnceWith(message);
    },
  );

  it("isn't offered for an anonymous partner, and shows no standing for them", async () => {
    mocks.rows[0] = donor({ is_anonymous: true, updates_removed: true });
    await renderPage();
    const { menu } = await openMenu();
    const item = within(menu).getByRole("menuitem", { name: REMOVE });

    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText(STANDING)).toBeNull();
    expect(screen.queryByText(UNKNOWN)).toBeNull();
  });

  it("says so when the standing couldn't be read, and still offers the removal", async () => {
    mocks.rows[0] = donor({ updates_removed: null });
    await renderPage();
    const { menu } = await openMenu();
    const item = within(menu).getByRole("menuitem", { name: REMOVE });

    assert.isNotNull(item);
    expect(item.getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.queryByText(STANDING)).toBeNull();
    expect(screen.getByText(UNKNOWN)).toBeDefined();
  });
});
