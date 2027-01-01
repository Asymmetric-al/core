// @vitest-environment jsdom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import AccountingPage from "../../../../../apps/admin/app/(app)/accounting/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ACCOUNTING_AUTHORITIES,
  BOOKS_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type { AccountingBooks } from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  BookChanges,
  SetOfBooks,
} from "../../../../../packages/api/src/admin/accounting/book-changes-answer";
import { CONNECTION_REFUSED } from "../../../../../packages/api/src/admin/accounting/connection-answer";
import type { AccountingConnection } from "../../../../../packages/api/src/admin/accounting/connection-answer";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const ATTEMPT = "c0000000-0000-4000-8000-000000000002";
const FIRST = "e0000000-0000-4000-8000-000000000001";
const ROUTE = "/api/admin/accounting";
const AUTHORIZE = "https://login.xero.com/identity/connect/authorize?state=x";
const BOOKS = "Where your books are kept";
const LINE = "Your sets of books";
const MOVE = "Move these books to another company";
const PLAN = "Plan this change";
const DAY = "First day of the new books";
const REASON = "Why do the books move?";

const doorway = {
  state: "found",
  doorway: {
    view: "ready_for_accounting",
    legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
    setup: {
      status: "started",
      revision: 1,
      startedAt: "2026-12-22T10:00:00Z",
    },
    freshness: { observedAt: "2026-12-22T10:05:00Z", basis: "projection" },
    authorities: ACCOUNTING_AUTHORITIES,
    sources: [{ source: "posted_contributions", status: "ready" }],
  },
};

const inQuickBooks: AccountingBooks = {
  legalEntityId: ENTITY,
  state: "external",
  kind: "quickbooks_online",
  effectiveFrom: "2026-12-01T10:00:00Z",
  today: "2026-12-24",
  earlierActivity: ["gifts", "books"],
  refusal: "external_books_current",
  canStart: true,
  attestation: { text: "I confirm these answers.", sha256: "a".repeat(64) },
  packageAttestations: {
    none: { text: "These are all its balances.", sha256: "c".repeat(64) },
    exist: { text: "The old books are closed.", sha256: "d".repeat(64) },
  },
  preparations: [],
};

const inAsym: AccountingBooks = {
  ...inQuickBooks,
  state: "native",
  kind: "core_ledger",
};

const quickBooks = {
  provider: "quickbooks_online",
  environment: "production",
  companyName: "Quiet Org Books",
  companyIdEnding: "0347",
  country: "US",
  currency: "USD",
} as const;

const xero = {
  provider: "xero",
  environment: "production",
  companyName: "Quiet Org New Books",
  companyIdEnding: "33cc44dd",
  country: "US",
  currency: "USD",
} as const;

const connected: AccountingConnection = {
  legalEntityId: ENTITY,
  legalEntityName: "Quiet Org Inc.",
  canConnect: true,
  providers: ["quickbooks_online", "xero"],
  connection: {
    ...quickBooks,
    id: "d0000000-0000-4000-8000-000000000001",
    attemptId: "c0000000-0000-4000-8000-000000000001",
    connectedAt: "2026-12-01T10:00:00Z",
    connectedByName: "Cy Finance",
  },
  candidate: null,
  choice: null,
};

const { provider, environment, ...organization } = xero;

const reviewing: AccountingConnection = {
  ...connected,
  choice: {
    provider,
    environment,
    attemptId: ATTEMPT,
    expiresAt: "2026-12-24T11:00:00Z",
    replacesSequence: 1,
    companies: [{ ...organization, candidateId: FIRST }],
  },
};

const first: SetOfBooks = {
  sequence: 1,
  kind: "quickbooks_online",
  state: "current",
  firstDay: null,
  untilDay: null,
  reason: null,
  decidedAt: "2026-12-01T10:00:00Z",
  decidedByName: "Cy Finance",
  company: quickBooks,
  holds: [],
};

