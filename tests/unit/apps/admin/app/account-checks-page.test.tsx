// @vitest-environment jsdom
import {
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

import AccountChecksPage from "../../../../../apps/admin/app/(app)/field-accounts/checks/page-client";
import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  IntegrityCase,
  IntegrityCasesAnswer,
  IntegrityScope,
} from "@asym/api/field-accounts/checks/answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ROUTE = "/api/admin/field-accounts/checks";

const VIEWER = ["field_accounts.view", "field_accounts.view_integrity"];

const FINANCE = [...VIEWER, "field_accounts.repair_integrity"];

const PROHIBITED =
  /\b(available|withdraw\w*|wallet|payable|payroll-ready|paid|posted|synced|exported|reconciled|complete|guaranteed|your money|phase|integrity|gift_\w+|opening_\w+|\w+_differs?|\w+_changed|\w+_unknown|\w+_missing)\b/iu;

const usd: IntegrityScope = {
  legalEntityId: "e1111111-1111-4111-8111-111111111111",
  legalEntityName: "Quiet Org Inc.",
  currency: "usd",
  state: "checked",
  checkedAt: "2027-07-03T13:05:00Z",
  open: 1,
  more: 0,
};

const yen: IntegrityScope = {
  ...usd,
  legalEntityId: "e2222222-2222-4222-8222-222222222222",
  legalEntityName: "Quiet Org Japan",
  currency: "jpy",
};

const JUNE_7 = {
  giftId: "b1111111-1111-4111-8111-111111111111",
  contributionId: "c1111111-1111-4111-8111-111111111111",
  givenOn: "2027-06-07",
};

const ANA = { count: 1, labels: ["Ana and Bo"] };

const missingGift = (change: Partial<IntegrityCase> = {}): IntegrityCase => ({
  id: "a1111111-1111-4111-8111-111111111111",
  version: 1,
  state: "open",
  cause: "gift_not_counted",
  codes: ["gift_missing"],
  repairable: true,
  automatic: true,
  firstDay: "2027-06-07",
  recurrence: 1,
  legalEntityId: usd.legalEntityId,
  currency: "usd",
  openedAt: "2027-07-02T09:00:00Z",
  changedAt: "2027-07-02T09:00:00Z",
  repairedBy: null,
  gift: JUNE_7,
  cycle: null,
  accounts: ANA,
  ...change,
});

const addedByStaff = missingGift({
  state: "repaired",
  version: 2,
  repairable: false,
  automatic: false,
  repairedBy: "staff",
});

const EARLY = {
  codes: ["gift_before_start"],
  repairable: false,
  automatic: false,
};

const ofTheBooks = (
  cause: IntegrityCase["cause"],
  change: Partial<IntegrityCase> = {},
) =>
  missingGift({
    cause,
    codes: [cause],
    repairable: false,
    automatic: false,
    firstDay: null,
    gift: null,
    accounts: null,
    ...change,
  });

const answerWith = (
  change: Partial<IntegrityCasesAnswer> = {},
): IntegrityCasesAnswer => ({
  scopes: [usd],
  cases: [missingGift()],
  hasMore: false,
  ...change,
});

const commandSchema = z.looseObject({ commandId: z.uuid() });

let stored: IntegrityCasesAnswer;
let earlier: IntegrityCasesAnswer;
let read: (url: URL) => Response | Promise<Response> | null;
let write: () => Response | Promise<Response>;
let asked: string[];
let commands: { path: string; body: z.infer<typeof commandSchema> }[];
let client: QueryClient;

const added = (outcome = "applied") => Response.json({ outcome, version: 2 });

const refused = (code: string, error: string, status = 409) =>
  Response.json({ code, error }, { status });

