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
} from "../../../../../packages/api/src/admin/accounting/connection-answer";
import type { AccountingConnection } from "../../../../../packages/api/src/admin/accounting/connection-answer";
import { STARTER } from "./accounting-chart-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const ATTEMPT = "c0000000-0000-4000-8000-000000000001";
const ROUTE = "/api/admin/accounting";
const TITLE = "QuickBooks Online";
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
  preparations: [],
};

const open: AccountingConnection = {
  legalEntityId: ENTITY,
  legalEntityName: "Quiet Org Inc.",
  canConnect: true,
  connection: null,
  candidate: null,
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

async function section(search?: string) {
  const region = await show(search).findByRole("region", { name: TITLE });

  await waitFor(() => {
    expect(region.getAttribute("aria-busy")).toBe("false");
  });

  return within(region);
}

const press = (view: Awaited<ReturnType<typeof section>>, name: string) =>
  fireEvent.click(view.getByRole("button", { name }));

const focused = () =>
  waitFor(() => {
    expect(document.activeElement?.textContent).toBe(TITLE);
  });

describe("AL-1047: connecting a QuickBooks Online company", () => {
  it("says that connecting isn't available, and offers nothing to press", async () => {
    answers.connection = found({ ...open, canConnect: false });
    const view = await section();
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
      [`${ROUTE}/connection/begin`, { legalEntityId: ENTITY }],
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

  it("connects the company that was checked, and says that accounting isn't ready", async () => {
    answers.connection = found(reviewing);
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
        attemptId: ATTEMPT,
        commandId: expect.any(String) as unknown,
      },
    );
  });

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
      view.findByText("The company was connected"),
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
    expect(view.queryByText("The company was connected")).toBeNull();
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
      expect(alert.getByText("The company wasn’t connected")).toBeTruthy();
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
    expect(alert.getByText("The company wasn’t connected")).toBeTruthy();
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
      view.findByText("Another company is connected"),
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

  it("keeps a connected company on the page whatever else is there", async () => {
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
      page.findByText("The company isn’t shown yet"),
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
