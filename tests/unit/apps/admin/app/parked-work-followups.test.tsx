/** @vitest-environment jsdom */
import { ownApiFetch } from "@asym/database/own-api";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ParkedWorkQueue } from "../../../../../apps/admin/app/(app)/contributions/parked-work-queue";
vi.mock("@asym/database/own-api", () => ({ ownApiFetch: vi.fn() }));
vi.mock("@asym/database/document-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/database/document-scope")>()),
  useDocumentScope: () => ({
    tenantId: "tenant",
    userId: "staff",
    assignmentId: "assignment",
  }),
}));
afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.resetAllMocks();
});
const operation = {
  id: "create",
  kind: "operation",
  generation: 1,
  state: "parked",
  requestKind: "create_payment",
  createdAt: "2026-12-07T00:00:00Z",
  evidenceStatus: "succeeded",
  evidenceEventId: "event",
  requiresLines: false,
};
function show() {
  return render(
    <QueryProvider>
      <ParkedWorkQueue />
    </QueryProvider>,
  );
}
it("offers adoption on the owning operation and independent case only", async () => {
  const linked = {
    ...operation,
    id: "linked",
    kind: "event_case",
    state: "amount_mismatch",
    requestKind: undefined,
    decisionOperationId: operation.id,
  };
  const independent = {
    ...linked,
    id: "independent",
    decisionOperationId: undefined,
  };
  vi.mocked(ownApiFetch).mockImplementation(async () =>
    Response.json({ items: [operation, linked, independent], next: null }),
  );
  const ui = show(),
    rows = await ui.findAllByRole("listitem");
  expect(
    within(rows[0]!).getByRole("button", { name: "Adopt collection" }),
  ).toBeTruthy();
  expect(
    within(rows[1]!).queryByRole("button", { name: "Adopt collection" }),
  ).toBeNull();
  expect(within(rows[1]!).getByText(/linked.*operation/i)).toBeTruthy();
  expect(
    within(rows[2]!).getByRole("button", { name: "Adopt collection" }),
  ).toBeTruthy();
});

it("shows only eligible directory options for this parked collection", async () => {
  const held = {
    ...operation,
    requiresLines: true,
    collectedCurrency: "usd",
    collectedAmount: 7800,
  };
  vi.mocked(ownApiFetch).mockImplementation(async (url) => {
    const path = new URL(String(url), "http://localhost");
    if (path.pathname === "/api/admin/funds")
      return Response.json({
        funds: [
          { id: "ok", name: "Field education" },
          { id: "closed", name: "Closed fund" },
        ],
      });
    if (path.searchParams.has("target")) {
      expect(Object.fromEntries(path.searchParams)).toMatchObject({
        id: held.id,
        kind: "operation",
        generation: "1",
        event: held.evidenceEventId,
        target: "fund",
        candidates: "ok,closed",
      });
      return Response.json(["ok"]);
    }
    return Response.json({ items: [held], next: null });
  });
  const ui = show();
  fireEvent.click(await ui.findByRole("button", { name: "Adopt collection" }));
  fireEvent.click(await ui.findByRole("combobox", { name: "Fund" }));
  await ui.findByRole("option", { name: "Field education" });
  expect(ui.queryByRole("option", { name: "Closed fund" })).toBeNull();
});

it.each(["generation drift", "already decided", "evidence refusal"])(
  "refreshes a stale form and preserves an editable evidence refusal (%s)",
  async (scenario) => {
    const stale = scenario !== "evidence refusal";
    let generation = 1,
      reads = 0;
    vi.mocked(ownApiFetch).mockImplementation(async (_url, opts) => {
      if (opts?.method === "POST") {
        if (stale) generation = 2;
        return Response.json(
          stale
            ? {
                code: "PARKED_GENERATION_CHANGED",
                error: "Review the latest item.",
              }
            : { error: "The evidence does not support this decision." },
          { status: 409 },
        );
      }
      reads++;
      return Response.json({
        items:
          scenario === "already decided" && reads > 1
            ? []
            : [{ ...operation, generation }],
        next: null,
      });
    });
    const ui = show();
    fireEvent.click(
      await ui.findByRole("button", { name: "Adopt collection" }),
    );
    fireEvent.change(ui.getByLabelText("Decision reason"), {
      target: { value: "Reviewed evidence" },
    });
    fireEvent.click(
      ui.getByRole("checkbox", { name: "Confirm this decision" }),
    );
    fireEvent.click(ui.getByRole("button", { name: "Save decision" }));
    if (stale) {
      await waitFor(() => expect(reads).toBe(2));
      if (scenario === "already decided") {
        await ui.findByText("No parked payments.");
        expect(ui.queryByLabelText("Decision reason")).toBeNull();
        return;
      }
      await ui.findByText(/Attempt 2/);
      expect(ui.queryByLabelText("Decision reason")).toBeNull();
      fireEvent.click(ui.getByRole("button", { name: "Adopt collection" }));
      expect(
        ui.getByLabelText<HTMLTextAreaElement>("Decision reason").value,
      ).toBe("");
      expect(
        ui.getByRole<HTMLButtonElement>("button", { name: "Save decision" })
          .disabled,
      ).toBe(true);
    } else {
      await ui.findByRole("alert");
      expect(
        ui.getByLabelText<HTMLTextAreaElement>("Decision reason").value,
      ).toBe("Reviewed evidence");
      expect(reads).toBe(1);
    }
  },
);
it.each([
  ["checking", "Asking the provider", false],
  ["retry", "We could not check with the provider. We’ll try again.", false],
  [
    "absent",
    "The provider has no record of this refund. You may abandon it.",
    true,
  ],
  ["adopted", "Refund adopted and recorded.", false],
  [
    "disconnected",
    "The original payment account is disconnected. The refund remains reserved.",
    false,
  ],
  [
    "exhausted",
    "We could not verify this refund. Automatic checks have stopped.",
    false,
  ],
] as const)(
  "shows the refund check and allowed decision for %s",
  async (refundCheck, text, canAbandon) => {
    vi.mocked(ownApiFetch).mockResolvedValue(
      Response.json({
        items: [
          {
            ...operation,
            requestKind: "refund",
            state: refundCheck === "adopted" ? "linked" : "parked",
            refundCheck,
            refundCanRetry: false,
            refundCanAbandon: canAbandon,
          },
        ],
        next: null,
      }),
    );
    const ui = show();
    expect(await ui.findByText(text)).toBeTruthy();
    expect(
      Boolean(ui.queryByRole("button", { name: "Abandon operation" })),
    ).toBe(canAbandon);
    expect(ui.queryByRole("button", { name: "Retry operation" })).toBeNull();
    expect(ui.queryByText("Waiting for signed refund evidence.")).toBeNull();
  },
);