beforeEach(() => {
  stored = answerWith();
  earlier = answerWith({ cases: [] });
  read = () => null;
  write = added;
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

  if (url.pathname === ROUTE) {
    return Response.json(
      url.searchParams.get("list") === "cleared" ? earlier : stored,
    );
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
  screenUnderTest: ReactNode = <AccountChecksPage />,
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
) => {
  fireEvent.click(within_.getByRole("button", { name }));
};

const dialog = async () => within(await screen.findByRole("alertdialog"));

const factsOf = (part: Pick<typeof screen, "getAllByRole">) =>
  Object.fromEntries(
    part
      .getAllByRole("term")
      .map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent ?? "",
      ]),
  );

const said = (text: string) =>
  waitFor(() =>
    expect(
      screen.getAllByRole("status").map(({ textContent }) => textContent),
    ).toContain(text),
  );

const OPEN = "Open problems";

const EARLIER = "Earlier problems";

const ADD = /^Add what’s missing/u;

const MISSING = "Gift of June 7, 2027, not counted in full";

const theCard = async (name = MISSING) =>
  within(await (await region(OPEN)).findByRole("listitem", { name }));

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

describe("an open problem", () => {
  it("says what happened, what it affects, why, what to do, who does it and when it was checked", async () => {
    show();
    const card = await theCard();

    expect(card.getByRole("heading", { level: 3 }).textContent).toBe(MISSING);
    expect(
      card.getByText(
        "This gift, or a later change to it such as a refund, isn’t in the accounts.",
      ),
    ).toBeTruthy();
    expect(factsOf(card)).toEqual({
      "What it affects":
        "The support balance of Ana and Bo. Its support cycle and later ones can’t close until this is solved. No other gift or account waits for it.",
      "Why it matters":
        "The balance is wrong until this is added. People who can see it on their own page don’t see that something is missing.",
      "What to do next":
        "Asym adds what’s missing by itself at its next check. You can also add it now. Open the gift of June 7, 2027",
      "Who takes care of it": "Asym does this by itself",
      Found: expect.stringMatching(/^Jul 2, 2027/u) as unknown,
      "Last checked": expect.stringMatching(/^Jul 3, 2027/u) as unknown,
      Reference: "a1111111-1111-4111-8111-111111111111",
    });
    expect(
      card
        .getByRole("link", { name: "Open the gift of June 7, 2027" })
        .getAttribute("href"),
    ).toMatch(/\/contributions\/c1111111-1111-4111-8111-111111111111$/u);
    expect(
      card.getAllByRole("button").map((button) => button.textContent),
    ).toEqual([`Add what’s missing, ${MISSING}`]);
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("shows the last check of its own currency, not of another one of the same legal entity", async () => {
    stored = answerWith({
      scopes: [
        usd,
        { ...usd, currency: "eur", checkedAt: "2027-07-01T13:05:00Z" },
      ],
      cases: [missingGift({ currency: "eur" })],
    });
    show();
    expect(factsOf(await theCard())["Last checked"]).toMatch(/^Jul 1, 2027/u);
  });

  it.each<
    [
      string,
      Partial<IntegrityCase>,
      string[],
      { next: RegExp; owner: string; adds: number },
    ]
  >([
    [
      "Asym couldn't add it",
      { codes: ["gift_error"], automatic: false },
      FINANCE,
      {
        next: /^Check what the gift is for\. If it looks right, add what’s missing\. Contact support if that fails again\./u,
        owner: "Your finance team",
        adds: 1,
      },
    ],
    [
      "something is missing again",
      { automatic: false, repairedBy: "asym", version: 3 },
      FINANCE,
      {
        next: /^Asym added this before, but a later check found something missing again\. Add what’s missing, and contact support if it comes back\./u,
        owner: "Your finance team",
        adds: 1,
      },
    ],
    [
      "the starting position is in doubt",
      { repairable: false, automatic: false },
      FINANCE,
      {
        next: /^Contact support and give them the reference below\. The starting position has a problem, and this gift might be in it already\./u,
        owner: "Asym support",
        adds: 0,
      },
    ],
    [
      "the gift is from before the start",
      EARLY,
      FINANCE,
      {
        next: /^Nothing\. Asym puts it on the list of earlier gifts by itself\./u,
        owner: "Asym does this by itself",
        adds: 0,
      },
    ],
    [
      "it was added and waits for its proof",
      addedByStaff,
      FINANCE,
      {
        next: /^Nothing\. What was missing has been added, and the next check confirms it\./u,
        owner: "Asym does this by itself",
        adds: 0,
      },
    ],
    [
      "the reader may not add it, and Asym will",
      {},
      VIEWER,
      {
        next: /^Nothing\. Asym adds what’s missing by itself at its next check\./u,
        owner: "Asym does this by itself",
        adds: 0,
      },
    ],
    [
      "the reader may not add it, and Asym couldn't",
      { codes: ["gift_error"], automatic: false },
      VIEWER,
      {
        next: /^Check what the gift is for\. If it looks right, contact support\./u,
        owner: "Your finance team",
        adds: 0,
      },
    ],
    [
      "the reader may not add it, and something is missing again",
      { automatic: false, repairedBy: "asym", version: 3 },
      VIEWER,
      {
        next: /^Asym added this before, but a later check found something missing again\. Contact support and give them the reference below\./u,
        owner: "Asym support",
        adds: 0,
      },
    ],
  ])(
    "names the one who goes on when %s",
    async (_, change, capabilities, { next, owner, adds }) => {
      stored = answerWith({ cases: [missingGift(change)] });
      show(capabilities);
      const card = await theCard();
      const facts = factsOf(card);

      expect(facts["What to do next"]).toMatch(next);
      expect(facts["Who takes care of it"]).toBe(owner);
      expect(card.queryAllByRole("button", { name: ADD })).toHaveLength(adds);
      expect(document.body.textContent).not.toMatch(PROHIBITED);
    },
  );

  it("never promises to add a gift from before the start", async () => {
    stored = answerWith({ cases: [missingGift(EARLY)] });
    show();
    const card = await theCard();

    expect(
      card.getByText(
        "This gift, or a later change to it such as a refund, isn’t in the accounts. The gift is from before Field Accounts started.",
      ),
    ).toBeTruthy();
    expect(factsOf(card)["Why it matters"]).toBe(
      "It belongs to the starting position. Until that is right, the balance may be wrong.",
    );
  });

  it("no longer says that a gift is missing once it was added and waits for its proof", async () => {
    stored = answerWith({ cases: [addedByStaff] });
    show();
    const card = await theCard();
    expect(
      card.getByText(
        "This gift, or a later change to it such as a refund, wasn’t in the accounts.",
      ),
    ).toBeTruthy();
    expect(factsOf(card)).toMatchObject({
      "What it affects": "The support balance of Ana and Bo.",
      "Why it matters": "The balance was wrong until this was added.",
    });
  });

  it("says that a gift which couldn't be added is shown as still being added", async () => {
    stored = answerWith({
      cases: [missingGift({ codes: ["gift_error"], automatic: false })],
    });
    show();
    const card = await theCard();
    expect(
      card.getByText(
        "Asym tried to add this gift, or a later change to it such as a refund, and that failed.",
      ),
    ).toBeTruthy();
    expect(factsOf(card)["Why it matters"]).toBe(
      "The balance is wrong until this is added. People who can see it on their own page see that a gift is still being added.",
    );
  });

  it.each<
    [
      cause: IntegrityCase["cause"],
      change: Partial<IntegrityCase>,
      name: string,
      affects: string,
      closing: "is held" | "is up to them",
    ]
  >([
    [
      "occurrence_differs",
      { gift: JUNE_7, accounts: ANA },
      "Difference between an item and the gift of June 7, 2027",
      "The support balance of Ana and Bo.",
      "is up to them",
    ],
    [
      "close_differs",
      {
        cycle: { number: 4, startsOn: "2027-05-01", through: "2027-05-31" },
      },
      "Difference in support cycle 4",
      "Support cycle 4 and the ones after it.",
      "is up to them",
    ],
    [
      "opening_differs",
      {},
      "Problem with the starting position",
      "Every field account of Quiet Org Inc. in USD.",
      "is held",
    ],
    [
      "balance_differs",
      {},
      "Difference between the support balances and their items",
      "Every field account of Quiet Org Inc. in USD.",
      "is held",
    ],
    [
      "occurrence_kind_unknown",
      {},
      "Items of an unknown kind",
      "Every field account of Quiet Org Inc. in USD.",
      "is held",
    ],
    [
      "policy_missing",
      {},
      "Missing policy for the monthly assessment",
      "Every field account of Quiet Org Inc. in USD.",
      "is held",
    ],
    [
      "entries_changed",
      { accounts: { count: 7, labels: ["Ana and Bo", "Zoe"] } },
      "Gifts on the wrong field account",
      "The support balances of 7 field accounts: Ana and Bo, Zoe and 5 more.",
      "is up to them",
    ],
    [
      "unknown",
      {},
      "Problem of another kind",
      "Every field account of Quiet Org Inc. in USD.",
      "is up to them",
    ],
  ])(
    "explains %s without its code, leaves it to support, and says a close is held only where a review holds it",
    async (cause, change, name, affects, closing) => {
      stored = answerWith({ cases: [ofTheBooks(cause, change)] });
      show();
      const card = await theCard(name);
      const facts = factsOf(card);

      const isHeld = closing === "is held";

      expect(facts["What it affects"]).toBe(
        `${affects}${isHeld ? " No support cycle can close until this is solved." : ""} Gifts go on as before.`,
      );
      expect(facts["Why it matters"]?.length).toBeGreaterThan(20);
      expect(facts["What to do next"]).toBe(
        `Contact support and give them the reference below. There’s nothing for your team to repair.${isHeld ? "" : " Close no support cycle before you hear from them."}${change.gift ? " Open the gift of June 7, 2027" : ""}`,
      );
      expect(facts["Who takes care of it"]).toBe("Asym support");
      expect(card.queryByRole("button", { name: ADD })).toBeNull();
      expect(document.body.textContent).not.toMatch(PROHIBITED);
    },
  );

  it("doesn't call a starting position below zero missing or different from its records", async () => {
    stored = answerWith({
      cases: [ofTheBooks("opening_differs", { codes: ["opening_negative"] })],
    });
    show();
    const card = await theCard("Problem with the starting position");

    expect(
      card.getByText(
        "The starting position of these accounts is missing, or something in it isn’t right.",
      ),
    ).toBeTruthy();
  });

  it("doesn't alarm anybody about the notes that Asym keeps for itself", async () => {
    stored = answerWith({ cases: [ofTheBooks("figures_differ")] });
    show();
    const facts = factsOf(await theCard("Difference in Asym’s own notes"));

    expect(facts["What it affects"]).toMatch(/^Nothing in the accounts\./u);
    expect(facts["What to do next"]).toMatch(/^Nothing\./u);
    expect(facts["Who takes care of it"]).toBe("Asym does this by itself");
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("says when it was solved before and is back", async () => {
    stored = answerWith({ cases: [missingGift({ recurrence: 2 })] });
    show();
    const card = await theCard();
    expect(
      card.getByText("This was solved before, and it’s back."),
    ).toBeTruthy();
  });
});

describe("adding what's missing", () => {
  const DONE =
    "What was missing is in the accounts now. The next check confirms it.";

  const escape = () => {
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  };

  it("does it once, after saying what that changes and what it doesn't", async () => {
    show();
    press(await theCard(), ADD);
    const asks = await dialog();
    const words = screen.getByRole("alertdialog").textContent;

    expect(asks.getByRole("heading").textContent).toBe("Add what’s missing?");
    expect(words).toContain(
      "This is for the gift of June 7, 2027 and the support balance of Ana and Bo.",
    );
    expect(words).toContain("It’s added once, on its own day");
    expect(words).toContain(
      "A gift makes the support balance larger, and a refund makes it smaller.",
    );
    expect(words).toContain("It moves no money and changes no closed cycle.");
    expect(document.body.textContent).not.toMatch(PROHIBITED);
    expect(commands).toEqual([]);

    write = () => {
      stored = answerWith({ cases: [addedByStaff] });

      return added();
    };

    press(asks, "Add what’s missing");
    await said(DONE);
    expect(commands).toEqual([
      {
        path: `${ROUTE}/repair`,
        body: {
          caseId: "a1111111-1111-4111-8111-111111111111",
          expectedVersion: 1,
          commandId: expect.any(String) as unknown,
        },
      },
    ]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe(DONE));
    const card = await theCard();
    await waitFor(() =>
      expect(card.queryByRole("button", { name: ADD })).toBeNull(),
    );
  });

  it("sends the same command again after a lost answer", async () => {
    show();
    press(await theCard(), ADD);
    const asks = await dialog();
    write = () => refused("unavailable", "x", 503);
    press(asks, "Add what’s missing");
    await expect(
      asks.findByText("It may have been added"),
    ).resolves.toBeTruthy();
    expect(asks.getByText(/it won’t be added twice/u)).toBeTruthy();
    write = () => added("exact_replay");
    press(asks, "Try again");
    await said(DONE);
    expect(commands).toHaveLength(2);
    expect(commands[1]).toEqual(commands[0]);
  });

  it("can't be left while it adds, so that nobody misses a lost answer", async () => {
    const answer = Promise.withResolvers<Response>();
    write = () => answer.promise;
    show();
    press(await theCard(), ADD);
    const asks = await dialog();
    press(asks, "Add what’s missing");
    await asks.findByRole("button", { name: "Adding…" });
    escape();
    expect(screen.getByRole("alertdialog").hasAttribute("data-open")).toBe(
      true,
    );
    answer.resolve(refused("unavailable", "x", 503));
    await expect(
      asks.findByText("It may have been added"),
    ).resolves.toBeTruthy();
    expect(commands).toHaveLength(1);
  });

  it("goes to the result, also while the problem is still being read again", async () => {
    show();
    const card = await theCard();
    press(card, ADD);
    const asks = await dialog();
    read = () => Promise.withResolvers<Response>().promise;
    press(asks, "Add what’s missing");
    await said(DONE);
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement?.textContent).toBe(DONE);
    });
    expect(card.getByRole("button", { name: ADD })).toBeTruthy();
  });

  it("shows why it was refused, reads the problem again and asks anew with what stands now", async () => {
    show();
    press(await theCard(), ADD);

    write = () => {
      stored = answerWith({
        cases: [
          missingGift({ codes: ["gift_error"], automatic: false, version: 2 }),
        ],
      });

      return refused(
        "stale",
        "This problem changed after you opened it. Nothing was added. Look at it again before you try once more.",
      );
    };

    press(await dialog(), "Add what’s missing");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Nothing was added");
    expect(alert.textContent).toContain("Look at it again");
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(alert);
    });
    await screen.findByText(/and that failed\.$/u);
    expect(document.activeElement).toBe(alert);

    write = added;
    press(await theCard(), ADD);
    expect(screen.queryByRole("alert")).toBeNull();
    press(await dialog(), "Add what’s missing");
    await said(DONE);
    const [first, second] = commands.map(({ body }) => body);
    expect(second?.expectedVersion).toBe(2);
    expect(second?.commandId).not.toBe(first?.commandId);
  });

  it.each<[string, () => void]>([
    ["Cancel", () => press(screen, "Cancel")],
    ["Escape", escape],
  ])("goes back to its button after %s", async (_, leave) => {
    show();
    const card = await theCard();
    press(card, ADD);
    await dialog();
    leave();
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(
        card.getByRole("button", { name: ADD }),
      );
    });
    expect(commands).toEqual([]);
  });

  it("isn't offered while the list can't be read again", async () => {
    show();
    const card = await theCard();
    expect(card.getByRole("button", { name: ADD })).toBeTruthy();
    read = () => Response.json({ error: "x" }, { status: 503 });
    press(screen, "Refresh");
    await expect(
      screen.findByText("Couldn’t refresh the account checks"),
    ).resolves.toBeTruthy();
    expect(card.queryByRole("button", { name: ADD })).toBeNull();
  });

  it("isn't offered while there is no connection", async () => {
    show();
    const card = await theCard();
    onlineManager.setOnline(false);
    press(screen, "Refresh");
    await expect(
      screen.findByText("Waiting for a connection."),
    ).resolves.toBeTruthy();
    expect(card.queryByRole("button", { name: ADD })).toBeNull();
  });
});

