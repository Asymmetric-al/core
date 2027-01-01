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
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { runDetached } from "../../../../packages/database/detached";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import { DonorsPageDetailOverview } from "../../../../apps/missionary/app/donors/donors-page-detail-overview";
import { DonorsPageActivityDialogs } from "../../../../apps/missionary/app/donors/donors-page-dialogs";
import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const mocks = vi.hoisted(() => ({
  rows: new Array<Donor>(),
  transport: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
}));

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "missionary-1",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  if (request === "POST /api/missionary/donors/named/activities" && init) {
    return mocks.transport(path, init);
  }

  if (
    request === "GET /api/missionary/donors?limit=50&offset=0" &&
    mocks.transport.mock.calls.length > 0
  ) {
    return Response.json({
      donors: mocks.rows,
      hasMore: false,
      nextOffset: null,
    });
  }

  unexpected.push(request);
  throw new Error(request);
}

const REASON = /^Activity can’t be logged for anonymous partners$/;
const INVITATION = "Start by logging your first interaction";
const NO_INVITATION = "Activity isn’t shown or logged for anonymous partners";

function donor(id: string, anonymous: boolean): Donor {
  return {
    id,
    name: anonymous ? "Jane Secret" : "Partner One",
    initials: anonymous ? "JS" : "PO",
    type: "Person",
    status: "Active",
    total_given: null,
    last_gift_date: null,
    last_gift_amount: null,
    frequency: "One-time",
    email: anonymous ? "jane@secret.test" : "partner@example.test",
    phone: anonymous ? "555-0199" : "",
    preferred_contact: "email",
    avatar_url: anonymous ? "https://cdn.example/face.jpg" : undefined,
    website: anonymous ? "https://hidden-site.test" : undefined,
    location: anonymous ? "Denver, CO" : "",
    address: {},
    joined_date: "2026-01-01T00:00:00.000Z",
    tags: [],
    score: 0,
    activities: [],
    recurring_donations: [],
    has_active_pledge: false,
    is_anonymous: anonymous,
    own_partner: true,
    can_edit: !anonymous,
  };
}

function Probe() {
  const view = useDonorsPageViewFields();

  return (
    <>
      <button type="button" onClick={() => view.donors.selectById("named")}>
        Select named partner
      </button>
      <button type="button" onClick={() => view.donors.selectById("anon")}>
        Select anonymous partner
      </button>
      <button type="button" onClick={() => view.donors.selectById("second")}>
        Select second named partner
      </button>
      <button type="button" onClick={() => view.noteComposer.open("call")}>
        Open call log
      </button>
      <button type="button" onClick={view.editDialog.open}>
        Open edit
      </button>
      <button
        type="button"
        onClick={() => view.noteComposer.setNoteInput("Called to say thanks")}
      >
        Type note
      </button>
      <button
        type="button"
        onClick={() => {
          runDetached(view.noteComposer.save());
        }}
      >
        Save note
      </button>
      <output aria-label="Roster ready">
        {String(view.profile?.id === "missionary-1")}
      </output>
      <output aria-label="Composer open">
        {String(view.noteComposer.isOpen)}
      </output>
      <output aria-label="Composer type">
        {view.noteComposer.activityType}
      </output>
      <output aria-label="Composer draft">{view.noteComposer.noteInput}</output>
      <output aria-label="Edit open">{String(view.editDialog.isOpen)}</output>
    </>
  );
}

async function renderPage(children: React.ReactNode, select: "named" | "anon") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  function seed(rows: Donor[]) {
    client.setQueryData(["donors", "missionary", "missionary-1", "redacted"], {
      pages: [{ donors: rows, hasMore: false, nextOffset: null }],
      pageParams: [0],
    });
  }

  seed(mocks.rows);

  const tree = () => (
    <QueryClientProvider client={client}>
      <DonorsPageViewProvider>
        <Probe />
        {children}
      </DonorsPageViewProvider>
    </QueryClientProvider>
  );

  const { rerender } = render(tree());
  await screen.findByText("Select named partner");
  await waitFor(() =>
    expect(
      screen.getByRole("status", { name: "Roster ready" }).textContent,
    ).toBe("true"),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name:
        select === "anon" ? "Select anonymous partner" : "Select named partner",
    }),
  );

  return (rows: Donor[]) => {
    mocks.rows = rows;
    seed(rows);
    rerender(tree());
  };
}

