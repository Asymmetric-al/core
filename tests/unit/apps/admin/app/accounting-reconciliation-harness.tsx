import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { z } from "zod";

import ReconciliationPage from "../../../../../apps/admin/app/(app)/accounting/reconciliation/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { AccountingChart } from "../../../../../packages/api/src/admin/accounting/chart-answer";
import type { AccountingEntries } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type {
  MatchProposal,
  Reconciliation,
  Reconciliations,
} from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import { CHECKED_BOOKS } from "./accounting-book-check-fixture";
import { ACCOUNTS, ENTITY, NO_BOOKS } from "./accounting-chart-fixture";
import {
  ALL,
  EVIDENCE,
  HELD,
  LINES,
  MATCHES,
  ROWS,
  WORK,
  WORKING,
} from "./accounting-reconciliation-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

export const ROUTE = "/api/admin/accounting/reconciliation";

export const PAGE = "/accounting/reconciliation";

export type Answer = (url: URL) => Promise<Response>;

export const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

export const all = (extra: Partial<Reconciliations> = {}) =>
  json({ state: "found", found: { ...ALL, ...extra } });

export const one = (extra: Partial<Reconciliation> = {}, from = WORKING) =>
  json({ state: "found", found: { ...from, ...extra } });

export const lists: Answer = async (url) => {
  const list = url.searchParams.get("list");

  const items = {
    bank: ROWS,
    books: LINES,
    matches: MATCHES,
  }[z.enum(["bank", "books", "matches"]).parse(list)];

  return await json({
    state: "found",
    found: { list, revision: 3, total: items.length, items },
  })(url);
};

export const saved: Answer = json({
  outcome: "applied",
  reconciliationId: WORK,
  revision: 4,
  matchesUndone: 0,
});

const chart: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  today: "2026-04-10",
  accounts: ACCOUNTS,
  funds: [
    {
      fundId: "55555555-0000-4000-8000-000000000001",
      name: "General",
      restrictionClass: "unrestricted",
      isActive: true,
      holdsAddedFees: false,
    },
  ],
};

const entries: AccountingEntries = {
  legalEntityId: ENTITY,
  state: "native",
  today: "2026-04-10",
  activityLocation: "where_the_work_was_done",
  rolesByHand: [
    { accountRole: "bank", donorRestrictions: ["not_applicable"] },
    {
      accountRole: "expense",
      donorRestrictions: ["without_donor_restrictions"],
    },
  ],
  entries: [],
  more: false,
};

const usual = {
  bookCheck: json({ state: "found", check: CHECKED_BOOKS }) satisfies Answer,
  capabilities: ["accounting.view", "accounting.manage_setup"],
  all: all(),
  one: one(),
  list: lists,
  held: json({ state: "found", found: HELD }) satisfies Answer,
  evidence: json({ state: "found", found: EVIDENCE }) satisfies Answer,
  write: saved,
  chart: json({ state: "found", chart }) satisfies Answer,
  check: json({
    state: "found",
    preview: {
      previewSha256: "a".repeat(64),
      amountCents: 1500,
      refusals: [],
      lines: [],
      funds: [],
    },
  }) satisfies Answer,
};

export const answers = { ...usual };

export const asked =
  vi.fn<(path: string, query: Record<string, string>) => void>();

const sentSchema = z.looseObject({ commandId: z.uuid() });

export const sent =
  vi.fn<(path: string, body: z.infer<typeof sentSchema>) => void>();

export const visited = vi.fn<(href: string) => void>();

const answerTo = (path: string): Answer => {
  switch (path) {
    case ROUTE: {
      return answers.all;
    }

    case `${ROUTE}/one`: {
      return answers.one;
    }

    case `${ROUTE}/list`: {
      return answers.list;
    }

    case `${ROUTE}/finished`: {
      return answers.held;
    }

    case `${ROUTE}/evidence`: {
      return answers.evidence;
    }

    case "/api/admin/accounting/chart": {
      return answers.chart;
    }

    case "/api/admin/accounting/book-check": {
      return answers.bookCheck;
    }

    case "/api/admin/accounting/entries": {
      return json({ state: "found", entries });
    }

    default: {
      return json({ user: { id: "staff", email: "staff@example.test" } });
    }
  }
};

let client: QueryClient;

