import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, vi } from "vitest";
import { z } from "zod";
import ExpensesPage from "../../../../apps/missionary/app/expenses/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import type {
  OwnExpense,
  OwnExpenses,
} from "@asym/api/field-accounts/expenses/claim-answer";

configure({ asyncUtilTimeout: 10_000 });

export const ROUTE = "/api/missionary/expenses";

export const CHOICE: OwnExpenses["choices"][number] = {
  supportAssignmentId: "s1",
  label: "Work in the north",
  legalEntityId: "e1",
  legalEntityName: "Quiet Org Inc.",
  currency: "usd",
  exponent: 2,
  today: "2026-12-27",
};

export const STORED: OwnExpense = {
  claimId: "c1",
  version: 1,
  supportAssignmentId: "s1",
  label: "Work in the north",
  legalEntityId: "e1",
  legalEntityName: "Quiet Org Inc.",
  incurredOn: "2026-12-26",
  merchant: "Corner Hardware",
  businessPurpose: "Tools for the clinic roof",
  currency: "usd",
  exponent: 2,
  amountMinor: 13_742,
  dayIsCovered: true,
  sent: null,
};

export type SubmissionWithAmount = Extract<
  OwnExpense["sent"],
  { amountMinor: number }
>;

export const SENT: SubmissionWithAmount = {
  version: 1,
  sentAt: "2026-12-27T10:06:00Z",
  amountMinor: 13_742,
  currency: "usd",
  exponent: 2,
  previousSubmission: null,
  decision: null,
};

export const RESUBMITTED: SubmissionWithAmount = {
  ...SENT,
  version: 3,
  sentAt: "2026-12-27T10:46:00Z",
  previousSubmission: {
    version: 1,
    amountMinor: 17_342,
    currency: "usd",
    exponent: 2,
  },
};

export const CORRECTION: OwnExpense = {
  ...STORED,
  version: 3,
  sent: { ...SENT, amountMinor: 17_342 },
};

export const HIDDEN: NonNullable<OwnExpense["sent"]> = {
  version: 1,
  sentAt: null,
  amountMinor: null,
  currency: null,
  exponent: null,
  previousSubmission: null,
  decision: null,
};

export const APPROVED = {
  ...RESUBMITTED,
  decision: {
    disposition: "approved",
    note: null,
    decidedAt: "2026-12-27T11:00:00Z",
    owedMinor: 13_742,
  },
} satisfies SubmissionWithAmount;

export const commandSchema = z.looseObject({
  action: z.string(),
  commandId: z.uuid(),
});

export type Command = z.infer<typeof commandSchema>;

export const found = (
  expenses: OwnExpense[],
  choices: OwnExpenses["choices"] = [CHOICE],
): OwnExpenses => ({
  state: "found",
  choices,
  expenses,
  hasMore: false,
  observedAt: "2026-12-27T10:05:00Z",
});

export const historyResponse = (body: unknown) =>
  Response.json(body, { headers: { "x-asym-expense-list": "history" } });

export const saved = (claimId = "c1", version = 1) =>
  Response.json({ outcome: "applied", claimId, version });

export const refused = (code: string, error: string, status = 409) =>
  Response.json({ code, error }, { status });

type World = {
  answer: OwnExpenses | { state: "not_found" };
  entry: () => Response | Promise<Response>;
  history: () => Response | Promise<Response>;
  older: (before: string) => Response | Promise<Response>;
  write: (command: Command) => Response | Promise<Response>;
  commands: Command[];
  requestedViews: (string | null)[];
  entryList: string | null;
  isDown: boolean;
  client: QueryClient;
};

const freshWorld = (): World => ({
  answer: found([]),
  entry: () =>
    historyResponse(
      world.answer.state === "found" ? { state: "offered" } : world.answer,
    ),
  history: () => historyResponse(world.answer),
  older: () => historyResponse(world.answer),
  commands: [],
  requestedViews: [],
  entryList: null,
  isDown: false,
  write: () => saved(),
  client: new QueryClient(),
});

export const world = freshWorld();

export const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "own-expenses-test",
};

export const mount = (node: React.ReactNode = <ExpensesPage />) =>
  render(
    <QueryClientProvider client={world.client}>
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/expenses">
          {node}
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    </QueryClientProvider>,
  );

export const type = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

export const press = (name: RegExp | string) =>
  fireEvent.click(screen.getByRole("button", { name }));

export async function fillIn(amount = "137.42") {
  fireEvent.click(
    await screen.findByRole("button", { name: "Add an expense" }),
  );
  type("Day you paid", "2026-12-26");
  type("Who you paid", " Corner Hardware ");
  type("What it was for", "Tools for the clinic roof");
  type("Amount in USD", amount);
  fireEvent.click(screen.getByRole("checkbox", { name: "I paid this myself" }));
}

export async function focusSendFor(expense: OwnExpense) {
  world.answer = found([expense]);
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "Check and send" }),
  );
  const send = screen.getByRole("button", { name: "Send" });
  send.focus();

  return send;
}

export function freshOwnExpensesPage() {
  beforeEach(() => {
    Object.assign(world, freshWorld());
    document.title = "Missionary Dashboard";
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("fetch", async (route: string, init?: RequestInit) => {
      if (!route.startsWith(ROUTE)) {
        return Response.json({ error: "Not here" }, { status: 401 });
      }

      if (init?.method === "POST") {
        const command = commandSchema.parse(
          JSON.parse(z.string().parse(init.body)),
        );

        world.commands.push(command);

        return await world.write(command);
      }

      if (world.isDown) {
        return Response.json({ error: "Down" }, { status: 503 });
      }

      const headers = new Headers(init?.headers);
      const view = headers.get("x-asym-expense-view");
      world.requestedViews.push(view);

      if (view === "entry") {
        world.entryList = headers.get("x-asym-expense-list");

        return await world.entry();
      }

      const before = new URLSearchParams(route.split("?")[1]).get("before");

      if (view === "history" && before) {
        return await world.older(before);
      }

      return await world.history();
    });
  });

  afterEach(() => {
    cleanup();
    world.client.clear();
    vi.unstubAllGlobals();
  });
}
