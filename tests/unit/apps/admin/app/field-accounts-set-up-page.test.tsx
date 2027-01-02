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
import { StartFieldAccounts } from "../../../../../apps/admin/app/(app)/field-accounts/set-up/start-field-accounts";
import { ReviewAndStart } from "../../../../../apps/admin/app/(app)/field-accounts/set-up/review-and-start";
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
import { markRouteRefusal } from "@asym/database/request-scope-headers";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const DOORWAY = "/api/admin/field-accounts";
const OPENINGS = `${DOORWAY}/opening`;
const REVIEW = `${OPENINGS}/review`;
const DISCARD = `${OPENINGS}/withdraw`;
const READINESS = `${DOORWAY}/readiness`;
const corrections = vi.fn<(init?: RequestInit) => Response>();
const CORRECTIONS = `${DOORWAY}/opening-corrections`;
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

const REFERENCE = {
  readinessId: "66666666-6666-4666-8666-666666666666",
  readinessSha256: DIFFERENT,
};

const checked = {
  outcome: "found",
  version: 0,
  checkedAt: "2027-03-03T15:06:00Z",
  proofClass: "synthetic",
  manifestId: MANIFEST,
  shadowId: "55555555-5555-4555-8555-555555555555",
  throughDate: FIRST_DAY,
  timeZone: "America/Chicago",
  boundaryAt: "2027-03-01T06:00:00Z",
  accounts: 2,
  readers: { takingPart: 3, withAccess: 2, nobodyCanOpen: 0 },
  publication: { version: 0, profile: null, effectiveAt: null },
  firstCycle: "monthly",
  optional: [],
  faults: [],
  productionFaults: ["release_evidence_missing", "production_shadow_missing"],
  changes: [],
  review: null,
};

const sealed = {
  ...checked,
  version: 1,
  review: {
    ...REFERENCE,
    proofClass: "synthetic",
    recordedAt: checked.checkedAt,
  },
};

const checks = vi.fn<() => Response | Promise<Response>>();

function readings(body: unknown) {
  const readReview = () => Response.json(body);

  checks.mockImplementation(readReview);
}

