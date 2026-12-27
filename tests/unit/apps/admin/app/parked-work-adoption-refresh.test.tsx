// @vitest-environment jsdom
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ParkedWorkQueue } from "../../../../../apps/admin/app/(app)/contributions/parked-work-queue";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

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

  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) =>
    options?.method === "POST"
      ? Response.json({})
      : Response.json({ items: [item], next: null }),
  );

  const ui = render(
    <QueryProvider>
      <DocumentScopeProvider
        scope={{
          tenantId: "tenant",
          userId: "staff",
          assignmentId: "assignment",
          addressPrefix: "/tenant",
        }}
      >
        <ParkedWorkQueue />
      </DocumentScopeProvider>
    </QueryProvider>,
  );

  fireEvent.click(
    await ui.findByRole("button", {
      name: "Record verified payment as a gift",
    }),
  );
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
