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
