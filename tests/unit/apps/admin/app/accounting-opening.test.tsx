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
import type { FundMapping } from "../../../../../packages/api/src/admin/accounting/mapping-answer";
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
const MISSIONARY = "b0000000-0000-4000-8000-000000000001";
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
  kind("other_asset", "asset", "1400", "Other assets"),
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
  dateAlone: null,
  perpetual: null,
  giftId: null,
  giftReference: null,
  fileId: null,
  ...given,
});

const earlierLine = ({ dateAlone: _answer, ...earlier }: OpeningLine) =>
  earlier;

const BANK = line();

const RESERVES = line({
  account: "3000",
  balance: -125_000,
  source: "Worked out from the bank statement",
});

const UNTIL = line({
  account: "3100",
  fundId: WELLS,
  balance: -90_000,
  purpose: "Two wells",
  endsOn: "2027-12-31",
  perpetual: false,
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
  fileStarting: Response | null;
  fileKeeping: Response | null;
  fileKeptThenLost: boolean;
  mapping: FundMapping | null;
  mappedReview?: Partial<OpeningReview>;
}

const usual = (): World => ({
  capabilities: ["accounting.view", "accounting.manage_setup"],
  books: {},
  review: {},
  versions: [],
  write: "applied",
  unread: false,
  uploads: [],
  fileStarting: null,
  fileKeeping: null,
  fileKeptThenLost: false,
  mapping: null,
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
  const { chart, openingPackage, outsideBooks } = now.answers;

  const lines = openingPackage.lines.map((one, index) => {
    const entry = chart.find(({ number }) => number === one.account);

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
    filesCanBeAdded: true,
    giftsBefore: [],
    openDisputes: [],
    atTheProcessor: null,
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
      return (
        world.fileStarting?.clone() ??
        Response.json({
          fileId: LETTER,
          uploadUrl: "https://files.example.test/one",
        })
      );
    }

    if (route === "files/keep" && world.fileKeptThenLost) {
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

      throw new TypeError("Failed to fetch");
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

  if (url === `${URL_OF}/mapping` && world.mapping) {
    expect(bodyOf(init)).toMatchObject({
      legalEntityId: ENTITY,
      expectedVersion: 0,
      changes: [{ missionaryId: MISSIONARY, fundId: WELLS }],
    });
    world.mapping = {
      ...world.mapping,
      version: 1,
      missionaries: world.mapping.missionaries.map((missionary) => ({
        ...missionary,
        fundId: WELLS,
        needs: null,
      })),
    };
    world.review = world.mappedReview ?? world.review;

    return Response.json({
      outcome: "applied",
      legalEntityId: ENTITY,
      version: 1,
      effectiveFrom: "2026-12-24T10:00:00Z",
    });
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

  if (url === `${URL_OF}/mapping` && world.mapping) {
    return Response.json({ state: "found", mapping: world.mapping });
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
const DAY_ENDS_IT = "Is the money free as soon as that day has passed?";
const SPENT_TOO = "No, it must also be spent on that purpose";

const typedDebit = (view: Section) =>
  within(view.getByRole("group", { name: OPENS }))
    .getByRole("textbox", { name: "Debit" })
    .getAttribute("value");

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

const NOBODY_OWES = "Why does nobody owe you this?";

const COMPLETE = { lines: [BANK, RESERVES] };

const reload = () =>
  act(async () => {
    await client.invalidateQueries({ queryKey: ["admin", "accounting"] });
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  });

const colleagueSaves = async (...saved: Parameters<typeof keep>) => {
  keep(...saved);
  await reload();
};

const linesSent = () => lastSent().answers.openingPackage.lines;

const finding = (
  reason: OpeningReview["findings"][number]["reason"],
  given: Partial<OpeningReview["findings"][number]> = {},
): OpeningReview["findings"][number] => ({
  reason,
  line: null,
  fundId: null,
  amount: null,
  reference: null,
  ...given,
});

const slowly = () => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const response = await answer(url, init);

    if (init?.method === "POST") {
      await promise;
    }

    return response;
  });

  return async () => {
    await act(async () => {
      resolve(undefined);
      await promise;
    });
    await waitFor(() => expect(sent).toHaveLength(1));
    await reload();
  };
};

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

  it("doesn't call an opening its own when the answer got lost, because a colleague's may have the same answers", async () => {
    const view = await section();
    click(view, "Prepare opening balances");
    await view.findByRole("button", { name: "Save answers" });
    choose(view, "Does this legal entity already have books?", "Yes");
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
    world.write = "stored_then_lost";
    click(view, "Save answers");
    await view.findByRole("heading", { name: /^Balances on/u });
    expect(view.getByText("Preparation not confirmed")).toBeTruthy();
  });

  it("prepares and goes on while a company still keeps the books, and knows that there are other books", async () => {
    world.books = {
      state: "external",
      kind: "xero",
      refusal: "external_books_current",
      earlierActivity: ["books"],
    };
    const view = await section();
    click(view, "Prepare opening balances");
    await view.findByRole("button", { name: "Save answers" });
    choose(view, "Which accounting basis will the books use?", "Accrual");
    choose(view, "Which currency will the books use?", "U.S. dollars");
    choose(
      view,
      "Does it hold, owe or expect money in another currency?",
      "No",
    );
    choose(view, "Does it have field offices?", "No field offices");
    await pick(view, /month/iu, "January");
    choose(view, "On which day should the books open?", "January 1, 2027");
    click(view, "Save answers");

    await view.findByRole("heading", { name: /^Balances on/u });
    expect(lastSent()).toMatchObject({ answers: { outsideBooks: "exist" } });
    expect(view.getByText("Kept in Xero")).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Abandon preparation" }),
    ).toBeTruthy();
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

  it("moves to the new line also when the page shows it only later", async () => {
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      draw(0);

      return 0;
    });
    keep();
    const view = await opening();
    click(view, "Add a line");
    await pick(view, "Account", "1000 Bank account");
    click(view, "Save line");
    await focused(/^Line 1 1000 Bank account$/u);
    expect(sent).toHaveLength(1);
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
      "1400 Other assets",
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
    expect(view.queryByRole("radiogroup", { name: DAY_ENDS_IT })).toBeNull();
    choose(view, "How long does the restriction last?", "Until a date");
    choose(view, DAY_ENDS_IT, SPENT_TOO);
    click(view, "Save line");
    expect(sent).toHaveLength(0);
    expect(
      view.getAllByText("Enter the last day of the restriction.").length,
    ).toBeGreaterThan(0);
    expect(view.getByLabelText("Last day").hasAttribute("required")).toBe(true);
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
        dateAlone: false,
        perpetual: false,
        fileId: LETTER,
      }),
    ]);
    await focused(/Restricted net assets$/u);
    expect(view.getByText(/For: Two wells in the north/u).textContent).toBe(
      "For: Two wells in the north, until it’s spent and December 31, 2027 has passed",
    );
    expect(
      view.getByText(
        "Shown by: Letter of the trust (The terms the donors accepted)",
      ),
    ).toBeTruthy();
  });

  it("keeps an omitted date answer absent when editing an earlier line", async () => {
    const earlier = earlierLine(UNTIL);
    keep({ lines: [earlier] });
    const view = await opening();
    expect(view.getByText(/^For: Two wells/u).textContent).toBe(
      "For: Two wells, with December 31, 2027 as its last day",
    );
    click(view, "Change line 1");
    expect(
      within(view.getByRole("radiogroup", { name: DAY_ENDS_IT })).queryByRole(
        "radio",
        { checked: true },
      ),
    ).toBeNull();
    type(view.getByLabelText("Last day"), "2028-01-01");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toStrictEqual([{ ...earlier, endsOn: "2028-01-01" }]);
  });

  it("asks an earlier line what its last day does, and keeps the day", async () => {
    keep({ lines: [UNTIL] });
    world.review = {
      findings: [finding("date_effect_missing", { line: 1 })],
    };
    const view = await opening();
    expect(
      view.getAllByText(
        "Say whether the money is free as soon as its last day has passed.",
      ).length,
    ).toBeGreaterThan(0);
    expect(view.getByText(/^For: Two wells/u).textContent).toBe(
      "For: Two wells, with December 31, 2027 as its last day",
    );
    click(view, "Change line 1");
    expect(
      within(view.getByRole("radiogroup", { name: DAY_ENDS_IT })).queryByRole(
        "radio",
        { checked: true },
      ),
    ).toBeNull();
    choose(view, DAY_ENDS_IT, "Yes, even if it isn’t spent on that purpose");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines).toEqual([
      { ...UNTIL, dateAlone: true },
    ]);
  });

  it("takes what a dispute took above its gift on a line for other assets, and asks why for one of 0.00", async () => {
    keep();
    const view = await opening();
    click(view, "Add a line");
    await pick(view, "Account", "1400 Other assets");
    await pick(view, "Fund", "Wells");
    amount(view, OPENS, "Debit", "0");
    expect(view.queryByRole("textbox", { name: NOBODY_OWES })).toBeNull();
    choose(
      view,
      "Is this what a dispute took above its gift?",
      "Yes, and the gift is in Contributions",
    );
    type(
      view.getByRole("textbox", { name: "Address of the gift’s page" }),
      `https://asym.example.test/contributions/${GIFT}`,
    );
    type(view.getByRole("textbox", { name: NOBODY_OWES }), "We paid it.");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines[0]).toMatchObject({
      account: "1400",
      balance: 0,
      reason: "We paid it.",
      giftId: GIFT,
      giftReference: null,
    });
    await expect(
      view.findByText("Why nothing is owed: We paid it."),
    ).resolves.toBeTruthy();
  });

  it("asks no gift and no reason of another asset that has nothing to do with a dispute", async () => {
    keep({
      lines: [
        line({
          account: "1400",
          balance: 0,
          giftId: GIFT,
          reason: "We paid it.",
        }),
      ],
    });
    const view = await opening();
    click(view, "Change line 1");
    choose(view, "Is this what a dispute took above its gift?", "No");
    expect(view.queryByRole("textbox", { name: NOBODY_OWES })).toBeNull();
    amount(view, OPENS, "Debit", "12");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines[0]).toMatchObject({
      balance: 1200,
      reason: null,
      giftId: null,
      giftReference: null,
    });
  });

  it("forgets what the last day does when the restriction has none", async () => {
    keep({ lines: [{ ...UNTIL, dateAlone: true }] });
    const view = await opening();
    click(view, "Change line 1");
    choose(
      view,
      "How long does the restriction last?",
      "Until it’s spent on that purpose",
    );
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers.openingPackage.lines).toEqual([
      { ...UNTIL, endsOn: null },
    ]);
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

  it("forgets a reason that is too long once the balances are equal again", async () => {
    keep(
      { lines: [line({ closingBalance: 125_000 })] },
      { outsideBooks: "exist" },
    );
    const view = await opening();
    click(view, "Change line 1");
    amount(view, OPENS, "Debit", "10");
    type(view.getByRole("textbox", { name: REASON }), "x".repeat(501));
    click(view, "Save line");
    expect(sent).toHaveLength(0);
    amount(view, OPENS, "Debit", "1250.00");
    expect(view.queryByRole("textbox", { name: REASON })).toBeNull();
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()[0]?.reason).toBeNull();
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
        finding("evidence_missing", { line: 2 }),
        finding("fund_takes_no_restricted_money", { line: 2, fundId: GENERAL }),
        finding("fund_unbalanced", { fundId: GENERAL, amount: 25_000 }),
      ],
    };
    const view = await opening();
    expect(view.getByText("3 things are still missing")).toBeTruthy();
    expect(
      view.getByRole("link", {
        name: "Line 2: General holds what donors pay in fees, so it takes no restricted money.",
      }),
    ).toBeTruthy();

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
        { fundId: null, fundName: null, gifts: 2, amount: 4000 },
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
      "Given directly to workers2 gifts, $40.00",
    ]);
    expect(
      view.getByText(/Asym doesn’t add these gifts for you/u),
    ).toBeTruthy();
  });

  describe("what the payment provider held", () => {
    const PROVIDER = "What your payment provider held";

    const CLEARING = {
      accountRole: "processor_clearing",
      number: "1100",
      name: "Payment processor",
    } as const;

    const TRANSIT = {
      accountRole: "payout_in_transit",
      number: "1110",
      name: "Payouts on their way",
    } as const;

    const chart = [...CHART, CLEARING, TRANSIT];

    const HELD = {
      state: "read",
      amount: 4700,
      undecided: 0,
      onItsWay: 3000,
      payouts: 1,
    } as const;

    const shown = async () => {
      const view = await opening();
      const provider = view.getByRole("region", { name: PROVIDER });

      return {
        items: within(provider)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
        text: provider.textContent,
      };
    };

    it("compares the provider’s records with the lines, and changes nothing", async () => {
      keep(
        {
          lines: [
            BANK,
            line({ account: "1100", balance: 4000 }),
            line({ account: "1110", balance: 1000 }),
            line({ account: "1110", fundId: WELLS, balance: 2000 }),
          ],
        },
        { chart },
      );
      world.review = { atTheProcessor: HELD };
      const { items, text } = await shown();
      expect(items).toEqual([
        "Not paid out yet$47.00Your lines on 1100 Payment processor add up to $40.00 debit.",
        "On its way to your bank, 1 payout$30.00Your lines on 1110 Payouts on their way say the same.",
      ]);
      expect(text).toContain("Asym doesn’t change your lines.");
      expect(text).not.toContain("still being decided");
    });

    it("doesn’t confirm a matching balance while a line has no amount", async () => {
      keep(
        {
          lines: [
            line({ account: "1100", balance: 4700 }),
            line({ account: "1100", fundId: WELLS, balance: null }),
          ],
        },
        { chart },
      );
      world.review = { atTheProcessor: HELD };
      const { text } = await shown();
      expect(text).toContain(
        "A line on 1100 Payment processor has no amount yet.",
      );
      expect(text).not.toContain("say the same");
    });

    it("shows no provider figures for an earlier review without that evidence", async () => {
      keep(COMPLETE, { chart });
      world.review = { atTheProcessor: undefined };
      const view = await opening();
      expect(view.queryByRole("region", { name: PROVIDER })).toBeNull();
    });

    it("says when a line is missing, and what to leave out", async () => {
      keep(COMPLETE, { chart });
      world.review = {
        atTheProcessor: { ...HELD, undecided: 4920, onItsWay: 0, payouts: 0 },
      };
      const { items, text } = await shown();
      expect(items).toEqual([
        "Not paid out yet$47.00No line uses 1100 Payment processor yet.",
        "On its way to your bank, 0 payouts$0.00No line uses 1110 Payouts on their way, and none is needed.",
      ]);
      expect(text).toContain(
        "Another $49.20 was still being decided, such as a bank debit. It counts as a gift on the day it succeeds, so leave it out.",
      );
    });

    it("keeps the known amount when the bank date of one payout is unclear", async () => {
      keep(COMPLETE, { chart });
      world.review = {
        atTheProcessor: {
          state: "payout_arrival_unclear",
          amount: 4700,
          undecided: 0,
          unclearPayouts: 1,
        },
      };
      const { items, text } = await shown();
      expect(items).toEqual([
        "Not paid out yet$47.00No line uses 1100 Payment processor yet.",
      ]);
      expect(text).toContain(
        "Asym can’t tell whether 1 payout reached your bank before your books opened.",
      );
      expect(text).toContain(
        "Check the deposit date on your bank statement against your opening balances.",
      );
      expect(text).not.toContain("hasn’t read");
    });

    it("says that it hasn’t read the provider’s records so far, and shows no amount", async () => {
      keep(COMPLETE, { chart });
      world.review = { atTheProcessor: { state: "not_read" } };
      const view = await opening();
      const provider = view.getByRole("region", { name: PROVIDER });
      expect(provider.textContent).toContain(
        "Asym hasn’t read the provider’s records up to the opening date yet.",
      );
      expect(within(provider).queryByRole("list")).toBeNull();
    });

    it("shows nothing without an account at a payment provider", async () => {
      keep(COMPLETE, { chart });
      const view = await opening();
      expect(view.queryByRole("region", { name: PROVIDER })).toBeNull();
    });
  });

  it("asks whether the old books hold anything after the opening, and stands by a yes", async () => {
    keep(COMPLETE, { outsideBooks: "exist" });
    world.review = {
      findings: [finding("old_books_not_answered")],
    };
    const view = await opening();

    const QUESTION =
      "Do the old books hold anything dated on or after the opening?";

    click(view, "Save answer");
    expect(sent).toHaveLength(0);
    choose(view, QUESTION, "Yes, they do");
    world.review = {
      findings: [finding("old_books_not_closed")],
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
    expect(lastSent().answers.openingPackage.lines).toStrictEqual([
      earlierLine(BANK),
      earlierLine(RESERVES),
    ]);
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
    await focused(/These can’t be saved yet/u);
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
      earlierLine(line({ fundId: WELLS, balance: 1000, source: "Count" })),
    ]);
  });
});

