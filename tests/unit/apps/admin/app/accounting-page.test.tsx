// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { NOTICE } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import AccountingPage from "../../../../../apps/admin/app/(app)/accounting/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ACCOUNTING_AUTHORITIES,
  accountingSourceSchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  AccountingBooks,
  AccountingSource,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type { BankEvidence } from "../../../../../packages/api/src/admin/accounting/bank-answer";
import type { Payouts } from "../../../../../packages/api/src/admin/accounting/payouts-answer";

import { HELD_BOOKS } from "./accounting-book-check-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const URL = "/api/admin/accounting";

type Statuses = Partial<Record<AccountingSource["source"], string>>;

const sourcesWith = (given: Statuses = {}) =>
  accountingSourceSchema.shape.source.options.map((source) => ({
    source,
    status: given[source] ?? "not_recorded",
  }));

function found(started = false, statuses: Statuses = {}) {
  return {
    state: "found",
    doorway: {
      view: "ready_for_accounting",
      legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
      setup: started
        ? { status: "started", revision: 1, startedAt: "2026-12-22T10:00:00Z" }
        : { status: "not_started", revision: 0, startedAt: null },
      freshness: { observedAt: "2026-12-22T10:05:00Z", basis: "projection" },
      authorities: ACCOUNTING_AUTHORITIES,
      sources: sourcesWith(statuses),
    },
  };
}

const bankWith = (accounts: BankEvidence["accounts"]) =>
  Response.json({
    state: "found",
    evidence: {
      legalEntityId: ENTITY,
      today: "2026-12-22",
      accounts,
      statements: [],
      observations: [],
      hasMore: false,
      filesCanBeAdded: false,
    } satisfies BankEvidence,
  });

const READING: Payouts["readings"][number] = {
  livemode: false,
  lastCompleteAt: "2026-12-22T09:00:00Z",
  completeUntil: "2026-12-22T08:55:00Z",
  failure: null,
};

const payoutsWith = (readings: Payouts["readings"]) =>
  Response.json({
    state: "found",
    payouts: {
      legalEntityId: ENTITY,
      readings,
      payouts: [],
      hasMore: false,
    } satisfies Payouts,
  });

const keptInAsym: AccountingBooks = {
  legalEntityId: ENTITY,
  state: "native",
  kind: "core_ledger",
  effectiveFrom: "2027-01-01",
  today: "2026-12-24",
  earlierActivity: [],
  refusal: null,
  canStart: false,
  attestation: { text: "I confirm these answers.", sha256: "a".repeat(64) },
  packageAttestations: {
    none: { text: "These are all its balances.", sha256: "c".repeat(64) },
    exist: { text: "The old books are closed.", sha256: "d".repeat(64) },
  },
  preparations: [],
};

const answers = {
  capabilities: ["accounting.view", "accounting.manage_setup"],
  read: () => Promise.resolve(Response.json(found())),
  policy: () =>
    Promise.resolve(
      Response.json({ state: "blocked", reason: "setup_not_started" }),
    ),
  books: () =>
    Promise.resolve(
      Response.json({ state: "blocked", reason: "setup_not_started" }),
    ),
  bookCheck: () =>
    Promise.resolve(
      Response.json({ state: "blocked", reason: "setup_not_started" }),
    ),
  bank: () => Promise.resolve(bankWith([])),
  payouts: () => Promise.resolve(payoutsWith([])),
  write: () =>
    Promise.resolve(
      Response.json({
        outcome: "applied",
        legalEntityId: ENTITY,
        revision: 1,
        startedAt: "2026-12-22T10:00:00Z",
      }),
    ),
};

const requests = vi.fn<(url: string, init?: RequestInit) => void>();

const refused = (status: number, error: string, code?: string) => () =>
  Promise.resolve(Response.json({ error, code }, { status }));

let client: QueryClient;
const usual = { ...answers };

beforeEach(() => {
  Object.assign(answers, usual);
  requests.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

configure({ asyncUtilTimeout: 10_000 });

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show() {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    if (url === `${URL}/policy`) {
      return await answers.policy();
    }

    if (url === `${URL}/book-check`) {
      return await answers.bookCheck();
    }

    if (url.startsWith(`${URL}/bank?`)) {
      return await answers.bank();
    }

    if (url.startsWith(`${URL}/payouts?`)) {
      return await answers.payouts();
    }

    requests(url, init);

    if (url === `${URL}/books`) {
      return await answers.books();
    }

    return init?.method === "POST"
      ? await answers.write()
      : await answers.read();
  });

  const initialState = createMCBootstrapState({
    userId: user.id,
    tenantId: "11111111-1111-4111-8111-111111111111",
    email: user.email,
    role: "finance",
    capabilities: answers.capabilities,
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider initialState={initialState}>
        <AccountingPage />
      </MCProvider>
    </QueryClientProvider>,
  );
}

const sent = () =>
  requests.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([, init]) =>
      z
        .strictObject({
          expectedRevision: z.number(),
          commandId: z.uuid(),
          legalEntityId: z.string(),
        })
        .parse(JSON.parse(z.string().parse(init?.body))),
    );

