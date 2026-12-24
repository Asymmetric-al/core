// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import AccountingPage from "../../../../../apps/admin/app/(app)/accounting/page-client";
import { OPENING_PRIVACY } from "../../../../../apps/admin/app/(app)/accounting/opening-words";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ACCOUNTING_AUTHORITIES,
  BOOKS_OVERTAKEN,
  BOOKS_REFUSED,
  booksAnswersSchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  AccountingBooks,
  BooksAnswers,
  BooksPreparation,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type { AccountKind } from "../../../../../packages/api/src/admin/accounting/chart-answer";
import type { ChartEntry } from "../../../../../packages/api/src/admin/accounting/native-choices";
import type { OpeningReview } from "../../../../../packages/api/src/admin/accounting/opening-answer";
import type {
  OpeningLine,
  OpeningPackage,
} from "../../../../../packages/api/src/admin/accounting/opening-package";
import { openingPackageSchema } from "../../../../../packages/api/src/admin/accounting/opening-package";

import { ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const URL_OF = "/api/admin/accounting";
const GENERAL = "cccccccc-0000-4000-8000-000000000001";
const WELLS = "cccccccc-0000-4000-8000-000000000002";
const LETTER = "dddddddd-0000-4000-8000-000000000001";
const GIFT = "eeeeeeee-0000-4000-8000-000000000001";

const STATEMENTS = {
  none: {
    text: "These are all the balances this legal entity begins with.",
    sha256: "c".repeat(64),
  },
  exist: {
    text: "These are the closing balances of the old books.",
    sha256: "d".repeat(64),
  },
};

const ACCEPTANCE = "I looked at these balances and approve them.";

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

const kind = (
  accountRole: AccountKind["accountRole"],
  accountClass: AccountKind["accountClass"],
  starterNumber: string,
  starterName: string,
): AccountKind => ({
  accountRole,
  accountClass,
  normalSide: accountClass === "asset" ? "debit" : "credit",
  donorRestrictions: ["not_applicable"],
  several: false,
  starterNumber,
  starterName,
});

const KINDS = [
  kind("bank", "asset", "1000", "Bank account"),
  kind("payable", "liability", "2000", "Bills to pay"),
  kind("accrued_expense", "liability", "2100", "Accrued expenses"),
  kind("conditional_gift_liability", "liability", "2300", "Conditional gifts"),
  kind(
    "net_assets_without_donor_restrictions",
    "net_assets",
    "3000",
    "Net assets",
  ),
  kind(
    "net_assets_with_donor_restrictions",
    "net_assets",
    "3100",
    "Restricted net assets",
  ),
  kind("contribution_income", "revenue", "4000", "Contributions"),
];

const CHART: ChartEntry[] = KINDS.map(
  ({ accountRole, starterNumber, starterName }) => ({
    accountRole,
    number: starterNumber,
    name: starterName,
  }),
);

const line = (given: Partial<OpeningLine> = {}): OpeningLine => ({
  account: "1000",
  fundId: GENERAL,
  balance: 125_000,
  closingBalance: null,
  source: "Bank statement",
  reason: null,
  purpose: null,
  endsOn: null,
  perpetual: null,
  giftId: null,
  giftReference: null,
  fileId: null,
  ...given,
});

const BANK = line();

const RESERVES = line({
  account: "3000",
  balance: -125_000,
  source: "Worked out from the bank statement",
});

const ANSWERS: BooksAnswers = {
  outsideBooks: "none",
  basis: "accrual",
  currency: "usd",
  foreignItems: "none",
  fieldOffices: "none",
  fiscalYearFirstMonth: 1,
  openingDate: "2026-01-01",
  chart: CHART,
};

interface Kept {
  preparation: number;
  attested: boolean;
  answers: BooksAnswers & { openingPackage: OpeningPackage };
}

interface World {
  capabilities: string[];
  books: Partial<AccountingBooks>;
  review: Partial<OpeningReview>;
  versions: Kept[];
  write: "applied" | "lost" | "stored_then_lost" | Response;
  unread: boolean;
  uploads: { body: unknown; route: string }[];
  fileKeeping: Response | null;
}

const usual = (): World => ({
  capabilities: ["accounting.view", "accounting.manage_setup"],
  books: {},
  review: {},
  versions: [],
  write: "applied",
  unread: false,
  uploads: [],
  fileKeeping: null,
});

let world = usual();

const decisionSchema = z.looseObject({ reason: z.string() });

const decide =
  vi.fn<(action: string, body: z.infer<typeof decisionSchema>) => void>();

const keep = (
  openingPackage: Partial<OpeningPackage> = {},
  {
    attested = false,
    ...answers
  }: Partial<BooksAnswers> & { attested?: boolean } = {},
) => {
  world.versions.push({
    preparation: world.versions.length + 1,
    attested,
    answers: {
      ...ANSWERS,
      ...answers,
      openingPackage: {
        oldBooksAfterOpening: null,
        lines: [],
        ...openingPackage,
      },
    },
  });
};

const preparationOf = ({
  preparation,
  attested,
  answers,
}: Kept): BooksPreparation => {
  const { openingPackage: _package, ...others } = answers;

  return {
    preparation,
    path: "opening_package",
    attested,
    answers: others,
    attestation: STATEMENTS[answers.outsideBooks].text,
    acceptance: ACCEPTANCE,
    contentSha256: String(preparation).padStart(64, "0"),
    attestedAt: "2026-12-23T10:00:00Z",
    attestedByName: "Ada Finance",
    waitingFor: attested ? [] : ["package_unfinished", "attestation_missing"],
    decision: null,
  };
};

const latest = () => world.versions.at(-1);

const booksNow = (): AccountingBooks => {
  const now = latest();

  return {
    legalEntityId: ENTITY,
    state: "not_managed",
    kind: null,
    effectiveFrom: null,
    today: "2026-12-24",
    earlierActivity: [],
    refusal: null,
    canStart: true,
    attestation: { text: "It never kept books.", sha256: "a".repeat(64) },
    packageAttestations: STATEMENTS,
    preparations: now ? [preparationOf(now)] : [],
    ...world.books,
  };
};

const NAMES = new Map([
  [GENERAL, "General"],
  [WELLS, "Wells"],
]);

const reviewNow = (now: Kept): OpeningReview => {
  const { openingPackage, outsideBooks } = now.answers;

  const lines = openingPackage.lines.map((one, index) => {
    const entry = CHART.find(({ number }) => number === one.account);

    return {
      ...one,
      line: index + 1,
      accountRole: entry?.accountRole ?? null,
      accountName: entry?.name ?? null,
    };
  });

  const sum = (fundId: string, side: 1 | -1) =>
    lines
      .filter((one) => one.fundId === fundId)
      .reduce(
        (all, { balance }) => all + Math.max(side * (balance ?? 0), 0),
        0,
      );

  const versions = world.versions
    .map(({ preparation }) => ({
      preparation,
      version: preparation,
      savedAt: "2026-12-23T10:00:00Z",
      savedByName: preparation % 2 === 0 ? "Ben Finance" : "Ada Finance",
    }))
    .toReversed();

  return {
    legalEntityId: ENTITY,
    preparation: now.preparation,
    contentSha256: String(now.preparation).padStart(64, "0"),
    state: "open",
    attested: now.attested,
    savedAt: "2026-12-23T10:00:00Z",
    savedByName: "Ada Finance",
    outsideBooks,
    oldBooksAfterOpening: openingPackage.oldBooksAfterOpening,
    entryId: null,
    findings: [],
    lines,
    funds: [...new Set(lines.map(({ fundId }) => fundId))].flatMap((fundId) =>
      fundId === null
        ? []
        : [
            {
              fundId,
              fundName: NAMES.get(fundId) ?? null,
              debitAmount: sum(fundId, 1),
              creditAmount: sum(fundId, -1),
              closingBalance: null,
            },
          ],
    ),
    fundChoices: [...NAMES].map(([fundId, fundName]) => ({ fundId, fundName })),
    files: [],
    giftsBefore: [],
    version: now.preparation,
    versions,
    ...world.review,
  };
};

const bodyOf = (init: RequestInit) =>
  JSON.parse(z.string().parse(init.body)) as unknown;

const preparing = z.looseObject({
  answers: booksAnswersSchema.extend({ openingPackage: openingPackageSchema }),
  attested: z.boolean(),
  attestationSha256: z.string(),
  expectedPreparation: z.number(),
  commandId: z.uuid(),
});

const sent: z.infer<typeof preparing>[] = [];

const lastSent = () => {
  const body = sent.at(-1);

  if (body === undefined) {
    throw new Error("nothing was sent");
  }

  return body;
};

const lost = () => Promise.reject(new TypeError("Failed to fetch"));

function write(body: z.infer<typeof preparing>) {
  sent.push(body);

  if (world.write instanceof Response) {
    return Promise.resolve(world.write.clone());
  }

  if (world.write === "lost") {
    return lost();
  }

  world.versions.push({
    preparation: world.versions.length + 1,
    attested: body.attested,
    answers: body.answers,
  });

  return world.write === "stored_then_lost"
    ? lost()
    : Promise.resolve(
        Response.json({
          outcome: "applied",
          legalEntityId: ENTITY,
          preparation: world.versions.length,
        }),
      );
}

const unavailable = () => Response.json({ error: "No" }, { status: 503 });

const user = { id: "staff", email: "staff@example.test" };

function post(url: string, init: RequestInit) {
  if (url.startsWith(`${URL_OF}/books/opening/files`)) {
    const route = url.slice(`${URL_OF}/books/opening/`.length);
    world.uploads.push({ route, body: bodyOf(init) });

    if (route === "files") {
      return Response.json({
        fileId: LETTER,
        uploadUrl: "https://files.example.test/one",
      });
    }

    return route === "files/check"
      ? Response.json({ fileId: LETTER })
      : (world.fileKeeping?.clone() ??
          Response.json({
            outcome: "applied",
            legalEntityId: ENTITY,
            fileId: LETTER,
          }));
  }

  if (url === `${URL_OF}/books/prepare` || url === `${URL_OF}/books`) {
    const body = bodyOf(init);
    const parsed = preparing.safeParse(body);

    if (parsed.success) {
      return write(parsed.data);
    }

    throw new Error(JSON.stringify(parsed.error.issues));
  }

  decide(url, decisionSchema.parse(bodyOf(init)));

  return Response.json({
    outcome: "applied",
    legalEntityId: ENTITY,
    preparation: world.versions.length,
  });
}

let client: QueryClient;

function answer(url: string, init?: RequestInit) {
  if (url === "/api/auth/session") {
    return Response.json({ user });
  }

  if (init?.method === "PUT") {
    world.uploads.push({ route: url, body: init.body });

    return new Response(null, { status: 200 });
  }

  if (init?.method === "POST") {
    return post(url, init);
  }

  if (url === `${URL_OF}/policy`) {
    return Response.json({ state: "blocked", reason: "setup_not_started" });
  }

  if (url === `${URL_OF}/chart`) {
    return Response.json({
      state: "found",
      chart: { ...NO_BOOKS, kinds: KINDS },
    });
  }

  if (url === `${URL_OF}/books`) {
    return world.unread
      ? unavailable()
      : Response.json({ state: "found", books: booksNow() });
  }

  const now = latest();

  if (url.startsWith(`${URL_OF}/books/opening?`) && now) {
    return world.unread
      ? unavailable()
      : Response.json({ state: "found", review: reviewNow(now) });
  }

  return Response.json(doorway);
}

beforeEach(() => {
  world = usual();
  sent.length = 0;
  decide.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    async (url: string, init?: RequestInit) => await answer(url, init),
  );
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

async function section() {
  const view = render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "finance",
          capabilities: world.capabilities,
        })}
      >
        <AccountingPage />
      </MCProvider>
    </QueryClientProvider>,
  );

  const region = await view.findByRole("region", {
    name: "Where your books are kept",
  });

  await waitFor(() => {
    expect(region.getAttribute("aria-busy")).toBe("false");
  });

  return within(region);
}

