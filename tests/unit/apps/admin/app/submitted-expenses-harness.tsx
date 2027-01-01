import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { z } from "zod";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { SubmittedExpense } from "@asym/api/field-accounts/expenses/claim-answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

export const ROUTE = "/api/admin/field-accounts/expenses";

export const REVIEWER = ["field_accounts.view", "expenses.review"];

export const roof: SubmittedExpense = {
  submissionId: "s1111111-1111-4111-8111-111111111111",
  claimId: "c1111111-1111-4111-8111-111111111111",
  version: 1,
  claimant: "Ana Ruiz",
  legalEntityName: "Quiet Org Inc.",
  label: "Clinic support",
  incurredOn: "2027-03-09",
  merchant: "Corner Hardware",
  businessPurpose: "Tools for the clinic roof",
  currency: "usd",
  exponent: 2,
  amountMinor: 13_742,
  relationship: "unresolved",
  sentAt: "2027-03-10T15:00:00Z",
  replacesEarlier: false,
  previousSubmission: null,
  changedSince: false,
  reviewer: { isYou: true, name: "Rita Chen", canReview: true },
  decision: null,
};

export const original = { ...roof, amountMinor: 17_342 };

export const correction: SubmittedExpense = {
  ...roof,
  submissionId: "s3333333-3333-4333-8333-333333333333",
  version: 3,
  sentAt: "2027-03-10T15:04:00Z",
  replacesEarlier: true,
  previousSubmission: {
    version: 1,
    amountMinor: 17_342,
    currency: "usd",
    exponent: 2,
  },
};

export const bus: SubmittedExpense = {
  ...roof,
  submissionId: "s2222222-2222-4222-8222-222222222222",
  claimId: "c2222222-2222-4222-8222-222222222222",
  version: 2,
  merchant: "Night Bus",
  amountMinor: 500,
  replacesEarlier: true,
  previousSubmission: {
    version: 1,
    amountMinor: 500,
    currency: "usd",
    exponent: 2,
  },
  changedSince: true,
  reviewer: { isYou: false, name: "Omar Diaz", canReview: false },
};

export const page = (expenses: SubmittedExpense[], hasMore = false) =>
  Response.json({ expenses, hasMore, observedAt: "2027-03-10T15:05:00Z" });

export const absent = () =>
  Response.json({ error: "Not found" }, { status: 404 });

export const commandSchema = z.looseObject({
  submissionId: z.string(),
  disposition: z.enum(["approved", "needs_information", "rejected"]).optional(),
  commandId: z.uuid(),
});

export type Command = z.infer<typeof commandSchema>;

export type Disposition = NonNullable<Command["disposition"]>;

export const decided = (
  expense: SubmittedExpense,
  disposition: Disposition,
  note: string | null = null,
): SubmittedExpense => ({
  ...expense,
  decision: {
    disposition,
    note,
    decidedAt: "2027-03-11T09:00:00Z",
    owedMinor: disposition === "approved" ? expense.amountMinor : null,
  },
});

export const recorded = (
  { disposition = "needs_information" }: Command,
  expense = roof,
) =>
  Response.json({
    outcome: "applied",
    claimId: expense.claimId,
    version: expense.version,
    disposition,
  });

type World = {
  write: (command: Command) => Response;
  commands: Command[];
  answer: (
    before: string | null,
    signal: RequestInit["signal"],
  ) => Response | Promise<Response>;
  asked: string[];
  client: QueryClient;
};

const freshWorld = (): World => ({
  answer: () => page([roof]),
  asked: [],
  commands: [],
  write: recorded,
  client: new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 60_000, refetchOnWindowFocus: false },
    },
  }),
});

export const world = freshWorld();

export function show(screenUnderTest: ReactNode, capabilities = REVIEWER) {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/session") {
      return Response.json({ user });
    }

    if (init?.method === "POST") {
      const command = commandSchema.parse(
        JSON.parse(z.string().parse(init.body)),
      );

      world.commands.push(command);

      return world.write(command);
    }

    world.asked.push(url);

    return url.startsWith(ROUTE)
      ? await world.answer(
          new URL(url, "http://local.test").searchParams.get("before"),
          init?.signal,
        )
      : Response.json({
          state: "found",
          doorway: {
            status: "not_started",
            legalEntity: { id: "entity", name: "Quiet Org Inc." },
            observedAt: "2027-03-10T15:05:00Z",
          },
        });
  });

  return render(
    <QueryClientProvider client={world.client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: user.id,
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: user.email,
          role: "finance",
          capabilities,
        })}
      >
        {screenUnderTest}
      </MCProvider>
    </QueryClientProvider>,
  );
}

export const item = async (name: string) =>
  within(await screen.findByRole("listitem", { name }));

export const names = () =>
  screen.getAllByRole("button").map(({ textContent }) => textContent);

export async function open(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));

  return within(await screen.findByRole("alertdialog"));
}

export function freshSubmittedExpensesPage() {
  beforeEach(() => {
    Object.assign(world, freshWorld());
  });

  afterEach(() => {
    cleanup();
    world.client.clear();
    onlineManager.setOnline(true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}
