import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Component } from "react";
import type { ReactNode } from "react";
import { expect, vi } from "vitest";
import { z } from "zod";

import RecordsPage from "../../../../../apps/admin/app/(app)/settings/records/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  FieldRecord,
  FieldRecordList,
  FieldRecords,
  RecordEntity,
  RecordHold,
  RecordKind,
  RecordSchedule,
} from "@asym/api/field-accounts/records/answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const DOORWAY = "/api/admin/field-accounts";

export const ROUTE = `${DOORWAY}/records`;
export const ENTITY = "22222222-2222-4222-8222-222222222222";
export const SECOND = "33333333-3333-4333-8333-333333333333";
export const NORTH = "44444444-4444-4444-8444-444444444444";
export const HOLD = "55555555-5555-4555-8555-555555555555";
export const OBSERVED = "2027-03-10T15:00:00Z";
export const RIGHTS = ["field_accounts.view", "field_accounts.manage_records"];

export const digest = (letter: string) => letter.repeat(64);

export const sample: RecordSchedule = {
  schedule: "expense_claim.US",
  version: 2,
  inEffect: true,
  effectiveFrom: "2027-01-01T00:00:00Z",
  relationship: null,
  unit: "year",
  keepAtLeast: 7,
  keepAtMost: 10,
  lengths: [7, 8, 10],
  keptBecause: "They show what was paid back, and why.",
  useLimits: "Only for expense reviews, audits and legal questions.",
  copies: "The records in Asym and their backups.",
  sources: ["Sample source A", "Sample source B"],
  reviewedBy: "Ada Reviewer, counsel",
  reviewedOn: "2026-12-01",
  reviewDueOn: "2027-12-01",
  movesEarlierResults: false,
};

export const kindOf = (change: Partial<RecordKind> = {}): RecordKind => ({
  purpose: "support_assignment",
  family: "support",
  readable: true,
  startsFrom: "assignment_ended",
  refersTo: ["activity_log"],
  schedules: [],
  choices: [],
  total: 0,
  held: 0,
  fixed: 0,
  due: 0,
  states: {},
  causes: {},
  coverage: {},
  withheld: {},
  ruleCauses: ["no_reviewed_schedule"],
  next: { records: 0, moves: 0, sha256: digest("0") },
  ...change,
});

export const expenses = (change: Partial<RecordKind> = {}) =>
  kindOf({
    purpose: "expense_claim",
    family: "expenses",
    startsFrom: "claim_ended",
    schedules: [sample],
    ruleCauses: [],
    total: 12,
    states: { not_started: 4, kept: 6, period_over: 2 },
    coverage: { included_exact: 12 },
    ...change,
  });

export const entityOf = (
  kinds: RecordEntity["kinds"],
  change: Partial<RecordEntity> = {},
): RecordEntity => ({
  id: ENTITY,
  name: "Quiet Org Inc.",
  jurisdiction: "US",
  kinds,
  holds: [],
  ...change,
});

export const holdOf = (change: Partial<RecordHold> = {}): RecordHold => ({
  id: HOLD,
  family: null,
  supportAssignmentId: null,
  label: null,
  basis: "litigation",
  reference: "Case 12/2027",
  placedAt: "2027-02-01T09:00:00Z",
  placedBy: "Fay Finance",
  reviewOn: "2027-06-01",
  reviewDue: false,
  ...change,
});

export const recordOf = (change: Partial<FieldRecord> = {}): FieldRecord => ({
  key: "66666666-6666-4666-8666-666666666666",
  recordedAt: "2027-01-05T09:00:00Z",
  startedAt: null,
  keepUntil: null,
  keepNoLongerThan: null,
  fixed: false,
  held: false,
  state: "not_started",
  cause: null,
  coverage: "included_exact",
  withheld: null,
  labels: ["North Field"],
  supportAssignments: 1,
  number: null,
  currency: null,
  rule: null,
  ...change,
});

const commandSchema = z.record(z.string(), z.json());

type Command = {
  readonly path: string;
  readonly body: z.infer<typeof commandSchema>;
};

type Lists = Readonly<Record<string, Omit<FieldRecordList, "outcome">>>;

