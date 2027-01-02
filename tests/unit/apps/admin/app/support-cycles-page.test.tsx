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
import { Component } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import SupportCyclesPage from "../../../../../apps/admin/app/(app)/field-accounts/cycles/page-client";
import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  ClosedSupportCycle,
  OpenSupportCycle,
  SupportCycleHold,
  SupportCycleReview,
  SupportCycleScope,
  SupportCyclesAnswer,
  SupportStatementsAnswer,
} from "@asym/api/field-accounts/cycles/answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ROUTE = "/api/admin/field-accounts/cycles";

const FINANCE = [
  "field_accounts.view",
  "field_accounts.close_cycles",
  "admin.gifts.manage",
  "contributions.view_detail",
];

const PROHIBITED =
  /\b(available|withdraw\w*|wallet|payable|payroll-ready|paid|posted|synced|exported|reconciled|guaranteed|your money|phase|not_started|ready_for_close|blocked_by_integrity|gift_\w+|opening_\w+)\b/iu;

const digest = (letter: string) => letter.repeat(64);

const usd: SupportCycleScope = {
  legalEntityId: "e1111111-1111-4111-8111-111111111111",
  legalEntityName: "Quiet Org Inc.",
  currency: "usd",
  exponent: 2,
};

const yen: SupportCycleScope = {
  legalEntityId: "e2222222-2222-4222-8222-222222222222",
  legalEntityName: "Quiet Org Japan",
  currency: "jpy",
  exponent: 0,
};

const SIDE = {
  opening: "100000",
  increase: "25000",
  decrease: "-5000",
  closing: "120000",
};

const reviewOf = (
  number: number,
  change: Partial<SupportCycleReview> = {},
): SupportCycleReview => ({
  number,
  cadence: "monthly",
  zone: "America/New_York",
  startsOn: "2027-06-01",
  through: "2027-06-30",
  accounts: 4,
  items: 17,
  lateItems: 0,
  accountSide: SIDE,
  controlSide: {
    opening: "-100000",
    increase: "5000",
    decrease: "-25000",
    closing: "-120000",
  },
  kinds: [
    { kind: "gift", items: 15, increase: "25000", decrease: "0" },
    { kind: "gift_reversal", items: 2, increase: "0", decrease: "-5000" },
  ],
  settlement: {
    available: 12,
    pending: 1,
    notSeen: 0,
    notRead: 0,
    noSource: 4,
    notMoney: 0,
  },
  assessment: {
    startsOn: "2027-06-01",
    through: "2027-06-30",
    accounts: 4,
    policyVersion: 1,
    method: "no_assessment",
  },
  openReimbursements: { count: 0, amountMinor: "0" },
  overpaidReimbursements: { count: 0, amountMinor: "0" },
  unlinked: {
    funds: { count: 0, amountMinor: "0" },
    missionaries: { count: 0, amountMinor: "0" },
  },
  advisories: [],
  audit: {
    openingBasis: "no_prior_position",
    openingManifestId: "d1111111-1111-4111-8111-111111111111",
    openingManifestSha256: digest("a"),
    previousCursor: 40,
    previousSha256: digest("b"),
    linesSha256: digest("c"),
    itemsSha256: digest("d"),
  },
  ...change,
});

const untilClosed = ({
  audit,
  ...review
}: SupportCycleReview): SupportCycleReview => ({
  ...review,
  audit: { ...audit, linesSha256: null, itemsSha256: null },
});

const openCycle = (
  change: Partial<OpenSupportCycle> = {},
): OpenSupportCycle => ({
  state: "ready_for_close",
  holds: [],
  endsAt: "2027-07-01T04:00:00Z",
  checkedAt: "2027-07-03T13:05:00Z",
  laterItems: 0,
  review: untilClosed(reviewOf(3)),
  reviewedSha256: digest("e"),
  ...change,
});

const heldBy = (
  state: SupportCycleHold["state"],
  code: SupportCycleHold["code"],
  change: Partial<SupportCycleHold> = {},
) =>
  openCycle({
    state,
    holds: [{ code, state, count: 1, gifts: [], ...change }],
    reviewedSha256: null,
  });

const closedCycle = (
  number: number,
  change: Partial<SupportCycleReview> = {},
): ClosedSupportCycle => ({
  review: reviewOf(number, {
    startsOn: "2027-05-01",
    through: "2027-05-31",
    ...change,
  }),
  laterItems: 0,
  checks: [
    "opening",
    "earlier_closes",
    "boundary",
    "order",
    "items",
    "lines",
    "continuity",
    "totals",
    "occurrence_balance",
    "occurrence_coverage",
    "live_balance",
    "gift_coverage",
    "assessment",
    "census",
  ],
  capturedCursor: 57,
  reviewedSha256: digest("e"),
  contentSha256: digest("f"),
  closedAt: "2027-06-02T14:00:00Z",
  closedBy: "Fay Finance",
});

const answerWith = (
  change: Partial<SupportCyclesAnswer> = {},
): SupportCyclesAnswer => ({
  scopes: [usd],
  scope: usd,
  cadence: { version: 0, cadence: "monthly", canChoose: true },
  cycle: openCycle(),
  closed: [],
  hasMore: false,
  ...change,
});

