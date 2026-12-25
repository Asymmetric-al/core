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

const snapshot = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "event_case",
  provenance: "reconciliation",
  generation: 0,
  state: "effect_missing_in_core",
  createdAt: "2026-12-07T00:00:00Z",
  evidenceStatus: "succeeded",
  collectedAmount: 10_300,
  collectedCurrency: "usd",
  requiresLines: true,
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

function serve(items: unknown[], lookups: Record<string, string>[] = []) {
  request.mockImplementation(async (url, init) => {
    const path = new URL(url, "http://localhost");

    if (init?.method === "POST") {
      return Response.json({ outcome: "adopted", replayed: false });
    }

    if (path.pathname === "/api/admin/funds") {
      return Response.json({
        funds: [
          { id: "22222222-2222-4222-8222-222222222222", name: "Field fund" },
          { id: "33333333-3333-4333-8333-333333333333", name: "Other fund" },
        ],
      });
    }

    if (path.searchParams.has("target")) {
      lookups.push(Object.fromEntries(path.searchParams));

      return Response.json(["22222222-2222-4222-8222-222222222222"]);
    }

    return Response.json({ items, next: null });
  });
}

test("adopts a webhook-less snapshot case with eligible destinations and no event id", async () => {
  const lookups: Record<string, string>[] = [];
  serve([snapshot], lookups);
  const ui = show();

  await ui.findByText("Verified collection $103.00");
  fireEvent.click(
    ui.getByRole("button", { name: "Record verified payment as a gift" }),
  );
  fireEvent.click(await ui.findByRole("combobox", { name: "Fund" }));
  fireEvent.click(await ui.findByRole("option", { name: "Field fund" }));
  expect(ui.queryByRole("option", { name: "Other fund" })).toBeNull();
  expect(lookups.length).toBeGreaterThan(0);

  for (const lookup of lookups) {
    expect(lookup).toEqual({
      kind: "event_case",
      id: snapshot.id,
      generation: "0",
      target: "fund",
      candidates:
        "22222222-2222-4222-8222-222222222222,33333333-3333-4333-8333-333333333333",
    });
  }

  fireEvent.change(ui.getByLabelText(/Amount/), {
    target: { value: "103.00" },
  });
  fireEvent.change(ui.getByLabelText("Decision reason"), {
    target: { value: "Provider listing shows the collection" },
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
    id: snapshot.id,
    generation: 0,
    action: "adopt",
    reason: "Provider listing shows the collection",
    confirmed: true,
    lines: [
      { fund_id: "22222222-2222-4222-8222-222222222222", amount: 10_300 },
    ],
  });
});

test("a snapshot case the database will not adopt offers only dismissal and looks up no destinations", async () => {
  const lookups: Record<string, string>[] = [];
  serve(
    [
      {
        id: snapshot.id,
        kind: "event_case",
        provenance: "reconciliation",
        generation: 0,
        state: "unmatched_payment",
        createdAt: snapshot.createdAt,
        account: snapshot.account,
        paymentObject: snapshot.paymentObject,
      },
    ],
    lookups,
  );
  const ui = show();
  const [row] = await ui.findAllByRole("listitem");
  assert.isDefined(row);
  expect(
    within(row).getByRole("button", { name: "Dismiss case" }),
  ).toBeDefined();
  expect(
    within(row).queryByRole("button", {
      name: "Record verified payment as a gift",
    }),
  ).toBeNull();
  expect(lookups).toEqual([]);
});

test("an operation still needs its payment event before it offers adoption", async () => {
  serve([
    {
      ...snapshot,
      id: "44444444-4444-4444-8444-444444444444",
      kind: "operation",
      provenance: undefined,
      state: "parked",
      requestKind: "create_payment",
      generation: 1,
    },
  ]);
  const ui = show();
  const [row] = await ui.findAllByRole("listitem");
  assert.isDefined(row);
  expect(
    within(row).queryByRole("button", {
      name: "Record verified payment as a gift",
    }),
  ).toBeNull();
});

test("a payment that waits for its invoice closes the form, shows why and reloads the case with its actions still usable", async () => {
  const message = "This payment belongs to an invoice.";
  let reads = 0;
  request.mockImplementation(async (_url, init) => {
    if (init?.method === "POST") {
      return Response.json(
        { code: "PARKED_PAYMENT_AWAITS_INVOICE", error: message },
        { status: 409 },
      );
    }

    reads++;

    return Response.json({
      items: [{ ...snapshot, requiresLines: false }],
      next: null,
    });
  });
  const ui = show();
  fireEvent.click(
    await ui.findByRole("button", {
      name: "Record verified payment as a gift",
    }),
  );
  fireEvent.change(ui.getByLabelText("Decision reason"), {
    target: { value: "Provider listing shows the collection" },
  });
  fireEvent.click(ui.getByRole("checkbox", { name: "Confirm this decision" }));
  fireEvent.click(ui.getByRole("button", { name: "Save decision" }));

  await waitFor(() => expect(reads).toBe(2));
  expect(ui.getByRole("status").textContent).toBe(message);
  expect(ui.queryByLabelText("Decision reason")).toBeNull();

  const dismiss = ui.getByRole("button", { name: "Dismiss case" });
  expect(dismiss.hasAttribute("disabled")).toBe(false);
  fireEvent.click(dismiss);
  expect(ui.getByLabelText("Decision reason")).toBeTruthy();
});
