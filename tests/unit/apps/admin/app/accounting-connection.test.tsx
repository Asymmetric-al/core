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
import { ACCOUNTING_AUTHORITIES } from "../../../../../packages/api/src/admin/accounting/answer";
import type { AccountingBooks } from "../../../../../packages/api/src/admin/accounting/answer";
import {
  CONNECTION_REFUSED,
  connectionRefusalSchema,
  connectionRefusedWords,
} from "../../../../../packages/api/src/admin/accounting/connection-answer";
import type { AccountingConnection } from "../../../../../packages/api/src/admin/accounting/connection-answer";
import { STARTER } from "./accounting-chart-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const ATTEMPT = "c0000000-0000-4000-8000-000000000001";
const ROUTE = "/api/admin/accounting";
const TITLE = "QuickBooks Online";
const EITHER = "QuickBooks Online or Xero";
const SIGN_IN = "Sign in to QuickBooks";
const CONNECT = "Connect this company";
const AUTHORIZE = "https://appcenter.intuit.com/connect/oauth2?state=x";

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

const notStarted = {
  ...doorway,
  doorway: {
    ...doorway.doorway,
    setup: { status: "not_started", revision: 0, startedAt: null },
  },
};

const notManaged: AccountingBooks = {
  legalEntityId: ENTITY,
  state: "not_managed",
  kind: null,
  effectiveFrom: null,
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

const open: AccountingConnection = {
  legalEntityId: ENTITY,
  legalEntityName: "Quiet Org Inc.",
  canConnect: true,
  providers: ["quickbooks_online"],
  connection: null,
  candidate: null,
  choice: null,
};

const closed: AccountingConnection = {
  ...open,
  canConnect: false,
  providers: [],
};

const company = {
  provider: "quickbooks_online",
  environment: "sandbox",
  companyName: "Quiet Org Books",
  companyIdEnding: "0347",
  country: "US",
  currency: "USD",
} as const;

const reviewing: AccountingConnection = {
  ...open,
  candidate: {
    ...company,
    attemptId: ATTEMPT,
    expiresAt: "2026-12-24T11:00:00Z",
    replacesSequence: null,
  },
};

const connected: AccountingConnection = {
  ...open,
  connection: {
    ...company,
    environment: "production",
    id: "d0000000-0000-4000-8000-000000000001",
    attemptId: ATTEMPT,
    connectedAt: "2026-12-24T10:00:00Z",
    connectedByName: "Cy Finance",
  },
};

const either: AccountingConnection = {
  ...open,
  providers: ["quickbooks_online", "xero"],
};

const FIRST = "e0000000-0000-4000-8000-000000000001";
const SECOND = "e0000000-0000-4000-8000-000000000002";

const mission = {
  candidateId: FIRST,
  companyName: "Mission Books",
  companyIdEnding: "11aa22bb",
  country: "NZ",
  currency: "NZD",
};

const namesake = {
  ...mission,
  candidateId: SECOND,
  companyIdEnding: "33cc44dd",
  country: "AU",
  currency: "AUD",
};

const choosing: AccountingConnection = {
  ...either,
  choice: {
    provider: "xero",
    environment: "production",
    attemptId: ATTEMPT,
    expiresAt: "2026-12-24T11:00:00Z",
    replacesSequence: null,
    companies: [mission, namesake],
  },
};

const oneAllowed: AccountingConnection = {
  ...choosing,
  choice: choosing.choice && { ...choosing.choice, companies: [mission] },
};

const inXero = ({
  candidateId: _candidateId,
  ...chosen
}: typeof mission): AccountingConnection => ({
  ...either,
  connection: {
    ...chosen,
    provider: "xero",
    environment: "production",
    id: "d0000000-0000-4000-8000-000000000001",
    attemptId: ATTEMPT,
    connectedAt: "2026-12-24T10:00:00Z",
    connectedByName: "Cy Finance",
  },
});

const overtaken: AccountingConnection = {
  ...connected,
  connection: connected.connection && {
    ...connected.connection,
    attemptId: "c0000000-0000-4000-8000-000000000002",
  },
};

const beingPrepared: AccountingBooks = {
  ...notManaged,
  preparations: [
    {
      preparation: 1,
      path: "from_nothing",
      attested: true,
      attestation: "I confirm these answers.",
      acceptance: "I approve this opening.",
      contentSha256: "b".repeat(64),
      answers: {
        outsideBooks: "none",
        basis: "accrual",
        currency: "usd",
        foreignItems: "none",
        fieldOffices: "none",
        fiscalYearFirstMonth: 1,
        openingDate: "2026-01-01",
        chart: STARTER,
      },
      attestedAt: "2026-12-24T09:00:00Z",
      attestedByName: "Cy Finance",
      waitingFor: [],
      decision: null,
    },
  ],
};

const keptInAsym: AccountingBooks = {
  ...notManaged,
  state: "native",
  kind: "core_ledger",
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (connection: AccountingConnection) =>
  json({ state: "found", connection });

const down = json({ error: "Down" }, { status: 500 });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const refused = (code: string, error: string, status: number) =>
  json({ code, error }, { status, headers: { "x-asym-route-refusal": "1" } });

const usual = {
  capabilities: ["accounting.view", "accounting.manage_setup"],
  started: true,
  books: notManaged,
  booksDown: false,
  connection: found(open),
  begin: json({ outcome: "applied", authorizationUrl: AUTHORIZE }),
  confirm: json({
    outcome: "applied",
    legalEntityId: ENTITY,
    connectionId: "d0000000-0000-4000-8000-000000000001",
  }),
};

const answers: Omit<typeof usual, "books"> & { books: AccountingBooks } = {
  ...usual,
};

const sent = vi.fn<(url: string, body: unknown) => void>();

const address = vi.fn<(url: string) => void>();

const left = vi.fn<(url: string) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  sent.mockReset();
  left.mockReset();
  address.mockReset();
  window.history.replaceState(null, "", "/t/accounting");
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

  vi.spyOn(window.history, "replaceState").mockImplementation(
    (_state, _unused, url) => {
      const { pathname, search: rest } = new URL(String(url));
      address(`${pathname}${rest}`);
    },
  );
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), { assign: left }),
  );
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    if (init?.method === "POST") {
      sent(url, JSON.parse(z.string().parse(init.body)));

      return await (url.endsWith("/begin")
        ? answers.begin()
        : answers.confirm());
    }

    if (url === `${ROUTE}/connection`) {
      return await answers.connection();
    }

    if (url === `${ROUTE}/books` && answers.booksDown) {
      return Response.json({ error: "Down" }, { status: 500 });
    }

    if (url === `${ROUTE}/books`) {
      return Response.json({ state: "found", books: answers.books });
    }

    if (url === `${ROUTE}/mapping`) {
      return Response.json({ error: "Down" }, { status: 500 });
    }

    return url === ROUTE
      ? Response.json(answers.started ? doorway : notStarted)
      : Response.json({ state: "blocked", reason: "setup_not_started" });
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