function probe(name: string) {
  fireEvent.click(screen.getByRole("button", { name, hidden: true }));
}

function state(name: string) {
  return screen.getByRole("status", { name, hidden: true }).textContent;
}

function descriptionOf(element: HTMLElement) {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
    .join(" ");
}

function expectFocusableWithReason(button: HTMLElement) {
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  button.focus();
  expect(document.activeElement).toBe(button);
  expect(descriptionOf(button)).toMatch(REASON);
}

function topBarNoteButton() {
  const buttons = screen
    .getAllByRole("button", { name: "Note" })
    .filter((button) => !button.hasAttribute("aria-pressed"));

  expect(buttons).toHaveLength(1);

  const [button] = buttons;
  assert.isDefined(button);

  return button;
}

function openPartnerActions() {
  fireEvent.click(screen.getByRole("button", { name: "Partner actions" }));
}

function logItems() {
  return ["Log a call", "Log a meeting", "Log an email"].map((name) =>
    screen.getByRole("menuitem", { name }),
  );
}

function composer() {
  const note = screen.getByLabelText("Activity note");
  assert.instanceOf(note, HTMLTextAreaElement);

  return {
    note,
    type: screen.getByRole("group", { name: "Activity type" }),
    post: screen.getByRole("button", { name: /Post/ }),
  };
}

beforeEach(() => {
  mocks.rows = [donor("named", false), donor("anon", true)];
  mocks.transport.mockReset();
  vi.stubGlobal(
    "fetch",
    async (path: string, init?: RequestInit) =>
      await offlineRequest(path, init),
  );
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

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  vi.restoreAllMocks();
});

