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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { FIELD_ACCOUNTS_QUERY_KEY } from "../../../../../apps/admin/app/(app)/field-accounts/field-accounts-api";
import FieldAccountsPage from "../../../../../apps/admin/app/(app)/field-accounts/page-client";
import SetUpPage from "../../../../../apps/admin/app/(app)/field-accounts/set-up/page-client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  OpeningCauseCode,
  OpeningReview,
  Openings,
} from "@asym/api/field-accounts/opening/answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const DOORWAY = "/api/admin/field-accounts";
const OPENINGS = `${DOORWAY}/opening`;
const REVIEW = `${OPENINGS}/review`;
const DISCARD = `${OPENINGS}/withdraw`;
const COMPARISON = `${DOORWAY}/opening-shadow`;

const ENTITY = "22222222-2222-4222-8222-222222222222";
const SECOND = "33333333-3333-4333-8333-333333333333";
const MANIFEST = "44444444-4444-4444-8444-444444444444";
const TODAY = "2027-03-10";
const FIRST_DAY = "2027-03-01";
const PREPARED = "a".repeat(64);
const DIFFERENT = "b".repeat(64);

const STATEMENT =
  "Outside Asym, this legal entity has nothing from before the first day.";

const READ_ONLY =
  "Read-only comparison - no balances, reservations, obligations, statements, messages, accounting releases, payroll drafts, reimbursements, provider writes, or external feeds will be created.";

const PROHIBITED =
  /\b(?:available|withdraw\w*|wallet|payable|payroll|reconciled|synced|exported|completed?|ready|guaranteed|your money|phase|cohort|manifest|disposition|digest|ledger|boundary|residual|activate\w*)\b|field_accounts|_|[0-9a-f]{12}/iu;

const WORKERS_NOT_NAMED =
  /The names of workers can be protected, so they aren’t shown here\./u;

type Entity = Openings["legalEntities"][number];

type Opening = Entity["currencies"][number]["opening"];

const prepared = {
  version: 1,
  state: "prepared",
  recordedAt: "2027-03-03T15:05:00Z",
  recordedBy: "Ana Ruiz",
  throughDate: FIRST_DAY,
  timeZone: "America/Chicago",
  manifestSha256: PREPARED,
} satisfies Opening;

const discarded = {
  version: 2,
  state: "withdrawn",
  recordedAt: "2027-03-04T15:05:00Z",
  recordedBy: "Ben Ode",
  throughDate: null,
  timeZone: null,
  manifestSha256: null,
} satisfies Opening;

const entityWith = (
  opening: Opening,
  changes: Partial<Entity> = {},
): Entity => ({
  id: ENTITY,
  name: "Quiet Org Inc.",
  timeZone: "America/Chicago",
  today: TODAY,
  currencies: [{ currency: "usd", accounts: 2, opening }],
  ...changes,
});

const review: OpeningReview = {
  outcome: "reviewed",
  version: 0,
  throughDate: FIRST_DAY,
  timeZone: "America/Chicago",
  accounts: [
    {
      id: "55555555-5555-4555-8555-555555555555",
      name: "Chen family",
      positionMinor: "0",
    },
    {
      id: "66666666-6666-4666-8666-666666666666",
      name: "Lisbon team",
      positionMinor: "0",
    },
  ],
  leftOut: [],
  carriedForward: { reimbursements: 0, amountMinor: "0" },
  statement: STATEMENT,
  reviewedSha256: PREPARED,
};

const causeOf = (
  code: OpeningCauseCode,
  facts: number | null = null,
  earliestOn: string | null = null,
) => ({ code, facts, earliestOn });

const blockedBy = (...causes: ReturnType<typeof causeOf>[]) => ({
  outcome: "blocked",
  causes,
});

const RIGHTS = ["field_accounts.view", "field_accounts.prepare_opening"];

const commandSchema = z.record(z.string(), z.unknown());

type Command = z.infer<typeof commandSchema>;

const FOUND = {
  state: "found",
  doorway: {
    status: "not_started",
    legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
    observedAt: "2027-03-10T15:00:00Z",
  },
};

let stored: Entity[];
let readDoorway: () => Response;
let readAnswer: (() => Response) | null;
let client: QueryClient;
const reads = vi.fn<(url: string) => void>();
const compared = vi.fn<(url: URL) => void>();
const reviewed = vi.fn<(day: string) => Response | Promise<Response>>();
const saving = vi.fn<(command: Command) => Response | Promise<Response>>();
const discarding = vi.fn<(command: Command) => Response | Promise<Response>>();

const refuse = (status: number, code: string, error: string) =>
  Response.json({ code, error }, { status });

const lost = () => new Response("", { status: 502 });

const saved = (version: number, superseded = false) =>
  Response.json({
    outcome: superseded ? "exact_replay" : "applied",
    version,
    state: "prepared",
    manifestId: MANIFEST,
    manifestSha256: PREPARED,
    superseded,
  });

const removed = (version: number) =>
  Response.json({
    outcome: "applied",
    version,
    state: "withdrawn",
    manifestId: MANIFEST,
    manifestSha256: null,
    superseded: false,
  });

