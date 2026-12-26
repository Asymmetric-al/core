// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { servePartners } from "./layout-shell";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const REMOVE = "Remove from partners-only updates";
const LET_BACK = "Let back into partners-only updates";
const STANDING = "Removed from partners-only updates";

const UNKNOWN =
  "We couldn’t check whether this partner was removed from your partners-only updates. Reload the page to try again.";

const PATH = "/api/missionary/donors/donor-1/update-access";

const mocks = vi.hoisted(() => ({
  rows: new Array<Donor>(),
  transport: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
}));

function donor(change: Partial<Donor> = {}): Donor {
  return {
    id: "donor-1",
    name: "Partner One",
    initials: "PO",
    type: "Individual",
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

async function renderPage() {
  await act(async () => {
    render(
      <QueryClientProvider
        client={servePartners("missionary-1", mocks.rows, (path, init) =>
          init.method === "PUT" ? mocks.transport(path, init) : undefined,
        )}
      >
        <DonorsPageViewProvider>
          <Probe />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    );
  });
  fireEvent.click(screen.getByRole("button", { name: "Select partner" }));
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

beforeEach(() => {
  mocks.rows = [donor(), donor({ id: "donor-2", name: "Partner Two" })];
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