const one: BookChanges = {
  legalEntityId: ENTITY,
  legalEntityName: "Quiet Org Inc.",
  today: "2026-12-24",
  timeZone: "America/New_York",
  earliestDay: "2026-12-25",
  latestDay: "2027-03-26",
  currentSequence: 1,
  refusal: null,
  books: [first],
  beforeBooks: [],
  leftOut: [],
};

const second: SetOfBooks = {
  sequence: 2,
  kind: "xero",
  state: "next",
  firstDay: "2027-01-01",
  untilDay: null,
  reason: "We move to one Xero for all our ministries.",
  decidedAt: "2026-12-24T10:30:00Z",
  decidedByName: "Cy Finance",
  company: xero,
  holds: [],
};

const planned: BookChanges = {
  ...one,
  refusal: "change_scheduled",
  books: [{ ...first, untilDay: "2027-01-01" }, second],
};

const moved: BookChanges = {
  ...planned,
  today: "2027-01-05",
  currentSequence: 2,
  refusal: null,
  books: [
    {
      ...first,
      state: "earlier",
      untilDay: "2027-01-01",
      holds: [
        {
          family: "gift",
          currency: "usd",
          count: 3,
          amount: 24_000,
          lateCount: 1,
          lateAmount: 4000,
        },
        {
          family: "payout",
          currency: "usd",
          count: 1,
          amount: 11_622,
          lateCount: 0,
          lateAmount: 0,
        },
      ],
    },
    {
      ...second,
      state: "current",
      holds: [
        {
          family: "gift",
          currency: "usd",
          count: 1,
          amount: 6000,
          lateCount: 0,
          lateAmount: 0,
        },
        {
          family: "gift_change",
          currency: "usd",
          count: 1,
          amount: -3000,
          lateCount: 0,
          lateAmount: 0,
        },
      ],
    },
  ],
  leftOut: [{ reason: "gift_recorded_outside_asym", count: 2 }],
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const down = json({ error: "Down" }, { status: 500 });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const refused = (code: string, error: string) =>
  json(
    { code, error },
    { status: 409, headers: { "x-asym-route-refusal": "1" } },
  );

const connection = (answer: AccountingConnection) =>
  json({ state: "found", connection: answer });

const changes = (answer: BookChanges) =>
  json({ state: "found", changes: answer });

const usual = {
  capabilities: ["accounting.view", "accounting.manage_setup"],
  books: inQuickBooks,
  connection: connection(connected),
  changes: changes(one),
  begin: json({ outcome: "applied", authorizationUrl: AUTHORIZE }),
  confirm: json({
    outcome: "applied",
    legalEntityId: ENTITY,
    connectionId: "d0000000-0000-4000-8000-000000000002",
  }),
};

const answers = { ...usual };

const sent = vi.fn<(url: string, body: unknown) => void>();

const left = vi.fn<(url: string) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  sent.mockReset();
  left.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(search = "") {
  const user = { id: "staff", email: "staff@example.test" };
  window.history.replaceState(null, "", `/t/accounting${search}`);
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), { assign: left }),
  );

  const reads = new Map<string, Answer>(
    Object.entries({
      "/api/auth/session": json({ user }),
      [ROUTE]: json(doorway),
      [`${ROUTE}/books`]: () =>
        json({ state: "found", books: answers.books })(),
      [`${ROUTE}/connection`]: () => answers.connection(),
      [`${ROUTE}/connection/changes`]: () => answers.changes(),
      [`${ROUTE}/connection/begin`]: () => answers.begin(),
      [`${ROUTE}/connection/confirm`]: () => answers.confirm(),
    }),
  );

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent(url, JSON.parse(z.string().parse(init.body)));
    }

    return await (
      reads.get(url) ?? json({ state: "blocked", reason: "setup_not_started" })
    )();
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "finance",
          capabilities: answers.capabilities,
        })}
      >
        <AccountingPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

type Page = ReturnType<typeof show>;

const region = async (page: Page, name: string) =>
  within(await page.findByRole("region", { name }));

async function reviewed() {
  answers.connection = connection(reviewing);
  const view = await region(show(), "QuickBooks Online");
  await view.findByRole("button", { name: PLAN });

  return view;
}

