// @vitest-environment jsdom
import {
  cleanup,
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
    connectedAt: "2026-12-24T10:00:00Z",
    connectedByName: "Cy Finance",
  },
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (connection: AccountingConnection) =>
  json({ state: "found", connection });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const refused = (code: string, error: string, status: number) =>
  json({ code, error }, { status, headers: { "x-asym-route-refusal": "1" } });

const usual = {
  capabilities: ["accounting.view", "accounting.manage_setup"],
  books: notManaged,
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

    if (url === `${ROUTE}/books`) {
      return Response.json({ state: "found", books: answers.books });
    }

    return url === ROUTE
      ? Response.json(doorway)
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
        commandId: expect.any(String),
      },
    );
  });

  it("tries a lost confirmation again with the same command", async () => {
    answers.connection = found(reviewing);
    answers.confirm = lost;
    const view = await section();
    press(view, CONNECT);
    await expect(
      view.findByText("The connection isn’t confirmed"),
    ).resolves.toBeTruthy();
    await focused();

    answers.confirm = usual.confirm;
    press(view, CONNECT);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });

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