describe("AL-2678 WP5 part 2-r2s, ruling Q2: no control logs activity on an anonymous partner, whose write answers 404", () => {
  it("neither the partner list nor the open partner shows who an anonymous row is", async () => {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(640);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(560);
    vi.spyOn(Image.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(Image.prototype, "naturalWidth", "get").mockReturnValue(1);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    await renderPage(
      <>
        <DonorsPageRoster />
        <DonorsPageDetail />
      </>,
      "anon",
    );

    const identity =
      /Jane|Secret|\bJS\b|jane@secret\.test|555-0199|Denver|hidden-site|face\.jpg/;

    expect(document.body.innerHTML).not.toMatch(identity);
    expect(
      screen.getByRole("button", { name: /Anonymous partner.*Private/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Anonymous partner" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Contact" }));
    await screen.findByRole("heading", { name: "Contact information" });
    expect(document.body.innerHTML).not.toMatch(identity);
  });

  it("the top bar's Note button is disabled, stays focusable and says why", async () => {
    await renderPage(<DonorsPageDetail />, "anon");
    expectFocusableWithReason(topBarNoteButton());
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("Log a call, Log a meeting and Log an email are disabled and say why", async () => {
    await renderPage(
      <>
        <DonorsPageDetail />
        <DonorsPageActivityDialogs />
      </>,
      "anon",
    );
    openPartnerActions();
    await screen.findByRole("menuitem", { name: "Log a call" });

    for (const item of logItems()) {
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(descriptionOf(item)).toMatch(REASON);
      fireEvent.click(item);
    }

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("the Overview's note, activity type and Post are disabled and say why", async () => {
    await renderPage(<DonorsPageDetailOverview />, "anon");
    const { note, type, post } = composer();
    expect(note.disabled).toBe(true);
    expect(descriptionOf(note)).toMatch(REASON);
    expect(descriptionOf(type)).toMatch(REASON);
    const kinds = within(type).getAllByRole("button");
    expect(kinds.map((kind) => kind.textContent)).toEqual([
      "Call",
      "Meeting",
      "Note",
    ]);

    for (const kind of kinds) {
      expect(
        kind.hasAttribute("disabled") ||
          kind.getAttribute("aria-disabled") === "true",
      ).toBe(true);
    }

    expectFocusableWithReason(post);
  });

  it("the Overview's empty state does not invite logging an interaction", async () => {
    await renderPage(<DonorsPageDetailOverview />, "anon");
    expect(screen.queryByText(INVITATION)).toBeNull();
    expect(screen.getByText(NO_INVITATION)).toBeTruthy();
  });

  it("the view model opens no composer for an anonymous partner, and the refused open leaves nothing that a named partner later shows", async () => {
    const refresh = await renderPage(<DonorsPageActivityDialogs />, "anon");
    probe("Open call log");
    expect(state("Composer open")).toBe("false");
    expect(state("Composer type")).toBe("note");
    expect(screen.queryByRole("dialog")).toBeNull();
    refresh([donor("named", false), donor("anon", false)]);
    await act(async () => {});
    expect(state("Composer open")).toBe("false");
    expect(state("Composer type")).toBe("note");
    expect(screen.queryByRole("dialog")).toBeNull();
    probe("Select named partner");
    await act(async () => {});
    expect(state("Composer open")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the view model sends nothing when asked to save on an anonymous partner", async () => {
    mocks.transport.mockResolvedValue(Response.json({ ok: true }));
    await renderPage(<DonorsPageDetailOverview />, "anon");
    fireEvent.click(screen.getByRole("button", { name: "Type note" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    });
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("an open composer closes when the selection moves to an anonymous partner", async () => {
    await renderPage(<DonorsPageActivityDialogs />, "named");
    fireEvent.click(screen.getByRole("button", { name: "Open call log" }));
    await screen.findByRole("dialog", { name: "Log Call" });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Select anonymous partner",
        hidden: true,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByRole("status", { name: "Composer open" }).textContent,
    ).toBe("false");
  });

  it("a named partner keeps every activity control (guard)", async () => {
    mocks.transport.mockResolvedValue(Response.json({ ok: true }));
    await renderPage(
      <>
        <DonorsPageDetail />
        <DonorsPageActivityDialogs />
      </>,
      "named",
    );
    const note = topBarNoteButton();
    expect(note.hasAttribute("disabled")).toBe(false);
    expect(note.getAttribute("aria-disabled")).not.toBe("true");
    expect(note.getAttribute("aria-describedby")).toBeNull();
    openPartnerActions();
    await screen.findByRole("menuitem", { name: "Log a call" });

    for (const item of logItems()) {
      expect(item.getAttribute("aria-disabled")).not.toBe("true");
      expect(item.getAttribute("aria-describedby")).toBeNull();
    }

    fireEvent.click(screen.getByRole("menuitem", { name: "Log a meeting" }));
    const dialog = await screen.findByRole("dialog", { name: "Log Meeting" });
    fireEvent.change(within(dialog).getByLabelText("Activity note"), {
      target: { value: "Met for coffee" },
    });
    await act(async () => {
      const form = dialog.querySelector("form");
      assert.isNotNull(form);
      fireEvent.submit(form);
    });
    expect(mocks.transport).toHaveBeenCalledExactlyOnceWith(
      "/api/missionary/donors/named/activities",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          activityType: "meeting",
          note: "Met for coffee",
        }),
      }),
    );
  });

  it("a named partner keeps the Overview composer and its invitation (guard)", async () => {
    mocks.transport.mockResolvedValue(Response.json({ ok: true }));
    await renderPage(<DonorsPageDetailOverview />, "named");
    const { note, type, post } = composer();
    expect(note.disabled).toBe(false);
    expect(note.getAttribute("aria-describedby")).toBeNull();
    expect(type.getAttribute("aria-describedby")).toBeNull();
    expect(screen.getByText(INVITATION)).toBeTruthy();
    expect(screen.queryByText(NO_INVITATION)).toBeNull();
    expect(screen.queryByText(REASON)).toBeNull();
    fireEvent.change(note, { target: { value: "Called to say thanks" } });
    expect(post.hasAttribute("disabled")).toBe(false);
    expect(post.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => {
      fireEvent.click(post);
    });
    expect(mocks.transport).toHaveBeenCalledExactlyOnceWith(
      "/api/missionary/donors/named/activities",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          activityType: "note",
          note: "Called to say thanks",
        }),
      }),
    );
  });
});