type Section = Awaited<ReturnType<typeof section>>;

async function opening() {
  const view = await section();
  await view.findByRole("heading", { name: /^Balances on/u });
  await view.findByRole("heading", { name: "Accounts these books start with" });

  return view;
}

const click = (view: Section, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const choose = (view: Section, question: string, option: string) =>
  fireEvent.click(
    within(view.getByRole("radiogroup", { name: question })).getByRole(
      "radio",
      { name: option },
    ),
  );

async function pick(
  view: Section,
  label: RegExp | string,
  option: RegExp | string,
) {
  const trigger = view.getByRole("combobox", { name: label });

  await act(async () => {
    fireEvent.click(trigger);
  });

  const item = await waitFor(() =>
    within(document.body).getByRole("option", { name: option }),
  );

  await act(async () => {
    fireEvent.pointerDown(item);
    fireEvent.click(item);
    trigger.focus();
  });
}

const type = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

const amount = (view: Section, group: string, side: string, value: string) =>
  type(
    within(view.getByRole("group", { name: group })).getByRole("textbox", {
      name: side,
    }),
    value,
  );

const OPENS = "Opening balance in Asym";
const CLOSED = "Closing balance in the old books";
const REASON = "Why does it open with a different balance?";

const focused = (text: string | RegExp) =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toMatch(text);
  });