describe("AL-3702: a spreadsheet that is still being read", () => {
  const HEADINGS = "Account,Fund,Debit,Credit,Source";

  function reading(name: string, row: string) {
    const { promise, resolve } = Promise.withResolvers<ArrayBuffer>();
    const file = new File([], name, { type: "text/csv" });
    const bytes = new TextEncoder().encode(`${HEADINGS}\r\n${row}`);

    Object.defineProperty(file, "arrayBuffer", { value: () => promise });

    return {
      file,
      arrives: () =>
        act(async () => {
          resolve(bytes.buffer);
          await promise;
        }),
    };
  }

  it("doesn't save the lines of the file before it", async () => {
    keep();
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    const field = view.getByLabelText("Your spreadsheet");
    const next = reading("next.csv", "1000,Wells,20,,Count");
    await givenFile(field, spreadsheet(HEADINGS, "1000,Wells,10,,Count"));
    await view.findByText(/^1 line read\./u);
    await givenFile(field, next.file);
    expect(view.queryByText(/line read\./u)).toBeNull();
    click(view, "Save these lines");
    expect(sent).toHaveLength(0);
    await next.arrives();
    click(view, "Save these lines");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()[0]?.balance).toBe(2000);
  });

  it("ignores the older file when it is read last", async () => {
    keep();
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    const field = view.getByLabelText("Your spreadsheet");
    const older = reading("older.csv", "1000,Wells,10,,Count");
    const newer = reading("newer.csv", "1000,Wells,20,,Count");
    await givenFile(field, older.file);
    await givenFile(field, newer.file);
    await newer.arrives();
    await older.arrives();
    click(view, "Save these lines");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()[0]?.balance).toBe(2000);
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

describe("AL-2437: the files of an opening while none can be added", () => {
  const CLOSED_FILES =
    "Files can’t be added yet. Asym can’t scan files for viruses yet, so this stays closed until it can.";

  const HAS_TO_WAIT =
    "Files can’t be added yet, so what needs a file that isn’t here has to wait.";

  const NOT_SCANNED = "Files are type checked, not scanned for viruses.";

  const kept = {
    fileId: LETTER,
    shows: "donor_terms",
    label: "Letter of the trust",
    keptAt: "2026-12-23T10:00:00Z",
    keptByName: null,
  } satisfies OpeningReview["files"][number];

  it("offers no way to add one and says why", async () => {
    keep();
    world.review = { filesCanBeAdded: false };
    const view = await opening();

    const files = within(
      view.getByRole("region", { name: "Files that show your balances" }),
    );

    expect(files.getByText(CLOSED_FILES)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Add a file" })).toBeNull();
    expect(view.getByRole("button", { name: "Add a line" })).toBeTruthy();
  });

  it("still gives out a file that is here, and says that it wasn't scanned", async () => {
    keep();
    world.review = { filesCanBeAdded: false, files: [kept] };
    const view = await opening();
    expect(
      view.getByRole("button", { name: "Download file Letter of the trust" }),
    ).toBeTruthy();
    expect(view.getByText(NOT_SCANNED)).toBeTruthy();
  });

  it("says at a restricted line and above that the file has to wait, and sends nobody to a button that isn't there", async () => {
    keep({ lines: [BANK, line({ account: "3100", balance: -125_000 })] });
    world.review = {
      filesCanBeAdded: false,
      findings: [finding("evidence_missing", { line: 2 })],
    };
    const view = await opening();
    const above = view.getByText("1 thing is still missing").parentElement;
    expect(above?.textContent).toContain(HAS_TO_WAIT);
    expect(view.getAllByText(HAS_TO_WAIT)).toHaveLength(2);

    click(view, "Change line 2");
    expect(
      view.getByRole("combobox", {
        name: "Which file proves this restriction?",
      }),
    ).toHaveProperty("disabled", false);
    expect(view.queryByText(/You add files under/u)).toBeNull();
    expect(
      view.getByText(
        "Files can’t be added yet. You can save this line now, and choose its file once that opens.",
      ),
    ).toBeTruthy();
  });

  it("points at a line to the files that are here already", async () => {
    keep({ lines: [BANK, line({ account: "3100", balance: -125_000 })] });
    world.review = {
      filesCanBeAdded: false,
      files: [kept],
      findings: [finding("evidence_missing", { line: 2 })],
    };
    const view = await opening();
    click(view, "Change line 2");
    expect(
      view.getByText(
        "New files can’t be added yet. Choose one that is here, or save this line now and choose its file once that opens.",
      ),
    ).toBeTruthy();
  });

  it("says so for a list of unpaid bills, and not for what needs no file", async () => {
    keep(COMPLETE);
    world.review = {
      filesCanBeAdded: false,
      findings: [finding("source_missing", { line: 1 })],
    };
    const other = await opening();
    expect(other.queryByText(HAS_TO_WAIT)).toBeNull();
    cleanup();

    world.review = {
      filesCanBeAdded: false,
      findings: [finding("bills_missing", { line: 1 })],
    };
    const bills = await opening();
    expect(bills.getAllByText(HAS_TO_WAIT)).toHaveLength(2);
  });

  it("says why when the server takes no files any more", async () => {
    keep();
    const view = await opening();
    click(view, "Add a file");
    await givenFile(
      view.getByLabelText("File"),
      new File(["%PDF-1.7"], "letter.pdf", { type: "application/pdf" }),
    );
    choose(view, "What does it show?", "The terms the donors accepted");
    type(view.getByRole("textbox", { name: "Name" }), "Letter");
    world.fileStarting = Response.json(
      { code: "file_uploads_closed", error: CLOSED_FILES },
      { status: 409, headers: { "x-asym-route-refusal": "1" } },
    );
    click(view, "Add file");
    await view.findByText("The file wasn’t added");
    expect(view.getByText(CLOSED_FILES)).toBeTruthy();
    expect(world.uploads.map(({ route }) => route)).toEqual(["files"]);
  });

  it("says at the field and above the list that files are type checked, not scanned, once they can be added", async () => {
    keep();
    world.review = {
      files: [kept],
      findings: [finding("evidence_missing", { line: 1 })],
    };
    const view = await opening();
    expect(view.queryByText(CLOSED_FILES)).toBeNull();
    expect(view.queryByText(HAS_TO_WAIT)).toBeNull();
    expect(view.getByText(NOT_SCANNED)).toBeTruthy();
    click(view, "Add a file");

    const described = (
      view.getByLabelText("File").getAttribute("aria-describedby") ?? ""
    )
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent);

    expect(described.join(" ")).toContain(NOT_SCANNED);
  });
});

describe("AL-3702: stating and approving an opening", () => {
  it("asks for the statement once nothing is missing, and saves it as its own version", async () => {
    keep(COMPLETE);
    const view = await opening();
    expect(view.getByText("The balances are complete")).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Approve and start" }),
    ).toBeNull();
    click(view, "Save statement");
    await focused(new RegExp(BOOKS_REFUSED.attestation_missing, "u"));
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
  const EARLIER_SAVED =
    "That was your earlier version. What you changed since then isn’t saved yet. If you were adding a line, change the one that is in the list now, or you’ll have two.";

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
    expect(typedDebit(view)).toBe("2000");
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

    await view.findByText(EARLIER_SAVED);
    expect(view.queryByText(/close this form/u)).toBeNull();

    expect(typedDebit(view)).toBe("3000");
    expect(sent).toHaveLength(1);
  });

  it("keeps what the person typed when the server says that the earlier version was saved, and sends it as a new request", async () => {
    const view = await changing();
    world.write = "stored_then_lost";
    world.unread = true;
    click(view, "Save line");
    await view.findByText("Your change isn’t confirmed");
    amount(view, OPENS, "Debit", "3000");
    world.unread = false;
    world.write = Response.json(
      { error: "Used for something else.", code: "semantic_conflict" },
      { status: 409 },
    );
    click(view, "Save line");
    await view.findByText(EARLIER_SAVED);
    expect(view.queryByText(/close this form/u)).toBeNull();
    expect(typedDebit(view)).toBe("3000");
    world.write = "applied";
    click(view, "Save mine anyway");
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1]?.commandId).toBe(sent[0]?.commandId);
    expect(sent[2]?.commandId).not.toBe(sent[0]?.commandId);
    expect(lastSent().expectedPreparation).toBe(2);
    expect(linesSent()).toEqual([{ ...BANK, balance: 300_000 }, RESERVES]);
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
    await view.findByText("These may be out of date");
    expect(sent).toHaveLength(1);
    world.unread = false;
    fireEvent.click(
      within(
        view
          .getByText("These may be out of date")
          .closest("[data-slot=alert]") ?? document.body,
      ).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() => {
      expect(view.getAllByText("$2,000.00 debit").length).toBeGreaterThan(0);
    });
  });
});

