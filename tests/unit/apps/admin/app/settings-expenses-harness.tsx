import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { z } from "zod";

import ExpensesPage from "../../../../../apps/admin/app/(app)/settings/expenses/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  ExpenseProgramAnswer,
  ExpenseProgramSetup,
} from "@asym/api/field-accounts/expenses/program-answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

export const ENTITY = "22222222-2222-4222-8222-222222222222";
export const SECOND = "33333333-3333-4333-8333-333333333333";
export const THIRD = "66666666-6666-4666-8666-666666666666";
export const RITA = "44444444-4444-4444-8444-444444444444";
export const OMAR = "55555555-5555-4555-8555-555555555555";

export const TODAY = "2027-03-10";

export const off: ExpenseProgramSetup = {
  legalEntityId: ENTITY,
  version: 0,
  current: null,
  planned: null,
  canStart: true,
  timeZone: "America/New_York",
  today: TODAY,
  currency: "usd",
  reviewers: [
    { reviewerId: OMAR, name: "Omar Diaz", problem: null },
    { reviewerId: RITA, name: "Rita Chen", problem: null },
  ],
  observedAt: "2027-03-10T15:00:00Z",
};

export const on: ExpenseProgramSetup = {
  ...off,
  version: 1,
  current: {
    state: "on",
    startsOn: "2027-03-01",
    currency: "usd",
    reviewerId: RITA,
  },
};

export const answerOf = (
  setup: ExpenseProgramSetup | null,
): ExpenseProgramAnswer => ({
  legalEntities: [{ id: ENTITY, name: "Quiet Org Inc." }],
  setup,
});

export const RIGHTS = [
  "expenses.manage_program",
  "expenses.activate_program",
  "expenses.assign_reviewer",
  "expenses.cancel_program",
];

export const planned = (startsOn: string, reviewerId = RITA) => ({
  state: "on" as const,
  startsOn,
  currency: "usd",
  reviewerId,
});

export const offFrom = (startsOn: string) => ({
  state: "off" as const,
  startsOn,
  currency: null,
  reviewerId: null,
});

const commandSchema = z.strictObject({
  legalEntityId: z.string(),
  expectedVersion: z.number(),
  state: z.string(),
  expectedTimeZone: z.string().optional(),
  expectedCurrency: z.string().optional(),
  startsOn: z.string().optional(),
  reviewerId: z.string().optional(),
  commandId: z.uuid(),
});

export const saved = (state: "on" | "off", version: number, startsOn = TODAY) =>
  Response.json({
    outcome: "applied",
    state,
    version,
    startsOn,
    superseded: false,
  });

export const replayed = (
  state: "on" | "off",
  version: number,
  superseded: boolean,
) =>
  Response.json({
    outcome: "exact_replay",
    state,
    version,
    startsOn: TODAY,
    superseded,
  });

export const lost = () => new Response("", { status: 502 });

export const UNKNOWN = "It may have been saved";
export const CHANGED = "The setup has changed since";

export const day = () =>
  screen.getByLabelText<HTMLInputElement>(/^(?:First day|Takes effect on)$/u);

export const button = (name: string) => screen.getByRole("button", { name });

export const reviewer = () =>
  screen.getByRole("combobox", { name: "Reviewer" });

export async function choose(name: string) {
  fireEvent.click(reviewer());
  const option = await screen.findByRole("option", { name });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  await waitFor(() => expect(reviewer().textContent).toContain(name));
}

export const press = async (name: string) => {
  await waitFor(() => expect(button(name)).toHaveProperty("disabled", false));
  fireEvent.click(button(name));
};

export const turnOff = async () => {
  await press("Turn off");
  fireEvent.click(
    within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Turn off",
    }),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
};

export const refused = (code: string, error: string) =>
  Response.json({ code, error }, { status: 409 });

interface PageState {
  stored: ExpenseProgramAnswer;
  readFails: boolean;
  denied: number | null;
  onRead: ((url: string) => Response | undefined) | null;
  client: QueryClient;
}

const freshState = (): PageState => ({
  stored: answerOf(off),
  readFails: false,
  denied: null,
  onRead: null,
  client: new QueryClient(),
});

export function expensesPage() {
  const page = freshState();
  const reads = vi.fn<(url: string) => void>();

  const write =
    vi.fn<
      (body: z.infer<typeof commandSchema>) => Response | Promise<Response>
    >();

  function show(view = <ExpensesPage />, capabilities = RIGHTS, staleTime = 0) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        if (url === "/api/auth/session") {
          return Response.json({
            user: { id: "staff", email: "staff@example.test" },
          });
        }

        if (init?.method === "POST") {
          return await write(
            commandSchema.parse(JSON.parse(z.string().parse(init.body))),
          );
        }

        const address = z.string().parse(url);
        reads(address);

        const custom = page.onRead?.(address);

        if (custom) {
          return custom;
        }

        if (page.denied !== null) {
          return Response.json(
            { error: "Expenses weren’t found." },
            { status: page.denied },
          );
        }

        return page.readFails
          ? new Response("", { status: 500 })
          : Response.json(page.stored);
      }),
    );

    page.client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime } },
    });

    return render(
      <QueryClientProvider client={page.client}>
        <MCProvider
          initialState={createMCBootstrapState({
            userId: "staff",
            tenantId: "11111111-1111-4111-8111-111111111111",
            email: "staff@example.test",
            role: "staff",
            capabilities,
          })}
        >
          {view}
        </MCProvider>
      </QueryClientProvider>,
    );
  }

  const sent = (call: number) => write.mock.calls[call]?.[0];

  beforeEach(() => {
    Object.assign(page, freshState());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  return { page, reads, write, sent, show };
}