async function answer(input: RequestInfo | URL, init?: RequestInit) {
  const url = z.string().parse(input);

  if (url === "/api/auth/session") {
    return Response.json({
      user: { id: "staff", email: "staff@example.test" },
    });
  }

  if (init?.method === "POST") {
    const command = commandSchema.parse(
      JSON.parse(z.string().parse(init.body)),
    );

    return await (url === DISCARD ? discarding : saving)(command);
  }

  const asked = new URL(url, "http://localhost");

  if (asked.pathname === COMPARISON) {
    compared(asked);

    return Response.json({ outcome: "found", opening: null, shadow: null });
  }

  reads(url);

  if (url === DOORWAY) {
    return readDoorway();
  }

  if (url === OPENINGS) {
    return (
      readAnswer?.() ??
      Response.json({ outcome: "found", legalEntities: stored })
    );
  }

  expect(asked.pathname).toBe(REVIEW);

  return await reviewed(asked.searchParams.get("throughDate") ?? "");
}

function show(page = <SetUpPage />, capabilities = RIGHTS) {
  vi.stubGlobal("fetch", vi.fn(answer));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: "staff",
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: "staff@example.test",
          role: "staff",
          capabilities,
        })}
      >
        {page}
      </MCProvider>
    </QueryClientProvider>,
  );
}

const button = (name: string) => screen.getByRole("button", { name });

const day = () => screen.getByLabelText<HTMLInputElement>("First day");

const chooseDay = (value: string) =>
  fireEvent.change(day(), { target: { value } });

const statement = () => screen.getByRole("checkbox", { name: STATEMENT });

const setup = () => screen.getByRole("region", { name: "Your setup" });

const announced = () =>
  within(setup())
    .getAllByRole("status")
    .map(({ textContent }) => textContent)
    .join("");

const focusOnTheAnswer = () =>
  waitFor(() => expect(document.activeElement?.textContent).toBe(announced()));

const pageText = () => (document.body.textContent ?? "").replace(READ_ONLY, "");

async function press(name: string) {
  await waitFor(() =>
    expect(button(name).getAttribute("aria-disabled")).not.toBe("true"),
  );
  button(name).focus();
  fireEvent.click(button(name));
}

async function choose(field: string, name: string) {
  const list = screen.getByRole("combobox", { name: field });
  fireEvent.click(list);
  const option = await screen.findByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: field }).textContent).toContain(
      name,
    ),
  );
}

async function reviewFor(value: string, name = "Review") {
  await screen.findByLabelText("First day");
  chooseDay(value);
  await press(name);
}

const sentTo = (
  place: typeof saving | typeof discarding,
  call: number,
): Command | undefined => place.mock.calls[call]?.[0];