describe("AL-3702: where a person is once something is saved", () => {
  const press = (view: Section, name: string) => {
    act(() => view.getByRole("button", { name }).focus());
    click(view, name);
  };

  const frameBeforeThePage = () => {
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      queueMicrotask(() => draw(0));

      return 0;
    });
  };

  const anotherPartAnswersLast = () => {
    frameBeforeThePage();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const response = await answer(url, init);

      if (sent.length > 0 && url === `${URL_OF}/policy`) {
        await new Promise((resolve) => {
          setTimeout(resolve, 30);
        });
      }

      return response;
    });
  };

  const ORDERS: [string, () => void][] = [
    ["the frame comes before the page shows it", frameBeforeThePage],
    ["another part of the page answers last", anotherPartAnswersLast],
  ];

  const SAVES: [string, (view: Section) => Promise<void> | void, RegExp][] = [
    [
      "an amount",
      (view) => {
        click(view, "Change line 2");
        amount(view, OPENS, "Credit", "1000");
        press(view, "Save line");
      },
      /^Line 2 3000 Net assets$/u,
    ],
    [
      "another fund",
      async (view) => {
        click(view, "Change line 2");
        await pick(view, "Fund", "Wells");
        press(view, "Save line");
      },
      /^Line 2 3000 Net assets$/u,
    ],
    [
      "a new line",
      async (view) => {
        click(view, "Add a line");
        await pick(view, "Account", "1000 Bank account");
        press(view, "Save line");
      },
      /^Line 3 1000 Bank account$/u,
    ],
    [
      "a line less",
      (view) => {
        click(view, "Remove line 1");
        press(view, "Remove line");
      },
      /^Balances on/u,
    ],
    [
      "other answers",
      (view) => {
        click(view, "Change these answers");
        choose(view, "On which day should the books open?", "January 1, 2027");
        press(view, "Save answers");
      },
      /^What was prepared$/u,
    ],
    [
      "the answer about the old books",
      (view) => {
        choose(
          view,
          "Do the old books hold anything dated on or after the opening?",
          "Yes, they do",
        );
        press(view, "Save answer");
      },
      /^Your old books$/u,
    ],
    [
      "the statement",
      (view) => {
        fireEvent.click(
          view.getByRole("checkbox", { name: STATEMENTS.exist.text }),
        );
        press(view, "Save statement");
      },
      /^What was prepared$/u,
    ],
  ];

  describe.each(ORDERS)("when %s", (_order, comeInThatOrder) => {
    it.each(SAVES)("is at %s", async (_saved, save, place) => {
      keep(COMPLETE, { outsideBooks: "exist" });
      const view = await opening();
      comeInThatOrder();
      await save(view);
      await view.findByText(/^Version 2, saved/u);
      await waitFor(() =>
        expect(
          view.queryByRole("button", { name: /^(?:Saving|Removing)…$/u }),
        ).toBeNull(),
      );
      await focused(place);
      expect(sent).toHaveLength(1);
    });
  });

  it("isn't taken back to the line of the save before", async () => {
    keep({ lines: [BANK, RESERVES, line({ fundId: WELLS })] });
    const view = await opening();
    const waiting: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      waiting.push(draw);

      if (waiting.length > 1) {
        queueMicrotask(() => {
          for (const one of waiting.splice(0)) {
            one(0);
          }
        });
      }

      return 0;
    });
    click(view, "Change line 2");
    amount(view, OPENS, "Credit", "1000");
    press(view, "Save line");
    await view.findByText(/^Version 2, saved/u);
    await focused(/^Line 2/u);
    click(view, "Remove line 1");
    press(view, "Remove line");
    await view.findByText(/^Version 3, saved/u);
    await focused(/^Balances on/u);
    expect(sent).toHaveLength(2);
  });

  it("stays where they went while it was being saved", async () => {
    keep(COMPLETE);
    const view = await opening();
    fireEvent.click(view.getByRole("checkbox", { name: STATEMENTS.none.text }));
    const arrive = slowly();
    press(view, "Save statement");
    const elsewhere = view.getByRole("button", { name: "Add a file" });
    act(() => elsewhere.focus());
    await arrive();
    await view.findByText(/^Version 2, saved/u);
    await reload();
    expect(document.activeElement).toBe(elsewhere);
  });

  it("isn't fetched back when the page can show the new line only much later", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Add a line");
    await pick(view, "Account", "1000 Bank account");
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        world.unread = true;
      }

      return await answer(url, init);
    });
    press(view, "Save line");
    await view.findByText("These may be out of date");
    await focused(/^Balances on/u);
    act(() => view.getByRole("heading", { name: /^Balances on/u }).blur());
    world.unread = false;
    await reload();
    await view.findByRole("heading", { name: /^Line 3 1000 Bank account$/u });
    await reload();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("AL-3702: only one thing is saved at a time", () => {
  const QUESTION =
    "Do the old books hold anything dated on or after the opening?";

  const withOldBooks = async () => {
    keep(
      { ...COMPLETE, oldBooksAfterOpening: "none" },
      { outsideBooks: "exist" },
    );

    return await opening();
  };

  it.each(["Change line 1", "Add a line", "Bring lines from a spreadsheet"])(
    "asks for no statement and saves no answer about the old books after “%s”",
    async (start) => {
      const view = await withOldBooks();
      expect(view.getByRole("button", { name: "Save statement" })).toBeTruthy();
      choose(view, QUESTION, "Yes, they do");
      click(view, start);
      expect(view.queryByRole("button", { name: "Save statement" })).toBeNull();
      expect(
        view.getByText("First save or cancel what you have open below."),
      ).toBeTruthy();
      click(view, "Save answer");
      expect(sent).toHaveLength(0);
      click(view, "Cancel");
      expect(view.getByRole("button", { name: "Save statement" })).toBeTruthy();
      click(view, "Save answer");
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(lastSent().answers.openingPackage.oldBooksAfterOpening).toBe(
        "exist",
      );
    },
  );

  it("keeps a line open that was opened while the answer about the old books was being saved", async () => {
    const view = await withOldBooks();
    const arrive = slowly();
    choose(view, QUESTION, "Yes, they do");
    click(view, "Save answer");
    click(view, "Change line 1");
    await arrive();
    await view.findByText("Version 2 came in between");
    expect(view.getByRole("button", { name: "Save line" })).toBeTruthy();
  });

  it("keeps a line open that was opened while the statement was being saved", async () => {
    keep(COMPLETE);
    const view = await opening();
    const arrive = slowly();
    fireEvent.click(view.getByRole("checkbox", { name: STATEMENTS.none.text }));
    click(view, "Save statement");
    click(view, "Change line 1");
    await arrive();
    await view.findByText("Version 2 came in between");
    expect(view.getByRole("button", { name: "Save line" })).toBeTruthy();
  });
});