async function section(search?: string, name = TITLE) {
  const region = await show(search).findByRole("region", { name });

  await waitFor(() => {
    expect(region.getAttribute("aria-busy")).toBe("false");
  });

  return within(region);
}

const press = (view: Awaited<ReturnType<typeof section>>, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const focused = (words = TITLE) =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toBe(words);
  });

describe("AL-1047: connecting a QuickBooks Online company", () => {
  it("says that connecting isn't available, and offers nothing to press", async () => {
    answers.connection = found(closed);
    const view = await section(undefined, EITHER);
    expect(view.getByText("Not available yet")).toBeTruthy();
    expect(view.getByText(/Connecting isn’t available yet/u)).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("opens QuickBooks in this tab, once", async () => {
    const view = await section();
    press(view, SIGN_IN);
    await waitFor(() => expect(left).toHaveBeenCalledWith(AUTHORIZE));

    press(view, "Opening QuickBooks…");
    expect(sent.mock.calls).toEqual([
      [
        `${ROUTE}/connection/begin`,
        { legalEntityId: ENTITY, provider: "quickbooks_online" },
      ],
    ]);
  });

  it("can start again after the browser brings the page back", async () => {
    const view = await section();
    press(view, SIGN_IN);
    await waitFor(() => expect(left).toHaveBeenCalledWith(AUTHORIZE));

    fireEvent(
      window,
      Object.assign(new Event("pageshow"), { persisted: true }),
    );
    await expect(
      view.findByRole("button", { name: SIGN_IN }),
    ).resolves.toBeTruthy();
  });

  it("offers no company that was replaced after the browser brings the page back", async () => {
    answers.connection = found(reviewing);
    const view = await section("?connect=review");
    press(view, "Choose another company");
    await waitFor(() => expect(left).toHaveBeenCalledWith(AUTHORIZE));
    answers.connection = found(open);

    fireEvent(
      window,
      Object.assign(new Event("pageshow"), { persisted: true }),
    );
    await expect(
      view.findByRole("button", { name: SIGN_IN }),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Quiet Org Books")).toBeNull();
    expect(view.queryByRole("button", { name: CONNECT })).toBeNull();
  });

  it.each([
    [
      "somebody prepared books in Asym",
      () => {
        answers.books = beingPrepared;
      },
    ],
    [
      "connecting was switched off",
      () => {
        answers.connection = found({ ...open, canConnect: false });
      },
    ],
  ])(
    "asks for no second try and keeps the focus here when a lost start finds that %s",
    async (_label, meanwhile) => {
      answers.begin = lost;
      const view = await section();
      view.getByRole("button", { name: SIGN_IN }).focus();
      meanwhile();
      press(view, SIGN_IN);
      const alert = within(await view.findByRole("alert"));
      expect(alert.getByText(/Nothing was connected/u)).toBeTruthy();
      expect(alert.queryByText(/try again/iu)).toBeNull();
      expect(view.queryByRole("button")).toBeNull();
      await focused();
    },
  );

  it.each([
    [
      "the route's own sentence",
      () => refused("not_available", "Not yet.", 409),
      /Not yet\./u,
    ],
    [
      "that nothing was connected when the answer is lost",
      () => lost,
      /Nothing was connected/u,
    ],
    [
      "who can help when the right is missing",
      () => json({ error: "Forbidden" }, { status: 403 }),
      /Ask an administrator/u,
    ],
  ])("stays here and says %s", async (_label, begin, words) => {
    answers.begin = begin();
    const view = await section();
    press(view, SIGN_IN);

    const alert = within(await view.findByRole("alert"));
    expect(alert.getByText("The sign-in didn’t start")).toBeTruthy();
    expect(alert.getByText(words)).toBeTruthy();
    expect(left).not.toHaveBeenCalled();
    expect(
      view.getByRole("button", { name: SIGN_IN, description: words }),
    ).toBeTruthy();
  });

  it("tells a person without the right who can connect it", async () => {
    answers.capabilities = ["accounting.view"];
    const view = await section();
    expect(view.queryByRole("button")).toBeNull();
    expect(view.getByText(/Finance staff and administrators/u)).toBeTruthy();
  });

  it("comes back to a clean address, with the company to check and the focus on it", async () => {
    answers.connection = found(reviewing);
    const view = await section("?connect=review&tab=1");
    await focused();
    expect(address).toHaveBeenLastCalledWith("/t/accounting?tab=1");

    for (const words of [
      "Quiet Org Books",
      "Ends in 0347",
      "Test company, not your real books",
      "US",
      "USD",
      "Quiet Org Inc.",
    ]) {
      expect(view.getByText(words)).toBeTruthy();
    }

    expect(view.queryByRole("alert")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([null, undefined])(
    "connects the company without a move when replacesSequence is %s, and says that accounting isn't ready",
    async (replacesSequence) => {
      answers.connection = json({
        state: "found",
        connection: {
          ...reviewing,
          candidate: { ...reviewing.candidate, replacesSequence },
        },
      });
      const view = await section("?connect=review");
      answers.connection = found(connected);
      press(view, CONNECT);

      await expect(
        view.findByText("Connected, setup not finished"),
      ).resolves.toBeTruthy();
      await focused();
      expect(view.getByText("Live company")).toBeTruthy();
      expect(view.getByText(/isn’t ready for accounting yet/u)).toBeTruthy();
      expect(view.queryByRole("button")).toBeNull();
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        `${ROUTE}/connection/confirm`,
        {
          legalEntityId: ENTITY,
          provider: "quickbooks_online",
          attemptId: ATTEMPT,
          commandId: expect.any(String) as unknown,
        },
      );
    },
  );

  it("tries a lost confirmation again with the same command", async () => {
    answers.connection = found(reviewing);
    answers.confirm = lost;
    const view = await section();
    press(view, CONNECT);
    await expect(
      view.findByText("Connection not confirmed"),
    ).resolves.toBeTruthy();
    await focused();

    answers.confirm = usual.confirm;
    press(view, CONNECT);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });

  it("says that the company was connected, and offers none, when only the reload fails", async () => {
    answers.connection = found(reviewing);
    const view = await section();
    answers.connection = down;
    press(view, CONNECT);
    await expect(
      view.findByText("The connection was made"),
    ).resolves.toBeTruthy();
    await focused();
    expect(view.getByText("Connected, setup not finished")).toBeTruthy();
    expect(view.queryByText("Is this the right company?")).toBeNull();
    expect(
      view.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Try again"]);

    answers.connection = found(connected);
    press(view, "Try again");
    await expect(view.findByText("Live company")).resolves.toBeTruthy();
    expect(view.queryByText("The connection was made")).toBeNull();
  });

  it("doesn't offer a refused company again when the reload fails", async () => {
    answers.connection = found(reviewing);
    answers.confirm = refused("expired", CONNECTION_REFUSED.expired, 409);
    const view = await section();
    answers.connection = down;
    press(view, CONNECT);
    await expect(
      view.findByText(CONNECTION_REFUSED.expired),
    ).resolves.toBeTruthy();
    expect(view.getByText("Not connected")).toBeTruthy();
    expect(view.queryByText("Is this the right company?")).toBeNull();
    expect(view.queryByRole("button", { name: CONNECT })).toBeNull();
    expect(view.getByRole("button", { name: SIGN_IN })).toBeTruthy();
  });

  it("keeps the company to try again when the answer and the reload are both lost", async () => {
    answers.connection = found(reviewing);
    answers.confirm = lost;
    const view = await section();
    answers.connection = down;
    press(view, CONNECT);
    await expect(
      view.findByText("Connection not confirmed"),
    ).resolves.toBeTruthy();
    expect(view.getByText("Is this the right company?")).toBeTruthy();
    expect(view.getByRole("button", { name: CONNECT })).toBeTruthy();
  });

  it.each([
    [
      "books are being prepared in Asym",
      () => {
        answers.books = beingPrepared;
      },
      CONNECTION_REFUSED.books_in_preparation,
    ],
    [
      "Asym keeps the books",
      () => {
        answers.books = keptInAsym;
      },
      CONNECTION_REFUSED.books_exist,
    ],
    [
      "connecting was switched off",
      () => {
        answers.connection = found({ ...open, canConnect: false });
      },
      "The answer was lost, but this page checked again.",
    ],
  ])(
    "says that no company was connected when the answer was lost and %s",
    async (_label, meanwhile, words) => {
      answers.connection = found(reviewing);
      answers.confirm = lost;
      const view = await section();
      answers.connection = found(open);
      meanwhile();
      press(view, CONNECT);
      const alert = within(await view.findByRole("alert"));
      expect(alert.getByText("The connection wasn’t made")).toBeTruthy();
      expect(alert.getByText(words)).toBeTruthy();
      expect(view.queryByText(/try again/iu)).toBeNull();
      expect(view.queryByRole("button")).toBeNull();
    },
  );

  it("shows the connection when only the answer to the confirmation was lost", async () => {
    answers.connection = found(reviewing);
    answers.confirm = lost;
    const view = await section();
    answers.connection = found(connected);
    press(view, CONNECT);
    await expect(
      view.findByText("Connected, setup not finished"),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("says why a confirmation was refused", async () => {
    answers.connection = found(reviewing);
    answers.confirm = refused(
      "destination_conflict",
      CONNECTION_REFUSED.destination_conflict,
      409,
    );
    const view = await section();
    answers.connection = found(open);
    press(view, CONNECT);
    await expect(
      view.findByText(CONNECTION_REFUSED.destination_conflict),
    ).resolves.toBeTruthy();
    expect(view.getByRole("button", { name: SIGN_IN })).toBeTruthy();
  });

  it.each(connectionRefusalSchema.options)(
    "says what went wrong when the sign-in came back as %s",
    async (reason) => {
      const view = await section(`?connect=${reason}`);
      await focused();
      expect(
        within(view.getByRole("alert")).getByText(CONNECTION_REFUSED[reason]),
      ).toBeTruthy();
      expect(address).toHaveBeenLastCalledWith("/t/accounting");

      press(view, SIGN_IN);
      await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
    },
  );

  it.each([
    ["not_permitted_or_not_found", /Ask an administrator/u],
    ["unavailable", /No company was connected by it/u],
    ["review", /replaced by a later one/u],
  ])(
    "says what to do after %s with nothing to check",
    async (result, words) => {
      const view = await section(`?connect=${result}`);
      expect(within(view.getByRole("alert")).getByText(words)).toBeTruthy();
    },
  );

  it("ignores a result it doesn't know", async () => {
    const view = await section("?connect=%3Cb%3E");
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("offers no company to connect once connecting is switched off", async () => {
    answers.connection = found({ ...reviewing, canConnect: false });
    const view = await section("?connect=review");
    expect(view.getByText("Not available yet")).toBeTruthy();
    expect(view.getByText(/Connecting isn’t available yet/u)).toBeTruthy();
    expect(view.queryByText("Waiting for your check")).toBeNull();
    expect(view.queryByText("Quiet Org Books")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("still says that a confirmation was refused when another company is connected", async () => {
    answers.connection = found(reviewing);
    answers.confirm = refused(
      "books_exist",
      CONNECTION_REFUSED.books_exist,
      409,
    );
    const view = await section();
    answers.connection = found(overtaken);
    press(view, CONNECT);
    const alert = within(await view.findByRole("alert"));
    expect(alert.getByText("The connection wasn’t made")).toBeTruthy();
    expect(alert.getByText(CONNECTION_REFUSED.books_exist)).toBeTruthy();
    await expect(
      view.findByText("Connected, setup not finished"),
    ).resolves.toBeTruthy();
    expect(view.getByRole("alert")).toBeTruthy();
  });

  it("says that another company was connected when the answer to the confirmation was lost", async () => {
    answers.connection = found(reviewing);
    answers.confirm = lost;
    const view = await section();
    answers.connection = found(overtaken);
    press(view, CONNECT);
    await expect(
      view.findByText("Another one is connected"),
    ).resolves.toBeTruthy();
    expect(
      view.getByText(/The one you checked wasn’t connected/u),
    ).toBeTruthy();
  });

  it("keeps a refusal on the page when somebody prepared books in Asym meanwhile", async () => {
    answers.connection = found(reviewing);
    answers.confirm = refused(
      "books_in_preparation",
      CONNECTION_REFUSED.books_in_preparation,
      409,
    );
    const view = await section();
    answers.connection = found(open);
    answers.books = beingPrepared;
    press(view, CONNECT);
    const alert = within(await view.findByRole("alert"));
    expect(
      alert.getByText(CONNECTION_REFUSED.books_in_preparation),
    ).toBeTruthy();
    await waitFor(() => {
      expect(view.queryByRole("button")).toBeNull();
    });
    expect(
      view.getAllByText(CONNECTION_REFUSED.books_in_preparation),
    ).toHaveLength(1);
  });

  it("shows a preparation that stopped the sign-in from starting", async () => {
    answers.begin = refused(
      "books_in_preparation",
      CONNECTION_REFUSED.books_in_preparation,
      409,
    );
    const view = await section();
    answers.books = beingPrepared;
    press(view, SIGN_IN);
    await waitFor(() => {
      expect(view.queryByRole("button")).toBeNull();
    });
    expect(
      view.getByText(CONNECTION_REFUSED.books_in_preparation),
    ).toBeTruthy();
  });

  it.each([
    ["prepared", beingPrepared, CONNECTION_REFUSED.books_in_preparation],
    ["kept", keptInAsym, CONNECTION_REFUSED.books_exist],
  ])(
    "says why a company can't be checked while books are %s in Asym",
    async (_label, books, words) => {
      answers.books = books;
      answers.connection = found(reviewing);
      const view = await section("?connect=review");
      await focused();
      expect(view.getAllByText(words)).toHaveLength(1);
      expect(view.queryByText("Waiting for your check")).toBeNull();
      expect(view.queryByRole("button")).toBeNull();
    },
  );

  it.each([
    [
      "kept",
      keptInAsym,
      [`/accounting/reports?entity=${ENTITY}&report=trial-balance`],
    ],
    ["not kept", notManaged, []],
  ])(
    "leads to the reports where books are %s in Asym",
    async (_label, books, links) => {
      answers.books = books;
      answers.connection = found(reviewing);
      const page = show("?connect=review");
      await page.findByRole("region", { name: TITLE });
      expect(
        page
          .queryAllByRole("link", { name: "Open reports" })
          .map((link) => link.getAttribute("href")),
      ).toEqual(links);
    },
  );

  it("shows the connected company without offering a start from zero", async () => {
    answers.books = {
      ...beingPrepared,
      state: "external",
      kind: "quickbooks_online",
    };
    answers.connection = found(connected);
    const page = show();
    const view = within(await page.findByRole("region", { name: TITLE }));
    await expect(view.findByText("Quiet Org Books")).resolves.toBeTruthy();
    expect(page.queryByText("Funds for your missionaries")).toBeNull();

    expect(
      page.getByText(/These books can’t start at zero in Asym/u),
    ).toBeTruthy();

    for (const name of ["Abandon preparation", "Approve and start"]) {
      expect(page.queryByRole("button", { name })).toBeNull();
    }
  });

  it.each([
    ["setup hasn't started", { started: false }, "wrong_session"],
    ["the books couldn't be read", { booksDown: true }, "wrong_session"],
  ] as const)(
    "says at the top how the sign-in ended when %s",
    async (_label, state, result) => {
      Object.assign(answers, state);
      const page = show(`?connect=${result}`);

      const notice = await page.findByRole("group", {
        name: "The sign-in wasn’t used",
        description: CONNECTION_REFUSED[result],
      });

      await waitFor(() => expect(document.activeElement).toBe(notice));
      expect(notice.closest("[role=alert]")).toBeNull();
      expect(page.queryByRole("region", { name: TITLE })).toBeNull();
      expect(address).toHaveBeenLastCalledWith("/t/accounting");
    },
  );

  it("doesn't say that a sign-in is over when the company to check couldn't be loaded", async () => {
    answers.booksDown = true;
    const page = show("?connect=review");
    await expect(
      page.findByText("The sign-in isn’t shown yet"),
    ).resolves.toBeTruthy();
  });

  it("says how the sign-in ended when the connection couldn't be read", async () => {
    answers.connection = down;
    const view = await section("?connect=declined");
    expect(view.getByText(CONNECTION_REFUSED.declined)).toBeTruthy();
    expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("offers nothing when Asym keeps these books, and still says how a sign-in ended", async () => {
    answers.books = { ...notManaged, state: "native", kind: "core_ledger" };
    const view = await section("?connect=books_exist");
    expect(view.getByText(CONNECTION_REFUSED.books_exist)).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("isn't there at all when Asym keeps these books", async () => {
    answers.books = { ...notManaged, state: "native", kind: "core_ledger" };
    const page = show();
    await page.findByRole("region", { name: "Where your books are kept" });
    await page.findByText("Asym keeps the books of this legal entity.");
    expect(page.queryByRole("region", { name: TITLE })).toBeNull();
  });
});

const CHOOSE = "Choose the Xero organization";
const LEGEND = "Which organization keeps the books of Quiet Org Inc.?";
const CONNECT_XERO = "Connect this organization";
const NO_CHOICE = "Choose an organization.";

type View = Awaited<ReturnType<typeof section>>;

const pick = (view: View, ending: string) =>
  fireEvent.click(view.getByRole("radio", { name: new RegExp(ending, "u") }));

const lastBody = () => sent.mock.calls.at(-1)?.[1];

describe("AL-1048: connecting one exact Xero organization", () => {
  it("offers both in the same words, with nothing chosen beforehand", async () => {
    answers.connection = found(either);
    const view = await section(undefined, EITHER);
    const both = view.getAllByRole("button");
    expect(both.map(({ textContent }) => textContent)).toEqual([
      SIGN_IN,
      "Sign in to Xero",
    ]);
    expect(new Set(both.map(({ className }) => className)).size).toBe(1);
    expect(sent).not.toHaveBeenCalled();
  });

  it("opens Xero in this tab, once", async () => {
    answers.connection = found(either);
    const view = await section(undefined, EITHER);
    press(view, "Sign in to Xero");
    await waitFor(() => expect(left).toHaveBeenCalledWith(AUTHORIZE));

    press(view, "Opening Xero…");
    press(view, SIGN_IN);
    expect(sent.mock.calls).toEqual([
      [
        `${ROUTE}/connection/begin`,
        { legalEntityId: ENTITY, provider: "xero" },
      ],
    ]);
  });

  it("names Xero when its sign-in didn't start", async () => {
    answers.connection = found(either);
    answers.begin = lost;
    const view = await section(undefined, EITHER);
    press(view, "Sign in to Xero");
    const alert = within(await view.findByRole("alert"));
    expect(
      alert.getByText("Xero didn’t open. Nothing was connected. Try again."),
    ).toBeTruthy();
  });

  it("offers only Xero where only Xero is set up", async () => {
    answers.connection = found({ ...open, providers: ["xero"] });
    const view = await section(undefined, "Xero");
    expect(
      view.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Sign in to Xero"]);
  });

  it("comes back to a clean address and the choice, with nothing chosen", async () => {
    answers.connection = found(choosing);
    const view = await section("?connect=review&provider=xero&tab=1", "Xero");
    await focused(CHOOSE);
    expect(address).toHaveBeenLastCalledWith("/t/accounting?tab=1");
    expect(view.getByRole("group", { name: LEGEND })).toBeTruthy();
    const group = within(view.getByRole("radiogroup", { name: LEGEND }));
    const radios = group.getAllByRole("radio");
    expect(radios).toHaveLength(2);

    for (const radio of radios) {
      expect(radio.getAttribute("aria-checked")).toBe("false");
    }

    expect(
      group.getByRole("radio", {
        name: "Mission Books ID ends in 11aa22bb, NZ, NZD",
      }),
    ).toBeTruthy();
    expect(
      group.getByRole("radio", {
        name: "Mission Books ID ends in 33cc44dd, AU, AUD",
      }),
    ).toBeTruthy();
    expect(view.queryByText("Legal entity in Asym")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("asks for a choice, once and linked to the question", async () => {
    answers.connection = found(choosing);
    const view = await section(undefined, "Xero");
    press(view, CONNECT_XERO);
    expect(view.getAllByText(NO_CHOICE)).toHaveLength(1);

    const question = view.getByRole("radiogroup", {
      name: LEGEND,
      description: NO_CHOICE,
    });

    await waitFor(() =>
      expect(question.contains(document.activeElement)).toBe(true),
    );
    expect(sent).not.toHaveBeenCalled();

    pick(view, "33cc44dd");
    expect(view.queryByText(NO_CHOICE)).toBeNull();
  });

  it("shows everything about the chosen organization, and connects that one", async () => {
    answers.connection = found(choosing);
    const view = await section("?connect=review&provider=xero", "Xero");
    pick(view, "33cc44dd");

    for (const words of [
      "Ends in 33cc44dd",
      "Live organization",
      "AU",
      "AUD",
      "Quiet Org Inc.",
    ]) {
      expect(view.getByText(words)).toBeTruthy();
    }

    answers.connection = found(inXero(namesake));
    press(view, CONNECT_XERO);
    await expect(
      view.findByText("Connected, setup not finished"),
    ).resolves.toBeTruthy();
    await focused("Xero");
    expect(view.getByText("Ends in 33cc44dd")).toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      `${ROUTE}/connection/confirm`,
      {
        legalEntityId: ENTITY,
        provider: "xero",
        attemptId: ATTEMPT,
        candidateId: SECOND,
        commandId: expect.any(String) as unknown,
      },
    );
  });

  it("still asks before it connects the only organization of a sign-in", async () => {
    answers.connection = found(oneAllowed);
    const view = await section("?connect=review&provider=xero", "Xero");
    await focused("Xero");
    expect(view.getByText("Is this the right organization?")).toBeTruthy();
    expect(view.getByText("Ends in 11aa22bb")).toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
    expect(sent).not.toHaveBeenCalled();

    press(view, CONNECT_XERO);
    await waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(lastBody()).toMatchObject({ candidateId: FIRST });
  });

  it("says that an organization of a Xero demo company isn't the real books", async () => {
    answers.connection = found({
      ...oneAllowed,
      choice: oneAllowed.choice && {
        ...oneAllowed.choice,
        environment: "sandbox",
      },
    });
    const view = await section(undefined, "Xero");
    expect(view.getByText("Demo company, not your real books")).toBeTruthy();
  });

  it("tries a lost confirmation again with the same command, and another organization with a new one", async () => {
    answers.connection = found(choosing);
    answers.confirm = lost;
    const view = await section(undefined, "Xero");
    pick(view, "11aa22bb");
    press(view, CONNECT_XERO);
    await expect(
      view.findByText("Connection not confirmed"),
    ).resolves.toBeTruthy();
    await focused("Xero");
    const first = lastBody();

    press(view, CONNECT_XERO);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(lastBody()).toEqual(first);
    await expect(
      view.findByRole("button", { name: CONNECT_XERO }),
    ).resolves.toBeTruthy();

    pick(view, "33cc44dd");
    press(view, CONNECT_XERO);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(3));
    expect(lastBody()).toMatchObject({ candidateId: SECOND });
    expect(lastBody()).not.toMatchObject({
      commandId: z.object({ commandId: z.string() }).parse(first).commandId,
    });
  });

  it("says so when an earlier confirmation of the same sign-in connected the other organization", async () => {
    answers.connection = found(choosing);
    answers.confirm = lost;
    const view = await section(undefined, "Xero");
    answers.connection = found(inXero(mission));
    pick(view, "33cc44dd");
    press(view, CONNECT_XERO);
    await expect(
      view.findByText("Another one is connected"),
    ).resolves.toBeTruthy();
    expect(view.getByText("Ends in 11aa22bb")).toBeTruthy();
  });

  it("says that the organization was connected, and offers none, when only the reload fails", async () => {
    answers.connection = found(choosing);
    const view = await section(undefined, "Xero");
    pick(view, "11aa22bb");
    answers.connection = down;
    press(view, CONNECT_XERO);
    await expect(
      view.findByText("The connection was made"),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
    expect(
      view.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Try again"]);
  });

  it("offers no organization of a refused sign-in again, and both ways to start", async () => {
    const words = connectionRefusedWords("xero", "destination_conflict");
    answers.connection = found(choosing);
    answers.confirm = refused("destination_conflict", words, 409);
    const page = show();
    const before = within(await page.findByRole("region", { name: "Xero" }));
    pick(before, "11aa22bb");
    answers.connection = down;
    press(before, CONNECT_XERO);
    await expect(page.findByText(words)).resolves.toBeTruthy();
    const view = within(page.getByRole("region", { name: EITHER }));
    expect(view.getByText("The connection wasn’t made")).toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.getByRole("button", { name: SIGN_IN })).toBeTruthy();
    expect(view.getByRole("button", { name: "Sign in to Xero" })).toBeTruthy();
  });

  it("starts again in Xero, or in QuickBooks instead", async () => {
    answers.connection = found(choosing);
    answers.begin = refused("not_available", "Not yet.", 409);
    const view = await section(undefined, "Xero");
    press(view, "Start again in Xero");
    await expect(view.findByText("Not yet.")).resolves.toBeTruthy();
    expect(lastBody()).toMatchObject({ provider: "xero" });

    press(view, "Use QuickBooks instead");
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(lastBody()).toMatchObject({ provider: "quickbooks_online" });
  });

  it.each([
    [
      "the organizations to choose from",
      choosing,
      "Choose the Xero organization",
    ],
    ["the organization to check", oneAllowed, "Xero"],
    ["the organization that is connected", inXero(namesake), "Xero"],
  ])(
    "shows %s, and no warning, when the way back was loaded twice",
    async (_label, answer, focusedWords) => {
      answers.connection = found(answer);
      const view = await section("?connect=replay&provider=xero", "Xero");
      await focused(focusedWords);
      expect(view.queryByRole("alert")).toBeNull();
    },
  );

  it("says that a sign-in is over when it was used and nothing came of it", async () => {
    answers.connection = found(either);
    const view = await section("?connect=replay&provider=xero", EITHER);
    const alert = within(view.getByRole("alert"));
    expect(alert.getByText("This sign-in is over")).toBeTruthy();
    expect(alert.getByText(/was already used/u)).toBeTruthy();
  });

  it("tells a screen reader that the organization was connected", async () => {
    answers.connection = found(choosing);
    const view = await section("?connect=review&provider=xero", "Xero");
    const status = view.getByRole("status");
    expect(status.textContent).toBe("");
    pick(view, "33cc44dd");
    answers.connection = found(inXero(namesake));
    press(view, CONNECT_XERO);
    await waitFor(() =>
      expect(status.textContent).toBe("The organization was connected."),
    );
  });

  it("names no provider when a later sign-in, at either one, replaced this one", () => {
    expect(connectionRefusedWords("xero", "replaced")).toBe(
      CONNECTION_REFUSED.replaced,
    );
  });

  it.each(connectionRefusalSchema.options)(
    "says it in Xero's words when the sign-in came back as %s",
    async (reason) => {
      answers.connection = found(either);
      const view = await section(`?connect=${reason}&provider=xero`, EITHER);
      await focused(EITHER);
      expect(
        within(view.getByRole("alert")).getByText(
          connectionRefusedWords("xero", reason),
        ),
      ).toBeTruthy();
      expect(address).toHaveBeenLastCalledWith("/t/accounting");
    },
  );

  it("names Xero at the top when the section can't be shown", async () => {
    answers.booksDown = true;
    const page = show("?connect=review&provider=xero");

    const notice = await page.findByRole("group", {
      name: "The sign-in isn’t shown yet",
      description: /You signed in at Xero/u,
    });

    await waitFor(() => expect(document.activeElement).toBe(notice));
  });

  it("offers no organization while books are being prepared in Asym", async () => {
    answers.books = beingPrepared;
    answers.connection = found(choosing);
    const view = await section("?connect=review&provider=xero", "Xero");
    await focused("Xero");
    expect(
      view.getAllByText(CONNECTION_REFUSED.books_in_preparation),
    ).toHaveLength(1);
    expect(view.queryByRole("radio")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("lets a person without the right look, and choose nothing", async () => {
    answers.capabilities = ["accounting.view"];
    answers.connection = found(either);
    const view = await section(undefined, EITHER);
    expect(view.queryByRole("button")).toBeNull();
    expect(view.getByText(/Finance staff and administrators/u)).toBeTruthy();
  });

  it("drops a choice that a later sign-in replaced when the browser brings the page back", async () => {
    answers.connection = found(choosing);
    const page = show();
    const before = within(await page.findByRole("region", { name: "Xero" }));
    press(before, "Start again in Xero");
    await waitFor(() => expect(left).toHaveBeenCalledWith(AUTHORIZE));
    answers.connection = found(either);

    fireEvent(
      window,
      Object.assign(new Event("pageshow"), { persisted: true }),
    );
    const view = within(await page.findByRole("region", { name: EITHER }));
    await expect(
      view.findByRole("button", { name: "Sign in to Xero" }),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
  });
});