beforeEach(() => {
  stored = [entityWith(null)];
  readDoorway = () => Response.json(FOUND);
  readAnswer = null;
  reviewed.mockImplementation((throughDate) =>
    Response.json({ ...review, throughDate }),
  );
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
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("where the setup is found", () => {
  const WAY_IN = "Set up Field Accounts";

  it("is linked from Field Accounts for the people who may prepare an opening, and for nobody else", async () => {
    show(<FieldAccountsPage />);
    expect(
      (await screen.findByRole("link", { name: WAY_IN })).getAttribute("href"),
    ).toMatch(/\/field-accounts\/set-up$/u);
    cleanup();
    show(<FieldAccountsPage />, [
      "field_accounts.view",
      "field_accounts.manage_publication",
    ]);
    await screen.findByText("Field Accounts haven’t started yet");
    expect(screen.queryByText(/set up/iu)).toBeNull();
  });

  it("is not linked before the organization has a legal entity", async () => {
    readDoorway = () =>
      Response.json({ state: "blocked", reason: "legal_entity_missing" });
    show(<FieldAccountsPage />);
    await screen.findByText("No legal entity yet");
    expect(screen.queryByRole("link", { name: WAY_IN })).toBeNull();
  });

  it("answers as an unknown address, and asks for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() =>
      show(<SetUpPage />, [
        "field_accounts.view",
        "field_accounts.manage_assignments",
      ]),
    ).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([403, 404])(
    "answers as an unknown address once the server says %s",
    async (status) => {
      vi.spyOn(console, "error").mockReturnValue();
      const thrown = vi.fn<(event: ErrorEvent) => void>();
      addEventListener("error", thrown);
      readAnswer = () => refuse(status, "x", "x");
      show();
      await waitFor(() =>
        expect(thrown.mock.calls[0]?.[0].error).toMatchObject({
          digest: "NEXT_HTTP_ERROR_FALLBACK;404",
        }),
      );
      removeEventListener("error", thrown);
      expect(reads.mock.calls).toEqual([[OPENINGS]]);
    },
  );
});

describe("Your setup", () => {
  it("says whose accounts these are, that nothing is prepared, and that nothing starts here", async () => {
    show();
    expect(
      screen.getByRole("heading", { level: 1, name: "Set up Field Accounts" }),
    ).toBeTruthy();
    await screen.findByText(/No opening is prepared yet\./u);
    expect(pageText()).toContain("You can’t bring in earlier balances.");

    const facts = within(setup());
    expect(
      facts.getAllByRole("term").map(({ textContent }) => textContent),
    ).toEqual(["Legal entity", "Currency", "Field Accounts", "Time zone"]);
    expect(
      facts.getAllByRole("definition").map(({ textContent }) => textContent),
    ).toEqual(["Quiet Org Inc.", "USD", "2", "America/Chicago"]);
    expect(pageText()).toMatch(/Nothing on this page starts them\./u);
    expect(pageText()).toMatch(/can’t be started yet/u);
    expect(
      screen.getByRole("link", { name: "Field Accounts" }).getAttribute("href"),
    ).toMatch(/\/field-accounts$/u);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /start|discard/iu }),
    ).toBeNull();
    expect(pageText()).not.toMatch(PROHIBITED);
    expect(pageText()).not.toMatch(/%|\b(?:step|progress)\b/iu);
  });

  it("offers today as the first day, and the prepared day once there is one", async () => {
    show();
    await screen.findByLabelText("First day");
    expect(day().value).toBe(TODAY);
    expect(day().max).toBe(TODAY);
    cleanup();
    stored = [entityWith(prepared)];
    show();
    await screen.findByLabelText("First day");
    expect(day().value).toBe(FIRST_DAY);
  });

  it("says who prepared the opening and when, or who discarded the last one", async () => {
    stored = [entityWith(prepared)];
    show();
    const now = await screen.findByText(/An opening is prepared/u);
    expect(
      [...now.querySelectorAll("time")].map(({ dateTime }) => dateTime),
    ).toEqual([FIRST_DAY, prepared.recordedAt]);
    expect(now.textContent).toContain("Ana Ruiz");
    expect(now.textContent).toContain("begin at zero");
    expect(pageText()).not.toMatch(PROHIBITED);

    cleanup();
    stored = [entityWith(discarded)];
    show();
    const before = await screen.findByText(/No opening is prepared now\./u);
    expect(before.textContent).toContain("Ben Ode discarded the last one");
    expect(screen.queryByRole("button", { name: /discard/iu })).toBeNull();
  });

  it("says when the time zone has changed since the opening was prepared", async () => {
    stored = [entityWith(prepared, { timeZone: "America/New_York" })];
    show();
    await expect(
      screen.findByText(
        /time zone has changed since, from America\/Chicago to America\/New_York/u,
      ),
    ).resolves.toBeTruthy();
  });

  it("asks which legal entity and currency first, and shows nothing before", async () => {
    stored = [
      entityWith(prepared),
      entityWith(null, {
        id: SECOND,
        name: "Second Org",
        currencies: [
          { currency: "eur", accounts: 1, opening: null },
          { currency: "usd", accounts: 3, opening: discarded },
        ],
      }),
    ];
    show();
    await screen.findByRole("combobox", { name: "Legal entity" });
    expect(screen.queryByRole("region", { name: "Your setup" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Currency" })).toBeNull();

    await choose("Legal entity", "Second Org");
    expect(screen.queryByRole("region", { name: "Your setup" })).toBeNull();
    await choose("Currency", "USD");
    expect(within(setup()).getByText("3")).toBeTruthy();
    expect(within(setup()).getByText(/Ben Ode discarded/u)).toBeTruthy();

    await choose("Legal entity", "Quiet Org Inc.");
    expect(within(setup()).getByText(/Ana Ruiz prepared/u)).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Currency" })).toBeNull();
    await choose("Legal entity", "Second Org");
    expect(screen.queryByRole("region", { name: "Your setup" })).toBeNull();
  });

  it("explains a legal entity without a field account, and where to create one", async () => {
    stored = [entityWith(null, { currencies: [] })];
    show();
    await screen.findByText(/no field account yet/u);
    expect(screen.queryByLabelText("First day")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: /support assignment/iu })
        .getAttribute("href"),
    ).toMatch(/\/field-accounts$/u);
  });

  it("explains a missing time zone, and offers no day to choose", async () => {
    stored = [entityWith(null, { timeZone: null, today: null })];
    show();
    await screen.findByText(/no time zone yet/iu);
    expect(pageText()).toMatch(/Administration, Payment accounts/u);
    expect(within(setup()).getByText("Not chosen yet")).toBeTruthy();
    expect(screen.queryByLabelText("First day")).toBeNull();
    expect(screen.queryByRole("button", { name: /review/iu })).toBeNull();
  });

  it("says that it is loading, what went wrong, and reads again on request", async () => {
    readAnswer = () => refuse(500, "failed", "x");
    show();
    expect(screen.getByRole("status").textContent).toBe("Loading the setup");
    await screen.findByText("The setup couldn’t load");
    expect(screen.queryByRole("region", { name: "Your setup" })).toBeNull();
    readAnswer = null;
    await press("Refresh");
    await screen.findByText(/No opening is prepared yet\./u);
    expect(pageText()).toContain("You can’t bring in earlier balances.");
    expect(screen.queryByText("The setup couldn’t load")).toBeNull();

    readAnswer = () => refuse(503, "failed", "x");
    await press("Refresh");
    await screen.findByText("Couldn’t refresh the setup");
    expect(screen.getByText(/No opening is prepared yet\./u)).toBeTruthy();
    expect(document.activeElement).toBe(button("Refresh"));
  });
});

