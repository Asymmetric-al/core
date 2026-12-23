// @vitest-environment jsdom
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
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

const recordGift = { name: "Record verified payment as a gift" };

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
      <DocumentScopeProvider scope={scope}>
        <ParkedWorkQueue />
      </DocumentScopeProvider>
    </QueryProvider>,
  );
}

test("distinguishes events received together without relying on a visible account or payment", async () => {
  const event = {
    kind: "event",
    state: "dead_letter",
    createdAt: "2026-12-07T00:00:00Z",
    generation: 8,
  };

  const first = "00000000-0000-4000-8000-000000000301";
  const second = "00000000-0000-4000-8000-000000000302";
  request.mockImplementation(async () =>
    Response.json({
      items: [
        { ...event, id: first, eventType: "invoice.paid" },
        { ...event, id: second, eventType: "v2.core.account.closed" },
      ],
      next: null,
    }),
  );
  const ui = show();
  const rows = await ui.findAllByRole("listitem");
  const [paid, closed] = rows;
  assert.isDefined(paid);
  assert.isDefined(closed);
  expect(paid.textContent).toContain("Invoice paid");
  expect(paid.textContent).toContain(first);
  expect(closed.textContent).toContain("Account closed");
  expect(closed.textContent).toContain(second);
  fireEvent.click(within(closed).getByRole("button", { name: "Retry event" }));
  expect(
    within(closed).getByRole("button", { name: "Save decision" }),
  ).toBeTruthy();
  expect(
    within(paid).queryByRole("button", { name: "Save decision" }),
  ).toBeNull();
});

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

  const cancellation = {
    ...operation,
    id: "cancel",
    requestKind: "cancel_payment",
    evidenceStatus: "canceled",
  };

  request.mockResolvedValue(
    Response.json({
      items: [operation, linked, independent, cancellation],
      next: null,
    }),
  );

  const ui = show();

  const [owner, duplicate, separate, canceled] =
    await ui.findAllByRole("listitem");

  assert.isDefined(owner);
  assert.isDefined(duplicate);
  assert.isDefined(separate);
  assert.isDefined(canceled);
  expect(within(owner).getByRole("button", recordGift)).toBeTruthy();
  expect(within(duplicate).queryByRole("button")).toBeNull();
  expect(within(duplicate).getByText(/linked.*operation/i)).toBeTruthy();
  expect(within(separate).getByRole("button", recordGift)).toBeTruthy();
  expect(within(canceled).queryByRole("button", recordGift)).toBeNull();
  fireEvent.click(
    within(canceled).getByRole("button", { name: "Confirm cancellation" }),
  );
  expect(
    within(canceled).getByRole("group", { name: "Confirm cancellation" }),
  ).toBeTruthy();
  fireEvent.click(within(separate).getByRole("button", recordGift));
  expect(within(separate).getByRole("group", recordGift)).toBeTruthy();
});

test("shows only eligible directory options for this parked collection", async () => {
  const candidates: Record<string, string>[] = [];

  const held = {
    ...operation,
    requiresLines: true,
    collectedCurrency: "usd",
    collectedAmount: 7800,
  };

  request.mockImplementation(async (url) => {
    const path = new URL(url, "http://localhost");

    if (path.pathname === "/api/admin/funds") {
      return Response.json({
        funds: [
          { id: "ok", name: "Field education" },
          { id: "closed", name: "Closed fund" },
        ],
      });
    }

    if (path.searchParams.has("target")) {
      candidates.push(Object.fromEntries(path.searchParams));

      return Response.json(["ok"]);
    }

    return Response.json({ items: [held], next: null });
  });
  const ui = show();
  fireEvent.click(await ui.findByRole("button", recordGift));
  fireEvent.click(await ui.findByRole("combobox", { name: "Fund" }));
  await ui.findByRole("option", { name: "Field education" });
  expect(ui.queryByRole("option", { name: "Closed fund" })).toBeNull();
  expect(candidates.length).toBeGreaterThan(0);

  for (const candidate of candidates) {
    expect(candidate).toMatchObject({
      id: held.id,
      kind: "operation",
      generation: "1",
      event: held.evidenceEventId,
      target: "fund",
      candidates: "ok,closed",
    });
  }
});

test.each(["generation drift", "already decided", "evidence refusal"])(
  "refreshes a stale form and preserves an editable evidence refusal (%s)",
  async (scenario) => {
    const stale = scenario !== "evidence refusal";

    let generation = 1;
    let reads = 0;

    request.mockImplementation(async (_url, opts) => {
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
    fireEvent.click(await ui.findByRole("button", recordGift));
    fireEvent.change(ui.getByLabelText("Decision reason"), {
      target: { value: "Reviewed evidence" },
    });
    fireEvent.click(
      ui.getByRole("checkbox", { name: "Confirm this decision" }),
    );
    fireEvent.click(ui.getByRole("button", { name: "Save decision" }));

    await waitFor(() => expect(reads).toBe(stale ? 2 : 1));

    const latest =
      scenario === "already decided" ? "No parked payments." : /Attempt 2/;

    await (stale ? ui.findByText(latest) : ui.findByRole("alert"));

    expect(ui.queryByLabelText("Decision reason") === null).toBe(stale);

    if (scenario === "generation drift") {
      fireEvent.click(ui.getByRole("button", recordGift));
    }

    const reason = ui.queryByLabelText("Decision reason");
    const expectedReason = stale ? "" : "Reviewed evidence";
    const decided = scenario === "already decided";
    expect(
      reason instanceof HTMLTextAreaElement ? reason.value : undefined,
    ).toBe(decided ? undefined : expectedReason);
    const save = ui.queryByRole("button", { name: "Save decision" });
    expect(save instanceof HTMLButtonElement ? save.disabled : undefined).toBe(
      decided ? undefined : stale,
    );
    expect(reads).toBe(stale ? 2 : 1);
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
    request.mockResolvedValue(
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
  request.mockImplementation(async () => {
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
  expect(ui.getByLabelText("Decision reason")).toHaveProperty(
    "value",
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
      request.mockImplementation(async () => {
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