type View = Awaited<ReturnType<typeof region>>;

const press = (view: View, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const fill = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

const saying =
  (words: RegExp | string) => (_text: string, element: Element | null) =>
    element !== null &&
    ["LI", "P"].includes(element.tagName) &&
    (words instanceof RegExp
      ? words.test(element.textContent)
      : words === element.textContent);

const confirmed = z.strictObject({
  legalEntityId: z.string(),
  provider: z.string(),
  attemptId: z.string(),
  candidateId: z.string(),
  firstDay: z.string(),
  reason: z.string(),
  commandId: z.uuid(),
});

const lastBody = () => sent.mock.calls.at(-1)?.[1];

describe("AL-1051: moving the books to another company", () => {
  it("starts a sign-in that says which books it replaces", async () => {
    const view = await region(show(), "QuickBooks Online");
    await expect(
      view.findByRole("heading", { name: MOVE }),
    ).resolves.toBeTruthy();
    expect(view.getByText("Quiet Org Books")).toBeTruthy();

    press(view, "Sign in to Xero");
    await waitFor(() => expect(left).toHaveBeenCalledWith(AUTHORIZE));
    expect(sent.mock.calls).toEqual([
      [
        `${ROUTE}/connection/begin`,
        { legalEntityId: ENTITY, provider: "xero", replacesSequence: 1 },
      ],
    ]);
  });

  it("shows the books of today and the new company side by side, and what the first day decides", async () => {
    const view = await reviewed();
    expect(view.getByText("Quiet Org Books")).toBeTruthy();
    expect(view.getByText("Quiet Org New Books")).toBeTruthy();
    expect(view.getByLabelText(DAY)).toHaveProperty("value", "2027-01-01");
    expect(
      view.getByText(
        saying(/dated before January 1, 2027 stays with Quiet Org Books/u),
      ),
    ).toBeTruthy();

    fill(view, DAY, "2027-02-01");
    expect(
      view.getByText(
        saying(/dated before February 1, 2027 stays with Quiet Org Books/u),
      ),
    ).toBeTruthy();
    expect(view.getByText(/can’t take this back in Asym yet/u)).toBeTruthy();
    expect(view.queryByText(/Connect this organization/u)).toBeNull();
  });

  it("sends the first day and the reason, and then shows the plan", async () => {
    const view = await reviewed();
    fill(view, REASON, "  We move to one Xero for all our ministries. ");
    answers.connection = connection(connected);
    answers.changes = changes(planned);
    press(view, PLAN);

    await expect(
      view.findByText(
        saying(/^These books move to Quiet Org New Books on January 1, 2027/u),
      ),
    ).resolves.toBeTruthy();
    expect(confirmed.parse(lastBody())).toMatchObject({
      legalEntityId: ENTITY,
      provider: "xero",
      attemptId: ATTEMPT,
      candidateId: FIRST,
      firstDay: "2027-01-01",
      reason: "We move to one Xero for all our ministries.",
    });
    expect(view.getByRole("status").textContent).toBe("The change is planned.");
    expect(view.queryByRole("button")).toBeNull();
  });

  it.each([
    ["", "Good reason.", CONNECTION_REFUSED.first_day_not_offered, DAY],
    ["2026-12-24", "Good.", CONNECTION_REFUSED.first_day_not_offered, DAY],
    ["2027-03-27", "Good.", CONNECTION_REFUSED.first_day_not_offered, DAY],
    ["2027-01-01", "   ", CONNECTION_REFUSED.reason_missing, REASON],
    ["2027-01-01", "a".repeat(501), CONNECTION_REFUSED.reason_too_long, REASON],
  ])(
    "asks again for the day %s and the reason %s, and sends nothing",
    async (day, reason, message, label) => {
      const view = await reviewed();
      fill(view, DAY, day);
      fill(view, REASON, reason);
      press(view, PLAN);

      await expect(view.findByText(message)).resolves.toBeTruthy();
      await waitFor(() =>
        expect(document.activeElement).toBe(view.getByLabelText(label)),
      );
      expect(sent).not.toHaveBeenCalled();
    },
  );

  it("keeps what was filled in after a refusal that another day can solve", async () => {
    const view = await reviewed();
    fill(view, REASON, "One Xero for all.");
    answers.confirm = refused(
      "first_day_not_offered",
      CONNECTION_REFUSED.first_day_not_offered,
    );
    press(view, PLAN);

    await expect(
      view.findByText("The change wasn’t planned"),
    ).resolves.toBeTruthy();
    expect(view.getByLabelText(REASON)).toHaveProperty(
      "value",
      "One Xero for all.",
    );
    expect(view.getByRole("button", { name: PLAN })).toBeTruthy();
  });

  it("tries a lost answer again with the same command", async () => {
    const view = await reviewed();
    fill(view, REASON, "One Xero for all.");
    answers.confirm = lost;
    press(view, PLAN);
    await expect(
      view.findByText("The change isn’t confirmed"),
    ).resolves.toBeTruthy();

    press(view, PLAN);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
    await view.findByText("The change isn’t confirmed");

    fill(view, DAY, "2027-02-01");
    press(view, PLAN);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(3));

    const command = z.object({ commandId: z.string() });
    expect(command.parse(sent.mock.calls[2]?.[1]).commandId).not.toBe(
      command.parse(sent.mock.calls[0]?.[1]).commandId,
    );
  });

  it("says nothing went wrong when only the answer was lost", async () => {
    const view = await reviewed();
    fill(view, REASON, "We move to one Xero for all our ministries.");
    answers.confirm = lost;
    answers.connection = connection(connected);
    answers.changes = changes(planned);
    press(view, PLAN);
    await view.findByText(
      saying(/^These books move to Quiet Org New Books on January 1, 2027/u),
    );
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("says so when somebody else planned another change meanwhile", async () => {
    const view = await reviewed();
    fill(view, REASON, "Mine.");
    answers.confirm = lost;
    answers.connection = connection(connected);
    answers.changes = changes(planned);
    press(view, PLAN);
    await expect(
      view.findByText("Another change is planned"),
    ).resolves.toBeTruthy();
  });

  it("offers no second change when it was saved and only the reload failed", async () => {
    const view = await reviewed();
    fill(view, REASON, "One Xero for all.");
    answers.connection = down;
    answers.changes = down;
    press(view, PLAN);
    await expect(view.findByText("The change was saved")).resolves.toBeTruthy();

    for (const name of [PLAN, "Sign in to Xero", "Start again in Xero"]) {
      expect(view.queryByRole("button", { name })).toBeNull();
    }
  });

  it.each([
    ["books_in_preparation", CONNECTION_REFUSED.books_in_preparation],
    ["change_scheduled", CONNECTION_REFUSED.change_scheduled],
  ] as const)("says why nothing can be planned: %s", async (refusal, words) => {
    answers.changes = changes({ ...one, refusal });
    const view = await region(show(), "QuickBooks Online");
    await expect(view.findByText(words)).resolves.toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("offers nothing to people who can only look, or where connecting is switched off", async () => {
    answers.capabilities = ["accounting.view"];
    const looking = show();
    const view = await region(looking, "QuickBooks Online");
    await expect(
      view.findByText(/Finance staff and administrators/u),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
    looking.unmount();
    client.clear();

    answers.capabilities = usual.capabilities;
    answers.connection = connection({
      ...connected,
      canConnect: false,
      providers: [],
    });
    const off = await region(show(), "QuickBooks Online");
    await expect(
      off.findByText(/Moving to another company isn’t available yet/u),
    ).resolves.toBeTruthy();
    expect(off.queryByRole("button")).toBeNull();
  });

  it("says that a sign-in for a change ended without a result", async () => {
    const view = await region(
      show("?connect=unavailable&provider=xero"),
      "QuickBooks Online",
    );

    await expect(
      view.findByText(/No organization was connected by it/u),
    ).resolves.toBeTruthy();
  });
});

const ALSO_IN_ASYM =
  "Every gift, refund and other change that Asym recorded after these books were approved belongs here too, whatever its day.";

describe("AL-1051: the sets of books side by side", () => {
  it("isn't there with one set of books", async () => {
    const page = show();
    await (await region(page, "QuickBooks Online")).findByText(MOVE);
    expect(page.queryByRole("region", { name: LINE })).toBeNull();
  });

  it("shows which days and which facts each set has, and what came late", async () => {
    answers.changes = changes(moved);
    const view = await region(show(), LINE);
    const [old, current] = view.getAllByRole("listitem", { name: /Books/u });
    const before = within(old ?? document.body);
    expect(before.getByText("Earlier")).toBeTruthy();
    expect(before.getByText(saying("Until December 31, 2026"))).toBeTruthy();
    expect(before.getByText("3, $240.00")).toBeTruthy();
    expect(before.getByText("1, $116.22")).toBeTruthy();
    expect(
      before.getByText(/1 gift, \$40\.00, reached Asym after/u),
    ).toBeTruthy();

    const now = within(current ?? document.body);
    expect(now.getByText("In use")).toBeTruthy();
    expect(now.getByText(saying("From January 1, 2027"))).toBeTruthy();
    expect(now.getByText("1, $60.00")).toBeTruthy();
    expect(now.getByText("1, -$30.00")).toBeTruthy();
    expect(now.queryByText(/reached Asym after/u)).toBeNull();
    expect(view.queryByText(ALSO_IN_ASYM)).toBeNull();
    expect(
      now.getByText("Why: We move to one Xero for all our ministries."),
    ).toBeTruthy();
    expect(
      view.getByText(/2 records from gifts recorded outside Asym/u),
    ).toBeTruthy();
  });

  it("shows the planned set before its first day", async () => {
    answers.changes = changes(planned);
    const view = await region(show(), LINE);
    expect(view.getByText("Planned")).toBeTruthy();
    expect(view.getByText(saying("From January 1, 2027"))).toBeTruthy();
  });

  it("keeps the earlier company readable after the books moved to Asym", async () => {
    answers.books = inAsym;
    answers.changes = changes({
      ...moved,
      refusal: "native_books_current",
      books: moved.books.map((books) =>
        books.sequence === 2
          ? { ...books, kind: "core_ledger", company: null }
          : books,
      ),
    });
    const page = show();
    const view = await region(page, LINE);
    const own = within(view.getByRole("listitem", { name: "Books in Asym" }));
    expect(own.getByText(ALSO_IN_ASYM)).toBeTruthy();
    expect(view.getAllByText(ALSO_IN_ASYM)).toHaveLength(1);
    expect(view.getByText("Quiet Org Books")).toBeTruthy();
    expect(
      page.queryByRole("region", { name: "QuickBooks Online" }),
    ).toBeNull();
  });

  it("says so when the sets of books can't be loaded", async () => {
    answers.changes = down;
    const view = await region(show(), LINE);
    answers.changes = changes(moved);
    press(view, "Try again");
    await expect(view.findByText("Earlier")).resolves.toBeTruthy();
  });
});

describe("AL-1051: moving the books to Asym and back", () => {
  it("offers the opening balances while a company keeps the books", async () => {
    const view = await region(show(), BOOKS);
    await expect(
      view.findByText("Kept in QuickBooks Online"),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Prepare books in Asym" }),
    ).toBeNull();
    expect(
      view.getByRole("button", { name: "Prepare opening balances" }),
    ).toBeTruthy();
    expect(view.getByText(/Nothing moves until/u)).toBeTruthy();
  });

  it("offers no opening balances while another change is planned", async () => {
    answers.changes = changes(planned);
    const page = show();
    await region(page, LINE);
    const view = await region(page, BOOKS);
    await expect(
      view.findByText(BOOKS_REFUSED.books_change_scheduled),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says plainly that books in Asym can't move out yet", async () => {
    answers.books = inAsym;
    answers.changes = changes({ ...one, refusal: "native_books_current" });
    const view = await region(show(), BOOKS);

    await expect(
      view.findByText(CONNECTION_REFUSED.native_books_current),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("button", { name: /Sign in/u })).toBeNull();
  });
});