const prepareReview = vi.fn<(body: unknown) => Response>();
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

  if (new URL(url, "http://localhost").pathname === READINESS) {
    return init?.method === "POST"
      ? prepareReview(JSON.parse(z.string().parse(init.body)))
      : await checks();
  }

  if (url.startsWith(CORRECTIONS)) {
    return corrections(init);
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
  readings({
    ...checked,
    proofClass: null,
    throughDate: null,
    timeZone: null,
    boundaryAt: null,
    manifestId: null,
    shadowId: null,
    faults: ["opening_missing"],
  });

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
  it("says whose accounts these are, that nothing is prepared, and that live starts remain blocked", async () => {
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
    expect(pageText()).toContain("A live start is still blocked.");
    expect(pageText()).toContain("Your preparation and review are kept.");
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
    await focusOnTheAnswer();
    expect(document.activeElement?.getAttribute("role")).toBe("status");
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
      expect(announced()).toBe(
        "The opening is prepared. Preparing it doesn’t start the accounts.",
      ),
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
      expect(announced()).toBe(
        "The opening is prepared. Preparing it doesn’t start the accounts.",
      ),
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
      expect(announced()).toBe(
        "The opening is prepared. Preparing it doesn’t start the accounts.",
      ),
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

describe("AL-1221 the last step of the reviewed practice opening", () => {
  const start = "/api/admin/field-accounts/start";
  const label = "Start USD Field Accounts on March 1, 2027";

  const props = {
    legalEntityId: ENTITY,
    currency: "usd",
    throughDate: FIRST_DAY,
    readinessId: MANIFEST,
    readinessSha256: PREPARED,
  };

  function receipt(commandId: string) {
    return {
      commandId,
      legalEntityId: ENTITY,
      currency: "usd",
      readinessId: MANIFEST,
      throughDate: FIRST_DAY,
      timeZone: "America/Chicago",
      startedAt: "2027-03-01T06:00:00Z",
      recordedAt: "2027-03-05T00:01:00Z",
      proofClass: "synthetic",
    };
  }

  const rights = [...RIGHTS, "field_accounts.start"];

  function openSetup(
    reply: (url: URL, init?: RequestInit) => Response | Promise<Response>,
  ) {
    stored = [entityWith(prepared)];
    readings(sealed);
    show(<SetUpPage />, rights);
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string, init?: RequestInit) => {
        const address = new URL(input, "http://localhost");

        return address.pathname === start
          ? reply(address, init)
          : answer(input, init);
      }),
    );
  }

  const original = (id: string) => ({
    ...receipt(id),
    readinessId: REFERENCE.readinessId,
  });

  const requestId = (init?: RequestInit) =>
    z
      .object({ commandId: z.guid() })
      .parse(JSON.parse(z.string().parse(init?.body))).commandId;

  const replacement = {
    ...sealed,
    version: 2,
    review: {
      ...sealed.review,
      readinessId: SECOND,
      readinessSha256: PREPARED,
    },
  };

  const absent = () =>
    markRouteRefusal(
      refuse(
        404,
        "not_permitted_or_not_found",
        "Field Accounts weren’t found.",
      ),
    );

  const practice = () =>
    show(<StartFieldAccounts review={props} busy={false} />, [
      ...RIGHTS,
      "field_accounts.start",
    ]);

  it("offers Start after a lost Save reply when a fresh read confirms the review", async () => {
    stored = [entityWith(prepared)];
    readings(checked);
    prepareReview.mockImplementation(() => {
      readings(sealed);

      return lost();
    });
    show(<SetUpPage />, rights);
    await screen.findByText("Save this review");
    await press("Save this review");
    await screen.findByText(/Review saved/u);
    await screen.findByRole("button", { name: label });
    expect(prepareReview).toHaveBeenCalledOnce();
    expect(pageText()).not.toMatch(/couldn’t confirm the review/iu);
    expect(screen.queryByText("Save this review")).toBeNull();
    readings({ ...sealed, changes: ["readers_changed"] });
    await press("Refresh");
    await screen.findByText(/Review out of date/u);
    expect(pageText()).not.toMatch(/couldn’t confirm the review/iu);
    expect(screen.queryByRole("button", { name: label })).toBeNull();
  });

  it("allows the review saved in another tab after the same Finance worker receives a stale answer", async () => {
    stored = [entityWith(prepared)];
    readings(checked);
    prepareReview.mockImplementation(() => {
      readings(sealed);

      return markRouteRefusal(
        refuse(
          409,
          "stale",
          "The opening needs another check. Refresh to see what changed.",
        ),
      );
    });
    show(<SetUpPage />, rights);
    await screen.findByText("Save this review");
    await press("Save this review");
    await screen.findByText(/Review saved/u);
    await screen.findByRole("button", { name: label });
    expect(prepareReview).toHaveBeenCalledOnce();
    expect(pageText()).not.toMatch(/opening needs another check/iu);
    expect(screen.queryByText("Save this review")).toBeNull();
  });

  it("never treats a lost Save reply as permission when the responsibility changes", async () => {
    stored = [entityWith(prepared)];
    readings(checked);
    prepareReview.mockImplementation(() => {
      readings({ ...sealed, changes: ["authority_changed"] });

      return lost();
    });
    show(<SetUpPage />, rights);
    await screen.findByText("Save this review");
    await press("Save this review");
    await screen.findByText(/Review out of date/u);
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(button("Save this review")).toBeTruthy();
  });

  it("keeps a pending start through Refresh, then keeps its receipt when proof changes", async () => {
    let finish = (_: Response) => {};
    let command = "";

    const submit = vi.fn((_url: URL, init?: RequestInit) => {
      command = requestId(init);

      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });

    openSetup(submit);
    await press(label);
    await screen.findByText(/Checking the review and starting/u);

    let refreshed = (_: Response) => {};

    checks.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          refreshed = resolve;
        }),
    );
    await press("Refresh");
    await waitFor(() => expect(checks).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(button("Refresh").getAttribute("aria-disabled")).toBe("true"),
    );
    expect(button(label).getAttribute("aria-disabled")).toBe("true");
    refreshed(Response.json(sealed));
    await waitFor(() =>
      expect(button("Refresh").getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(button(label).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button(label));
    expect(submit).toHaveBeenCalledOnce();

    finish(Response.json({ outcome: "applied", receipt: original(command) }));
    const receiptText = /USD Field Accounts started at zero/u;
    await screen.findByText(receiptText);
    readings({ ...sealed, faults: ["already_started"] });
    await press("Refresh");
    await waitFor(() => expect(checks).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(button("Refresh").getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(screen.getByText(receiptText)).toBeTruthy();
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(submit).toHaveBeenCalledOnce();
  });

  it.each([
    ["same review", sealed],
    [
      "different review",
      {
        ...sealed,
        version: 2,
        review: { ...sealed.review, readinessId: SECOND },
      },
    ],
    ["ineligible review", { ...sealed, faults: ["already_started"] }],
  ] as const)(
    "recovers only the original start on focus after receiving the %s",
    async (_, fresh) => {
      let command = "";
      const lookups: string[] = [];
      const writes: string[] = [];
      openSetup((url, init) => {
        if (init?.method === "POST") {
          command = requestId(init);
          writes.push(command);

          return lost();
        }

        lookups.push(url.search);

        return lookups.length === 1
          ? lost()
          : Response.json({ outcome: "found", receipt: original(command) });
      });
      await press(label);
      await screen.findByText(/couldn’t confirm the start/iu);
      readings(fresh);
      act(() => {
        window.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => expect(checks).toHaveBeenCalledTimes(2));
      await screen.findByText(/USD Field Accounts started at zero/u);

      const query = new URLSearchParams({
        legalEntityId: ENTITY,
        currency: "usd",
        commandId: command,
      });

      expect(lookups).toEqual([`?${query}`, `?${query}`]);
      expect(writes).toEqual([command]);
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    },
  );

  it("never retries an uncertain start against a replacement review and hides it on loss of access", async () => {
    const writes: string[] = [];
    openSetup((_url, init) => {
      if (init?.method === "POST") {
        writes.push(requestId(init));
        readings(replacement);
      }

      return lost();
    });
    await screen.findByText(/Review saved/u);
    await press(label);
    await screen.findByText(/couldn’t confirm the start/iu);
    await press("Refresh");
    await waitFor(() => expect(checks).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(button("Refresh").getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(screen.queryByText("Retry the same start")).toBeNull();
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    await press("Check this start");
    await screen.findByText(/couldn’t confirm the start/iu);
    checks.mockReturnValueOnce(refuse(403, "forbidden", "Access changed"));
    await press("Refresh");
    await screen.findByText(/You can’t review this opening any more/u);
    expect(screen.queryByText("Check this start")).toBeNull();
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(writes).toHaveLength(1);
  });

  it("releases only a missing start for a replaced review and checks the next request separately", async () => {
    const writes: string[] = [];
    const lookups: string[] = [];
    let finish = (_: Response) => {};

    openSetup((url, init) => {
      if (init?.method === "POST") {
        writes.push(requestId(init));

        return lost();
      }

      const id = z.guid().parse(url.searchParams.get("commandId"));
      lookups.push(id);

      if (lookups.length === 1) {
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }

      if (lookups.length === 2) {
        return lost();
      }

      return Response.json({
        outcome: "found",
        receipt: { ...receipt(id), readinessId: SECOND },
      });
    });
    await screen.findByText(/Review saved/u);
    await press(label);
    await waitFor(() => expect(lookups).toHaveLength(1));
    readings(replacement);
    await act(() =>
      client.invalidateQueries({
        queryKey: [...FIELD_ACCOUNTS_QUERY_KEY, "readiness"],
      }),
    );
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    finish(absent());
    await screen.findByRole("button", { name: label });
    await press(label);
    await screen.findByText(/couldn’t confirm the start/iu);
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(screen.queryByText("Retry the same start")).toBeNull();
    await press("Check this start");
    await screen.findByText(/USD Field Accounts started at zero/u);
    expect(writes).toHaveLength(2);
    expect(writes[1]).not.toBe(writes[0]);
    expect(lookups).toEqual([writes[0], writes[1], writes[1]]);
  });

  it("stops checking an obsolete review before saving its replacement and ignores the superseded lookup", async () => {
    const commands: string[] = [];
    const lookups: string[] = [];
    const late = Promise.withResolvers<Response>();

    openSetup((url, init) => {
      if (init?.method === "POST") {
        commands.push(requestId(init));

        return lost();
      }

      const id = z.guid().parse(url.searchParams.get("commandId"));
      lookups.push(id);

      if (lookups.length === 2) {
        return late.promise;
      }

      return id === commands[0] ? absent() : lost();
    });
    await screen.findByText(/Review saved/u);
    await press(label);
    await screen.findByText("Retry the same start");
    await press("Check this start");
    await waitFor(() => expect(lookups).toHaveLength(2));
    readings({ ...sealed, changes: ["readers_changed"] });
    await act(() =>
      client.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }),
    );
    await screen.findByText(/Review out of date/u);
    await waitFor(() =>
      expect(screen.queryByText("Check this start")).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: label })).toBeNull();

    prepareReview.mockImplementation(() => {
      readings(replacement);

      return Response.json({
        outcome: "applied",
        readinessId: SECOND,
        readinessSha256: PREPARED,
        version: 2,
        superseded: false,
      });
    });
    await press("Save this review");
    await screen.findByText(/Review saved/u);
    await press(label);
    await screen.findByText(/couldn’t confirm the start/iu);
    await act(async () => {
      late.resolve(absent());
      await late.promise;
    });
    await press("Check this start");
    await screen.findByText(/couldn’t confirm the start/iu);
    expect(screen.queryByText("Retry the same start")).toBeNull();
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(commands).toHaveLength(2);
    expect(commands[0]).not.toBe(commands[1]);
    expect(lookups.slice(-2)).toEqual([commands[1], commands[1]]);
  });

  it("stops checking a missing command once another worker has started", async () => {
    const reply = vi.fn((_url: URL, init?: RequestInit) =>
      init?.method === "POST" ? lost() : absent(),
    );

    openSetup(reply);
    await screen.findByText(/Review saved/u);
    await press(label);
    await screen.findByText("Retry the same start");
    readings({ ...sealed, faults: ["already_started"] });
    await press("Refresh");
    await screen.findByText(/These accounts have started/u);
    await waitFor(() =>
      expect(screen.queryByText("Check this start")).toBeNull(),
    );

    const calls = reply.mock.calls.length;
    await act(() =>
      client.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }),
    );
    expect(reply).toHaveBeenCalledTimes(calls);
    expect(screen.queryByRole("button", { name: label })).toBeNull();
  });

  it("keeps the original request when the lookup returns an unmarked 404 for an obsolete review", async () => {
    const writes: string[] = [];
    openSetup((_url, init) => {
      if (init?.method === "POST") {
        writes.push(requestId(init));

        return lost();
      }

      return refuse(404, "not_permitted_or_not_found", "Not found");
    });
    await screen.findByText(/Review saved/u);
    await press(label);
    await screen.findByText(/couldn’t confirm the start/iu);
    expect(screen.queryByText("Retry the same start")).toBeNull();
    readings(replacement);
    await act(() =>
      client.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }),
    );
    await screen.findByText("Check this start");
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(writes).toHaveLength(1);
  });

  it("identifies the practice opening for just this legal entity and currency when Finance returns", async () => {
    readDoorway = () =>
      Response.json({
        state: "found",
        doorway: {
          ...FOUND.doorway,
          status: "practice_started",
          practice: [{ currency: "usd", throughDate: FIRST_DAY }],
        },
      });
    show(<FieldAccountsPage />, [...RIGHTS, "field_accounts.start"]);
    await screen.findByRole("heading", { name: "Practice only" });
    expect(pageText()).toContain("Quiet Org Inc.");
    expect(pageText()).toContain(
      "USD Field Accounts started at zero on March 1, 2027",
    );
    expect(pageText()).not.toMatch(
      /haven’t started|nothing there starts|EUR/iu,
    );
  });

  it("leaves no trace or request without the separate start permission", () => {
    show(<StartFieldAccounts review={props} busy={false} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(pageText()).not.toMatch(/practice|start/iu);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/api/auth/session",
      expect.anything(),
    );
  });

  it("recovers a lost answer by reading the same request and announces its limited effect once", async () => {
    practice();
    let id = "";

    const submit = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const command = z
          .strictObject({
            commandId: z.guid(),
            legalEntityId: z.literal(ENTITY),
            currency: z.literal("usd"),
            readinessId: z.literal(MANIFEST),
            readinessSha256: z.literal(PREPARED),
          })
          .parse(JSON.parse(z.string().parse(init.body)));

        id = command.commandId;

        return lost();
      }

      const receiptUrl = new URL(url, "http://localhost");

      expect(receiptUrl.pathname).toBe(start);
      expect(Object.fromEntries(receiptUrl.searchParams)).toEqual({
        commandId: id,
        legalEntityId: ENTITY,
        currency: "usd",
      });

      return Response.json({ outcome: "found", receipt: receipt(id) });
    });

    vi.stubGlobal("fetch", submit);
    const action = button(label);

    expect(pageText()).toMatch(/practice/iu);
    fireEvent.click(action);
    fireEvent.click(action);

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/started.*zero/iu),
    );
    expect(submit.mock.calls[0]?.[0]).toBe(start);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(pageText()).not.toMatch(PROHIBITED);
  });

  it("keeps the same command for a manual retry and never treats a different receipt as success", async () => {
    practice();
    const ids: string[] = [];
    let checkedOnce = false;

    const submit = vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const command = z
          .object({ commandId: z.guid() })
          .parse(JSON.parse(z.string().parse(init.body)));

        ids.push(command.commandId);

        return ids.length === 1
          ? lost()
          : Response.json({
              outcome: "exact_replay",
              receipt: receipt(command.commandId),
            });
      }

      if (checkedOnce) {
        return absent();
      }

      checkedOnce = true;

      return Response.json({ outcome: "found", receipt: receipt(SECOND) });
    });

    vi.stubGlobal("fetch", submit);
    fireEvent.click(button(label));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /couldn’t confirm/iu,
    );
    expect(submit.mock.calls[0]?.[0]).toBe(start);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Retry the same start")).toBeNull();
    await press("Check this start");
    await press("Retry the same start");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(/started.*zero/iu),
    );
    expect(ids).toEqual([ids[0], ids[0]]);
  });

  it("shows the recovery step for a changed review without retrying it", async () => {
    practice();

    const stale =
      "Field Accounts didn’t start. Check access and save a new review.";

    const submit = vi.fn(() => refuse(409, "blocked", stale));

    vi.stubGlobal("fetch", submit);
    fireEvent.click(button(label));
    expect((await screen.findByRole("alert")).textContent).toBe(stale);
    expect(submit).toHaveBeenCalledOnce();
  });

  it("clears a publication refusal once Finance saves a fresh review without retrying Start", async () => {
    const stale = "The missionary view changed. Refresh and save a new review.";
    const submit = vi.fn(() => refuse(409, "blocked", stale));
    openSetup(submit);
    await screen.findByText(/Review saved/u);
    await press(label);
    await screen.findByText(stale);

    const publication = {
      version: 1,
      profile: "hidden",
      effectiveAt: checked.checkedAt,
    };

    readings({ ...sealed, publication, changes: ["publication_changed"] });
    await press("Refresh");
    await screen.findByText(/Review out of date/u);
    expect(screen.queryByRole("button", { name: label })).toBeNull();

    const reference = { readinessId: SECOND, readinessSha256: PREPARED };
    prepareReview.mockImplementation(() => {
      readings({
        ...sealed,
        publication,
        version: 2,
        review: { ...sealed.review, ...reference },
      });

      return Response.json({
        ...reference,
        outcome: "applied",
        version: 2,
        superseded: false,
      });
    });
    await press("Save this review");
    await screen.findByRole("button", { name: label });
    expect(screen.queryByText(stale)).toBeNull();
    expect(submit).toHaveBeenCalledOnce();
  });
});