describe("AL-1219: Try and compare on the same page", () => {
  const comparison = () =>
    screen.queryByRole("region", { name: "Try and compare" });

  it("compares the chosen legal entity and currency, and nothing before both are chosen", async () => {
    stored = [
      entityWith(prepared),
      entityWith(null, {
        id: SECOND,
        name: "Second Org",
        currencies: [
          { currency: "eur", accounts: 1, opening: null },
          { currency: "usd", accounts: 3, opening: discarded },
        ],
      }),
    ];
    show();
    await screen.findByRole("combobox", { name: "Legal entity" });
    await choose("Legal entity", "Second Org");
    expect(comparison()).toBeNull();
    expect(compared).not.toHaveBeenCalled();

    await choose("Currency", "USD");
    await waitFor(() => expect(compared).toHaveBeenCalledOnce());
    expect(comparison()?.textContent).toContain(READ_ONLY);
    expect(
      Object.fromEntries(compared.mock.calls[0]?.[0].searchParams ?? []),
    ).toEqual({ legalEntityId: SECOND, currency: "usd" });
    expect(
      setup().compareDocumentPosition(comparison() ?? setup()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("reads the comparison again once an opening is prepared", async () => {
    show();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    const before = compared.mock.calls.length;
    saving.mockImplementation(() => {
      stored = [entityWith(prepared)];

      return saved(1);
    });
    await press("Prepare the opening");
    await waitFor(() =>
      expect(compared.mock.calls.length).toBeGreaterThan(before),
    );
  });
});

describe("a review", () => {
  it("keeps the focus, says when it is finished, and shows how the accounts begin", async () => {
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("heading", { name: "What this opening says" });

    expect(reads).toHaveBeenLastCalledWith(
      `${REVIEW}?${new URLSearchParams({
        legalEntityId: ENTITY,
        currency: "usd",
        throughDate: FIRST_DAY,
      })}`,
    );
    expect(document.activeElement).toBe(button("Review again"));
    expect(announced()).toMatch(/The review is finished.*Nothing is saved/u);
    expect(pageText()).toMatch(/2 field accounts begin at zero on March 1/u);
    expect(screen.queryByText("Lisbon team")).toBeNull();

    fireEvent.click(button("Field Accounts in this opening"));

    const names = await screen.findByRole("list", {
      name: "Field Accounts in this opening",
    });

    expect(
      within(names)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["Chen family$0.00", "Lisbon team$0.00"]);
    expect(pageText()).toMatch(/holds no gift or payment from before/u);
    expect(pageText()).toMatch(/No approved expense was still owed/u);
    expect(pageText()).not.toMatch(PROHIBITED);
  });

  it("speaks of the names of workers only where a gift to one stays out", async () => {
    reviewed.mockReturnValue(
      Response.json({
        ...review,
        leftOut: [
          {
            reason: "link_stopped",
            fundId: ENTITY,
            fundName: "Building fund",
            facts: 1,
            amountMinor: "100",
          },
          {
            reason: "test_payment",
            fundId: null,
            fundName: null,
            facts: 1,
            amountMinor: "100",
          },
        ],
      }),
    );
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("list", { name: "What stays out" });
    expect(pageText()).toMatch(/Building fund: 1 gift, \$1\.00/u);
    expect(pageText()).not.toMatch(WORKERS_NOT_NAMED);
  });

  it("says what stays out, why, how much it is, and what stays owed", async () => {
    reviewed.mockReturnValue(
      Response.json({
        ...review,
        leftOut: [
          {
            reason: "not_linked",
            fundId: ENTITY,
            fundName: "Building fund",
            facts: 2,
            amountMinor: "150000",
          },
          {
            reason: "not_linked",
            fundId: SECOND,
            fundName: "Water wells",
            facts: 1,
            amountMinor: "2550",
          },
          {
            reason: "link_stopped",
            fundId: null,
            fundName: null,
            facts: 1,
            amountMinor: "100",
          },
          {
            reason: "fee_cover",
            fundId: null,
            fundName: null,
            facts: 3,
            amountMinor: "90",
          },
        ],
        carriedForward: { reimbursements: 2, amountMinor: "12345" },
      }),
    );
    show();
    await reviewFor(FIRST_DAY);
    const list = await screen.findByRole("list", { name: "What stays out" });
    expect([...list.children].map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(
        /counted for no field account.*3 gifts, \$1,525\.50.*Building fund.*2 gifts, \$1,500\.00.*Water wells.*1 gift, \$25\.50/u,
      ),
      expect.stringMatching(
        /stopped counting.*1 gift, \$1\.00.*Given to workers: 1 gift, \$1\.00/u,
      ),
      expect.stringMatching(/fees.*3 amounts, \$0\.90/u),
    ]);
    expect(pageText()).toMatch(/Each part of a divided gift counts as one\./u);
    expect(pageText()).toMatch(WORKERS_NOT_NAMED);
    expect(pageText()).toMatch(
      /2 approved expenses, \$123\.45 in all, were still owed/u,
    );
    expect(pageText()).toMatch(/pays and closes nothing/u);
    expect(pageText()).not.toMatch(PROHIBITED);
  });

  it.each([
    ["", "Choose a day."],
    ["2027-03-11", "Choose today or an earlier day."],
    ["1999-12-31", "Choose a day from the year 2000 on."],
  ])("asks nothing of the server for the day %j", async (value, words) => {
    show();
    await reviewFor(value);
    const problem = await screen.findByRole("link", { name: words });
    const summary = problem.closest('[role="alert"]');
    expect(summary?.textContent).toContain("This can’t be reviewed yet");
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(day().getAttribute("aria-invalid")).toBe("true");
    expect(
      document.querySelector(
        `#${CSS.escape(day().getAttribute("aria-describedby") ?? "")}`,
      )?.textContent,
    ).toBe(words);
    fireEvent.click(problem);
    expect(document.activeElement).toBe(day());
    expect(reviewed).not.toHaveBeenCalled();
    chooseDay(FIRST_DAY);
    expect(screen.queryByText(words)).toBeNull();
  });

  it("is gone as soon as another day is chosen", async () => {
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("heading", { name: "What this opening says" });
    chooseDay("2027-03-02");
    expect(
      screen.queryByRole("heading", { name: "What this opening says" }),
    ).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(announced()).toBe("");
  });

  it("never shows the answer for a day that was changed meanwhile", async () => {
    let finish = (_: Response) => {};

    reviewed.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    show();
    await reviewFor(FIRST_DAY);
    await waitFor(() => expect(reviewed).toHaveBeenCalledOnce());
    expect(announced()).toMatch(/going through everything/u);
    chooseDay("2027-03-02");
    finish(Response.json(review));
    await press("Review");
    await screen.findByRole("heading", { name: "What this opening says" });
    expect(pageText()).toMatch(/begin at zero on March 2/u);
    expect(pageText()).not.toMatch(/begin at zero on March 1/u);
  });

  it("can be asked for again when it didn’t finish", async () => {
    reviewed.mockReturnValueOnce(
      refuse(503, "failed", "The review couldn’t be finished. Try again."),
    );
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByText("The review wasn’t finished");
    expect(screen.queryByRole("checkbox")).toBeNull();
    await press("Review");
    await screen.findByRole("heading", { name: "What this opening says" });
    expect(screen.queryByText("The review wasn’t finished")).toBeNull();
  });
});

describe("what stands in the way", () => {
  const CAUSES: [OpeningCauseCode, RegExp][] = [
    ["accounts_missing", /no field account yet/u],
    ["already_started", /have started/u],
    ["accounts_in_use", /already has an entry/u],
    ["time_zone_missing", /no time zone/u],
    ["day_not_begun", /hasn’t begun yet/u],
    ["earlier_support", /4 earlier gifts were support/u],
    ["gift_not_posted", /4 earlier gifts aren’t posted yet/u],
    ["payment_open", /4 earlier payments are still open/u],
    ["reimbursement_paid", /4 earlier reimbursement payments/u],
  ];

  it.each(CAUSES)(
    "%s: names the cause, what it means, who clears it, how, and when it is cleared",
    async (code, title) => {
      const counted = title.source.startsWith("4");
      reviewed.mockReturnValue(
        Response.json(
          blockedBy(counted ? causeOf(code, 4, "2027-01-15") : causeOf(code)),
        ),
      );
      show();
      await reviewFor(FIRST_DAY);
      await screen.findByRole("heading", { name: "What stands in the way" });
      const cause = screen.getByRole("listitem", { name: title });
      expect(
        within(cause)
          .getAllByRole("term")
          .map(({ textContent }) => textContent),
      ).toEqual([
        "Why it matters",
        "Who can clear it",
        "What to do",
        "Cleared when",
      ]);

      for (const words of within(cause).getAllByRole("definition")) {
        expect(words.textContent?.length ?? 0).toBeGreaterThan(10);
      }

      expect(announced()).toMatch(/isn’t possible yet.*1 reason/u);
      expect(document.activeElement).toBe(button("Review again"));
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.queryByRole("button", { name: /prepare/iu })).toBeNull();
      expect(pageText()).not.toMatch(PROHIBITED);
      expect(pageText()).not.toContain(code);
    },
  );

  it("counts one fact as one", async () => {
    reviewed.mockReturnValue(
      Response.json(
        blockedBy(
          causeOf("earlier_support", 1, "2027-01-15"),
          causeOf("gift_not_posted", 1, "2027-01-15"),
          causeOf("payment_open", 1, "2027-01-15"),
          causeOf("reimbursement_paid", 1, "2027-01-15"),
        ),
      ),
    );
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("heading", { name: "What stands in the way" });
    expect(
      screen
        .getAllByRole("heading", { level: 4 })
        .map(({ textContent }) => textContent),
    ).toEqual([
      "1 earlier gift was support",
      "1 earlier gift isn’t posted yet",
      "1 earlier payment is still open",
      "1 earlier reimbursement payment",
    ]);
    expect(announced()).toMatch(/4 reasons/u);
  });

  it("leads to the gifts, payments and reimbursements themselves", async () => {
    reviewed.mockReturnValue(
      Response.json(
        blockedBy(
          causeOf("gift_not_posted", 2, "2027-01-15"),
          causeOf("reimbursement_paid", 1, "2027-02-01"),
        ),
      ),
    );
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("heading", { name: "What stands in the way" });
    expect(
      screen.getByRole("link", { name: "Contributions" }).getAttribute("href"),
    ).toMatch(/\/contributions$/u);
    expect(
      screen.getByRole("link", { name: "Reimbursements" }).getAttribute("href"),
    ).toMatch(/\/field-accounts\/reimbursements$/u);
  });

  it("offers the earliest day of all causes, reviews it, and moves the focus to the answer", async () => {
    reviewed.mockReturnValueOnce(
      Response.json(
        blockedBy(
          causeOf("earlier_support", 3, "2026-11-02"),
          causeOf("payment_open", 1, "2026-10-05"),
        ),
      ),
    );
    show();
    await reviewFor(FIRST_DAY);
    await press("Use October 5, 2026 and review again");
    await screen.findByRole("heading", { name: "What this opening says" });
    expect(reviewed.mock.calls).toEqual([[FIRST_DAY], ["2026-10-05"]]);
    expect(day().value).toBe("2026-10-05");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("role")).toBe("status"),
    );
    expect(document.activeElement?.textContent).toMatch(/is finished/u);
  });

  it("goes back one more day when the offered one didn’t get past the cause", async () => {
    reviewed.mockReturnValue(
      Response.json(blockedBy(causeOf("earlier_support", 1, "2027-01-15"))),
    );
    show();
    await reviewFor("2027-01-15");
    await screen.findByRole("button", {
      name: "Use January 14, 2027 and review again",
    });
    expect(pageText()).toMatch(/Choose January 14, 2027 or an earlier day\./u);
  });

  it("offers no other day for a cause that a day can’t clear", async () => {
    reviewed.mockReturnValue(
      Response.json(
        blockedBy(causeOf("accounts_missing"), causeOf("already_started")),
      ),
    );
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("heading", { name: "What stands in the way" });
    expect(screen.queryByRole("button", { name: /^Use/u })).toBeNull();
    expect(pageText()).not.toMatch(/Earlier amounts/u);
  });

  it("says that earlier amounts can’t be brought in yet, and what that needs", async () => {
    reviewed.mockReturnValue(
      Response.json(blockedBy(causeOf("earlier_support", 3, "1998-05-01"))),
    );
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("heading", { name: "What stands in the way" });
    expect(pageText()).toMatch(/Earlier amounts can’t be brought in yet/u);
    expect(pageText()).toMatch(
      /private files.*way to check them.*protection for the people/u,
    );
    expect(screen.queryByRole("button", { name: /^Use/u })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /upload|import/iu }),
    ).toBeNull();
  });
});