const statementsOf = (
  names: string[],
  hasMore = false,
): SupportStatementsAnswer => ({
  close: closedCycle(2),
  statements: names.map((label, place) => ({
    fieldAccountId: `f1111111-1111-4111-8111-1111111111${String(place + 10)}`,
    label,
    opening: "100000",
    increase: "25000",
    decrease: "-5000",
    closing: "120000",
    items: 3,
    lateItems: 0,
    lateMinor: "0",
    balanceNow: "115000",
    pendingNow: 0,
  })),
  hasMore,
});

const commandSchema = z.looseObject({ commandId: z.uuid() });

let stored: SupportCyclesAnswer;
let statements: (query: URLSearchParams) => SupportStatementsAnswer;
let read: (url: URL) => Response | Promise<Response> | null;
let write: () => Response | Promise<Response>;
let asked: string[];
let commands: { path: string; body: z.infer<typeof commandSchema> }[];
let client: QueryClient;

const closed = (outcome = "applied") =>
  Response.json({ outcome, number: 3, through: "2027-06-30" });

const refused = (code: string, error: string, status = 409) =>
  Response.json({ code, error }, { status });

beforeEach(() => {
  stored = answerWith();
  statements = () => statementsOf(["Ana and Bo"]);
  read = () => null;
  write = closed;
  asked = [];
  commands = [];
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function answerRead(address: string) {
  const url = new URL(address, "http://local.test");
  const given = read(url);

  if (given) {
    return given;
  }

  if (url.pathname === `${ROUTE}/statements`) {
    return Response.json(statements(url.searchParams));
  }

  if (url.pathname === ROUTE) {
    return Response.json(stored);
  }

  return Response.json({
    state: "found",
    doorway: {
      status: "not_started",
      legalEntity: { id: usd.legalEntityId, name: usd.legalEntityName },
      observedAt: "2027-07-03T13:05:00Z",
    },
  });
}

function show(
  capabilities = FINANCE,
  screenUnderTest: ReactNode = <SupportCyclesPage />,
) {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address === "/api/auth/session") {
      return Response.json({ user });
    }

    if (init?.method === "POST") {
      commands.push({
        path: address,
        body: commandSchema.parse(JSON.parse(z.string().parse(init.body))),
      });

      return await write();
    }

    asked.push(address);

    return await answerRead(address);
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "finance",
          capabilities,
        })}
      >
        {screenUnderTest}
      </MCProvider>
    </QueryClientProvider>,
  );
}

const region = async (name: string) =>
  within(await screen.findByRole("region", { name }));

const press = (
  within_: Pick<typeof screen, "getByRole">,
  name: string | RegExp,
) => fireEvent.click(within_.getByRole("button", { name }));

const dialog = async () => within(await screen.findByRole("alertdialog"));

const factsOf = (part: Pick<typeof screen, "getAllByRole">) =>
  Object.fromEntries(
    part
      .getAllByRole("term")
      .map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent ?? null,
      ]),
  );

const CLOSE = "Close support cycle";

const OPEN = "Support cycle 3";

const said = (text: string | RegExp) =>
  waitFor(() =>
    expect(
      screen.getAllByRole("status").map(({ textContent }) => textContent),
    ).toContainEqual(
      text instanceof RegExp ? expect.stringMatching(text) : text,
    ),
  );

const answeredLater = (answer: () => Response) => {
  const waiting: (() => void)[] = [];

  return {
    answer: () =>
      new Promise<Response>((resolve) => {
        waiting.push(() => resolve(answer()));
      }),
    arrive: () => waiting.forEach((give) => give()),
  };
};

class Caught extends Component<
  { children: ReactNode; onError: (error: Error) => void },
  { failed: boolean }