describe("Review and start", () => {
  const reviewArea = () =>
    screen.getByRole("region", { name: "Review and start" });

  const withStart = () => (
    <ReviewAndStart
      legalEntityId={ENTITY}
      currency="usd"
      entityName="Quiet Org Inc."
    />
  );

  it.each([
    [null, "No view has been chosen"],
    ["hidden", "Finance turned the view off"],
    ["activity_only", "recent activity without balances"],
    [
      "balance_and_activity",
      "recent activity and the balance in each currency",
    ],
  ])(
    "shows what missionaries with access will see for %s",
    async (profile, consequence) => {
      const publication = profile
        ? { profile, version: 3, effectiveAt: checked.checkedAt }
        : checked.publication;

      const optional =
        profile && profile !== "hidden" ? ["support_publication"] : [];

      readings({ ...sealed, publication, optional });
      show(withStart(), [...RIGHTS, "field_accounts.start"]);
      await screen.findByRole("button", { name: /Start USD Field Accounts/u });
      const area = reviewArea();
      expect(area.textContent).toContain(consequence);
      expect(area.textContent).toContain("missionaries with access");
      expect(area.textContent).not.toContain("Publication, statements");
      expect(
        within(area)
          .queryByText(/Version 3/u)
          ?.querySelector("time")?.dateTime,
      ).toBe(publication.effectiveAt ?? undefined);
      expect(area.textContent).not.toMatch(PROHIBITED);
    },
  );

  it("explains a new missionary view even when Finance saved the same choice again", async () => {
    readings({
      ...sealed,
      publication: {
        profile: "hidden",
        version: 2,
        effectiveAt: checked.checkedAt,
      },
      changes: ["publication_changed"],
    });
    show(withStart(), [...RIGHTS, "field_accounts.start"]);
    await screen.findByText("Save this review");
    expect(reviewArea().textContent).toMatch(
      /missionary view.*save a new review/iu,
    );
    expect(pageText()).toContain("even if the choice is the same");
    expect(
      screen.queryByRole("button", { name: /Start USD Field Accounts/u }),
    ).toBeNull();
  });

  it("prepares a review of the whole comparison without supplying any proof, even when qualified review is missing", async () => {
    stored = [entityWith(prepared)];
    const faults = ["no_reviewed_schedule"];
    readings({ ...checked, faults });
    prepareReview.mockImplementation(() => {
      readings({ ...sealed, faults });

      return Response.json({
        ...REFERENCE,
        outcome: "applied",
        version: 1,
        superseded: false,
      });
    });
    show();
    const issues = await screen.findByRole("region", { name: "Checks" });
    await screen.findByText("Qualified review");
    expect(issues.textContent).toContain("records schedule");
    expect(issues.textContent).toContain("Asym checks automatically");
    expect(reviewArea().textContent).toContain("Practice data");
    expect(reviewArea().textContent).toContain("Not used");
    expect(reviewArea().textContent).toContain("America/Chicago");
    await press("Save this review");
    await waitFor(() =>
      expect(reviewArea().textContent).toContain("Review saved"),
    );

    const { commandId } = z
      .object({ commandId: z.guid() })
      .parse(prepareReview.mock.calls[0]?.[0]);

    expect(prepareReview).toHaveBeenCalledExactlyOnceWith({
      legalEntityId: ENTITY,
      currency: "usd",
      commandId,
      expectedVersion: 0,
      manifestId: MANIFEST,
      shadowId: checked.shadowId,
    });
    expect(pageText()).not.toContain(REFERENCE.readinessSha256);
    expect(pageText()).not.toMatch(PROHIBITED);
    expect(screen.queryByRole("button", { name: /start/iu })).toBeNull();
  });

  it("only offers the rehearsal to a starter with a current, unobstructed practice review", async () => {
    readings(sealed);
    show(withStart());
    await screen.findByText(/Review saved/u);
    expect(
      screen.queryByRole("button", { name: /Start USD Field Accounts/u }),
    ).toBeNull();
    cleanup();
    show(withStart(), [...RIGHTS, "field_accounts.start"]);
    await screen.findByRole("button", { name: /Start USD Field Accounts/u });

    const expectHidden = async (change: unknown) => {
      readings(change);

      await act(() =>
        client.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: /Start USD Field Accounts/u }),
        ).toBeNull(),
      );
    };

    await expectHidden({ ...sealed, changes: ["readers_changed"] });
    expect(reviewArea().textContent).toContain(
      "Who can see support has changed",
    );
    await expectHidden({ ...sealed, faults: ["schedule_review_due"] });
    await expectHidden({ ...sealed, proofClass: "production_unverified" });

    checks.mockImplementation(lost);
    await act(() =>
      client.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }),
    );
    await screen.findByText(/Couldn’t check this opening/u);
    expect(
      screen.queryByRole("button", { name: /Start USD Field Accounts/u }),
    ).toBeNull();
  });

  it("reuses the same command after a lost response and never claims success from the request", async () => {
    readings(checked);
    prepareReview.mockImplementation(lost);
    show(withStart());
    await screen.findByText("Save this review");
    await press("Save this review");
    await screen.findByText(/couldn’t confirm the review/u);
    await press("Save this review");
    await waitFor(() => expect(prepareReview).toHaveBeenCalledTimes(2));
    expect(prepareReview.mock.calls[0]).toEqual(prepareReview.mock.calls[1]);
    expect(screen.queryByText(/Review saved/u)).toBeNull();
  });
});