describe("preparing the opening", () => {
  it("asks for the statement first, beside it and in one list", async () => {
    show();
    await reviewFor(FIRST_DAY);
    await screen.findByRole("checkbox", { name: STATEMENT });
    expect(statement().getAttribute("aria-checked")).toBe("false");
    expect(pageText()).toMatch(/If it isn’t true, don’t prepare an opening/u);
    await press("Prepare the opening");

    const summary = (
      await screen.findByText("It wasn’t saved")
    ).closest<HTMLElement>('[role="alert"]');

    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(statement().getAttribute("aria-invalid")).toBe("true");
    fireEvent.click(
      screen.getByRole("link", { name: "Tick the box if this is true." }),
    );
    expect(document.activeElement).toBe(statement());
    expect(saving).not.toHaveBeenCalled();
  });

  it("sends exactly what was reviewed, says that nothing has started, and shows the new state", async () => {
    show();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    saving.mockImplementation(() => {
      stored = [entityWith(prepared)];

      return saved(1);
    });
    await press("Prepare the opening");
    await screen.findByText(/An opening is prepared/u);

    expect(sentTo(saving, 0)).toStrictEqual({
      legalEntityId: ENTITY,
      currency: "usd",
      expectedVersion: 0,
      throughDate: FIRST_DAY,
      reviewedSha256: PREPARED,
      stated: true,
      commandId: expect.stringMatching(/^[0-9a-f-]{36}$/u) as unknown,
    });
    await waitFor(() =>
      expect(announced()).toBe("The opening is prepared. Nothing has started."),
    );
    await focusOnTheAnswer();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/No opening is prepared yet/u)).toBeNull();
    expect(saving).toHaveBeenCalledOnce();
    expect(pageText()).not.toMatch(PROHIBITED);
  });

  it("never shows it as saved before the server says so", async () => {
    let finish = (_: Response) => {};

    saving.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    show();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    await press("Prepare the opening");
    await screen.findByRole("button", { name: "Saving…" });
    fireEvent.click(button("Saving…"));
    expect(announced()).not.toMatch(/prepared/u);
    expect(screen.getByText(/No opening is prepared yet\./u)).toBeTruthy();
    stored = [entityWith(prepared)];
    finish(saved(1));
    await screen.findByText(/An opening is prepared/u);
    expect(saving).toHaveBeenCalledOnce();
  });

  it.each([
    [409, "stale", "Something changed since you reviewed this."],
    [409, "blocked", "Something now stands in the way of this opening."],
    [404, "not_found", "These Field Accounts weren’t found."],
  ])(
    "drops the review when the server answers %s %s, and offers another one",
    async (status, code, words) => {
      show();
      await reviewFor(FIRST_DAY);
      fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
      saving.mockReturnValue(refuse(status, code, words));
      await press("Prepare the opening");

      const alert = (await screen.findByText(words)).closest<HTMLElement>(
        '[role="alert"]',
      );

      await waitFor(() => expect(document.activeElement).toBe(alert));
      expect(screen.queryByRole("checkbox")).toBeNull();

      if (!alert) {
        throw new Error("The refusal is missing");
      }

      fireEvent.click(
        within(alert).getByRole("button", { name: "Review again" }),
      );
      await screen.findByRole("checkbox", { name: STATEMENT });
      expect(statement().getAttribute("aria-checked")).toBe("false");
      expect(screen.queryByText(words)).toBeNull();
    },
  );

  it("sends the same request again after a lost answer, and another one after a change", async () => {
    show();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    saving.mockImplementationOnce(lost).mockImplementationOnce(lost);
    await press("Prepare the opening");
    await screen.findByText("It may have been saved");
    expect(statement().getAttribute("aria-checked")).toBe("true");
    await press("Try again");
    await waitFor(() => expect(saving).toHaveBeenCalledTimes(2));
    expect(sentTo(saving, 1)).toStrictEqual(sentTo(saving, 0));

    await reviewFor("2027-03-02", "Review");
    expect(screen.queryByText("It may have been saved")).toBeNull();
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    saving.mockReturnValue(saved(1));
    await press("Prepare the opening");
    await waitFor(() => expect(saving).toHaveBeenCalledTimes(3));
    expect(sentTo(saving, 2)?.commandId).not.toBe(sentTo(saving, 0)?.commandId);
  });

  it("finds out by itself that a request with a lost answer was saved", async () => {
    show();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    saving.mockImplementation(() => {
      stored = [entityWith(prepared)];

      return lost();
    });
    await press("Prepare the opening");
    await waitFor(() =>
      expect(announced()).toBe("The opening is prepared. Nothing has started."),
    );
    await focusOnTheAnswer();
    expect(screen.queryByText("It may have been saved")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(saving).toHaveBeenCalledOnce();
  });

  it("keeps the review and the statement when nothing changed on a refresh", async () => {
    show();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    await press("Refresh");
    await waitFor(() =>
      expect(button("Refresh").getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(statement().getAttribute("aria-checked")).toBe("true");
    expect(reviewed).toHaveBeenCalledOnce();
  });

  it("says when somebody changed the opening after it was saved", async () => {
    show();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    saving.mockImplementation(() => {
      stored = [entityWith(discarded)];

      return saved(1, true);
    });
    await press("Prepare the opening");
    await screen.findByText(/No opening is prepared now\./u);
    await waitFor(() =>
      expect(announced()).toMatch(/somebody changed the opening after that/iu),
    );
    expect(announced()).not.toMatch(/is prepared\./u);
  });
});

describe("a prepared opening", () => {
  beforeEach(() => {
    stored = [entityWith(prepared)];
    reviewed.mockImplementation((throughDate) =>
      Response.json({ ...review, version: 1, throughDate }),
    );
  });

  it("needs nothing when the review says exactly the same", async () => {
    show();
    await reviewFor(FIRST_DAY, "Review again");
    await screen.findByText(/exactly what is prepared/u);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /prepare/iu })).toBeNull();
  });

  it("can be prepared again when something is different now", async () => {
    reviewed.mockReturnValue(
      Response.json({ ...review, version: 1, reviewedSha256: DIFFERENT }),
    );
    show();
    await reviewFor(FIRST_DAY, "Review again");
    await screen.findByText(/Something has changed since/u);
    fireEvent.click(statement());
    saving.mockReturnValue(saved(2));
    await press("Prepare it again");
    await waitFor(() => expect(saving).toHaveBeenCalledOnce());
    expect(sentTo(saving, 0)).toMatchObject({
      expectedVersion: 1,
      reviewedSha256: DIFFERENT,
    });
  });

  it("says that another first day would take its place", async () => {
    reviewed.mockReturnValue(
      Response.json({
        ...review,
        version: 1,
        throughDate: "2027-02-01",
        reviewedSha256: DIFFERENT,
      }),
    );
    show();
    await reviewFor("2027-02-01", "Review again");
    await screen.findByRole("button", { name: "Prepare it again" });
    expect(pageText()).toMatch(/takes the place of the one for March 1, 2027/u);
    expect(pageText()).not.toMatch(/Something has changed since/u);
  });

  it("drops a review that somebody else’s change has overtaken", async () => {
    reviewed.mockReturnValue(
      Response.json({ ...review, version: 1, reviewedSha256: DIFFERENT }),
    );
    show();
    await reviewFor(FIRST_DAY, "Review again");
    await screen.findByRole("checkbox", { name: STATEMENT });
    stored = [entityWith({ ...discarded, version: 2 })];
    await press("Refresh");
    await screen.findByText(/Somebody changed this opening meanwhile/u);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("reads the state again when the review already knows a newer one", async () => {
    show();
    await screen.findByText(/Ana Ruiz prepared it/u);
    reviewed.mockImplementation((throughDate) =>
      Response.json({ ...review, version: 2, throughDate }),
    );
    stored = [entityWith({ ...prepared, version: 2, recordedBy: "Cleo Park" })];
    await reviewFor(FIRST_DAY, "Review again");
    await expect(
      screen.findByText(/Cleo Park prepared it/u),
    ).resolves.toBeTruthy();
  });

  const question = () => screen.findByRole("alertdialog");

  it("is discarded only after a second question, and says so", async () => {
    show();
    await screen.findByText(/An opening is prepared/u);
    await press("Discard this opening");
    const dialog = await question();
    expect(dialog.textContent).toMatch(/Nothing else changes/u);
    expect(discarding).not.toHaveBeenCalled();
    discarding.mockImplementation(() => {
      stored = [entityWith({ ...discarded, version: 2 })];

      return removed(2);
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await screen.findByText(/No opening is prepared now\./u);
    expect(sentTo(discarding, 0)).toStrictEqual({
      legalEntityId: ENTITY,
      currency: "usd",
      expectedVersion: 1,
      commandId: expect.stringMatching(/^[0-9a-f-]{36}$/u) as unknown,
    });
    await waitFor(() => expect(announced()).toBe("The opening is discarded."));
    await focusOnTheAnswer();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(pageText()).not.toMatch(PROHIBITED);
  });

  it("stays when the question is answered with no, and gives the focus back", async () => {
    show();
    await screen.findByText(/An opening is prepared/u);
    await press("Discard this opening");
    fireEvent.click(
      within(await question()).getByRole("button", { name: "Keep it" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(button("Discard this opening")),
    );
    expect(discarding).not.toHaveBeenCalled();
  });

  it("keeps the question open after a lost answer, and sends the same request again", async () => {
    show();
    await screen.findByText(/An opening is prepared/u);
    await press("Discard this opening");
    const dialog = await question();
    discarding.mockImplementationOnce(lost);
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await within(dialog).findByText("It may have been discarded");
    discarding.mockImplementation(() => {
      stored = [entityWith({ ...discarded, version: 2 })];

      return removed(2);
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await screen.findByText(/No opening is prepared now\./u);
    expect(sentTo(discarding, 1)).toStrictEqual(sentTo(discarding, 0));
  });

  it("finds out by itself that it was discarded when the answer is lost", async () => {
    show();
    await screen.findByText(/An opening is prepared/u);
    await press("Discard this opening");
    discarding.mockImplementation(() => {
      stored = [entityWith({ ...discarded, version: 2 })];

      return lost();
    });
    fireEvent.click(
      within(await question()).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(announced()).toBe("The opening is discarded."));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(discarding).toHaveBeenCalledOnce();
  });

  it("says on the page why it wasn’t discarded", async () => {
    const words =
      "These Field Accounts have started, so their opening can’t be discarded any more.";

    show();
    await screen.findByText(/An opening is prepared/u);
    await press("Discard this opening");
    discarding.mockReturnValue(refuse(409, "blocked", words));
    fireEvent.click(
      within(await question()).getByRole("button", { name: "Discard" }),
    );
    const alert = (await screen.findByText(words)).closest('[role="alert"]');
    expect(alert?.textContent).toContain("It wasn’t discarded");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
});

describe("beside another section of the page", () => {
  const readAgain = () =>
    client.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY });

  function OtherSection({ read }: { read: () => Promise<string> }) {
    const { data } = useQuery({
      queryKey: [...FIELD_ACCOUNTS_QUERY_KEY, "another section"],
      queryFn: read,
    });

    return <p>{data}</p>;
  }

  const showBoth = async () => {
    const read = vi.fn<() => Promise<string>>(() => new Promise(() => {}));
    read.mockResolvedValueOnce("Another section");
    show(
      <>
        <SetUpPage />
        <OtherSection read={read} />
      </>,
    );
    await screen.findByText("Another section");

    return read;
  };

  const readsOfTheSetup = () =>
    reads.mock.calls.filter(([url]) => url === OPENINGS);

  const discard = async () => {
    await screen.findByText(/An opening is prepared/u);
    await press("Discard this opening");
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Discard",
      }),
    );
  };

  it("says that the opening is prepared while the other one still reads", async () => {
    const read = await showBoth();
    await reviewFor(FIRST_DAY);
    fireEvent.click(await screen.findByRole("checkbox", { name: STATEMENT }));
    saving.mockImplementation(() => {
      stored = [entityWith(prepared)];

      return saved(1);
    });
    await press("Prepare the opening");
    await waitFor(() =>
      expect(announced()).toBe("The opening is prepared. Nothing has started."),
    );
    await focusOnTheAnswer();
    expect(read).toHaveBeenCalledTimes(2);
    expect(readsOfTheSetup()).toHaveLength(2);
  });

  it("says that the opening is discarded while the other one still reads", async () => {
    stored = [entityWith(prepared)];
    const read = await showBoth();
    discarding.mockImplementation(() => {
      stored = [entityWith({ ...discarded, version: 2 })];

      return removed(2);
    });
    await discard();
    await waitFor(() => expect(announced()).toBe("The opening is discarded."));
    await focusOnTheAnswer();
    expect(read).toHaveBeenCalledTimes(2);
    expect(readsOfTheSetup()).toHaveLength(2);
  });

  it("says that the opening is discarded although the page showed it before the answer came", async () => {
    let finish = (_: Response) => {};

    discarding.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    stored = [entityWith(prepared)];
    show();
    await discard();
    await waitFor(() => expect(discarding).toHaveBeenCalledOnce());
    stored = [entityWith({ ...discarded, version: 2 })];
    await act(readAgain);
    await screen.findByText(/No opening is prepared now\./u);
    expect(announced()).toBe("");
    finish(removed(2));
    await waitFor(() => expect(announced()).toBe("The opening is discarded."));
    await focusOnTheAnswer();
  });
});
