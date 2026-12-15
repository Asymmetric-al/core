/** @vitest-environment jsdom */
import { ownApiFetch } from "@asym/database/own-api";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";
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

test("offers adoption on the owning operation and independent case only", async () => {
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

  const ui = show();
  const rows = await ui.findAllByRole("listitem");

  const row = rows[0];
  assert.isDefined(row);
  expect(
    within(row).getByRole("button", { name: "Adopt collection" }),
  ).toBeTruthy();
  const row1 = rows[1];
  assert.isDefined(row1);
  expect(
    within(row1).queryByRole("button", { name: "Adopt collection" }),
  ).toBeNull();
  const row2 = rows[1];
  assert.isDefined(row2);
  expect(within(row2).getByText(/linked.*operation/i)).toBeTruthy();
  const row3 = rows[2];
  assert.isDefined(row3);
  expect(
    within(row3).getByRole("button", { name: "Adopt collection" }),
  ).toBeTruthy();
});

test("shows only eligible directory options for this parked collection", async () => {
  const held = {
    ...operation,
    requiresLines: true,
    collectedCurrency: "usd",
    collectedAmount: 7800,
  };

  vi.mocked(ownApiFetch).mockImplementation(async (url) => {
    const path = new URL(String(url), "http://localhost");

    if (path.pathname === "/api/admin/funds") {
      return Response.json({
        funds: [
          { id: "ok", name: "Field education" },
          { id: "closed", name: "Closed fund" },
        ],
      });
    }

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

test.each(["generation drift", "already decided", "evidence refusal"])(
  "refreshes a stale form and preserves an editable evidence refusal (%s)",
  async (scenario) => {
    const stale = scenario !== "evidence refusal";

    let generation = 1;
    let reads = 0;

    vi.mocked(ownApiFetch).mockImplementation(async (_url, opts) => {
      if (opts?.method === "POST") {
        if (stale) {
          generation = 2;
        }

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

test.each([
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
    await expect(ui.findByText(text)).resolves.toBeTruthy();
    expect(
      Boolean(ui.queryByRole("button", { name: "Abandon operation" })),
    ).toBe(canAbandon);
    expect(ui.queryByRole("button", { name: "Retry operation" })).toBeNull();
    expect(ui.queryByText("Waiting for signed refund evidence.")).toBeNull();
  },
);

test("clears a withdrawn abandon action so the form does not auto-open when absence proof returns", async () => {
  const absentItem = {
    ...operation,
    id: "refund-op",
    requestKind: "refund",
    state: "parked",
    refundCheck: "absent",
    refundCanRetry: false,
    refundCanAbandon: true,
  };

  const expiredItem = {
    ...absentItem,
    refundCheck: "scheduled",
    refundCanAbandon: false,
  };

  let phase = 0;
  vi.mocked(ownApiFetch).mockImplementation(async () => {
    phase += 1;
    const item = phase === 3 ? expiredItem : absentItem;

    return Response.json({ items: [item], next: null });
  });
  const ui = show();
  fireEvent.click(await ui.findByRole("button", { name: "Abandon operation" }));
  fireEvent.change(ui.getByLabelText("Decision reason"), {
    target: { value: "Verified absent" },
  });

  await getQueryClient().invalidateQueries({
    queryKey: ["parked-provider-work"],
  });
  await waitFor(() => expect(phase).toBe(2));
  expect(ui.getByLabelText<HTMLTextAreaElement>("Decision reason").value).toBe(
    "Verified absent",
  );

  await getQueryClient().invalidateQueries({
    queryKey: ["parked-provider-work"],
  });
  await waitFor(() => expect(phase).toBe(3));
  await ui.findByText("Waiting to check with the provider.");
  expect(ui.queryByLabelText("Decision reason")).toBeNull();

  await getQueryClient().invalidateQueries({
    queryKey: ["parked-provider-work"],
  });
  await waitFor(() => expect(phase).toBe(4));
  await ui.findByRole("button", { name: "Abandon operation" });
  expect(ui.queryByLabelText("Decision reason")).toBeNull();
});

test.each(["adopted", "failed"] as const)(
  "keeps polling linked pending refunds and stops once the check reaches %s",
  async (terminalCheck) => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });

    try {
      let reads = 0;
      vi.mocked(ownApiFetch).mockImplementation(async () => {
        reads += 1;

        return Response.json({
          items: [
            {
              ...operation,
              id: "linked-refund",
              requestKind: "refund",
              state: "linked",
              refundCheck: reads === 1 ? "pending" : terminalCheck,
              refundCanRetry: false,
              refundCanAbandon: false,
            },
          ],
          next: null,
        });
      });

      const flushQuery = async () => {
        for (
          let step = 0;
          step < 50 && getQueryClient().isFetching() > 0;
          step += 1
        ) {
          await new Promise((resolve) => {
            setImmediate(resolve);
          });
        }

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
      };

      const ui = show();
      await flushQuery();
      expect(reads).toBe(1);
      expect(
        ui.getByText("The provider has the refund. Waiting for confirmation."),
      ).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await flushQuery();
      expect(reads).toBe(2);
      expect(
        ui.getByText(
          terminalCheck === "adopted"
            ? "Refund adopted and recorded."
            : "The provider reported that the refund failed or was canceled.",
        ),
      ).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      await flushQuery();
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  },
);