describe("late gifts after the opening", () => {
  const region = { name: "Earlier gifts" };
  const rights = [...RIGHTS, "field_accounts.correct_opening"];

  const item = {
    giftId: SECOND,
    giftDay: "2027-02-27",
    cause: null,
    reviewedSha256: PREPARED,
    changes: [
      {
        account: "Water project",
        kind: "gift",
        day: "2027-02-27",
        amountMinor: "7319",
      },
    ],
  };

  const proof = {
    outcome: "found",
    version: 0,
    firstDay: FIRST_DAY,
    timeZone: "America/Chicago",
    exponent: 2,
    checkedAt: "2027-03-10T00:00:00Z",
    after: null,
    gaps: [],
    items: [item],
  };

  it("never asks without the right and hides a refused scope", async () => {
    show();
    await screen.findByLabelText("First day");
    expect(corrections).not.toHaveBeenCalled();
    cleanup();
    client.clear();
    corrections.mockReturnValueOnce(
      Response.json({ error: "Not found" }, { status: 404 }),
    );
    show(<SetUpPage />, rights);
    await waitFor(() => expect(corrections).toHaveBeenCalledOnce());
    expect(screen.queryByRole("region", region)).toBeNull();
  });

  it("links to the gift when Finance can open its details", async () => {
    corrections.mockReturnValueOnce(Response.json(proof));
    show(<SetUpPage />, [
      ...rights,
      "admin.gifts.manage",
      "contributions.view_detail",
    ]);
    const pane = await screen.findByRole("region", region);
    expect(within(pane).getByRole("link").getAttribute("href")).toContain(
      `/contributions?gift=${SECOND}`,
    );
  });

  it.each([
    ["missing_link", /link the fund.*doesn’t hold.*close/iu],
    ["policy_changed", /review the assessment rules/iu],
    ["coverage_gap", /contact support.*gift/iu],
  ] as const)("explains the next step for %s", async (cause, words) => {
    corrections.mockReturnValueOnce(
      Response.json({
        ...proof,
        items: [{ ...item, cause, changes: [], reviewedSha256: null }],
      }),
    );
    show(<SetUpPage />, rights);
    const pane = await screen.findByRole("region", region);
    expect(pane.textContent).toMatch(words);
    expect(within(pane).queryByRole("button")).toBeNull();
  });

  it("explains gaps without exposing a gift identifier or offering an unsafe correction", async () => {
    corrections.mockReturnValueOnce(
      Response.json({
        ...proof,
        items: [
          { ...item, cause: "overlap", changes: [], reviewedSha256: null },
        ],
      }),
    );
    show(<SetUpPage />, rights);

    const pane = await screen.findByRole("region", region);
    expect(pane.textContent).toMatch(/already counted/u);
    expect(within(pane).queryByRole("link")).toBeNull();
    expect(pane.textContent).not.toContain("Ask Finance");
    expect(pane.textContent).not.toContain(SECOND);
    expect(within(pane).queryByRole("button")).toBeNull();
  });

  it("keeps the same command after an unknown outcome, then confirms from a fresh read", async () => {
    const bodies: string[] = [];
    corrections.mockImplementation((init) => {
      if (init?.method === "POST") {
        const body = z.string().parse(init.body);
        bodies.push(body);

        if (bodies.length === 1) {
          return new Response(null, { status: 503 });
        }

        const { commandId } = z
          .object({ commandId: z.guid() })
          .parse(JSON.parse(body));

        return Response.json({
          outcome: "exact_replay",
          commandId,
          version: 1,
          recordedAt: proof.checkedAt,
        });
      }

      return Response.json(
        bodies.length === 2 ? { ...proof, items: [], version: 1 } : proof,
      );
    });
    show(<SetUpPage />, rights);

    const pane = await screen.findByRole("region", region);
    expect(pane.textContent).toContain("Water project");
    expect(pane.textContent).toContain("$73.19");
    expect(pane.textContent).not.toMatch(PROHIBITED);
    await press("Record correction");
    await screen.findByText(/couldn’t confirm/u);
    await press("Try the same correction");
    await screen.findByText(/Correction recorded/u);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(pane.textContent).not.toContain("Water project");
    expect(document.activeElement?.textContent).toContain(
      "Correction recorded",
    );
  });

  it("removes earlier gift details from the page and cache when a fresh read loses access", async () => {
    corrections
      .mockReturnValueOnce(Response.json(proof))
      .mockReturnValueOnce(
        Response.json({ error: "Not found" }, { status: 404 }),
      );
    show(<SetUpPage />, rights);
    await screen.findByRole("region", region);
    await press("Refresh");
    await waitFor(() =>
      expect(screen.queryByRole("region", region)).toBeNull(),
    );
    expect(
      JSON.stringify(
        client.getQueriesData({
          queryKey: [...FIELD_ACCOUNTS_QUERY_KEY, "opening-corrections"],
        }),
      ),
    ).not.toContain("Water project");
  });

  it("requires a fresh review after a stale comparison", async () => {
    let changed = false;
    corrections.mockImplementation((init) => {
      if (init?.method === "POST") {
        changed = true;

        return Response.json(
          { code: "stale", error: "Changed" },
          { status: 409 },
        );
      }

      return Response.json(changed ? { ...proof, items: [] } : proof);
    });
    show(<SetUpPage />, rights);
    await screen.findByRole("region", region);
    await press("Record correction");
    await screen.findByText(/Review the changes/u);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Record correction" }),
      ).toBeNull(),
    );
  });
});