describe("AL-3702: what is typed while something is being saved", () => {
  const locked = (field: HTMLElement) => field.closest("[inert]") !== null;

  it("takes no change to a line until the answer is there", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change line 1");
    amount(view, OPENS, "Debit", "2000");
    const arrive = slowly();
    const field = view.getAllByRole("textbox", { name: "Debit" })[0];
    const account = view.getByRole("combobox", { name: "Account" });
    expect(field && locked(field)).toBe(false);
    click(view, "Save line");
    await waitFor(() => expect(field && locked(field)).toBe(true));
    expect(locked(account)).toBe(true);
    expect(locked(view.getByRole("button", { name: "Saving…" }))).toBe(false);
    await arrive();
    expect(view.queryByRole("button", { name: "Save line" })).toBeNull();
  });

  it("gives the fields and the place back when a line wasn't saved", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change line 1");
    world.write = Response.json({ error: "No" }, { status: 400 });
    const [field] = view.getAllByRole("textbox", { name: "Debit" });
    const arrive = slowly();
    field?.focus();
    click(view, "Save line");
    await waitFor(() => expect(field && locked(field)).toBe(true));
    field?.blur();
    await arrive();
    await view.findByText("Your change wasn’t saved");
    expect(field && locked(field)).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it("takes no other answers and no other spreadsheet either", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    const chosen = view.getByLabelText("Your spreadsheet");
    await givenFile(
      chosen,
      spreadsheet("Account,Fund,Debit,Credit", "1000,Wells,10,"),
    );
    await view.findByText(/^1 line read\./u);
    choose(
      view,
      "What should happen with these lines?",
      "Add them to the lines here now",
    );
    const arrive = slowly();
    click(view, "Save these lines");
    await waitFor(() => expect(locked(chosen)).toBe(true));
    await arrive();

    click(view, "Change these answers");
    const month = view.getByRole("combobox", { name: /month/iu });
    sent.length = 0;
    const again = slowly();
    click(view, "Save answers");
    await waitFor(() => expect(locked(month)).toBe(true));
    await again();
  });

  it("takes no other file until the first one is there", async () => {
    keep();
    const view = await opening();
    click(view, "Add a file");
    const chosen = view.getByLabelText("File");
    await givenFile(
      chosen,
      new File(["%PDF-1.7"], "letter.pdf", { type: "application/pdf" }),
    );
    choose(view, "What does it show?", "The terms the donors accepted");
    type(view.getByRole("textbox", { name: "Name" }), "Letter");
    const { promise, resolve } = Promise.withResolvers<undefined>();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      await promise;

      return await answer(url, init);
    });
    click(view, "Add file");
    await waitFor(() => expect(locked(chosen)).toBe(true));
    expect(locked(view.getByRole("textbox", { name: "Name" }))).toBe(true);
    resolve(undefined);
    await focused("Files that show your balances");
    expect(world.uploads.filter(({ route }) => route === "files")).toHaveLength(
      1,
    );
  });
});