const givenFile = (field: HTMLElement, file: File) =>
  act(async () => {
    fireEvent.change(field, { target: { files: [file] } });
  });

const spreadsheet = (...rows: string[]) =>
  new File([rows.join("\r\n")], "balances.csv", { type: "text/csv" });

const COMPLETE = { lines: [BANK, RESERVES] };

describe("AL-3702: the way into an opening with its own balances", () => {
  it("offers it beside the opening at zero, and saves the answers with nothing in them yet", async () => {
    const view = await section();
    click(view, "Prepare opening balances");

    await view.findByRole("button", { name: "Save answers" });
    expect(view.queryByText("It never kept books.")).toBeNull();
    choose(view, "Does this legal entity already have books?", "Yes");
    expect(view.queryByText(BOOKS_REFUSED.existing_books)).toBeNull();
    choose(view, "Which accounting basis will the books use?", "Accrual");
    choose(view, "Which currency will the books use?", "U.S. dollars");
    choose(
      view,
      "Does it hold, owe or expect money in another currency?",
      "No",
    );
    choose(view, "Does it have field offices?", "No field offices");
    await pick(view, /month/iu, "January");
    choose(view, "On which day should the books open?", "January 1, 2026");
    click(view, "Save answers");

    await view.findByRole("heading", { name: /^Balances on/u });
    expect(lastSent()).toMatchObject({
      expectedPreparation: 0,
      attested: false,
      attestationSha256: STATEMENTS.exist.sha256,
      answers: {
        outsideBooks: "exist",
        openingPackage: { oldBooksAfterOpening: null, lines: [] },
      },
    });
    expect(view.getByText("No balances yet.")).toBeTruthy();
  });

  it("isn't offered to a person who can only look, nor for books Core already holds", async () => {
    world.capabilities = ["accounting.view"];
    const looking = await section();
    expect(looking.getByText("Not managed in Asym")).toBeTruthy();
    expect(
      looking.queryByRole("button", { name: "Prepare opening balances" }),
    ).toBeNull();
    cleanup();

    world = usual();
    world.books = { earlierActivity: ["books"], refusal: "earlier_activity" };
    const other = await section();
    expect(other.getByText(BOOKS_REFUSED.earlier_activity)).toBeTruthy();
    expect(
      other.queryByRole("button", { name: "Prepare opening balances" }),
    ).toBeNull();
  });
});

