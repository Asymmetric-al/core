// @vitest-environment jsdom
import { z } from "zod";
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, beforeEach, expect, test, vi } from "vitest";
import { ParkedWorkQueue } from "../../../../../apps/admin/app/(app)/contributions/parked-work-queue";

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const scope = {
  tenantId: "tenant",
  userId: "staff",
  assignmentId: "assignment",
  addressPrefix: "/tenant",
};

beforeEach(() => {
  window.history.replaceState(null, "", "/tenant/contributions");
  vi.stubGlobal("fetch", request);
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const reconciliationCase = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "event_case",
  provenance: "reconciliation",
  generation: 0,
  state: "effect_missing_at_provider",
  createdAt: "2026-12-07T00:00:00Z",
  account: "acct_123",
  paymentObject: "pi_123",
};

function show() {
  return render(
    <QueryProvider>
      <DocumentScopeProvider scope={scope}>
        <ParkedWorkQueue />
      </DocumentScopeProvider>
    </QueryProvider>,
  );
}

function serve(items: unknown[]) {
  request.mockImplementation(async (_url, init) =>
    init?.method === "POST"
      ? Response.json({ outcome: "abandoned", replayed: false })
      : Response.json({ items, next: null }),
  );
}

async function rowsOf(items: unknown[]) {
  serve(items);
  const ui = show();
  const rows = await ui.findAllByRole("listitem");

  return { ui, rows };
}

function rowAt(rows: HTMLElement[], index: number) {
  const row = rows[index];
  assert.isDefined(row);

  return within(row);
}

test("staff can dismiss a reconciliation case with a reason, and the decision carries no evidence of its own", async () => {
  const { ui } = await rowsOf([reconciliationCase]);

  expect(ui.getByText(/Payment missing at the provider/)).toBeTruthy();
  expect(ui.queryByText("Waiting for verified payment evidence.")).toBeNull();

  fireEvent.click(ui.getByRole("button", { name: "Dismiss case" }));
  fireEvent.change(ui.getByLabelText("Decision reason"), {
    target: { value: "Checked in Stripe: nothing to record" },
  });
  fireEvent.click(ui.getByRole("checkbox", { name: "Confirm this decision" }));
  fireEvent.click(ui.getByRole("button", { name: "Save decision" }));

  await waitFor(() =>
    expect(request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(
      true,
    ),
  );

  const sent = request.mock.calls.find(([, init]) => init?.method === "POST");
  assert.isDefined(sent);
  const body = z.string().parse(sent[1]?.body);

  expect(JSON.parse(body)).toEqual({
    kind: "event_case",
    id: reconciliationCase.id,
    generation: 0,
    action: "abandon",
    reason: "Checked in Stripe: nothing to record",
    confirmed: true,
  });

  await expect(ui.findByText("Case dismissed.")).resolves.toBeTruthy();
  expect(ui.queryByText("Operation abandoned.")).toBeNull();
});

test("a payment contradiction from a signed event can be dismissed", async () => {
  const { rows } = await rowsOf([
    {
      ...reconciliationCase,
      provenance: "event",
      state: "payment_contradiction",
      evidenceStatus: "succeeded",
      evidenceEventId: "22222222-2222-4222-8222-222222222222",
    },
  ]);

  const row = rowAt(rows, 0);
  expect(row.getByRole("button", { name: "Dismiss case" })).toBeTruthy();
  expect(
    row.queryByRole("button", { name: "Record verified payment as a gift" }),
  ).toBeNull();
});

test.each([
  "effect_missing_at_provider",
  "refund_missing_in_core",
  "refund_mismatch",
  "dispute_missing_in_core",
  "dispute_mismatch",
])(
  "a reconciliation %s case with succeeded evidence offers dismissal, never an adoption the command refuses",
  async (state) => {
    const { rows } = await rowsOf([
      {
        ...reconciliationCase,
        state,
        evidenceStatus: "succeeded",
        evidenceEventId: "22222222-2222-4222-8222-222222222222",
      },
    ]);

    const row = rowAt(rows, 0);
    expect(row.getByRole("button", { name: "Dismiss case" })).toBeTruthy();
    expect(
      row.queryByRole("button", { name: "Record verified payment as a gift" }),
    ).toBeNull();
  },
);

test("a reconciliation unmatched payment with verified collection offers both adoption and dismissal", async () => {
  const { rows } = await rowsOf([
    {
      ...reconciliationCase,
      state: "unmatched_payment",
      evidenceStatus: "succeeded",
      evidenceEventId: "22222222-2222-4222-8222-222222222222",
    },
  ]);

  const row = rowAt(rows, 0);
  expect(
    row.getByRole("button", { name: "Record verified payment as a gift" }),
  ).toBeTruthy();
  expect(row.getByRole("button", { name: "Dismiss case" })).toBeTruthy();
});

test("a case from a signed event other than a payment contradiction still waits for evidence and cannot be dismissed", async () => {
  const { rows } = await rowsOf([
    { ...reconciliationCase, provenance: "event", state: "unmatched_payment" },
  ]);

  const row = rowAt(rows, 0);
  expect(row.queryByRole("button", { name: "Dismiss case" })).toBeNull();
  expect(row.getByText("Waiting for verified payment evidence.")).toBeTruthy();
});

test("a signed unmatched payment the server marks as dismissable offers dismissal only", async () => {
  const { rows } = await rowsOf([
    {
      ...reconciliationCase,
      provenance: "event",
      state: "unmatched_payment",
      canDismiss: true,
    },
  ]);

  const row = rowAt(rows, 0);
  expect(row.getByRole("button", { name: "Dismiss case" })).toBeTruthy();
  expect(
    row.queryByRole("button", { name: "Record verified payment as a gift" }),
  ).toBeNull();
  expect(row.queryByText("Waiting for verified payment evidence.")).toBeNull();
});

test("a case linked to its payment operation is still decided there", async () => {
  const { rows } = await rowsOf([
    {
      ...reconciliationCase,
      state: "unmatched_payment",
      canDismiss: true,
      decisionOperationId: "33333333-3333-4333-8333-333333333333",
    },
  ]);

  const row = rowAt(rows, 0);
  expect(row.queryByRole("button", { name: "Dismiss case" })).toBeNull();
  expect(row.getByText(/linked payment operation/)).toBeTruthy();
});