describe("AL-3702: a colleague saves while a person types", () => {
  const TWO = { ...BANK, balance: 200_000 };
  const OTHER = { ...RESERVES, balance: -90_000 };

  async function typing() {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change line 1");
    amount(view, OPENS, "Debit", "2000");

    return view;
  }

  it("keeps the line that is typed, and saves it on top of the newer version", async () => {
    const view = await typing();
    await colleagueSaves({ lines: [BANK, OTHER] });
    expect(view.getByText("Version 2 came in between")).toBeTruthy();
    expect(typedDebit(view)).toBe("2000");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().expectedPreparation).toBe(2);
    expect(linesSent()).toEqual([TWO, OTHER]);
  });

  it("finds the line again when it moved to another place", async () => {
    const first = line({ fundId: WELLS, balance: 5 });
    const view = await typing();
    await colleagueSaves({ lines: [first, BANK, RESERVES] });
    expect(typedDebit(view)).toBe("2000");
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual([first, TWO, RESERVES]);
  });

  it.each(["Change line 1", "Remove line 1"])(
    "asks when a colleague changed one of two lines that said the same: %s",
    async (start) => {
      keep({ lines: [BANK, BANK, RESERVES] });
      const view = await opening();
      click(view, start);
      await colleagueSaves({ lines: [OTHER, BANK, RESERVES] });
      click(view, start.startsWith("Change") ? "Save line" : "Remove line");
      await focused(/Version 2 came in between/u);
      expect(sent).toHaveLength(0);
      expect(view.getByText(/^It now says: 3000/u)).toBeTruthy();
    },
  );

  it("asks when a colleague changed only what the last day does", async () => {
    keep({ lines: [{ ...UNTIL, dateAlone: false }] });
    const view = await opening();
    click(view, "Change line 1");
    await colleagueSaves({ lines: [{ ...UNTIL, dateAlone: true }] });
    click(view, "Save line");
    await focused(/Version 2 came in between/u);
    expect(sent).toHaveLength(0);
  });

  it("doesn't ask about two lines that say the same while both are still here", async () => {
    keep({ lines: [BANK, BANK, RESERVES] });
    const view = await opening();
    click(view, "Change line 2");
    amount(view, OPENS, "Debit", "2000");
    await colleagueSaves({ lines: [BANK, BANK, OTHER] });
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual([BANK, TWO, OTHER]);
  });

  it("shows what the same line says now, and saves over it only when the person says so", async () => {
    const view = await typing();
    await colleagueSaves({ lines: [{ ...BANK, balance: 170_000 }, RESERVES] });
    expect(typedDebit(view)).toBe("2000");
    expect(
      view.getByText(/^It now says: 1000 Bank account, General, \$1,700\.00/u),
    ).toBeTruthy();
    click(view, "Save line");
    await focused(/Version 2 came in between/u);
    expect(sent).toHaveLength(0);
    click(view, "Save mine anyway");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual([TWO, RESERVES]);
  });

  it("asks again when yet another version changed the line after the person agreed", async () => {
    const view = await typing();
    await colleagueSaves({ lines: [{ ...BANK, balance: 170_000 }, RESERVES] });
    world.write = Response.json(
      { error: BOOKS_OVERTAKEN, code: "stale" },
      { status: 409 },
    );
    keep({ lines: [{ ...BANK, balance: 180_000 }, RESERVES] });
    click(view, "Save mine anyway");
    await view.findByText("Version 3 came in between");
    expect(view.getByText(/^It now says:.*\$1,800\.00/u)).toBeTruthy();
    world.write = "applied";
    click(view, "Save line");
    expect(sent).toHaveLength(1);
  });

  it("says that the line is gone, and brings it back only when the person says so", async () => {
    const view = await typing();
    await colleagueSaves({ lines: [RESERVES] });
    expect(typedDebit(view)).toBe("2000");
    expect(view.getByText(/isn’t here any more/u)).toBeTruthy();
    expect(
      view.getByText(
        "No line stands for the same account and fund now. If you save yours, it is added as a new line.",
      ),
    ).toBeTruthy();
    click(view, "Save line");
    expect(sent).toHaveLength(0);
    click(view, "Add mine as a new line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual([RESERVES, TWO]);
  });

  it("shows what stands for the same account and fund when the line can't be found, and says that saving adds a line", async () => {
    const view = await typing();
    const wells = line({ fundId: WELLS, balance: 5 });

    await colleagueSaves({
      lines: [wells, { ...BANK, balance: 110_000 }, RESERVES],
    });
    expect(typedDebit(view)).toBe("2000");
    expect(
      view.getByText(
        "These lines now stand for the same account and fund. If you save yours, it is added as a new line beside them.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(
        /^Line 2 now says: 1000 Bank account, General, \$1,100\.00/u,
      ),
    ).toBeTruthy();
    expect(view.queryByText(/^Line [13] now says/u)).toBeNull();
    click(view, "Save line");
    await focused(/Version 2 came in between/u);
    expect(sent).toHaveLength(0);
    click(view, "Add mine as a new line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual([
      wells,
      { ...BANK, balance: 110_000 },
      RESERVES,
      TWO,
    ]);
  });

  it("removes the line the person chose, not the one that stands in its place now", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Remove line 1");
    await colleagueSaves({ lines: [OTHER, BANK] });
    click(view, "Remove line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual([OTHER]);
  });

  it("doesn't remove a line that says something else now without asking", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Remove line 1");
    await colleagueSaves({ lines: [TWO, RESERVES] });
    click(view, "Remove line");
    expect(sent).toHaveLength(0);
    expect(view.getByText(/^It now says:.*\$2,000\.00/u)).toBeTruthy();
    click(view, "Remove it anyway");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual([RESERVES]);
  });

  it("keeps a new line, and asks when a colleague added the same one", async () => {
    keep({ lines: [RESERVES] });
    const view = await opening();
    click(view, "Add a line");
    await pick(view, "Account", "1000 Bank account");
    await pick(view, "Fund", "General");
    amount(view, OPENS, "Debit", "1,250.00");
    await colleagueSaves({ lines: [RESERVES, { ...BANK, source: null }] });
    expect(typedDebit(view)).toBe("1,250.00");
    click(view, "Save line");
    await focused(/says the same is here already/u);
    expect(sent).toHaveLength(0);
    click(view, "Save mine anyway");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toHaveLength(3);
  });

  it("keeps the answers that are chosen, and every line the colleague saved", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change these answers");
    choose(view, "On which day should the books open?", "January 1, 2027");
    await colleagueSaves({ lines: [BANK, OTHER] });
    click(view, "Save answers");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent()).toMatchObject({
      expectedPreparation: 2,
      answers: {
        openingDate: "2027-01-01",
        openingPackage: { lines: [BANK, OTHER] },
      },
    });
  });

  it("shows which answers a colleague changed before it saves over them", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change these answers");
    choose(view, "On which day should the books open?", "January 1, 2027");
    await colleagueSaves(COMPLETE, { outsideBooks: "exist" });
    expect(view.getByText(/^These answers changed/u)).toBeTruthy();
    click(view, "Save answers");
    expect(sent).toHaveLength(0);
    click(view, "Save mine anyway");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().answers).toMatchObject({
      outsideBooks: "none",
      openingDate: "2027-01-01",
    });
  });

  it("asks before a spreadsheet replaces lines that changed meanwhile, and adds to them without asking", async () => {
    const COUNT = line({ fundId: WELLS, balance: 1000, source: "Count" });
    const HOW = "What should happen with these lines?";
    keep(COMPLETE);
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    await givenFile(
      view.getByLabelText("Your spreadsheet"),
      spreadsheet("Account,Fund,Debit,Credit,Source", "1000,Wells,10,,Count"),
    );
    await view.findByText(/^1 line read\./u);
    choose(view, HOW, "Put them in place of the lines here now");
    await colleagueSaves({ lines: [BANK, OTHER] });
    click(view, "Save these lines");
    await focused(/The lines changed\./u);
    expect(sent).toHaveLength(0);
    choose(view, HOW, "Add them to the lines here now");
    click(view, "Save these lines");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toStrictEqual([BANK, OTHER, earlierLine(COUNT)]);
  });

  it("keeps the answer about the old books, and asks when a colleague answered otherwise", async () => {
    keep(COMPLETE, { outsideBooks: "exist" });
    const view = await opening();
    choose(
      view,
      "Do the old books hold anything dated on or after the opening?",
      "No, they are closed at that date",
    );
    await colleagueSaves(
      { ...COMPLETE, oldBooksAfterOpening: "exist" },
      { outsideBooks: "exist" },
    );
    expect(view.getByText("It now says: Yes, they do.")).toBeTruthy();
    click(view, "Save answer");
    expect(sent).toHaveLength(0);
    click(view, "Save mine anyway");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent()).toMatchObject({
      expectedPreparation: 2,
      answers: { openingPackage: { oldBooksAfterOpening: "none" } },
    });
  });

  it("never moves a statement to a version the person hasn't seen", async () => {
    keep(COMPLETE);
    const view = await opening();
    fireEvent.click(view.getByRole("checkbox", { name: STATEMENTS.none.text }));
    await colleagueSaves({ lines: [TWO, { ...RESERVES, balance: -200_000 }] });
    click(view, "Save statement");
    await focused(/This can’t be saved yet/u);
    expect(sent).toHaveLength(0);
  });

  it("never moves an approval to a version the person hasn't seen", async () => {
    keep(COMPLETE, { attested: true });
    const view = await opening();
    click(view, "Approve and start");
    type(
      view.getByRole("textbox", { name: "Why are you starting them?" }),
      "Our board agreed.",
    );
    fireEvent.click(view.getByRole("checkbox", { name: ACCEPTANCE }));
    await colleagueSaves(
      { lines: [TWO, { ...RESERVES, balance: -200_000 }] },
      { attested: true },
    );
    fireEvent.click(
      await view.findByRole("button", { name: "Approve and start" }),
    );
    expect(decide).not.toHaveBeenCalled();
  });

  it("reads the books again when a colleague saves between the books and the balances", async () => {
    keep(COMPLETE);
    const old = latest();
    let reads = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (old && url.startsWith(`${URL_OF}/books/opening?`)) {
        reads += 1;

        if (reads === 1) {
          keep({ lines: [BANK] });

          return Response.json({
            state: "found",
            review: { ...reviewNow(old), state: "replaced" },
          });
        }
      }

      return await answer(url, init);
    });
    const view = await opening();
    expect(reads).toBe(2);
    expect(view.queryByRole("button", { name: "Change line 2" })).toBeNull();
    click(view, "Remove line 1");
    click(view, "Remove line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(lastSent().expectedPreparation).toBe(2);
  });

  it("loads the books and the balances together again, and then takes changes", async () => {
    const view = await typing();
    let down = false;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        down = true;
      } else if (url === `${URL_OF}/books` && down) {
        return unavailable();
      }

      return await answer(url, init);
    });
    click(view, "Save line");

    const alert = await waitFor(() => {
      const [found] = view.getAllByRole("button", { name: "Try again" });

      return found;
    });

    down = false;

    if (alert) {
      fireEvent.click(alert);
    }

    await view.findByText("$2,000.00 debit");
    expect(view.getByRole("button", { name: "Change line 1" })).toBeTruthy();
  });
});

