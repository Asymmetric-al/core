/** @vitest-environment jsdom */
import { ownApiFetch } from "@asym/database/own-api";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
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

vi.mock("@asym/database/hooks", () => ({
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY: ["admin", "crm", "records", "detail"],
  ADMIN_CRM_RECORDS_QUERY_KEY: ["admin", "crm", "records"],
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY: [
    "admin",
    "mission-control",
    "needs-attention",
  ],
}));

afterEach(cleanup);

test("refreshes contribution lists and needs attention after staff adopt a parked payment", async () => {
  const client = getQueryClient();

  const list = ["admin", "contributions", "page"];
  const attention = ["admin", "mission-control", "needs-attention", "tenant"];

  client.setQueryData(list, []);
  client.setQueryData(attention, []);

  const item = {
    id: "op",
    kind: "operation",
    generation: 1,
    state: "parked",
    createdAt: "2026-12-07T00:00:00Z",
    evidenceStatus: "succeeded",
    evidenceEventId: "event",
    requiresLines: false,
  };

  vi.mocked(ownApiFetch).mockImplementation(async (_url, options) =>
    options?.method === "POST"
      ? Response.json({})
      : Response.json({ items: [item], next: null }),
  );

  const ui = render(
    <QueryProvider>
      <ParkedWorkQueue />
    </QueryProvider>,
  );

  fireEvent.click(await ui.findByRole("button", { name: "Adopt collection" }));
  fireEvent.change(ui.getByLabelText("Decision reason"), {
    target: { value: "Payment verified" },
  });
  fireEvent.click(ui.getByRole("checkbox", { name: "Confirm this decision" }));
  fireEvent.click(ui.getByRole("button", { name: "Save decision" }));
  await ui.findByText("Verified outcome recorded.");
  await waitFor(() => {
    expect(client.getQueryState(list)?.isInvalidated).toBe(true);
    expect(client.getQueryState(attention)?.isInvalidated).toBe(true);
  });
  client.clear();
});