export function startPage() {
  configure({ asyncUtilTimeout: 10_000 });
  Object.assign(answers, usual);
  asked.mockReset();
  sent.mockReset();
  visited.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal("fetch", (given: string, init?: RequestInit) => {
    const url = new URL(given, "http://localhost");

    if (url.pathname.endsWith("/entries/preview")) {
      return answers.check(url);
    }

    if (init?.method === "POST") {
      sent(
        url.pathname.replace(`${ROUTE}/`, ""),
        sentSchema.parse(JSON.parse(z.string().parse(init.body))),
      );

      return answers.write(url);
    }

    asked(url.pathname, Object.fromEntries(url.searchParams));

    return answerTo(url.pathname)(url);
  });
}

export function endPage() {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
}

export const reload = () => act(() => client.refetchQueries());

let move: (href: string) => void = () => undefined;

export const goTo = (view: string) =>
  act(() => move(`${PAGE}?reconciliation=${WORK}&view=${view}`));

function Address({ at, children }: { at: string; children: ReactNode }) {
  const [href, setHref] = useState(at);
  const url = new URL(href, "http://localhost");

  useEffect(() => {
    move = setHref;
  }, []);

  const router = useMemo((): AppRouterInstance => {
    const go = (next: string) => {
      visited(next);
      setHref(next);
    };

    return {
      push: go,
      replace: go,
      back: () => undefined,
      forward: () => undefined,
      refresh: () => undefined,
      prefetch: () => undefined,
      experimental_gesturePush: () => undefined,
      bfcacheId: "",
    };
  }, []);

  return (
    <AppRouterContext value={router}>
      <PathnameContext value={url.pathname}>
        <SearchParamsContext value={url.searchParams}>
          {children}
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

export const show = (query = "") =>
  render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: "staff",
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: "staff@example.test",
          role: "finance",
          capabilities: answers.capabilities,
        })}
      >
        <Address at={`${PAGE}${query}`}>
          <ReconciliationPage />
        </Address>
      </MCProvider>
    </QueryClientProvider>,
  );

export type View = ReturnType<typeof show>;

export const click = (view: View, name: RegExp | string) =>
  fireEvent.click(view.getByRole("button", { name }));

export const type = (view: View, label: RegExp | string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

export const finish = (view: View, checked = "The paper statement.") => {
  click(view, "Finish reconciliation");
  type(view, "What did you check?", checked);
  click(view, "Finish reconciliation");
};

export const tick = async (view: View, name: RegExp) =>
  fireEvent.click(await view.findByRole("checkbox", { name }));

export const work = async (view: string, heading: RegExp | string) => {
  const page = show(`?reconciliation=${WORK}&view=${view}`);
  await page.findByRole("heading", { name: heading });

  return page;
};

export const matching = async () =>
  await work("match", "Match the bank with your books");

export const lastSent = () => {
  const call = sent.mock.calls.at(-1);

  if (!call) {
    throw new Error("Nothing was sent");
  }

  const { commandId: _, ...body } = call[1];

  return { path: call[0], body };
};

export const proposal = (
  observationId: string,
  entryId: string,
  amountCents: number,
): MatchProposal => ({
  observationId,
  entryId,
  ordinal: 1,
  openItemId: null,
  amountCents,
  bankDate: "2026-02-12",
  bookDate: "2026-02-10",
  sameReference: true,
  bankText: "Rent",
  bankReference: "CHK 503",
  bookText: "Office rent",
  bookReference: "CHK 503",
});

export const lost = json({ error: "Bad gateway" }, { status: 502 });

export const refused = (code: string, error: string, status = 409) =>
  json({ code, error }, { status, headers: { "x-asym-route-refusal": "1" } });

export const commands = () =>
  sent.mock.calls.map(([, { commandId }]) => commandId);

export const choose = async (
  view: View,
  label: string,
  option: RegExp | string,
  place = 0,
) => {
  const trigger = view.getAllByRole("combobox", { name: label })[place];

  if (!trigger) {
    throw new Error(`Expected ${label}`);
  }

  fireEvent.click(trigger);
  const choice = await view.findByRole("option", { name: option });
  fireEvent.pointerDown(choice, { pointerType: "mouse" });
  fireEvent.click(choice);
};

export const ENTER = /^Not in your books\? Enter it: February 27, 2026/u;

export const withPast = (
  reconciliations: Reconciliations["bankAccounts"][number]["reconciliations"],
  extra: Partial<Reconciliations["bankAccounts"][number]> = {},
) =>
  all({
    bankAccounts: ALL.bankAccounts.map((account) => ({
      ...account,
      ...extra,
      reconciliations,
    })),
  });

export const openRow = async (view: View) =>
  fireEvent.click(await view.findByRole("button", { name: ENTER }));