describe("AL-3702: what the page says about an opening", () => {
  const STATED = "These are all the balances this legal entity begins with.";

  type Dispute = OpeningReview["openDisputes"][number];

  type ProgramPart = Extract<
    Dispute["parts"][number],
    { withoutProgramFund: boolean }
  >;

  const partOf = (given: Partial<ProgramPart> = {}): ProgramPart => ({
    fundId: WELLS,
    fundName: "Wells",
    withoutProgramFund: false,
    amount: 7500,
    carried: 0,
    ...given,
  });

  const disputeOn = (given: Partial<Dispute> = {}): Dispute => ({
    giftId: GIFT,
    reference: LETTER,
    giftDate: "2025-11-03",
    amount: 7500,
    beyond: 0,
    unrecorded: false,
    parts: [partOf()],
    ...given,
  });

  const notCarried = finding("dispute_not_carried", {
    fundId: WELLS,
    amount: 7500,
    reference: LETTER,
  });

  it("asks for the open dispute that no line carries, and leads to its gift by keyboard", async () => {
    keep(COMPLETE);
    world.review = { findings: [notCarried], openDisputes: [disputeOn()] };
    const view = await opening();
    expect(view.getByText("1 thing is still missing")).toBeTruthy();
    expect(view.queryByText("The balances are complete")).toBeNull();
    expect(view.queryByText(STATED)).toBeNull();

    fireEvent.click(
      view.getByRole("link", {
        name: "Gift of November 3, 2025. Wells: The money the payment provider keeps back in an open dispute has to be on a line that names the gift. $75.00 is missing.",
      }),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain(
        "Wells: $75.00, on no line yet",
      ),
    );
    expect(view.getByText("$75.00 disputed")).toBeTruthy();
    expect(
      view
        .getByRole("link", { name: "Open the gift of November 3, 2025" })
        .getAttribute("href"),
    ).toBe(`/contributions/${GIFT}`);
  });

  it.each([
    [4000, "$40.00 is missing."],
    [-500, "It is $5.00 too much."],
  ])(
    "asks for what a dispute took above its gift (%s)",
    async (missing, words) => {
      keep(COMPLETE);
      world.review = {
        findings: [
          finding("dispute_above_the_gift", {
            amount: missing,
            reference: LETTER,
          }),
        ],
        openDisputes: [
          disputeOn({
            beyond: 4000,
            parts: [partOf({ amount: 6000, carried: 6000 })],
          }),
        ],
      };
      const view = await opening();
      expect(
        view.getByRole("link", {
          name: `Gift of November 3, 2025. The payment provider keeps back more than was left of the gift. Put that part on a line for other assets that names the gift, or say on a line of 0.00 why nobody owes it to you. ${words}`,
        }),
      ).toBeTruthy();
      expect(
        view.getByText(
          "$40.00 is more than what was left of this gift. Leave that part off the lines for disputed gifts. If somebody owes it to you, put it on a line for other assets that names the gift. If nobody does, make that line 0.00 and say why.",
        ),
      ).toBeTruthy();
    },
  );

  it("says that too much stands on the lines", async () => {
    keep(COMPLETE);
    world.review = {
      findings: [{ ...notCarried, amount: -500 }],
      openDisputes: [disputeOn({ parts: [partOf({ carried: 8000 })] })],
    };
    const view = await opening();
    expect(
      view.getByRole("link", { name: /It is \$5\.00 too much\.$/u }),
    ).toBeTruthy();
    expect(
      view.getByText("Wells: $75.00, $80.00 on your lines: $5.00 too much"),
    ).toBeTruthy();
  });

  it("asks for the whole amount of a gift that isn't posted, and says how a line can name it", async () => {
    keep(COMPLETE);
    world.review = {
      findings: [
        finding("dispute_not_carried", { amount: 7500, reference: LETTER }),
      ],
      openDisputes: [
        disputeOn({
          giftId: null,
          parts: [partOf({ fundId: null, fundName: null })],
        }),
      ],
    };
    const view = await opening();
    expect(
      view.getByRole("link", {
        name: "Gift of November 3, 2025. The money the payment provider keeps back in an open dispute has to be on a line that names the gift. $75.00 is missing.",
      }),
    ).toBeTruthy();
    expect(view.getByText(/that isn’t posted yet/u).textContent).toBe(
      "A gift of November 3, 2025 that isn’t posted yet",
    );
    expect(view.queryByRole("link", { name: /^Open the gift/u })).toBeNull();
    expect(
      view.getByText("Any funds, together: $75.00, on no line yet"),
    ).toBeTruthy();
    expect(
      view.getByText(
        "It has no page in Asym yet. On the line, answer that the gift is only in your own records, and put this reference into its name:",
      ),
    ).toBeTruthy();
    expect(view.getByText(LETTER)).toBeTruthy();
  });

  const NO_FUND_YET =
    "Gift of November 3, 2025. $30.00 of this dispute is for missionary gifts with no open fund assigned.";

  it("keeps the earlier draft readable without asking for a fund the old books cannot use", async () => {
    keep(COMPLETE);
    world.review = {
      findings: [
        finding("fund_of_one_worker", { amount: 3000, reference: LETTER }),
      ],
      openDisputes: [
        disputeOn({
          parts: [
            {
              fundId: WELLS,
              fundName: "Wells",
              ofOneWorker: false,
              amount: 4500,
              carried: 4500,
            },
            {
              fundId: null,
              fundName: null,
              ofOneWorker: true,
              amount: 3000,
              carried: 0,
            },
          ],
        }),
      ],
    };

    const view = await opening();

    expect(view.getByText("Wells: $45.00, all on your lines")).toBeTruthy();
    expect(
      view.getByText(
        "For individual workers: $30.00, which opening balances can’t hold yet",
      ),
    ).toBeTruthy();
    expect(
      view.getByRole("link", {
        name: /\$30\.00 of an open dispute is money for individual workers/u,
      }),
    ).toBeTruthy();
    expect(
      view.queryByText(/Money toward a missionary counts for the fund/u),
    ).toBeNull();
    expect(view.queryByRole("link", { name: "Choose a fund" })).toBeNull();
  });

  const toMissionary = {
    findings: [
      finding("dispute_without_program_fund", {
        amount: 3000,
        reference: LETTER,
      }),
    ],
    openDisputes: [
      disputeOn({
        parts: [
          partOf({ amount: 4500, carried: 4500 }),
          partOf({
            fundId: null,
            fundName: null,
            withoutProgramFund: true,
            amount: 3000,
          }),
        ],
      }),
    ],
  };

  it("asks for a fund for a missionary's share of a dispute, without saying whose it is", async () => {
    keep(COMPLETE);
    world.review = toMissionary;
    const view = await opening();
    expect(view.getByRole("link", { name: NO_FUND_YET })).toBeTruthy();
    expect(view.getByText("Wells: $45.00, all on your lines")).toBeTruthy();
    expect(
      view.getByText("No open fund chosen: $30.00, on no line yet"),
    ).toBeTruthy();
    expect(
      view.getByText(/Money toward a missionary counts for the fund/u),
    ).toBeTruthy();
    expect(view.queryByText(/can’t hold/u)).toBeNull();
  });

  it("leads from the missing thing and from the dispute to the funds for missionaries", async () => {
    keep(COMPLETE);
    world.review = toMissionary;
    const view = await opening();
    const links = view.getAllByRole("link", { name: "Choose a fund" });
    expect(links).toHaveLength(2);

    for (const link of links) {
      link.focus();
      expect(document.activeElement).toBe(link);
      fireEvent.click(link);
      expect(document.activeElement?.tagName).toBe("H2");
      expect(document.activeElement?.textContent).toBe(
        "Funds for your missionaries",
      );
    }
  });

  it("offers the way to the funds once, however many disputes need one", async () => {
    keep(COMPLETE);
    world.review = {
      findings: Array.from({ length: 12 }, () => toMissionary.findings).flat(),
      openDisputes: [],
    };
    const view = await opening();
    expect(view.getAllByRole("link", { name: "Choose a fund" })).toHaveLength(
      1,
    );
  });

  it("reads the opening after choosing a fund and still asks for the missing balance", async () => {
    keep(COMPLETE);
    world.review = toMissionary;
    world.mappedReview = {
      findings: [{ ...notCarried, amount: 3000 }],
      openDisputes: [disputeOn({ parts: [partOf({ carried: 4500 })] })],
    };
    world.mapping = {
      legalEntityId: ENTITY,
      books: "being_prepared",
      openingDate: "2026-01-01",
      policyConfirmed: true,
      version: 0,
      missionaries: [
        {
          id: MISSIONARY,
          name: "Ada Field",
          fundId: null,
          needs: "not_assigned",
          waiting: [],
        },
      ],
      funds: [
        {
          id: WELLS,
          name: "Wells",
          restrictionClass: "purpose_restricted",
          isActive: true,
        },
      ],
      versions: [],
    };
    const view = await opening();
    expect(view.getByRole("link", { name: NO_FUND_YET })).toBeTruthy();

    const funds = within(
      await within(document.body).findByRole("region", {
        name: "Funds for your missionaries",
      }),
    );

    await act(async () => {
      fireEvent.click(
        funds.getByRole("combobox", { name: "Fund for Ada Field" }),
      );
    });

    const option = await within(document.body).findByRole("option", {
      name: /Wells/u,
    });

    await act(async () => {
      fireEvent.click(option);
    });
    click(funds, "Review and use this mapping");
    click(funds, "Use this mapping");
    await view.findByRole("link", { name: /Wells: .*\$30\.00 is missing/u });
    expect(view.queryByText("The balances are complete")).toBeNull();
    expect(view.queryByRole("link", { name: NO_FUND_YET })).toBeNull();
    expect(view.queryByRole("link", { name: "Choose a fund" })).toBeNull();
  });

  it("offers no way to the funds when no dispute needs one", async () => {
    keep(COMPLETE);
    world.review = { findings: [notCarried], openDisputes: [disputeOn()] };
    const view = await opening();
    expect(view.queryByRole("link", { name: "Choose a fund" })).toBeNull();
  });

  it("says what a gift in another fund means, and where a missionary's fund is chosen", async () => {
    keep(COMPLETE);
    world.review = { findings: [finding("gift_of_other_fund", { line: 1 })] };
    const view = await opening();
    expect(
      view.getByRole("link", {
        name: "Line 1: This gift doesn’t count for this fund. If it was for a missionary, use the open fund you chose for them under “Funds for your missionaries”.",
      }),
    ).toBeTruthy();
    expect(view.queryByRole("link", { name: "Choose a fund" })).toBeNull();
  });

  it("sends a line on a missionary's own fund to the fund chosen for them", async () => {
    keep(COMPLETE);
    world.review = { findings: [finding("fund_of_one_worker", { line: 1 })] };
    const view = await opening();
    expect(
      view.getByRole("link", {
        name: "Line 1: This fund serves one worker. Use the fund you chose for this person under “Funds for your missionaries”.",
      }),
    ).toBeTruthy();
  });

  it("shows what the provider took over what was left of a gift, and still lets the balances be stated", async () => {
    keep(COMPLETE);
    world.review = {
      openDisputes: [
        disputeOn({
          beyond: 2500,
          parts: [partOf({ amount: 5000, carried: 5000 })],
        }),
      ],
    };
    const view = await opening();
    expect(view.queryByText("The balances are complete")).toBeNull();
    expect(view.getByText("Check the open disputes")).toBeTruthy();
    fireEvent.click(
      view.getByRole("link", { name: "See 1 gift with such a dispute" }),
    );
    await focused("Open disputes");
    expect(
      view.getByText(/^\$25\.00 is more than what was left of this gift\./u),
    ).toBeTruthy();
    expect(view.getByText(STATED)).toBeTruthy();
  });

  it.each([
    ["a posted gift", GIFT],
    ["a gift that isn't posted", null],
  ])(
    "says that the opening waits for a dispute of %s that isn't recorded, without an amount or a line to add",
    async (_name, giftId) => {
      keep(COMPLETE);
      world.review = {
        findings: [finding("dispute_not_recorded", { reference: LETTER })],
        openDisputes: [
          disputeOn({ giftId, amount: null, unrecorded: true, parts: [] }),
        ],
      };
      const view = await opening();
      expect(
        view.getByRole("link", {
          name: "Gift of November 3, 2025. The payment provider reported a dispute that Asym hasn’t finished recording. These books can open once it has.",
        }),
      ).toBeTruthy();
      expect(view.getByText("Amount not known yet")).toBeTruthy();
      expect(
        view.getByText(
          /^The payment provider reported a dispute of this gift/u,
        ),
      ).toBeTruthy();
      expect(view.queryByText(/put this reference into its name/u)).toBeNull();
      expect(view.queryByText(STATED)).toBeNull();
    },
  );

  it("says that the opening waits for a dispute of a payment without a gift, beside what else is missing", async () => {
    keep(COMPLETE);
    world.review = {
      findings: [
        finding("lines_missing"),
        finding("dispute_not_recorded"),
        notCarried,
      ],
      openDisputes: [
        disputeOn({
          giftId: null,
          reference: null,
          giftDate: null,
          amount: null,
          unrecorded: true,
          parts: [],
        }),
        disputeOn(),
      ],
    };
    const view = await opening();
    expect(view.getByText("3 things are still missing")).toBeTruthy();
    expect(view.getByRole("link", { name: "Add the balances." })).toBeTruthy();
    fireEvent.click(
      view.getByRole("link", {
        name: "The payment provider reported a dispute that Asym hasn’t finished recording. These books can open once it has.",
      }),
    );
    await focused(/^Payments Asym can’t match to a gift/u);
    expect(view.getByText("Amount not known yet")).toBeTruthy();
    expect(
      view.getByText(
        /once Asym has recorded the dispute\. If the payment was taken outside Asym, they can open only with an opening date after the day the dispute ended\./u,
      ),
    ).toBeTruthy();
    expect(view.queryByText(/Review parked payments/u)).toBeNull();
    expect(view.queryByText(/dispute of this gift/u)).toBeNull();
    expect(view.queryByText(/null/u)).toBeNull();
  });

  it("says at a line that names two disputed gifts that it counts for neither", async () => {
    keep({ lines: [{ ...BANK, giftReference: "Two gifts" }] });
    world.review = { findings: [finding("gifts_on_one_line", { line: 1 })] };
    const view = await opening();
    expect(
      view.getAllByText(/counts for none of them\. Name one gift on each line/u)
        .length,
    ).toBeGreaterThan(0);
  });

  it("shows eight findings about disputes and says where the others are", async () => {
    keep(COMPLETE);

    const references = Array.from(
      { length: 10 },
      (_, index) => `gift-${index}`,
    );

    world.review = {
      findings: references.map((reference) => ({ ...notCarried, reference })),
      openDisputes: references.map((reference) => disputeOn({ reference })),
    };

    const view = await opening();
    expect(
      view.getAllByRole("link", { name: /\$75\.00 is missing\.$/u }),
    ).toHaveLength(8);
    expect(
      view.getByText(/^And 2 other things\. .*under “Open disputes”\.$/u),
    ).toBeTruthy();
  });

  it("says that a line on the wrong side doesn't carry it", async () => {
    keep(COMPLETE);
    world.review = {
      findings: [{ ...notCarried, amount: 15_000 }],
      openDisputes: [disputeOn({ parts: [partOf({ carried: -7500 })] })],
    };
    const view = await opening();
    expect(
      view.getByText("Wells: $75.00, on the wrong side of your lines"),
    ).toBeTruthy();
  });

  it("says how much more is owed on one gift than is left of it", async () => {
    keep({ lines: [{ ...BANK, giftId: GIFT }] });
    world.review = {
      findings: [finding("gift_owed_too_much", { line: 1, amount: 2550 })],
    };
    const view = await opening();
    expect(
      view.getAllByText(
        /more is owed on this gift in this fund than was left of it.*It is \$25\.50 too much\./u,
      ).length,
    ).toBeGreaterThan(0);
  });

  it("says at the line that a refund or dispute of its gift isn't finished", async () => {
    keep({ lines: [{ ...BANK, giftId: GIFT }] });
    world.review = {
      findings: [finding("gift_change_unfinished", { line: 1 })],
    };
    const view = await opening();
    expect(
      view.getAllByText(
        /A refund or a dispute of this gift isn’t finished\. Until it is/u,
      ).length,
    ).toBeGreaterThan(0);
  });

  it("says that the books wait for a refund that isn't finished, and where it may need a person", async () => {
    keep(COMPLETE, { attested: true });
    const now = booksNow();
    world.books = {
      preparations: now.preparations.map((one) => ({
        ...one,
        waitingFor: ["gift_changes_unfinished"],
      })),
    };
    const view = await opening();
    expect(
      view.getByText(
        "A refund or a dispute isn’t finished: the payment provider is still working on it, or Asym hasn’t recorded it yet. These books can open once that is done. If Asym found a difference with the provider, someone with the right to use provider actions can settle it under “Review parked payments” in Contributions. Asym can’t settle anything else by hand yet.",
      ),
    ).toBeTruthy();
  });

  it("puts what belongs to the whole opening first, and never leaves it out", async () => {
    keep({
      lines: Array.from({ length: 12 }, () => line({ source: null })),
    });
    world.review = {
      findings: [
        ...Array.from({ length: 12 }, (_one, index) =>
          finding("source_missing", { line: index + 1 }),
        ),
        finding("fund_unbalanced", { fundId: GENERAL, amount: 5 }),
        finding("old_books_not_answered"),
      ],
    };
    const view = await opening();
    const links = view.getAllByRole("link").map((link) => link.textContent);
    expect(links[0]).toMatch(/^General: Debits and credits/u);
    expect(links[1]).toMatch(/old books/u);
    expect(links[2]).toMatch(/^Line 1:/u);
    expect(view.getByText(/^And 4 other things\./u)).toBeTruthy();
  });

  it("shows only the lines that miss something", async () => {
    keep({ lines: Array.from({ length: 60 }, () => BANK) });
    world.review = {
      findings: [
        finding("source_missing", { line: 25 }),
        finding("source_missing", { line: 49 }),
      ],
    };
    const view = await opening();
    fireEvent.click(
      view.getByRole("checkbox", {
        name: "Show only the lines that miss something",
      }),
    );
    expect(view.getByText("You see 2 of 60 lines.")).toBeTruthy();
    expect(
      view
        .getAllByRole("heading", { level: 5 })
        .map((heading) => heading.textContent),
    ).toEqual(["Line 25 1000 Bank account", "Line 49 1000 Bank account"]);
  });

  it("doesn't call debits and credits equal while a line has no amount", async () => {
    keep({ lines: [{ ...BANK, balance: null }] }, { outsideBooks: "exist" });
    const view = await opening();
    expect(view.queryByText(/are equal\./u)).toBeNull();
    expect(
      view.queryByText(/with the balance the old books closed with/u),
    ).toBeNull();
    expect(view.getAllByText(/has no amount yet/u).length).toBeGreaterThan(0);
  });

  it("doesn't say that the books can start while something else still waits", async () => {
    keep(COMPLETE, { attested: true });
    const now = booksNow();
    world.books = {
      preparations: now.preparations.map((one) => ({
        ...one,
        waitingFor: ["gift_changes_since_opening"],
      })),
    };
    const view = await opening();
    expect(view.queryByText(/start the books\.$/u)).toBeNull();
    expect(
      view.getByText(BOOKS_REFUSED.gift_changes_since_opening),
    ).toBeTruthy();
  });

  it("doesn't ask a person who can only look for a statement", async () => {
    keep(COMPLETE);
    world.capabilities = ["accounting.view"];
    const view = await opening();
    expect(view.queryByText(/state below/u)).toBeNull();
    expect(
      view.getByText(/^Someone who may set up accounting still has to state/u),
    ).toBeTruthy();
  });

  it("says how much an amount is above what is left of the gift", async () => {
    keep({ lines: [{ ...BANK, giftId: GIFT }] });
    world.review = {
      findings: [finding("gift_amount_too_large", { line: 1, amount: 2550 })],
    };
    const view = await opening();
    expect(
      view.getAllByText(/It is \$25\.50 too much\./u).length,
    ).toBeGreaterThan(1);
  });
});