describe("AL-3702: the lines of an opening", () => {
  it("saves a line that isn't complete, as a new version that nobody has stated anything about", async () => {
    keep();
    const view = await opening();
    click(view, "Add a line");
    expect(view.getByText(new RegExp(OPENING_PRIVACY, "u"))).toBeTruthy();
    await pick(view, "Account", "1000 Bank account");
    await pick(view, "Fund", "General");
    amount(view, OPENS, "Debit", "1,250.00");
    click(view, "Save line");

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent()).toMatchObject({
      attested: false,
      expectedPreparation: 1,
      attestationSha256: STATEMENTS.none.sha256,
    });
    expect(lastSent().answers.openingPackage.lines).toEqual([
      line({ source: null }),
    ]);
    await focused(/^Line 1 1000 Bank account$/u);
    expect(view.getAllByText("$1,250.00 debit").length).toBeGreaterThan(0);
  });

  it("offers no account that starts at zero, and none that only takes bills from their own records", async () => {
    keep();
    const view = await opening();
    click(view, "Add a line");
    await act(async () => {
      fireEvent.click(view.getByRole("combobox", { name: "Account" }));
    });
    expect(
      within(document.body)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "1000 Bank account",
      "2100 Accrued expenses",
      "2300 Conditional gifts",
      "3000 Net assets",
      "3100 Restricted net assets",
    ]);
  });

  it("asks a restricted line for its purpose and end, and keeps each in its own place", async () => {
    keep();
    world.review = {
      files: [
        {
          fileId: LETTER,
          shows: "donor_terms",
          label: "Letter of the trust",
          keptAt: "2026-12-23T10:00:00Z",
          keptByName: null,
        },
      ],
    };
    const view = await opening();
    click(view, "Add a line");
    expect(
      view.queryByRole("radiogroup", {
        name: "How long does the restriction last?",
      }),
    ).toBeNull();
    await pick(view, "Account", "3100 Restricted net assets");
    await pick(view, "Fund", "Wells");
    amount(view, OPENS, "Credit", "900");
    type(
      view.getByRole("textbox", {
        name: "What did donors restrict this money to?",
      }),
      "Two  wells\nin the north",
    );
    choose(view, "How long does the restriction last?", "Until a date");
    click(view, "Save line");
    expect(sent).toHaveLength(0);
    expect(
      view.getAllByText("Enter the last day of the restriction.").length,
    ).toBeGreaterThan(0);
    type(view.getByLabelText("Last day"), "2027-12-31");
    await pick(
      view,
      "Which file proves this restriction?",
      /Letter of the trust/u,
    );
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines).toEqual([
      line({
        account: "3100",
        fundId: WELLS,
        balance: -90_000,
        source: null,
        purpose: "Two wells in the north",
        endsOn: "2027-12-31",
        perpetual: false,
        fileId: LETTER,
      }),
    ]);
    await focused(/Restricted net assets$/u);
    expect(
      view.getByText(/For: Two wells in the north/u).textContent,
    ).toContain("until December 31, 2027");
    expect(
      view.getByText(
        "Shown by: Letter of the trust (The terms the donors accepted)",
      ),
    ).toBeTruthy();
  });

  it("names a gift in Asym by its page's address, and another one in words, never both", async () => {
    keep();
    const view = await opening();
    click(view, "Add a line");
    await pick(view, "Account", "2300 Conditional gifts");
    await pick(view, "Fund", "Wells");
    amount(view, OPENS, "Credit", "500");
    choose(
      view,
      "Is the gift this is about in Asym?",
      "No, it’s only in our own records",
    );
    expect(view.getByText(/Don’t write who gave it\./u)).toBeTruthy();
    type(
      view.getByRole("textbox", { name: "How your records name this gift" }),
      "Letter 14",
    );
    choose(
      view,
      "Is the gift this is about in Asym?",
      "Yes, it’s in Contributions",
    );

    const address = view.getByRole("textbox", {
      name: "Address of the gift’s page",
    });

    type(address, "Letter 14");
    click(view, "Save line");
    expect(sent).toHaveLength(0);
    type(address, `https://asym.example.test/contributions/${GIFT}?tab=1`);
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines[0]).toMatchObject({
      giftId: GIFT,
      giftReference: null,
    });

    const link = await view.findByRole("link", {
      name: "Open the gift of line 1",
    });

    expect(link.getAttribute("href")).toBe(`/contributions/${GIFT}`);
  });

  it("lets the opening follow the old books, and asks why when it doesn't", async () => {
    keep({}, { outsideBooks: "exist" });
    const view = await opening();
    click(view, "Add a line");
    await pick(view, "Account", "1000 Bank account");
    await pick(view, "Fund", "General");
    amount(view, CLOSED, "Debit", "1200.50");
    expect(view.queryByRole("textbox", { name: REASON })).toBeNull();
    expect(
      view.queryByRole("textbox", {
        name: "Where does this figure come from?",
      }),
    ).toBeNull();
    amount(view, OPENS, "Debit", "1250");
    type(view.getByRole("textbox", { name: REASON }), "Found a deposit");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines).toEqual([
      line({
        closingBalance: 120_050,
        source: null,
        reason: "Found a deposit",
      }),
    ]);
    await view.findByRole("heading", { name: "Against your old books" });
    expect(
      view.getByText(
        /Line 1, 1000 Bank account: closed at \$1,200\.50 debit, opens at \$1,250\.00 debit\. Why: Found a deposit/u,
      ),
    ).toBeTruthy();
  });

  it("refuses an amount on both sides before it sends anything", async () => {
    keep();
    const view = await opening();
    click(view, "Add a line");
    amount(view, OPENS, "Debit", "10");
    amount(view, OPENS, "Credit", "10");
    click(view, "Save line");
    expect(
      view.getAllByText(/as a debit or as a credit/u).length,
    ).toBeGreaterThan(0);
    expect(sent).toHaveLength(0);
  });

  it("changes one line and removes another, and leaves the rest as they are", async () => {
    keep({ lines: [BANK, RESERVES, line({ fundId: WELLS })] });
    const view = await opening();
    click(view, "Change line 2");
    amount(view, OPENS, "Credit", "1000");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines).toEqual([
      BANK,
      { ...RESERVES, balance: -100_000 },
      line({ fundId: WELLS }),
    ]);
    await focused(/^Line 2/u);
    click(view, "Remove line 1");
    expect(view.getByText("Remove line 1 from the opening?")).toBeTruthy();
    click(view, "Remove line");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(lastSent().answers.openingPackage.lines).toEqual([
      { ...RESERVES, balance: -100_000 },
      line({ fundId: WELLS }),
    ]);
    expect(lastSent().expectedPreparation).toBe(2);
    await focused(/^Balances on/u);
  });

  it("puts a person who thinks better of it back where they were", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Remove line 2");
    click(view, "Keep it");
    await focused(/^Line 2/u);
    click(view, "Add a line");
    click(view, "Cancel");
    await focused(/^Balances on/u);
    expect(sent).toHaveLength(0);
  });
});