describe("AL-2678 WP5 part 2-r2s: a note, the tag dialog and the edit dialog belong to the partner they were opened for", () => {
  const two = () => [donor("named", false), donor("second", false)];

  async function openNoteOnFirst(refreshRows = two()) {
    mocks.rows = refreshRows;
    const refresh = await renderPage(<DonorsPageActivityDialogs />, "named");
    probe("Open call log");
    const dialog = await screen.findByRole("dialog", { name: "Log Call" });
    fireEvent.change(within(dialog).getByLabelText("Activity note"), {
      target: { value: "Spoke with the first partner" },
    });
    expect(state("Composer draft")).toBe("Spoke with the first partner");

    return refresh;
  }

  async function expectNothingOpenOnSecond() {
    probe("Select second named partner");
    await act(async () => {});
    expect(state("Composer open")).toBe("false");
    expect(state("Composer draft")).toBe("");
    expect(state("Composer type")).toBe("note");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  it("a note typed on a partner who then turns anonymous is gone, and nothing reopens on the next named partner, whose own note starts empty", async () => {
    mocks.transport.mockResolvedValue(Response.json({ ok: true }));
    const refresh = await openNoteOnFirst();
    refresh([donor("named", true), donor("second", false)]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expectNothingOpenOnSecond();
    probe("Open call log");
    const reopened = await screen.findByRole("dialog", { name: "Log Call" });
    const note = within(reopened).getByLabelText("Activity note");
    assert.instanceOf(note, HTMLTextAreaElement);
    expect(note.value).toBe("");
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("a note typed before the selection moves to an anonymous partner does not reopen on the next named partner", async () => {
    mocks.rows = [...two(), donor("anon", true)];
    await openNoteOnFirst(mocks.rows);
    probe("Select anonymous partner");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expectNothingOpenOnSecond();
  });

  it("moving to another named partner ends the note, and coming back does not reopen it", async () => {
    await openNoteOnFirst();
    await expectNothingOpenOnSecond();
    probe("Select named partner");
    await act(async () => {});
    expect(state("Composer open")).toBe("false");
    expect(state("Composer draft")).toBe("");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a draft typed in the Overview stays with its partner", async () => {
    mocks.rows = two();
    await renderPage(<DonorsPageDetailOverview />, "named");
    fireEvent.change(screen.getByLabelText("Activity note"), {
      target: { value: "Draft for the first partner" },
    });
    probe("Select second named partner");
    const note = screen.getByLabelText("Activity note");
    assert.instanceOf(note, HTMLTextAreaElement);
    expect(note.value).toBe("");
  });

  it("a refresh that still shows the same named partner keeps the open note and its draft (guard)", async () => {
    const refresh = await openNoteOnFirst();
    refresh(two());
    await act(async () => {});
    expect(state("Composer open")).toBe("true");
    const dialog = screen.getByRole("dialog", { name: "Log Call" });
    const note = within(dialog).getByLabelText("Activity note");
    assert.instanceOf(note, HTMLTextAreaElement);
    expect(note.value).toBe("Spoke with the first partner");
  });

  it.each([["Open edit", "Edit open", "Edit partner"]])(
    "the dialog opened by %s on a partner who then turns anonymous does not reopen on the next named partner",
    async (open, flag, title) => {
      mocks.rows = two();
      const refresh = await renderPage(<DonorsPageActivityDialogs />, "named");
      probe(open);
      await screen.findByRole("dialog", { name: title });
      refresh([donor("named", true), donor("second", false)]);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      probe("Select second named partner");
      await act(async () => {});
      expect(state(flag)).toBe("false");
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );
});