describe("AL-3702: the forms of an opening", () => {
  it("brings back the file it gave out as the same balances", async () => {
    const files: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((file) => {
      if (file instanceof Blob) {
        files.push(file);
      }

      return "blob:lines";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    keep(COMPLETE);
    const view = await opening();
    click(view, "Download these lines as a spreadsheet");
    const [given] = files;
    expect(given).toBeDefined();
    click(view, "Bring lines from a spreadsheet");
    await givenFile(
      view.getByLabelText("Your spreadsheet"),
      new File(given ? [await given.arrayBuffer()] : [], "opening.csv"),
    );
    await view.findByText("2 lines read. Debits and credits are equal.");
    choose(
      view,
      "What should happen with these lines?",
      "Put them in place of the lines here now",
    );
    click(view, "Save these lines");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()).toEqual(COMPLETE.lines);
  });

  it("reads the gift from a long address", async () => {
    keep({ lines: [line({ account: "2300", balance: -500 })] });
    const view = await opening();
    click(view, "Change line 1");
    choose(
      view,
      "Is the gift this is about in Asym?",
      "Yes, it’s in Contributions",
    );
    type(
      view.getByRole("textbox", { name: "Address of the gift’s page" }),
      `https://asym.example.test/contributions/${GIFT}?from=${"x".repeat(150)}`,
    );
    click(view, "Save line");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(linesSent()[0]?.giftId).toBe(GIFT);
  });

  it("ties the problem of an amount to its debit and its credit", async () => {
    keep();
    const view = await opening();
    click(view, "Add a line");
    amount(view, OPENS, "Debit", "10");
    amount(view, OPENS, "Credit", "10");
    click(view, "Save line");

    const fields = within(
      view.getByRole("group", { name: OPENS }),
    ).getAllByRole("textbox");

    const described = fields.map((field) => {
      expect(field.getAttribute("aria-invalid")).toBe("true");

      return (field.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
        .join(" ");
    });

    expect(described).toHaveLength(2);
    expect(described[0]).toMatch(/as a debit or as a credit/u);
    expect(described[1]).toMatch(/as a debit or as a credit/u);
  });

  it("takes a person to what the statement and the old books still need", async () => {
    keep(COMPLETE, { outsideBooks: "exist" });
    const view = await opening();
    click(view, "Save answer");
    await focused(/^This can’t be saved yetChoose an answer\.$/u);
    click(view, "Save statement");
    await focused(/^This can’t be saved yet/u);
    expect(sent).toHaveLength(0);
  });

  it("says that the chosen spreadsheet has problems, not that none was chosen", async () => {
    keep();
    const view = await opening();
    click(view, "Bring lines from a spreadsheet");
    await givenFile(
      view.getByLabelText("Your spreadsheet"),
      spreadsheet("Account,Fund,Debit,Credit", "1000,Nowhere,1,"),
    );
    await view.findByText("No line was brought in yet");
    click(view, "Save these lines");
    await focused(/This file has problems/u);
    expect(view.queryByText("Choose a file.")).toBeNull();
  });

  it("moves to the answers when they open, and back when they close", async () => {
    keep(COMPLETE);
    const view = await opening();
    click(view, "Change these answers");
    await focused("Change your answers");
    click(view, "Cancel");
    await focused("What was prepared");
    expect(sent).toHaveLength(0);
  });

  it("counts a file as added when only the answer got lost", async () => {
    keep();
    world.fileKeptThenLost = true;
    const view = await opening();
    click(view, "Add a file");
    await givenFile(
      view.getByLabelText("File"),
      new File(["%PDF-1.7"], "letter.pdf", { type: "application/pdf" }),
    );
    choose(view, "What does it show?", "The terms the donors accepted");
    type(view.getByRole("textbox", { name: "Name" }), "Letter of the trust");
    click(view, "Add file");
    await focused("Files that show your balances");
    expect(view.getByText("Letter of the trust")).toBeTruthy();
    expect(view.queryByText("The file wasn’t added")).toBeNull();
    expect(view.queryByText("Another file here has this name.")).toBeNull();
    expect(view.queryByRole("button", { name: "Add file" })).toBeNull();
  });
});

describe("AL-3702: the balances after the books started", () => {
  const started = () => {
    keep(
      {
        ...COMPLETE,
        lines: [
          { ...BANK, closingBalance: 100_000, reason: "Found a deposit" },
          line({
            account: "3100",
            balance: -125_000,
            purpose: "Two wells",
            perpetual: true,
            fileId: LETTER,
          }),
        ],
      },
      { attested: true, outsideBooks: "exist" },
    );
    const now = booksNow();
    world.books = {
      state: "native",
      kind: "core_ledger",
      refusal: "native_books_started",
      earlierActivity: ["books"],
      preparations: now.preparations.map((one) => ({
        ...one,
        decision: {
          outcome: "approved",
          reason: "Our board agreed.",
          decidedAt: "2026-12-24T10:00:00Z",
          decidedByName: "Ben Finance",
        },
      })),
    };
    world.review = {
      state: "approved",
      entryId: "ffffffff-0000-4000-8000-000000000001",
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
  };

  it("opens them to read, with purposes, reasons, differences and files, and nothing to change", async () => {
    started();
    const view = await section();
    click(view, "See these balances");
    await view.findByRole("heading", { name: /^Balances on/u });
    expect(view.getByText(/^For: Two wells/u)).toBeTruthy();
    expect(view.getByText("Why it differs: Found a deposit")).toBeTruthy();
    expect(
      view.getByRole("heading", { name: "Against your old books" }),
    ).toBeTruthy();
    await view.findByRole("heading", {
      name: "Accounts these books start with",
    });
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Close these balances", "Download file"]);
    expect(view.queryByRole("textbox")).toBeNull();
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByText(/can go on from here/u)).toBeNull();
    click(view, "Close these balances");
    expect(view.queryByRole("heading", { name: /^Balances on/u })).toBeNull();
  });

  it("gives a person who can only look the same balances without the files", async () => {
    started();
    world.capabilities = ["accounting.view"];
    const view = await section();
    click(view, "See these balances");
    await view.findByText("Letter of the trust");
    expect(view.queryByRole("button", { name: /Download/u })).toBeNull();
  });
});