describe("AL-3702: what an opening still misses", () => {
  it("lists it above, says it at the line and in the fund, and offers nothing to make it equal", async () => {
    keep({ lines: [BANK, line({ account: "3100", balance: -100_000 })] });
    world.review = {
      findings: [
        { reason: "evidence_missing", line: 2, fundId: null, amount: null },
        {
          reason: "fund_unbalanced",
          line: null,
          fundId: GENERAL,
          amount: 25_000,
        },
      ],
    };
    const view = await opening();
    expect(view.getByText("2 things are still missing")).toBeTruthy();

    const link = view.getByRole("link", {
      name: "Line 2: Choose the file that proves this restriction.",
    });

    fireEvent.click(link);
    await focused(/^Line 2/u);
    expect(
      view.getByText("Choose the file that proves this restriction."),
    ).toBeTruthy();
    expect(
      view.getByRole("link", {
        name: "General: Debits and credits must be equal within this fund. Debits are $250.00 more than credits.",
      }),
    ).toBeTruthy();
    expect(
      view.getAllByText("Debits are $250.00 more than credits.").length,
    ).toBeGreaterThan(1);
    expect(
      view
        .getAllByRole("button")
        .map((button) => button.textContent)
        .filter((words) => /equal|balance it|fix|difference/iu.test(words)),
    ).toEqual([]);
    expect(view.queryByRole("heading", { name: "Your statement" })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Approve and start" }),
    ).toBeNull();
  });

  it("shows the gifts from before the opening, by fund, and says it adds none", async () => {
    keep(COMPLETE);
    world.review = {
      giftsBefore: [
        { fundId: WELLS, fundName: "Wells", gifts: 3, amount: 45_000 },
        {
          fundId: "cccccccc-0000-4000-8000-000000000009",
          fundName: null,
          gifts: 1,
          amount: 500,
        },
      ],
    };
    const view = await opening();

    const list = within(
      view.getByRole("list", {
        name: "Gifts Asym holds from before the opening",
      }),
    );

    expect(
      list.getAllByRole("listitem").map((item) => item.textContent),
    ).toEqual([
      "Wells3 gifts, $450.00",
      "A fund without a name here1 gift, $5.00",
    ]);
    expect(view.getByText(/Asym doesn’t add these for you/u)).toBeTruthy();
  });

  it("asks whether the old books hold anything after the opening, and stands by a yes", async () => {
    keep(COMPLETE, { outsideBooks: "exist" });
    world.review = {
      findings: [
        {
          reason: "old_books_not_answered",
          line: null,
          fundId: null,
          amount: null,
        },
      ],
    };
    const view = await opening();

    const QUESTION =
      "Do the old books hold anything dated on or after the opening?";

    click(view, "Save answer");
    expect(sent).toHaveLength(0);
    choose(view, QUESTION, "Yes, they do");
    world.review = {
      findings: [
        {
          reason: "old_books_not_closed",
          line: null,
          fundId: null,
          amount: null,
        },
      ],
    };
    click(view, "Save answer");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage).toEqual({
      oldBooksAfterOpening: "exist",
      lines: COMPLETE.lines,
    });

    const said = await view.findAllByText(
      "The old books still hold something dated on or after the opening. Close them at that date first.",
    );

    expect(said.length).toBeGreaterThan(1);
    await focused("Your old books");
  });
});