describe("the checks themselves", () => {
  it.each<[string, Partial<IntegrityScope>, string]>([
    ["nothing was found", { open: 0 }, "No problem was found."],
    ["one is open", { open: 1 }, "1 problem isn’t solved yet."],
    ["two are open", { open: 2 }, "2 problems aren’t solved yet."],
    [
      "there are too many for the list",
      { open: 100, more: 12 },
      "100 problems aren’t solved yet. 12 more were found. They come into the list when others are solved.",
    ],
    [
      "none was made yet",
      { state: "waiting", checkedAt: null, open: 0 },
      "Not checked yet. The first check starts by itself.",
    ],
    [
      "the last one failed",
      { state: "failed", open: 0 },
      "The last check couldn’t finish, so there may be more to find. Asym tries again by itself. If this stays, contact support.",
    ],
    [
      "none came for a day",
      { state: "late", open: 3 },
      "The last check was more than a day ago, so there may be more to find. Contact support. 3 problems aren’t solved yet.",
    ],
  ])("say how far they got when %s", async (_, change, words) => {
    stored = answerWith({ scopes: [{ ...usd, ...change }, yen], cases: [] });
    show();
    const facts = factsOf(await region("Last checks"));

    expect(Object.keys(facts)).toEqual([
      "Quiet Org Inc., USD",
      "Quiet Org Japan, JPY",
    ]);
    expect(facts["Quiet Org Inc., USD"]?.startsWith(words)).toBe(true);
    expect(facts["Quiet Org Inc., USD"]?.includes("Last checked")).toBe(
      change.checkedAt !== null,
    );
    expect(document.body.textContent).not.toMatch(PROHIBITED);
  });

  it("never let an empty list pass for a check that didn't finish", async () => {
    stored = answerWith({ scopes: [{ ...usd, open: 0 }], cases: [] });
    const view = show();
    await expect(
      screen.findByText("No problem is open."),
    ).resolves.toBeTruthy();
    view.unmount();
    client.clear();

    stored = answerWith({
      scopes: [
        { ...usd, open: 0 },
        { ...yen, open: 0, state: "failed" },
      ],
      cases: [],
    });
    show();
    await expect(
      screen.findByText(
        "No problem is in this list, but not every check is up to date. See Last checks.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("No problem is open.")).toBeNull();
  });

  it("begin with the start of Field Accounts", async () => {
    stored = answerWith({ scopes: [], cases: [] });
    show();
    await expect(
      screen.findByText(
        "Field Accounts haven’t started for any legal entity that you can see. The checks begin when they do.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("are read again on request, which starts no check", async () => {
    show();
    await theCard();
    expect(
      screen.getByText(/Refresh shows the latest result\. It doesn’t start/u),
    ).toBeTruthy();
    press(screen, "Refresh");
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(new Set(asked)).toEqual(new Set([`${ROUTE}?list=open`]));
    expect(commands).toEqual([]);
  });

  it("say when they can't be read at all", async () => {
    read = () => Response.json({ error: "x" }, { status: 503 });
    show();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The account checks couldn’t load");
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("a long list", () => {
  const NEXT = missingGift({
    id: "a2222222-2222-4222-8222-222222222222",
    gift: { ...JUNE_7, givenOn: "2027-06-03" },
  });

  it("goes on after its last problem, and moves to the first new one", async () => {
    stored = answerWith({ hasMore: true });
    read = (url) =>
      url.searchParams.has("before")
        ? Response.json(answerWith({ cases: [NEXT] }))
        : null;
    show();
    await theCard();
    const open = await region(OPEN);
    press(open, "Show more");

    const next = await open.findByRole("listitem", {
      name: "Gift of June 3, 2027, not counted in full",
    });

    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(open.getByRole("listitem", { name: MISSING })).toBeTruthy();
    expect(open.queryByRole("button", { name: "Show more" })).toBeNull();
    expect(asked).toEqual([
      `${ROUTE}?list=open`,
      `${ROUTE}?list=open&before=a1111111-1111-4111-8111-111111111111`,
    ]);
  });

  it("says when the rest couldn't be read, and keeps what it has", async () => {
    stored = answerWith({ hasMore: true });
    read = (url) =>
      url.searchParams.has("before")
        ? Response.json({ error: "x" }, { status: 503 })
        : null;
    show();
    const card = await theCard();
    const open = await region(OPEN);
    press(open, "Show more");
    await expect(
      open.findByText("More problems couldn’t load"),
    ).resolves.toBeTruthy();
    expect(card.getByRole("button", { name: ADD })).toBeTruthy();
    expect(open.getByRole("button", { name: "Show more" })).toBeTruthy();
  });
});

describe("an earlier problem", () => {
  const SOLVED = {
    state: "cleared",
    repairable: false,
    automatic: false,
    changedAt: "2027-07-04T09:00:00Z",
  } as const;

  it.each<[string, Partial<IntegrityCase>, string]>([
    [
      "Asym added it",
      { repairedBy: "asym" },
      "Asym added what was missing, and a later check confirmed it.",
    ],
    [
      "staff added it",
      { repairedBy: "staff" },
      "Your team added what was missing, and a later check confirmed it.",
    ],
    [
      "nobody had to",
      { repairedBy: null },
      "A later check found nothing wrong any more.",
    ],
    [
      "it only waits now",
      { codes: ["gift_waiting"] },
      "It isn’t in the accounts yet. It waits with other new gifts now, and Asym adds it by itself.",
    ],
    [
      "it is older than the start",
      { codes: ["gift_before_start"], repairedBy: "asym" },
      "Asym put this gift on the list for review. For a practice start, review Earlier gifts in Set up Field Accounts. If you can’t find it there, contact support.",
    ],
  ])(
    "is read on request, and says how it ended when %s",
    async (_, change, ending) => {
      earlier = answerWith({ cases: [missingGift({ ...change, ...SOLVED })] });
      show();
      await theCard();
      expect(asked).toEqual([`${ROUTE}?list=open`]);

      press(screen, EARLIER);
      const list = await region(EARLIER);

      const card = within(await list.findByRole("listitem", { name: MISSING }));

      expect(factsOf(card)).toEqual({
        "What it affected":
          "The support balance of Ana and Bo. Open the gift of June 7, 2027",
        "How it ended": ending,
        Found: expect.stringMatching(/^Jul 2, 2027/u) as unknown,
        Ended: expect.stringMatching(/^Jul 4, 2027/u) as unknown,
        Reference: "a1111111-1111-4111-8111-111111111111",
      });
      expect(card.queryByText(/isn’t in the accounts\.$/u)).toBeNull();
      expect(card.queryByRole("button")).toBeNull();
      expect(asked).toEqual([`${ROUTE}?list=open`, `${ROUTE}?list=cleared`]);
      expect(document.body.textContent).not.toMatch(PROHIBITED);
    },
  );

  it("may have concerned nothing but Asym's own notes", async () => {
    earlier = answerWith({
      cases: [ofTheBooks("figures_differ", { ...SOLVED, repairedBy: "asym" })],
    });
    show();
    await theCard();
    press(screen, EARLIER);
    const list = await region(EARLIER);

    const card = within(
      await list.findByRole("listitem", {
        name: "Difference in Asym’s own notes",
      }),
    );

    expect(factsOf(card)).toMatchObject({
      "What it affected": "Nothing in the accounts.",
      "How it ended":
        "Asym wrote its notes again, and a later check confirmed them.",
    });
  });

  it("is missing from a list that says so", async () => {
    show();
    await theCard();
    press(screen, EARLIER);
    await expect(
      screen.findByText("No problem has been solved yet."),
    ).resolves.toBeTruthy();
  });
});

describe("who may see the account checks", () => {
  it("answers as an unknown address, and asks for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() => show(["field_accounts.view"])).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(asked).toEqual([]);
  });

  it("answers as an unknown address when the server refuses", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    read = () => refused("not_found", "Account checks weren’t found.", 404);
    const caught = vi.fn<(error: Error) => void>();
    show(
      FINANCE,
      <Caught onError={caught}>
        <AccountChecksPage />
      </Caught>,
    );
    await waitFor(() =>
      expect(caught).toHaveBeenCalledWith(
        expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
      ),
    );
  });
});

describe("the way to the account checks", () => {
  it.each<[string, IntegrityScope[], string]>([
    [
      "how many problems are open",
      [
        { ...usd, open: 2 },
        { ...yen, open: 1 },
      ],
      "3 problems aren’t solved yet.",
    ],
    ["that none is open", [{ ...usd, open: 0 }], "No problem is open."],
    [
      "that a check is missing",
      [
        { ...usd, open: 0 },
        { ...yen, open: 0, state: "late" },
      ],
      "Not every check is up to date.",
    ],
  ])("is on the Field Accounts page, and says %s", async (_, scopes, words) => {
    stored = answerWith({ scopes, cases: [] });
    show(VIEWER, <FieldAccountsPage />);
    const way = await region("Account checks");
    expect(way.getByText(words)).toBeTruthy();
    expect(
      way
        .getByRole("link", { name: "See account checks" })
        .getAttribute("href"),
    ).toMatch(/\/field-accounts\/checks$/u);
  });

  it("stays, and says so, when the account checks couldn't be read", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    read = (url) =>
      url.pathname === ROUTE
        ? refused("unavailable", "The account checks couldn’t be read.", 500)
        : null;
    show(VIEWER, <FieldAccountsPage />);

    const way = await region("Account checks");

    expect(way.getByText("The account checks couldn’t load.")).toBeTruthy();
    expect(way.getByRole("link", { name: "See account checks" })).toBeTruthy();
  });

  it.each<[string, string[], number, () => Response]>([
    ["the right is missing", ["field_accounts.view"], 0, added],
    ["the server refuses", FINANCE, 1, () => refused("x", "x", 404)],
    [
      "nothing has started",
      FINANCE,
      1,
      () => Response.json(answerWith({ scopes: [], cases: [] })),
    ],
  ])("leaves no trace when %s", async (_, capabilities, reads, answer) => {
    read = (url) => (url.pathname === ROUTE ? answer() : null);
    show(capabilities, <FieldAccountsPage />);
    await screen.findByText("What a field account is");
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.body.textContent).not.toMatch(/account checks/iu);
    expect(asked.filter((address) => address.startsWith(ROUTE))).toHaveLength(
      reads,
    );
  });
});