describe("AL-1041: the Accounting page", () => {
  it("opens on Ready for Accounting, names the one legal entity and offers no entity choice", async () => {
    const view = show();
    expect(
      view.getByRole("heading", { level: 1, name: "Accounting" }),
    ).toBeTruthy();
    await expect(
      view.findByRole("heading", {
        level: 2,
        name: "Ready for Accounting",
      }),
    ).resolves.toBeTruthy();
    expect(view.getByText("Quiet Org Inc.")).toBeTruthy();
    expect(view.queryByRole("combobox")).toBeNull();
    expect(view.queryByRole("radiogroup")).toBeNull();
    expect(
      view.queryByRole("link", { name: "Open reconciliations" }),
    ).toBeNull();
    expect(requests.mock.calls.map(([url]) => url)).toEqual([URL]);
  });

  it("shows five separate records, each with its state in words", async () => {
    const view = show();
    const list = await view.findByRole("list", { name: "Accounting records" });
    await within(list).findByRole("listitem", { name: "Bank: Not set up yet" });
    await within(list).findByRole("listitem", {
      name: "Payment processor: Not read yet",
    });
    expect(
      within(list).getByRole("link", { name: "Payouts" }).getAttribute("href"),
    ).toBe("/accounting/settlements");

    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual([
      "Gifts in Asym: Not checked here yet",
      "Payment processor: Not read yet",
      "Bank: Not set up yet",
      "Asym releases: Not available yet",
      "Books: Not managed in Asym",
    ]);
  });

  it.each([
    [
      "Set up",
      () =>
        Promise.resolve(
          bankWith([
            {
              bankAccountId: "bbbbbbbb-0000-4000-8000-00000000000a",
              label: "Operating",
              last4: "4821",
              currency: "usd",
            },
          ]),
        ),
    ],
    ["Couldn’t check", refused(500, "x")],
  ])("says %s for the bank as its own answer shows", async (words, bank) => {
    answers.bank = bank;
    const view = show();
    await expect(
      view.findByRole("listitem", { name: `Bank: ${words}` }),
    ).resolves.toBeTruthy();
  });

  it.each([
    [
      "Read by Asym",
      () =>
        Promise.resolve(payoutsWith([READING, { ...READING, livemode: true }])),
    ],
    [
      "Only test payments read",
      () => Promise.resolve(payoutsWith([{ ...READING, livemode: false }])),
    ],
    [
      "Not all read yet",
      () =>
        Promise.resolve(
          payoutsWith([
            { ...READING, lastCompleteAt: null, completeUntil: null },
          ]),
        ),
    ],
    [
      "Last reading not complete",
      () =>
        Promise.resolve(
          payoutsWith([READING, { ...READING, failure: "access_lost" }]),
        ),
    ],
    ["Couldn’t check", refused(500, "x")],
  ])(
    "says %s for the payment processor as its own answer shows",
    async (words, payouts) => {
      answers.payouts = payouts;
      const view = show();
      await expect(
        view.findByRole("listitem", { name: `Payment processor: ${words}` }),
      ).resolves.toBeTruthy();
    },
  );

  it("stops showing the last payment processor status when access is refused", async () => {
    answers.payouts = () => Promise.resolve(payoutsWith([READING]));
    const view = show();
    await view.findByRole("listitem", {
      name: "Payment processor: Only test payments read",
    });

    answers.payouts = refused(403, "No");
    await act(async () => {
      await client.refetchQueries();
    });

    await expect(
      view.findByRole("listitem", {
        name: "Payment processor: Couldn’t check",
      }),
    ).resolves.toBeTruthy();
  });

  it.each([false, true])(
    "claims nothing is reconciled, exported, synced or ready (setup started: %s)",
    async (started) => {
      answers.read = () => Promise.resolve(Response.json(found(started)));
      const view = show();
      await view.findByText("Nothing is ready for accounting yet");
      const text = view.container.textContent ?? "";
      expect(text).not.toMatch(
        /\b(reconciled|exported|synced|up to date|connected|complete|all clear|\$0|100%)\b/i,
      );
    },
  );

  it.each([
    ["with the right", ["accounting.view", "accounting.confirm_policy"], 1],
    ["without it", ["accounting.view"], 0],
  ])(
    "asks for the rules for gifts once setup started, and lets people %s confirm them",
    async (_who, capabilities, buttons) => {
      const policy = vi.fn(() =>
        Promise.resolve(
          Response.json({
            state: "found",
            setup: {
              legalEntityId: ENTITY,
              version: 0,
              proposed: {
                rulesVersion: 2,
                choices: {
                  refunds: "within_contribution_income",
                  lostDisputes: "within_contribution_income",
                },
                events: [],
                notCovered: [],
                acceptance: "We confirm.",
                contentSha256: "a".repeat(64),
              },
              versions: [],
              costFunds: [],
            },
          }),
        ),
      );

      Object.assign(answers, { capabilities, policy });
      const before = show();
      await before.findByText("Nothing is ready for accounting yet");
      expect(policy).not.toHaveBeenCalled();
      before.unmount();
      client.clear();
      answers.read = () => Promise.resolve(Response.json(found(true)));
      const view = show();
      await view.findByText("Not confirmed yet");
      expect(
        view.queryAllByRole("button", { name: "Confirm rules" }),
      ).toHaveLength(buttons);
    },
  );

  it("says that released gifts are posted when the books are kept in Asym", async () => {
    answers.read = () => Promise.resolve(Response.json(found(true)));
    answers.books = () =>
      Promise.resolve(Response.json({ state: "found", books: keptInAsym }));
    const view = show();
    const list = await view.findByRole("list", { name: "Accounting records" });

    const row = await within(list).findByRole("listitem", {
      name: "Asym releases: Listed above",
    });

    expect(
      view
        .getByRole("link", { name: "Open reconciliations" })
        .getAttribute("href"),
    ).toBe("/accounting/reconciliation");
    expect(row.textContent).toContain(
      "Gifts your team released and posted to your books.",
    );
    expect(view.container.textContent).not.toMatch(/n’t posted/u);
  });

  it("shows the check of held books first, because nothing else opens them", async () => {
    answers.read = () => Promise.resolve(Response.json(found(true)));
    answers.bookCheck = () =>
      Promise.resolve(Response.json({ state: "found", check: HELD_BOOKS }));
    const view = show();
    await view.findByText(NOTICE);
    expect(view.getByRole("button", { name: "Check the books" })).toBeTruthy();
    expect(view.getAllByRole("heading", { level: 2 })[0]?.textContent).toBe(
      "Check these books",
    );
  });

  it("says when it was checked and that it is a summary", async () => {
    const view = show();
    const checked = await view.findByText(/^Checked/);
    expect(checked.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-12-22T10:05:00Z",
    );
    expect(
      view.getByText(/This page is a summary, not the accounting record/),
    ).toBeTruthy();
  });

  it("starts setup for the entity it showed, then moves focus to the heading and shows the next step", async () => {
    const view = show();
    const button = await view.findByRole("button", { name: "Start setup" });
    answers.read = () => Promise.resolve(Response.json(found(true)));
    fireEvent.click(button);
    await view.findByText(/the rules for your gifts are below/u);
    expect(sent()).toMatchObject([
      { expectedRevision: 0, legalEntityId: ENTITY },
    ]);
    expect(view.queryByRole("button", { name: "Start setup" })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("heading", { level: 2, name: "Ready for Accounting" }),
      ),
    );
  });

  it("shows a confirmed start even when the page cannot be read again", async () => {
    const view = show();
    const button = await view.findByRole("button", { name: "Start setup" });
    answers.read = refused(503, "x");
    fireEvent.click(button);
    await expect(view.findByText("Couldn’t refresh")).resolves.toBeTruthy();
    expect(view.getByText(/the rules for your gifts are below/u)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Start setup" })).toBeNull();
  });

  it("repeats the same command after an answer it could not read", async () => {
    answers.write = refused(503, "Accounting setup couldn’t be confirmed.");
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Start setup" }));
    await expect(
      view.findByText("Setup isn’t confirmed"),
    ).resolves.toBeTruthy();
    fireEvent.click(await view.findByRole("button", { name: "Start setup" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    const [first, second] = sent();
    expect(second?.commandId).toBe(first?.commandId);
  });

  it("says setup was already started when somebody else was first, and keeps keyboard focus", async () => {
    answers.write = refused(409, "Accounting setup changed.", "stale");
    const view = show();
    const button = await view.findByRole("button", { name: "Start setup" });
    answers.read = () => Promise.resolve(Response.json(found(true)));
    button.focus();
    fireEvent.click(button);
    await expect(
      view.findByText("This page now shows the latest."),
    ).resolves.toBeTruthy();
    expect(view.getByText("Setup was already started")).toBeTruthy();
    expect(view.queryByText("Setup didn’t start")).toBeNull();
    expect(view.queryByRole("button", { name: "Start setup" })).toBeNull();
    expect(document.activeElement).toBe(
      view.getByRole("heading", { level: 2, name: "Ready for Accounting" }),
    );
  });

  it("keeps keyboard focus when an unconfirmed start turns out to be saved", async () => {
    answers.write = refused(503, "Accounting setup couldn’t be confirmed.");
    const view = show();
    const button = await view.findByRole("button", { name: "Start setup" });
    answers.read = () => Promise.resolve(Response.json(found(true)));
    button.focus();
    fireEvent.click(button);
    await view.findByText(/^Setup started/);
    expect(view.queryByText("Setup isn’t confirmed")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("heading", { level: 2, name: "Ready for Accounting" }),
      ),
    );
  });

  it("links the gifts row to Contributions", async () => {
    const view = show();
    const link = await view.findByRole("link", { name: "Contributions" });
    expect(link.getAttribute("href")).toMatch(/\/contributions$/);
  });

  it("shows why setup was refused and reads the page again", async () => {
    answers.write = refused(409, "Accounting works with one legal entity.");
    const view = show();
    fireEvent.click(await view.findByRole("button", { name: "Start setup" }));
    await expect(
      view.findByText("Accounting works with one legal entity."),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(
        requests.mock.calls.filter(([, init]) => init?.method !== "POST"),
      ).toHaveLength(2),
    );
  });

  it("offers no start to staff who can only view", async () => {
    answers.capabilities = ["accounting.view"];
    const view = show();
    await view.findByText("Nothing is ready for accounting yet");
    expect(view.queryByRole("button", { name: "Start setup" })).toBeNull();
    expect(view.getByText(/Ask an administrator/)).toBeTruthy();
  });

  it("asks nothing and shows no access without the capability", async () => {
    answers.capabilities = ["admin.reports.view"];
    const view = show();
    expect(view.getByText("No access to Accounting")).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(requests).not.toHaveBeenCalled();
  });

  it.each([403, 404])(
    "shows the same no-access note when the server answers %s",
    async (status) => {
      answers.read = refused(status, "x");
      const view = show();
      await expect(
        view.findByText("No access to Accounting"),
      ).resolves.toBeTruthy();
    },
  );

  it.each([
    ["legal_entity_missing", "No legal entity yet"],
    ["multi_entity_not_ready", "One legal entity only for now"],
  ])("explains %s without offering setup", async (reason, title) => {
    answers.read = () =>
      Promise.resolve(Response.json({ state: "blocked", reason }));
    const view = show();
    await expect(view.findByText(title)).resolves.toBeTruthy();
    expect(view.queryByRole("button", { name: "Start setup" })).toBeNull();
    expect(view.queryByRole("list")).toBeNull();
  });

  it("says it could not load, and loads again on request", async () => {
    answers.read = refused(503, "x");
    const view = show();
    await expect(
      view.findByText("Accounting couldn’t load"),
    ).resolves.toBeTruthy();
    answers.read = usual.read;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await expect(
      view.findByText("Nothing is ready for accounting yet"),
    ).resolves.toBeTruthy();
  });

  it("keeps the last reading with its time when a refresh fails, and says so", async () => {
    const view = show();
    await view.findByText("Nothing is ready for accounting yet");
    answers.read = refused(503, "x");
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await expect(view.findByText("Couldn’t refresh")).resolves.toBeTruthy();
    expect(view.getByText(/^Checked/)).toBeTruthy();
  });
});

describe("AL-1042: what accounting can use", () => {
  const list = async (view: ReturnType<typeof show>) =>
    await view.findByRole("list", { name: "What accounting can use" });

  it("lists four plain names, none ready, and says that Asym acts next and what to do until then", async () => {
    const view = show();
    const items = within(await list(view)).getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Gifts: Not ready",
      "Donor credit changes: Not ready",
      "Check and cash deposits: Not ready",
      "Expenses and reimbursements: Not ready",
    ]);

    const [gifts, ...others] = items;
    expect(gifts?.textContent).toContain(
      "Asym checks new organizations within a few hours. There’s nothing for your team to do. Contact Asym if you still see this tomorrow.",
    );
    expect(others).toHaveLength(3);

    for (const item of others) {
      expect(item.textContent).toContain(
        "Asym has to connect these to accounting first.",
      );
    }

    expect(
      view.getByText(
        "There’s nothing for your team to turn on. Until these are ready, keep your books the way you do today.",
      ),
    ).toBeTruthy();
  });

  it.each([
    ["disabled", "Turned off for now. Asym has to turn it back on."],
    [
      "contract_unsupported",
      "Accounting can’t read these records yet. Asym has to update them.",
    ],
    [
      "entity_not_attributed",
      "These records don’t name your legal entity yet. Asym has to add it.",
    ],
    [
      "evidence_stale",
      "The last check is out of date. Asym has to check again.",
    ],
  ])(
    "explains %s in ordinary words and keeps the ready ones in view",
    async (status, words) => {
      answers.read = () =>
        Promise.resolve(
          Response.json(
            found(true, {
              posted_contributions: "ready",
              expense_handoffs: status,
            }),
          ),
        );
      const view = show();
      const items = within(await list(view));
      expect(
        items.getByRole("listitem", { name: "Gifts: Ready" }).textContent,
      ).toContain("Accounting can use these records.");
      expect(
        items.getByRole("listitem", {
          name: "Expenses and reimbursements: Not ready",
        }).textContent,
      ).toContain(words);
    },
  );

  it.each([
    [
      "evidence_stale",
      "Asym’s check of your gifts is out of date. Asym runs it again by itself. Contact Asym if you still see this tomorrow.",
    ],
    [
      "disabled",
      "Asym stopped releases here because of how your gifts are recorded, so that your books stay right. Asym has to put it right. Your gifts and receipts go on as usual. Contact Asym if you still see this tomorrow.",
    ],
  ])(
    "says for gifts that are %s who acts, and leaves the other names as they were",
    async (status, words) => {
      answers.read = () =>
        Promise.resolve(
          Response.json(
            found(true, {
              posted_contributions: status,
              credit_adjustments: status,
            }),
          ),
        );
      const view = show();
      const items = within(await list(view));
      expect(
        items.getByRole("listitem", { name: "Gifts: Not ready" }).textContent,
      ).toContain(words);
      expect(
        items.getByRole("listitem", { name: "Donor credit changes: Not ready" })
          .textContent,
      ).not.toContain("your gifts");
    },
  );

  it("does not call a family ready when accounting can use only some of its records", async () => {
    answers.read = () =>
      Promise.resolve(
        Response.json(
          found(true, {
            posted_contributions: "ready",
            credit_adjustments: "ready",
            deposit_groups: "ready",
            expense_handoffs: "partly_ready",
          }),
        ),
      );
    const view = show();

    const item = within(await list(view)).getByRole("listitem", {
      name: "Expenses and reimbursements: Partly connected",
    });

    expect(item.textContent).toContain(
      "Accounting can use some of these records. Asym has to connect the rest first.",
    );
    expect(item.textContent).not.toMatch(/ready/iu);
    expect(view.getByText(/nothing for your team to turn on/u)).toBeTruthy();
  });

  it.each(["ready", "partly_ready"])(
    "does not say that nothing is ready when gifts are %s",
    async (status) => {
      answers.read = () =>
        Promise.resolve(
          Response.json(found(true, { posted_contributions: status })),
        );
      const view = show();
      await expect(
        view.findByText("Accounting setup has started"),
      ).resolves.toBeTruthy();
      expect(
        view.queryByText("Nothing is ready for accounting yet"),
      ).toBeNull();
    },
  );

  it("has nothing left to explain when all four are ready", async () => {
    answers.read = () =>
      Promise.resolve(
        Response.json(
          found(true, {
            posted_contributions: "ready",
            credit_adjustments: "ready",
            deposit_groups: "ready",
            expense_handoffs: "ready",
          }),
        ),
      );
    const view = show();
    expect(
      within(await list(view)).getAllByRole("listitem", { name: /: Ready$/u }),
    ).toHaveLength(4);
    expect(view.queryByText(/nothing for your team to turn on/u)).toBeNull();
  });

  it("shows no internal name, version or phase, and no control", async () => {
    const view = show();
    const items = await list(view);
    expect(view.container.textContent).not.toMatch(
      /phase|contract|version|not_recorded|deposit_groups|handoff|family|QuickBooks|Xero/iu,
    );
    expect(within(items).queryByRole("button")).toBeNull();
    expect(within(items).queryByRole("switch")).toBeNull();
  });
});