describe("AL-3702: many balances at once", () => {
  const HEADINGS = "Account,Fund,Debit,Credit,Source";

  it("reads a spreadsheet, says what it read, and saves it in one version", async () => {
    keep();
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    await givenFile(
      view.getByLabelText("Your spreadsheet"),
      spreadsheet(
        HEADINGS,
        "1000,General,1250.00,,Bank statement",
        "3000,General,,1250.00,Worked out from the bank statement",
      ),
    );
    await view.findByText("2 lines read. Debits and credits are equal.");
    click(view, "Save these lines");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines).toEqual([BANK, RESERVES]);
    await focused(/^Balances on/u);
  });

  it("names the rows it can't read, and brings in none of them", async () => {
    keep();
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    await givenFile(
      view.getByLabelText("Your spreadsheet"),
      spreadsheet(
        HEADINGS,
        "1000,General,1250.00,,Bank statement",
        "3000,Nowhere,,1250.00,",
      ),
    );
    await view.findByText("No line was brought in yet");
    expect(view.getByText(/^Row 3:/u)).toBeTruthy();
    click(view, "Save these lines");
    expect(sent).toHaveLength(0);
  });

  it("asks whether new lines come in place of the ones here, and never decides that itself", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    await givenFile(
      view.getByLabelText("Your spreadsheet"),
      spreadsheet(HEADINGS, "1000,Wells,10,,Count"),
    );
    await view.findByText(/^1 line read\./u);
    click(view, "Save these lines");
    expect(sent).toHaveLength(0);
    expect(view.getByText("Choose an answer.")).toBeTruthy();
    choose(
      view,
      "What should happen with these lines?",
      "Add them to the lines here now",
    );
    click(view, "Save these lines");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines).toEqual([
      BANK,
      RESERVES,
      line({ fundId: WELLS, balance: 1000, source: "Count" }),
    ]);
  });
});