> {
  static getDerivedStateFromError() {
    return { failed: true };
  }

  constructor(props: Caught["props"]) {
    super(props);
    this.state = { failed: false };
  }

  override componentDidCatch(error: Error) {
    this.props.onError(error);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

describe("the open support cycle", () => {
  it("shows its scope, period, figures and one action, and keeps the proof out of the way", async () => {
    show();
    const cycle = await region(OPEN);

    expect(cycle.getByRole("heading", { level: 2, name: OPEN })).toBeTruthy();
    expect(cycle.getByText("Ready to close")).toBeTruthy();
    expect(factsOf(cycle)).toMatchObject({
      Period: "June 1, 2027 to June 30, 2027",
      "Legal entity": "Quiet Org Inc.",
      Currency: "USD",
      Checked: "4 field accounts and 17 items",
      "To follow up": "Nothing",
      "At the start": "$1,000.00",
      Added: "$250.00",
      "Taken off": "$50.00",
      "At the end": "$1,200.00",
    });
    expect(cycle.getAllByRole("button", { name: CLOSE })).toHaveLength(1);

    const checked = cycle.getByRole("button", { name: /^What was checked/u });
    expect(checked.ariaExpanded).toBe("false");
    expect(cycle.queryByText(/is counted once/u)).toBeNull();
    fireEvent.click(checked);
    await expect(
      cycle.findByText(
        "Every gift and gift reversal for these accounts through June 30, 2027 is counted once: in this cycle or in an earlier one.",
      ),
    ).resolves.toBeTruthy();
    expect(
      cycle.getByText(
        "Monthly assessment, June 1, 2027 to June 30, 2027: none for 4 field accounts, by version 1 of the policy.",
      ),
    ).toBeTruthy();

    expect(document.body.textContent).not.toContain(digest("e"));
    press(cycle, /^Audit details/u);
    await expect(cycle.findByText(digest("e"))).resolves.toBeTruthy();
    expect(cycle.queryByText(/^Digest of the (?:accounts|items)$/u)).toBeNull();
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("accounts for every item at the payment processor, and names what isn't in the figures", async () => {
    stored = answerWith({
      cycle: openCycle({
        review: reviewOf(3, {
          items: 23,
          settlement: {
            available: 11,
            pending: 2,
            notSeen: 1,
            notRead: 3,
            noSource: 4,
            notMoney: 2,
          },
          assessment: null,
          openReimbursements: { count: 1, amountMinor: "4210" },
          overpaidReimbursements: { count: 2, amountMinor: "1700" },
          unlinked: {
            funds: { count: 2, amountMinor: "7500" },
            missionaries: { count: 1, amountMinor: "2500" },
          },
          advisories: [
            { code: "missionary_without_account", count: 1 },
            { code: "settlement_not_seen", count: 1 },
          ],
        }),
      }),
    });
    show();
    const cycle = await region(OPEN);
    press(cycle, /^What was checked/u);

    for (const words of [
      "At your payment processor at the end of the period: 11 items were cleared, 2 on the way and 1 not in its records. No gift and no cycle waits for this.",
      "When this was checked, Asym hadn’t read your payment processor’s records to the end of the period yet, so it can’t say for 3 items where the money was. That holds nothing back.",
      "Asym has no processor record to look at for 4 items, such as a check or cash.",
      "No money moved for 2 items, such as a correction or a move between accounts.",
      "This cycle doesn’t reach the end of a month, so it sets no monthly assessment.",
      "Not in these figures: 1 expense approved by the end of the period and still owed to people when this was checked, $42.10 in all.",
      "Not in these figures: 2 expenses approved by the end of the period for which people had got more than they were owed when this was checked, $17.00 too much in all.",
      "Not in these figures: 2 gifts to a fund that counts for no support assignment, $75.00 in all.",
      "Not in these figures: 1 gift to a missionary who counts for no support assignment, $25.00 in all.",
    ]) {
      await expect(cycle.findByText(words), words).resolves.toBeInstanceOf(
        HTMLElement,
      );
    }

    expect(cycle.getByText(/^Ready to close/u)).toBeTruthy();
    expect(cycle.getByRole("button", { name: CLOSE })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("closes what was reviewed once, after saying what that locks and what it doesn't do", async () => {
    stored = answerWith({
      cycle: openCycle({
        review: reviewOf(3, {
          advisories: [{ code: "settlement_not_seen", count: 2 }],
        }),
      }),
    });
    show();
    press(await region(OPEN), CLOSE);
    const asks = await dialog();
    const words = asks.getByRole("heading").parentElement?.parentElement;

    expect(asks.getByRole("heading").textContent).toBe(
      "Close support cycle 3?",
    );
    expect(words?.textContent).toContain(
      "Quiet Org Inc., USD, June 1, 2027 to June 30, 2027.",
    );
    expect(words?.textContent).toContain("4 field accounts and 17 items");
    expect(words?.textContent).toContain("1 thing to follow up");
    expect(words?.textContent).toMatch(/It changes no support balance/u);
    expect(words?.textContent).toMatch(
      /doesn’t close QuickBooks, Xero or your books, run payroll, pay a bill or prove a payment/u,
    );
    expect(asks.queryByRole("textbox")).toBeNull();
    expect(asks.queryByRole("checkbox")).toBeNull();
    expect(commands).toEqual([]);

    write = () => {
      stored = answerWith({
        cycle: openCycle({ state: "collecting", review: reviewOf(4) }),
        closed: [
          closedCycle(3, { startsOn: "2027-06-01", through: "2027-06-30" }),
        ],
      });

      return closed();
    };

    press(asks, CLOSE);
    await said(
      "Support cycle 3 is closed. Its figures through June 30, 2027 are locked.",
    );
    expect(commands).toEqual([
      {
        path: `${ROUTE}/close`,
        body: {
          legalEntityId: usd.legalEntityId,
          currency: "usd",
          number: 3,
          reviewedSha256: digest("e"),
          commandId: expect.any(String) as unknown,
        },
      },
    ]);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toMatch(
        /^Support cycle 3 is closed/u,
      ),
    );
    await expect(
      screen.findByRole("listitem", { name: OPEN }),
    ).resolves.toBeTruthy();
  });

  it("reads a figure below zero as minus", async () => {
    stored = answerWith({
      cycle: openCycle({
        review: reviewOf(3, {
          accountSide: {
            opening: "0",
            increase: "0",
            decrease: "-5000",
            closing: "-5000",
          },
        }),
      }),
    });
    show();
    const cycle = await region(OPEN);
    expect(cycle.getByText("minus $50.00")).toBeTruthy();
    expect(cycle.getByText("-$50.00").ariaHidden).toBe("true");
  });

  it("keeps the question open until its answer is there", async () => {
    const { answer, arrive } = answeredLater(closed);
    write = answer;
    show();
    press(await region(OPEN), CLOSE);
    const asks = await dialog();
    press(asks, CLOSE);
    const sending = await asks.findByRole("button", { name: "Closing…" });
    fireEvent.keyDown(sending, { key: "Escape" });
    expect(screen.getByRole("alertdialog").dataset).toHaveProperty("open");
    arrive();
    await said(/^Support cycle 3 is closed/u);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("sends the same command again after a lost answer, and says when somebody else was first", async () => {
    show();
    press(await region(OPEN), CLOSE);
    const asks = await dialog();
    write = () => refused("unavailable", "x", 503);
    press(asks, CLOSE);
    await expect(
      asks.findByText("It may have been closed"),
    ).resolves.toBeTruthy();
    expect(asks.getByText(/it won’t be closed twice/u)).toBeTruthy();
    write = () => closed("already_closed");
    press(asks, "Try again");
    await said("Support cycle 3 was closed before. Nothing changed now.");
    expect(commands).toHaveLength(2);
    expect(commands[1]).toEqual(commands[0]);
  });

  it("doesn't offer the closed cycle again while it reads the next one", async () => {
    show();
    press(await region(OPEN), CLOSE);

    const { answer, arrive } = answeredLater(() =>
      Response.json(
        answerWith({
          cycle: openCycle({
            review: reviewOf(4),
            reviewedSha256: digest("4"),
          }),
        }),
      ),
    );

    write = () => {
      read = answer;

      return closed();
    };

    press(await dialog(), CLOSE);
    await said(/^Support cycle 3 is closed/u);

    const old = (await region(OPEN)).getByRole("button", { name: CLOSE });
    expect(old.ariaDisabled).toBe("true");
    arrive();

    const next = (await region("Support cycle 4")).getByRole("button", {
      name: CLOSE,
    });

    expect(next.ariaDisabled).not.toBe("true");
  });

  it("asks for a new review when the cycle changed, and then closes with the new one", async () => {
    show();
    press(await region(OPEN), CLOSE);

    write = () => {
      stored = answerWith({
        cycle: openCycle({
          review: reviewOf(3, { items: 18 }),
          reviewedSha256: digest("9"),
        }),
      });

      return refused(
        "stale",
        "This cycle changed after you opened it. Nothing was closed. Review it again, then close it.",
      );
    };

    press(await dialog(), CLOSE);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Nothing was closed. Review it again");
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(alert);
    });
    await screen.findByText("4 field accounts and 18 items");

    write = closed;
    press(await region(OPEN), CLOSE);
    press(await dialog(), CLOSE);
    await said(/^Support cycle 3 is closed/u);
    expect(screen.queryByRole("alert")).toBeNull();
    const [first, second] = commands.map(({ body }) => body);
    expect(second?.reviewedSha256).toBe(digest("9"));
    expect(second?.commandId).not.toBe(first?.commandId);
  });

  it("puts work for finance first even while the cycle is collecting, and says what can continue", async () => {
    stored = answerWith({
      cycle: openCycle({
        state: "collecting",
        checkedAt: "2027-06-23T13:05:00Z",
        reviewedSha256: null,
        holds: [
          ...heldBy("blocked_by_integrity", "balance_differs").holds,
          ...heldBy("needs_finance_review", "gift_error").holds,
          ...heldBy("waiting_for_evidence", "gift_waiting").holds,
        ],
      }),
    });
    show();
    const cycle = await region(OPEN);
    expect(cycle.getByText("Collecting")).toBeTruthy();
    expect(
      cycle.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "Asym couldn’t check 1 gift in full",
      "A support balance differs from the items behind it",
      "1 gift is still being checked",
    ]);
    expect(factsOf(cycle)).toMatchObject({
      Period: "June 1, 2027 to June 30, 2027",
      "Before closing": "3 issues to resolve",
    });
    expect(cycle.queryByText("Nothing")).toBeNull();
    expect(cycle.queryByText(/You can close this cycle/u)).toBeNull();
    expect(
      cycle.getByText(/other legal entities and currencies/iu),
    ).toBeTruthy();
    expect(cycle.getByText(/refresh.*all checks pass/iu)).toBeTruthy();
    expect(cycle.queryByRole("button", { name: CLOSE })).toBeNull();
  });

  it("names both accounts and links to the check for the entity and currency", async () => {
    stored = answerWith({
      cycle: heldBy("blocked_by_integrity", "gift_on_wrong_account", {
        accounts: ["Ana and Bo", "Clean water"],
      }),
    });
    show([...FINANCE, "field_accounts.view_integrity"]);
    const cycle = await region(OPEN);

    expect(cycle.getByText(/Ana and Bo, Clean water/u)).toBeTruthy();
    expect(
      cycle
        .getByRole("link", { name: "Open Account checks" })
        .getAttribute("href"),
    ).toContain(
      `/field-accounts/checks#entries_changed-${usd.legalEntityId}-usd`,
    );
  });

  it("answers for each hold: what happened, what it affects, why, what to do, who and when it was checked", async () => {
    stored = answerWith({
      cycle: heldBy("needs_finance_review", "gift_before_start", {
        count: 7,
        gifts: [
          {
            giftId: "a1111111-1111-4111-8111-111111111111",
            contributionId: "c1111111-1111-4111-8111-111111111111",
            givenOn: "2027-05-29",
          },
          {
            giftId: "a2222222-2222-4222-8222-222222222222",
            contributionId: null,
            givenOn: "2027-05-30",
          },
        ],
      }),
    });
    show();
    const cycle = await region(OPEN);
    expect(cycle.getByText("Needs review")).toBeTruthy();
    expect(cycle.queryByRole("button", { name: CLOSE })).toBeNull();
    expect(cycle.queryByRole("button", { name: /^What was/u })).toBeNull();

    const card = within(
      cycle.getByRole("listitem", {
        name: "7 gifts are from before Field Accounts started",
      }),
    );

    expect(
      card.getAllByRole("term").map(({ textContent }) => textContent),
    ).toEqual([
      "What it affects",
      "Why it matters",
      "What to do next",
      "Who takes care of it",
      "Last checked",
    ]);
    expect(
      card
        .getByRole("link", { name: "Open the gift of May 29, 2027" })
        .getAttribute("href"),
    ).toMatch(/\/contributions\?gift=c1111111-1111-4111-8111-111111111111$/u);
    expect(
      card
        .getByRole("link", { name: "Open the gift of May 30, 2027" })
        .getAttribute("href"),
    ).toMatch(/\/contributions\?gift=a2222222-2222-4222-8222-222222222222$/u);
    expect(card.getByText("And 5 more")).toBeTruthy();
    expect(
      card.getByText(
        /A gift or a later change to it is missing from the balance/u,
      ),
    ).toBeTruthy();
    expect(
      card.getByText(
        /For a practice start, review Earlier gifts in Set up Field Accounts/u,
      ),
    ).toBeTruthy();
    expect(
      card.getByText(/check its date and any later changes/iu),
    ).toBeTruthy();
    expect(
      card.queryByText(/in no support balance|has to be corrected/u),
    ).toBeNull();
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("points Finance to Account checks when a gift is missing", async () => {
    stored = answerWith({
      cycle: heldBy("blocked_by_integrity", "gift_missing"),
    });
    show();
    const cycle = await region(OPEN);
    expect(
      cycle.getByRole("listitem", { name: "1 gift isn’t counted in full" }),
    ).toBeTruthy();
    expect(cycle.getByText(/Open Account checks/u)).toBeTruthy();
    expect(cycle.getByText("Asym does this by itself")).toBeTruthy();
  });

  it("allows for a missing change to a gift that already counts in part", async () => {
    stored = answerWith({
      cycle: {
        ...heldBy("blocked_by_integrity", "gift_missing"),
        review: reviewOf(3, { items: 0, kinds: [] }),
      },
    });
    show();
    const cycle = await region(OPEN);
    expect(
      cycle.getByRole("heading", {
        name: "1 gift isn’t counted in full",
      }),
    ).toBeTruthy();
    expect(cycle.getByText(/gift or a later change/iu)).toBeTruthy();
    expect(cycle.queryByText(/balances are wrong/iu)).toBeNull();
    expect(
      cycle.getByText("No gifts or reversals have been counted in this cycle."),
    ).toBeTruthy();
  });

  it.each(["admin.gifts.manage", "contributions.view_detail"])(
    "keeps a gift error visible without a source link or instructions to open it when %s is missing",
    async (missing) => {
      stored = answerWith({
        cycle: heldBy("needs_finance_review", "gift_error", {
          gifts: [
            {
              giftId: "a1111111-1111-4111-8111-111111111111",
              contributionId: "c1111111-1111-4111-8111-111111111111",
              givenOn: "2027-06-05",
            },
          ],
        }),
      });
      show(FINANCE.filter((right) => right !== missing));
      const cycle = await region(OPEN);
      expect(cycle.getByText("A gift of June 5, 2027")).toBeTruthy();
      expect(cycle.queryByRole("link")).toBeNull();
      expect(cycle.queryByText(/Open each gift/u)).toBeNull();
      expect(cycle.getByText(/ask.*finance team/iu)).toBeTruthy();
      expect(cycle.queryByRole("button", { name: CLOSE })).toBeNull();
      expect(asked).toEqual([ROUTE]);
    },
  );

  it.each([
    ["opening_missing", "blocked_by_integrity"],
    ["opening_boundary", "blocked_by_integrity"],
    ["opening_incomplete", "blocked_by_integrity"],
    ["opening_negative", "blocked_by_integrity"],
    ["opening_differs", "blocked_by_integrity"],
    ["opening_overlaps", "blocked_by_integrity"],
    ["opening_history", "blocked_by_integrity"],
    ["opening_changed", "blocked_by_integrity"],
    ["earlier_close_differs", "blocked_by_integrity"],
    ["occurrence_kind_unknown", "blocked_by_integrity"],
    ["occurrence_unbalanced", "blocked_by_integrity"],
    ["balance_differs", "blocked_by_integrity"],
    ["policy_missing", "blocked_by_integrity"],
    ["gift_missing", "blocked_by_integrity"],
    ["gift_error", "needs_finance_review"],
    ["gift_before_start", "needs_finance_review"],
    ["gift_waiting", "waiting_for_evidence"],
  ] as const)("explains %s without its code", async (code, state) => {
    stored = answerWith({ cycle: heldBy(state, code) });
    show();
    const cycle = await region(OPEN);
    expect(cycle.queryByRole("button", { name: CLOSE })).toBeNull();
    expect(
      cycle.getByText(
        state === "waiting_for_evidence"
          ? "Waiting for source information"
          : "Needs review",
      ),
    ).toBeTruthy();
    const [card] = cycle.getAllByRole("listitem");
    expect(card?.querySelectorAll("dd")).toHaveLength(5);
    expect(
      [...(card?.querySelectorAll("dd") ?? [])].filter(
        ({ textContent }) => (textContent ?? "").length < 8,
      ),
    ).toEqual([]);
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("collects until its last day, and says when it can close", async () => {
    stored = answerWith({
      cycle: openCycle({
        state: "collecting",
        reviewedSha256: null,
        laterItems: 2,
        review: reviewOf(3, { lateItems: 1 }),
      }),
    });
    show();
    const cycle = await region(OPEN);
    expect(cycle.getByText("Collecting")).toBeTruthy();
    expect(
      cycle.getByText("You can close this cycle after June 30, 2027."),
    ).toBeTruthy();
    expect(
      cycle.getByText(
        "1 item is dated before June 1, 2027. It came in after the cycle before was closed, so it counts here.",
      ),
    ).toBeTruthy();
    expect(
      cycle.getByText(
        "2 items are dated after June 30, 2027. They’re in the support balances already and belong to a later cycle.",
      ),
    ).toBeTruthy();
    expect(cycle.queryByRole("button", { name: CLOSE })).toBeNull();
  });

  it("says plainly when nothing has started, or when there is no account yet", async () => {
    stored = answerWith({
      cycle: openCycle({
        state: "not_started",
        endsAt: null,
        review: null,
        reviewedSha256: null,
      }),
    });
    const view = show();
    await expect(
      screen.findByText(/preparing the opening doesn’t start a cycle/iu),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).toContain("Quiet Org Inc.");
    expect(document.body.textContent).not.toMatch(PROHIBITED);
    view.unmount();
    client.clear();

    stored = answerWith({ scopes: [], scope: null, cycle: null });
    show();
    await expect(
      screen.findByText(
        /No legal entity that you can see has a field account/u,
      ),
    ).resolves.toBeTruthy();
  });

  it("offers neither to close nor to save a choice while it can't read again", async () => {
    show();
    const cycle = await region(OPEN);
    const often = await region("How often a cycle ends");
    fireEvent.click(often.getByRole("radio", { name: "Every two weeks" }));
    expect(cycle.getByRole("button", { name: CLOSE })).toBeTruthy();
    expect(often.getByRole("button", { name: "Save" })).toBeTruthy();
    read = () => Response.json({ error: "x" }, { status: 503 });
    press(screen, "Refresh");
    await expect(
      screen.findByText("Couldn’t refresh the support cycles"),
    ).resolves.toBeTruthy();
    expect(cycle.queryByText("Ready to close")).toBeNull();
    expect(cycle.getByText("Needs review")).toBeTruthy();
    expect(
      cycle.queryByRole("button", { name: /^What was checked/u }),
    ).toBeNull();
    expect(cycle.queryByRole("button", { name: CLOSE })).toBeNull();
    expect(often.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("answers as an unknown address, and asks for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() => show(["field_accounts.view"])).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(asked).toEqual([]);
  });

  it("answers as an unknown address when the server refuses", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    read = () => Response.json({ error: "Not found" }, { status: 404 });
    const caught = vi.fn<(error: Error) => void>();
    show(
      FINANCE,
      <Caught onError={caught}>
        <SupportCyclesPage />
      </Caught>,
    );
    await waitFor(() =>
      expect(caught).toHaveBeenCalledWith(
        expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
      ),
    );
  });
});

describe("closed support cycles", () => {
  it("show the digests of the accounts and the items once the cycle is closed", async () => {
    stored = answerWith({ closed: [closedCycle(2)] });
    show();

    const cycle = within(
      await screen.findByRole("listitem", { name: "Support cycle 2" }),
    );

    press(cycle, /^Audit details/u);
    await expect(cycle.findByText(digest("f"))).resolves.toBeTruthy();
    expect(factsOf(cycle)).toMatchObject({
      "Digest of the accounts": digest("c"),
      "Digest of the items": digest("d"),
      "Digest of this review": digest("e"),
    });
  });

  it("keeps the closing amount when the live balance is unavailable", async () => {
    stored = answerWith({ closed: [closedCycle(2)] });
    statements = () => {
      const page = statementsOf(["Ana and Bo"]);

      return {
        ...page,
        statements: page.statements.map((line) => ({
          ...line,
          balanceNow: null,
          pendingNow: null,
        })),
      };
    };

    show();

    const cycle = within(
      await screen.findByRole("listitem", { name: "Support cycle 2" }),
    );

    press(cycle, /^Field accounts in this cycle/u);

    const ana = within(
      await cycle.findByRole("listitem", { name: "Ana and Bo" }),
    );

    expect(factsOf(ana)["At the end"]).toBe("$1,200.00");
    expect(
      ana.getByText(
        "Today’s balance isn’t shown while gifts wait to be counted.",
      ),
    ).toBeTruthy();
  });

  it("keep the locked figure of each account beside what its balance is now", async () => {
    stored = answerWith({
      closed: [
        closedCycle(2, {
          advisories: [{ code: "missionary_without_account", count: 3 }],
        }),
        closedCycle(1),
      ],
    });
    statements = (query) =>
      query.has("after")
        ? statementsOf(["Zoe"])
        : statementsOf(["Ana and Bo", "Clean water"], true);
    show();

    const second = within(
      await screen.findByRole("listitem", { name: "Support cycle 2" }),
    );

    expect(second.getByText("Closed with follow-up")).toBeTruthy();
    expect(second.getByText(/^Closed on/u).textContent).toMatch(
      /^Closed on Jun 2, 2027, .+ by Fay Finance\.$/u,
    );
    expect(factsOf(second)).toMatchObject({
      Period: "May 1, 2027 to May 31, 2027",
      "At the end": "$1,200.00",
    });
    expect(
      within(
        screen.getByRole("listitem", { name: "Support cycle 1" }),
      ).getByText("Closed"),
    ).toBeTruthy();
    expect(asked.filter((address) => address.includes("statements"))).toEqual(
      [],
    );

    press(second, /^Field accounts in this cycle/u);

    const ana = within(
      await second.findByRole("listitem", { name: "Ana and Bo" }),
    );

    expect(factsOf(ana)).toMatchObject({
      "At the start": "$1,000.00",
      Added: "$250.00",
      "Taken off": "$50.00",
      "At the end": "$1,200.00",
      "Support balance now": "$1,150.00",
    });
    press(second, "Show more");
    await expect(
      second.findByRole("listitem", { name: "Zoe" }),
    ).resolves.toBeTruthy();

    const addresses = asked
      .map((address) => new URL(address, "http://local.test"))
      .filter(({ pathname }) => pathname.endsWith("/statements"))
      .map(({ searchParams }) => Object.fromEntries(searchParams));

    const scope = {
      legalEntityId: usd.legalEntityId,
      currency: "usd",
      number: "2",
    };

    expect(addresses).toEqual([
      scope,
      { ...scope, after: "f1111111-1111-4111-8111-111111111111" },
    ]);
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("never promise that a gift which is still being checked will count", async () => {
    stored = answerWith({
      cycle: heldBy("waiting_for_evidence", "gift_waiting", { count: 2 }),
      closed: [closedCycle(2)],
    });
    statements = () => {
      const { statements: kept, ...answer } = statementsOf(["Ana and Bo"]);

      return {
        ...answer,
        statements: kept.map((one) => ({ ...one, pendingNow: 1 })),
      };
    };

    show();
    const cycle = await region(OPEN);
    expect(
      cycle.getByRole("listitem", { name: "2 gifts are still being checked" }),
    ).toBeTruthy();

    const second = within(
      await screen.findByRole("listitem", { name: "Support cycle 2" }),
    );

    press(second, /^Field accounts in this cycle/u);
    await expect(
      second.findByText(
        "1 gift is still being checked, so this balance may change.",
      ),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toMatch(/still being added/iu);
  });

  it("read older ones twelve at a time, and keep the open cycle in sight", async () => {
    stored = answerWith({ closed: [closedCycle(2)], hasMore: true });
    read = (url) =>
      url.searchParams.has("before")
        ? Response.json(answerWith({ cycle: null, closed: [closedCycle(1)] }))
        : null;
    show();
    press(await region("Closed cycles"), "Show more");

    const first = await screen.findByRole("listitem", {
      name: "Support cycle 1",
    });

    await waitFor(() => expect(document.activeElement).toBe(first));
    await expect(region(OPEN)).resolves.toBeTruthy();
    expect(asked.at(-1)).toBe(
      `${ROUTE}?legalEntityId=${usd.legalEntityId}&currency=usd&before=2`,
    );
  });

  it("are named by the checks that ran then, not by those of today", async () => {
    stored = answerWith({
      closed: [{ ...closedCycle(1), checks: ["gift_coverage"] }],
    });
    show();

    const cycle = within(
      await screen.findByRole("listitem", { name: "Support cycle 1" }),
    );

    press(cycle, /^What was checked/u);
    await expect(
      cycle.findByText(/^Only gifts of Quiet Org Inc\. in USD/u),
    ).resolves.toBeTruthy();
    expect(cycle.queryByText(/is counted once/u)).toBeNull();
  });
});

describe("what a cycle is for", () => {
  it("is one legal entity and one currency, chosen when there are more", async () => {
    stored = answerWith({ scopes: [usd, yen] });

    const { answer, arrive } = answeredLater(() =>
      Response.json(
        answerWith({
          scopes: [usd, yen],
          scope: yen,
          cycle: openCycle({ review: reviewOf(9) }),
        }),
      ),
    );

    read = (url) =>
      url.searchParams.get("currency") === "jpy" ? answer() : null;
    show();
    await region(OPEN);

    const picker = screen.getByRole("combobox", {
      name: "Legal entity and currency",
    });

    fireEvent.click(picker);

    const option = await screen.findByRole("option", {
      name: "Quiet Org Japan, JPY",
    });

    fireEvent.pointerDown(option);
    fireEvent.click(option);
    await expect(
      screen.findByText("Loading the support cycles"),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("region", { name: OPEN })).toBeNull();
    arrive();
    const cycle = await region("Support cycle 9");
    expect(factsOf(cycle)).toMatchObject({
      "Legal entity": "Quiet Org Japan",
      Currency: "JPY",
      "At the end": "¥120,000",
    });
    expect(asked.at(-1)).toBe(
      `${ROUTE}?legalEntityId=${yen.legalEntityId}&currency=jpy`,
    );
  });

  it("ends as often as the organization chooses, for cycles that begin later", async () => {
    stored = answerWith({
      cadence: { version: 4, cadence: "monthly", canChoose: true },
    });
    show();
    const often = await region("How often a cycle ends");
    expect(often.getByRole("radio", { name: "Every month" }).ariaChecked).toBe(
      "true",
    );
    expect(often.getByText(/The open cycle keeps its last day/u)).toBeTruthy();
    expect(often.queryByRole("button", { name: "Save" })).toBeNull();

    fireEvent.click(often.getByRole("radio", { name: "Every two weeks" }));
    write = () => {
      stored = answerWith({
        cadence: { version: 5, cadence: "biweekly", canChoose: true },
      });

      return Response.json({ outcome: "applied", version: 5 });
    };

    press(often, "Save");
    await said("Saved. Cycles that begin from now on end every two weeks.");
    expect(commands).toEqual([
      {
        path: `${ROUTE}/cadence`,
        body: {
          cadence: "biweekly",
          expectedVersion: 4,
          commandId: expect.any(String) as unknown,
        },
      },
    ]);
  });

  it("says that a choice was saved after all when its answer was lost", async () => {
    show();
    const often = await region("How often a cycle ends");
    fireEvent.click(often.getByRole("radio", { name: "Every two weeks" }));
    write = () => {
      stored = answerWith({
        cadence: { version: 1, cadence: "biweekly", canChoose: true },
      });

      return refused("unavailable", "x", 503);
    };

    press(often, "Save");
    await said("Saved. Cycles that begin from now on end every two weeks.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(often.queryByRole("button", { name: "Save" })).toBeNull();
    expect(document.activeElement?.textContent).toMatch(/^Saved\./u);
    expect(commands).toHaveLength(1);

    stored = answerWith({
      cadence: { version: 2, cadence: "monthly", canChoose: true },
    });
    await act(() => client.invalidateQueries());
    await waitFor(() =>
      expect(
        often
          .getByRole("radio", { name: "Every month" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(often.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("sends the same choice again when nobody knows whether it was saved", async () => {
    show();
    const often = await region("How often a cycle ends");
    fireEvent.click(often.getByRole("radio", { name: "Every two weeks" }));
    write = () => refused("unavailable", "x", 503);
    press(often, "Save");
    await expect(
      often.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(often.getByText("It may have been saved")).toBeTruthy();
    fireEvent.click(often.getByRole("radio", { name: "Every month" }));
    expect(often.getByText("It may have been saved")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Saved.");
    fireEvent.click(often.getByRole("radio", { name: "Every two weeks" }));
    write = () => Response.json({ outcome: "applied", version: 1 });
    press(often, "Save");
    await said("Saved. Cycles that begin from now on end every two weeks.");
    expect(commands).toHaveLength(2);
    expect(commands[1]).toEqual(commands[0]);
  });

  it("doesn't take somebody else's choice for its own when its answer was lost", async () => {
    show();
    const often = await region("How often a cycle ends");
    fireEvent.click(often.getByRole("radio", { name: "Every two weeks" }));
    write = () => {
      stored = answerWith({
        cadence: { version: 2, cadence: "monthly", canChoose: true },
      });

      return refused("unavailable", "x", 503);
    };

    press(often, "Save");
    await waitFor(() =>
      expect(
        often.getByRole("radio", { name: "Every month" }).ariaChecked,
      ).toBe("true"),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(often.getByText("It may have been saved")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Saved.");
  });

  it("is set only by somebody who sees every legal entity", async () => {
    stored = answerWith({
      cadence: { version: 1, cadence: "biweekly", canChoose: false },
    });
    show();
    const often = await region("How often a cycle ends");
    expect(often.getByText(/^A cycle ends every two weeks/u)).toBeTruthy();
    expect(often.queryByRole("radio")).toBeNull();
    expect(often.queryByRole("button")).toBeNull();
  });
});

describe("the way to the support cycles", () => {
  it("is on the Field Accounts page, with where the open cycle stands", async () => {
    show(FINANCE, <FieldAccountsPage />);
    const way = await region("Support cycles");
    expect(
      way.getByText(
        "Support cycle 3, through June 30, 2027, is ready to close.",
      ),
    ).toBeTruthy();
    expect(
      way
        .getByRole("link", { name: "See support cycles" })
        .getAttribute("href"),
    ).toMatch(/\/field-accounts\/cycles$/u);
  });

  it.each([
    ["the right is missing", ["field_accounts.view"], 200],
    ["the server refuses", FINANCE, 404],
  ])("leaves no trace when %s", async (_, capabilities, status) => {
    read = (url) =>
      url.pathname === ROUTE && status !== 200
        ? Response.json({ error: "x" }, { status })
        : null;
    show(capabilities, <FieldAccountsPage />);
    await screen.findByText("What a field account is");
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.body.textContent).not.toMatch(/support cycle/iu);
  });
});