export function recordsServer() {
  const server = {
    entities: [entityOf([kindOf()])],
    observedAt: OBSERVED,
    lists: {} as Lists,
    asked: [] as string[],
    commands: [] as Command[],
    read: (): Promise<Response> | Response | null => null,
    write: (_path: string): Promise<Response> | Response =>
      Response.json({ error: "Nothing was saved." }, { status: 500 }),
  };

  const answer = (address: string) => {
    server.asked.push(address);
    const given = server.read();

    if (given) {
      return given;
    }

    if (address === DOORWAY) {
      return Response.json({
        state: "found",
        doorway: {
          status: "not_started",
          legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
          observedAt: server.observedAt,
        },
      });
    }

    if (address.startsWith(`${ROUTE}/list?`)) {
      const query = address.slice(`${ROUTE}/list?`.length);
      const list = server.lists[query];

      return list
        ? Response.json({ outcome: "found", ...list })
        : Response.json({ error: `No list for ${query}` }, { status: 404 });
    }

    return Response.json({
      outcome: "found",
      observedAt: server.observedAt,
      legalEntities: server.entities,
    } satisfies FieldRecords);
  };

  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address === "/api/auth/session") {
      return Response.json({
        user: { id: "staff", email: "staff@example.test" },
      });
    }

    if (init?.method === "POST") {
      server.commands.push({
        path: address,
        body: commandSchema.parse(JSON.parse(z.string().parse(init.body))),
      });

      return await server.write(address);
    }

    return await answer(address);
  });

  return server;
}

export type RecordsServer = ReturnType<typeof recordsServer>;

let client: QueryClient | null = null;

export function show(
  screenUnderTest: ReactNode = <RecordsPage />,
  capabilities: string[] = RIGHTS,
) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: "staff",
          tenantId: "11111111-1111-4111-8111-111111111111",
          email: "staff@example.test",
          role: "finance",
          capabilities,
        })}
      >
        {screenUnderTest}
      </MCProvider>
    </QueryClientProvider>,
  );
}

export function takeDown() {
  cleanup();
  client?.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

export class Caught extends Component<
  { children: ReactNode; errors: Error[] },
  { failed: boolean }
> {
  static getDerivedStateFromError() {
    return { failed: true };
  }

  constructor(props: { children: ReactNode; errors: Error[] }) {
    super(props);
    this.state = { failed: false };
  }

  override componentDidCatch(error: Error) {
    this.props.errors.push(error);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

export const region = async (name: string) =>
  within(await screen.findByRole("region", { name }));

export const itemIn = async (section: string, name: string | RegExp) =>
  within(await (await region(section)).findByRole("listitem", { name }));

type Place = Pick<typeof screen, "getByRole">;

export const press = (place: Place, name: string | RegExp) =>
  fireEvent.click(place.getByRole("button", { name }));

export const dialog = async () =>
  within(await screen.findByRole("alertdialog"));

export const panel = async () => within(await screen.findByRole("dialog"));

export type Form = Awaited<ReturnType<typeof dialog>>;

export const type = (form: Form, label: string | RegExp, value: string) =>
  fireEvent.change(form.getByLabelText(label), { target: { value } });

export const pick = (form: Form, name: string) =>
  fireEvent.click(form.getByRole("radio", { name }));

export async function choose(place: Place, field: string, option: string) {
  const list = () => place.getByRole("combobox", { name: field });
  fireEvent.click(list());
  const found = await screen.findByRole("option", { name: option });
  fireEvent.pointerDown(found, { pointerType: "mouse" });
  fireEvent.click(found);
  await waitFor(() => expect(list().textContent).toContain(option));
}

export const problemsIn = (form: Form) =>
  form.getAllByRole("link").map(({ textContent }) => textContent);

export const closed = () =>
  waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

export const linesOf = (record: HTMLElement) =>
  [...record.querySelectorAll("p")].map(({ textContent }) => textContent);

export const wordsOf = (
  place: { getByText: Form["getByText"] },
  term: string,
) => place.getByText(term, { selector: "dt" }).nextElementSibling?.textContent;