describe("AL-3702: the files that show a balance", () => {
  const letter = () =>
    new File(["%PDF-1.7"], "letter.pdf", { type: "application/pdf" });

  async function filled() {
    keep();
    const view = await opening();
    click(view, "Add a file");
    await givenFile(view.getByLabelText("File"), letter());
    choose(view, "What does it show?", "The terms the donors accepted");
    type(view.getByRole("textbox", { name: "Name" }), " Letter  of the trust ");

    return view;
  }

  it("uploads it, has it checked, and keeps it with what it shows", async () => {
    const view = await filled();
    click(view, "Add file");
    await waitFor(() => expect(world.uploads).toHaveLength(4));
    expect(world.uploads.map(({ route }) => route)).toEqual([
      "files",
      "https://files.example.test/one",
      "files/check",
      "files/keep",
    ]);
    expect(world.uploads[3]?.body).toEqual({
      legalEntityId: ENTITY,
      fileId: LETTER,
      shows: "donor_terms",
      label: "Letter of the trust",
    });
    await focused("Files that show your balances");
    expect(sent).toHaveLength(0);
  });

  it("doesn't upload the file again when only the keeping failed", async () => {
    world.fileKeeping = Response.json({ error: "No" }, { status: 503 });
    const view = await filled();
    world.fileKeeping = Response.json({ error: "No" }, { status: 503 });
    click(view, "Add file");
    await view.findByText("The file wasn’t added");
    world.fileKeeping = null;
    click(view, "Add file");
    await waitFor(() => expect(world.uploads).toHaveLength(5));
    expect(world.uploads.at(-1)?.route).toBe("files/keep");
    expect(world.uploads.filter(({ route }) => route === "files")).toHaveLength(
      1,
    );
  });

  it("says what is missing before it uploads anything", async () => {
    keep();
    const view = await opening();
    click(view, "Add a file");
    click(view, "Add file");
    expect(view.getByText("This file can’t be added yet")).toBeTruthy();
    expect(view.getAllByText("Choose a file.").length).toBeGreaterThan(0);
    expect(world.uploads).toHaveLength(0);
  });

  it("shows a person who can only look the names, and no way to open or add one", async () => {
    keep(COMPLETE);
    world.capabilities = ["accounting.view"];
    world.review = {
      files: [
        {
          fileId: LETTER,
          shows: "unpaid_bills",
          label: "Bills of December",
          keptAt: "2026-12-23T10:00:00Z",
          keptByName: "Ada Finance",
        },
      ],
    };
    const view = await opening();
    expect(view.getByText("Bills of December")).toBeTruthy();
    expect(view.getByText(/^A list of unpaid bills\. Added/u)).toBeTruthy();
    expect(
      view.queryAllByRole("button").map((button) => button.textContent),
    ).toEqual([]);
  });
});

