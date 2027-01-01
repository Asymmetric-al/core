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
import { afterEach, beforeEach, expect, vi } from "vitest";
import { z } from "zod";
import ReimbursementsPage from "../../../../../apps/admin/app/(app)/field-accounts/reimbursements/page-client";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type {
  PaymentRecord,
  Reimbursement,
  ReimbursementPackage,
  ReimbursementSection,
} from "@asym/api/field-accounts/reimbursements/answer";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

export const ROUTE = "/api/admin/field-accounts/reimbursements";

export const FINANCE = ["field_accounts.view", "expenses.reimburse"];

export const OBSERVED = "2027-03-12T15:05:00Z";

export const roof: Reimbursement = {
  amountId: "a1111111-1111-4111-8111-111111111111",
  merchant: "Corner Hardware",
  incurredOn: "2027-03-09",
  claimId: "c1111111-1111-4111-8111-111111111111",
  payeeId: "b1111111-1111-4111-8111-111111111111",
  payee: "Ana Ruiz",
  isYou: false,
  legalEntityId: "e1111111-1111-4111-8111-111111111111",
  legalEntityName: "Quiet Org Inc.",
  currency: "usd",
  exponent: 2,
  owedMinor: 13_742,
  coveredMinor: 0,
  overpaidMinor: 0,
  stage: "ready",
  approvedAt: "2027-03-11T09:00:00Z",
  handoff: null,
  packages: [],
  records: [],
};

export const bus: Reimbursement = {
  ...roof,
  amountId: "a2222222-2222-4222-8222-222222222222",
  claimId: "c2222222-2222-4222-8222-222222222222",
  merchant: "Night Bus",
  incurredOn: "2027-03-08",
  owedMinor: 500,
};

export const own: Reimbursement = {
  ...roof,
  amountId: "a3333333-3333-4333-8333-333333333333",
  merchant: "Print Shop",
  payeeId: "b3333333-3333-4333-8333-333333333333",
  payee: "Fay Finance",
  isYou: true,
};

export const abroad: Reimbursement = {
  ...roof,
  amountId: "a4444444-4444-4444-8444-444444444444",
  merchant: "Taxi Nord",
  legalEntityId: "e2222222-2222-4222-8222-222222222222",
  legalEntityName: "Quiet Org Canada",
  currency: "cad",
};

export const HANDOFF = {
  packageId: "d1111111-1111-4111-8111-111111111111",
  number: 1,
  handedTo: "First Bank website",
  method: "sent_file" as const,
  handedOn: "2027-03-12",
  reference: "UP-7",
};

export const handedOver = (
  amount: Reimbursement,
  change: Partial<Reimbursement> = {},
): Reimbursement => ({
  ...amount,
  stage: "waiting",
  handoff: HANDOFF,
  ...change,
});

export const keptOf = (amount: Reimbursement, keptMinor: number) => ({
  amountId: amount.amountId,
  merchant: amount.merchant,
  incurredOn: amount.incurredOn,
  keptMinor,
});

export const payment = (
  amountMinor: number,
  change: Partial<PaymentRecord> = {},
): PaymentRecord => ({
  recordId: "f1111111-1111-4111-8111-111111111111",
  kind: "payment",
  amountMinor,
  happenedOn: "2027-03-13",
  reference: "TR-1",
  recordedAt: "2027-03-14T08:00:00Z",
  corrected: false,
  kept: [keptOf(roof, amountMinor)],
  ...change,
});

export const itemOf = (amount: Reimbursement) => ({
  amountId: amount.amountId,
  merchant: amount.merchant,
  incurredOn: amount.incurredOn,
  payeeId: amount.payeeId,
  payee: amount.payee,
  isYou: amount.isYou,
  amountMinor: amount.owedMinor,
});