describe("AL-3702: stating and approving an opening", () => {
  it("asks for the statement once nothing is missing, and saves it as its own version", async () => {
    keep(COMPLETE);
    const view = await opening();
    expect(view.getByText("These opening balances are complete")).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Approve and start" }),
    ).toBeNull();
    click(view, "Save statement");
    expect(view.getByText(BOOKS_REFUSED.attestation_missing)).toBeTruthy();
    expect(sent).toHaveLength(0);
    fireEvent.click(view.getByRole("checkbox", { name: STATEMENTS.none.text }));
    click(view, "Save statement");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent()).toMatchObject({
      attested: true,
      expectedPreparation: 1,
      attestationSha256: STATEMENTS.none.sha256,
      answers: { openingPackage: { lines: COMPLETE.lines } },
    });
    await view.findByRole("button", { name: "Approve and start" });
    expect(view.queryByRole("heading", { name: "Your statement" })).toBeNull();
  });

  it("lets the statement lapse with the next change", async () => {
    keep(COMPLETE, { attested: true });
    const view = await opening();
    expect(
      view.getByRole("button", { name: "Approve and start" }),
    ).toBeTruthy();
    click(view, "Remove line 2");
    click(view, "Remove line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().attested).toBe(false);
    await waitFor(() => {
      expect(
        view.queryByRole("button", { name: "Approve and start" }),
      ).toBeNull();
    });
  });

  it("shows the whole opening by fund and in total to the approver, and approves that version", async () => {
    keep(COMPLETE, { attested: true });
    const view = await opening();

    const table = view.getByRole("table", {
      name: "The opening balances of each fund, and in total",
    });

    expect(
      within(table)
        .getAllByRole("row")
        .map((row) => row.textContent),
    ).toEqual([
      "FundDebitCredit",
      "General$1,250.00$1,250.00",
      "Total$1,250.00$1,250.00",
    ]);
    click(view, "Approve and start");
    type(
      view.getByRole("textbox", { name: "Why are you starting them?" }),
      "Our board agreed.",
    );
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    click(view, "Approve and start");
    await waitFor(() => expect(decide).toHaveBeenCalledOnce());
    expect(decide.mock.calls[0]?.[1]).toMatchObject({
      legalEntityId: ENTITY,
      preparation: 1,
      contentSha256: "1".padStart(64, "0"),
      accepted: true,
      reason: "Our board agreed.",
    });
  });

  it("changes the answers and keeps every line", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change these answers");

    choose(view, "On which day should the books open?", "January 1, 2027");
    click(view, "Save answers");
    await waitFor(() => expect(sent).toHaveLength(1));

    expect(lastSent()).toMatchObject({
      attested: false,
      expectedPreparation: 1,
      answers: {
        openingDate: "2027-01-01",
        openingPackage: { lines: COMPLETE.lines },
      },
    });
    await focused("What was prepared");
  });

  it("shows who saved the last version and the ones before it, so a colleague can go on", async () => {
    keep();
    keep(COMPLETE);
    const view = await opening();
    expect(view.getByText(/^Version 2, saved/u).textContent).toContain(
      "by Ben Finance. A colleague can go on from here.",
    );
    expect(view.getByText(/^Version 1,/u).textContent).toContain("Ada Finance");
    click(view, "Change line 1");
    amount(view, OPENS, "Debit", "1");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().expectedPreparation).toBe(2);
  });
});

describe("AL-3702: a change to an opening that didn't end well", () => {
  async function changing() {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change line 1");
    amount(view, OPENS, "Debit", "2000");

    return view;
  }

  it("keeps what the person typed when a colleague was faster, and says so", async () => {
    const view = await changing();
    world.write = Response.json(
      { error: BOOKS_OVERTAKEN, code: "stale" },
      { status: 409 },
    );
    keep({ lines: [BANK] });
    click(view, "Save line");
    await view.findByText("Your change wasn’t saved");
    expect(view.getByText(BOOKS_OVERTAKEN)).toBeTruthy();
  });

  it("finds its own change after a lost answer, and doesn't call it lost", async () => {
    const view = await changing();
    world.write = "stored_then_lost";
    click(view, "Save line");
    await view.findByText("Your change was saved");
    expect(view.queryByText("Your change isn’t confirmed")).toBeNull();
    expect(view.queryByRole("button", { name: "Save line" })).toBeNull();
    expect(view.getAllByText("$2,000.00 debit").length).toBeGreaterThan(0);
  });

  it("keeps what the person typed after a lost answer, when it finds that the earlier version was saved", async () => {
    const view = await changing();
    world.write = "stored_then_lost";
    world.unread = true;
    click(view, "Save line");
    await view.findByText("Your change isn’t confirmed");
    amount(view, OPENS, "Debit", "3000");
    world.unread = false;

    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "accounting"] }),
    );

    await view.findByText(/^That was your earlier version\./u);

    expect(
      within(view.getByRole("group", { name: OPENS }))
        .getByRole("textbox", { name: "Debit" })
        .getAttribute("value"),
    ).toBe("3000");
    expect(sent).toHaveLength(1);
  });

  it("sends the same request again after an answer that never came", async () => {
    const view = await changing();
    world.write = "lost";
    click(view, "Save line");
    await view.findByText("Your change isn’t confirmed");
    world.write = "applied";
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]?.commandId).toBe(sent[1]?.commandId);
  });

  it("doesn't show the old balances as current when the change was saved but the page couldn't reload", async () => {
    const view = await changing();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        world.unread = true;
      }

      return await answer(url, init);
    });
    click(view, "Save line");
    await view.findByText("These balances may be out of date");
    expect(sent).toHaveLength(1);
    world.unread = false;
    fireEvent.click(
      within(
        view
          .getByText("These balances may be out of date")
          .closest("[data-slot=alert]") ?? document.body,
      ).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() => {
      expect(view.getAllByText("$2,000.00 debit").length).toBeGreaterThan(0);
    });
  });
});