export const packed = (
  amounts: Reimbursement[],
  change: Partial<ReimbursementPackage> = {},
): ReimbursementPackage => ({
  packageId: HANDOFF.packageId,
  number: 1,
  legalEntityId: roof.legalEntityId,
  legalEntityName: roof.legalEntityName,
  currency: "usd",
  exponent: 2,
  preparedAt: "2027-03-12T10:00:00Z",
  handedOn: null,
  items: amounts.map(itemOf),
  ...change,
});

export type Listed = Partial<Record<ReimbursementSection, Reimbursement[]>> & {
  packages?: ReimbursementPackage[];
  together?: Reimbursement[];
};

export const commandSchema = z.looseObject({ commandId: z.uuid() });

export const saved = (path: string) =>
  Response.json(
    path === ROUTE
      ? { outcome: "applied", recordId: "f9999999-9999-4999-8999-999999999999" }
      : { outcome: "applied", packageId: HANDOFF.packageId },
  );

export const refused = (code: string, error: string, overpaidMinor?: number) =>
  Response.json({ code, error, overpaidMinor }, { status: 409 });

type World = {
  stored: Listed;
  commands: { path: string; body: z.infer<typeof commandSchema> }[];
  write: (path: string) => Response;
  asked: string[];
  read: (url: URL) => Response | null;
  client: QueryClient;
};

const freshWorld = (): World => ({
  stored: {},
  commands: [],
  asked: [],
  read: () => null,
  write: saved,
  client: new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  }),
});

export const world = freshWorld();

export function answerRead(address: string) {
  const url = new URL(address, "http://local.test");
  const given = world.read(url);

  if (given) {
    return given;
  }

  if (url.pathname === `${ROUTE}/packages`) {
    return Response.json({
      packages: world.stored.packages ?? [],
      hasMore: false,
      observedAt: OBSERVED,
    });
  }

  if (url.pathname === ROUTE && url.searchParams.has("with")) {
    return Response.json({
      amounts: world.stored.together ?? [],
      hasMore: false,
      observedAt: OBSERVED,
    });
  }

  if (url.pathname === ROUTE) {
    const section = z
      .enum(["attention", "ready", "waiting", "recorded"])
      .parse(url.searchParams.get("section"));

    return Response.json({
      amounts: world.stored[section] ?? [],
      hasMore: false,
      observedAt: OBSERVED,
    });
  }

  return Response.json({
    state: "found",
    doorway: {
      status: "not_started",
      legalEntity: { id: roof.legalEntityId, name: roof.legalEntityName },
      observedAt: OBSERVED,
    },
  });
}

export function show(
  capabilities = FINANCE,
  screenUnderTest: ReactNode = <ReimbursementsPage />,
) {
  const user = { id: "staff", email: "staff@example.test" };
  vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
    if (address === "/api/auth/session") {
      return Response.json({ user });
    }

    if (init?.method === "POST") {
      world.commands.push({
        path: address,
        body: commandSchema.parse(JSON.parse(z.string().parse(init.body))),
      });

      return world.write(address);
    }

    world.asked.push(address);

    return answerRead(address);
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

export const section = async (name: string) =>
  within(await screen.findByRole("region", { name }));

export const amountIn = async (region: string, name: string) =>
  within(await (await section(region)).findByRole("listitem", { name }));

export const press = (
  within_: Pick<typeof screen, "getByRole">,
  name: string | RegExp,
) => fireEvent.click(within_.getByRole("button", { name }));

export const dialog = async () =>
  within(await screen.findByRole("alertdialog"));

export const type = (
  form: Awaited<ReturnType<typeof dialog>>,
  label: string | RegExp,
  value: string,
) => fireEvent.change(form.getByLabelText(label), { target: { value } });

export const problemsIn = (form: Awaited<ReturnType<typeof dialog>>) =>
  form.getAllByRole("link").map(({ textContent }) => textContent);

export const closed = () =>
  waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

export const READY = "Ready for external processing";

export const WAITING = "Waiting on external process";

export const RECORDED = "Payment evidence received";

export const ATTENTION = "Needs attention";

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

export function freshReimbursementPage() {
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
