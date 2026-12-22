// @vitest-environment jsdom

import { z } from "zod";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { QueryObserver } from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { EveApprovalBudgetAdminView } from "../../../../../packages/api/src/eve/approval-budget/types";
import type { ComponentType } from "react";

const queryKey = ["admin", "eve", "approval-budget"] as const;
let EveApprovalBudgetPanel: ComponentType;

const view: EveApprovalBudgetAdminView & { requestId: string } = {
  approvals: [],
  budgets: [
    {
      additionalInputTokens: 0,
      additionalOutputTokens: 0,
      additionalRequests: 0,
      additionalUsdMicros: 0,
      id: "budget-1",
      overrideIds: [],
      maxInputTokens: 1000,
      maxOutputTokens: 1000,
      maxRequests: 10,
      maxUsdMicros: 10_000,
      scopeId: "review",
      scopeType: "model_role",
      usedInputTokens: 0,
      usedOutputTokens: 0,
      usedRequests: 0,
      usedUsdMicros: 0,
      windowSeconds: 3600,
    },
  ],
  catalog: [],
  decisions: [],
  policies: [],
  requestId: "request-1",
};

function response(body: EveApprovalBudgetAdminView & { requestId: string }) {
  return {
    ok: true,
    json: async () => body,
  };
}

function renderPanel() {
  return render(
    <QueryProvider>
      <EveApprovalBudgetPanel />
    </QueryProvider>,
  );
}

beforeAll(async () => {
  const module =
    await import("../../../../../apps/admin/app/(app)/settings/eve/approval-budget-panel");

  EveApprovalBudgetPanel = module.EveApprovalBudgetPanel;
});

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  getQueryClient().removeQueries({ queryKey });
});

const approval: EveApprovalBudgetAdminView["approvals"][number] = {
  id: "approval-1",
  actionId: "engineering.review_artifact.write",
  approvalLevel: "zone",
  createdAt: "2026-12-19T12:00:00.000Z",
  expiresAt: "2026-12-20T12:00:00.000Z",
  status: "pending",
  targetKey: "review:tracer",
  trustZone: "engineering",
};

test("the open queue retires both decision buttons at expiry and preserves settled decisions", () => {
  vi.useFakeTimers({ now: Date.parse(approval.expiresAt) - 1000 });
  getQueryClient().setQueryData(queryKey, {
    ...view,
    approvals: [
      approval,
      { ...approval, id: "approval-2", status: "approved" },
      { ...approval, id: "approval-3", status: "denied" },
      { ...approval, id: "approval-4", status: "used" },
    ],
  });
  renderPanel();
  expect(screen.getByRole("button", { name: /^Approve:/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Deny:/ })).toBeTruthy();
  expect(screen.getByText("approved")).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(screen.queryByRole("button", { name: /^Approve:/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Deny:/ })).toBeNull();
  expect(screen.getAllByText("expired")).toHaveLength(2);
  expect(screen.getByText("denied")).toBeTruthy();
  expect(screen.getByText("used")).toBeTruthy();
});

test("a delayed expiry timer cannot submit a stale decision", async () => {
  const expiry = Date.parse(approval.expiresAt);
  vi.useFakeTimers({ now: expiry - 1000 });
  const fetchMock = vi.fn().mockResolvedValue(response(view));
  vi.stubGlobal("fetch", fetchMock);
  getQueryClient().setQueryData(queryKey, { ...view, approvals: [approval] });
  renderPanel();
  const approve = screen.getByRole("button", { name: /^Approve:/ });

  vi.setSystemTime(expiry);
  await act(async () => {
    fireEvent.click(approve);
  });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.getByText("expired")).toBeTruthy();
});

describe("Eve approval budget overrides", () => {
  it("does not claim empty approval queues while loading", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    renderPanel();
    expect(screen.queryByText("No approval requests.")).toBeNull();
    expect(screen.queryByText("No policy decisions yet.")).toBeNull();
    expect(screen.getByText("Approval queue")).toBeTruthy();
  });

  it("shows a retryable read failure instead of successful empty queues", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: "Policy unavailable" }),
      })
      .mockResolvedValue(response(view));

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    await screen.findByText("Policy unavailable");
    expect(screen.queryByText("No approval requests.")).toBeNull();
    expect(screen.queryByText("No policy decisions yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("No approval requests.");
  });

  it("reads the policy again when a person chooses Try again", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: "Policy unavailable" }),
      })
      .mockResolvedValue(response(view));

    vi.stubGlobal("fetch", fetchMock);
    const refetch = vi.spyOn(QueryObserver.prototype, "refetch");

    try {
      renderPanel();
      await screen.findByText("Policy unavailable");
      expect(refetch).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText("No approval requests.");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(refetch).toHaveBeenCalledOnce();
    } finally {
      refetch.mockRestore();
    }
  });

  it("marks cached policy lists stale after a failed refresh and preserves micro-dollar spend", async () => {
    getQueryClient().setQueryData(queryKey, {
      ...view,
      budgets: [{ ...view.budgets[0], usedUsdMicros: 1 }],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({ error: "Refresh failed" }),
      }),
    );
    renderPanel();
    expect(screen.getByText(/\$0\.000001/)).toBeTruthy();
    await act(() => getQueryClient().invalidateQueries({ queryKey }));
    await screen.findByText(/lists below may be out of date/i);
    expect(screen.queryByText("No approval requests.")).toBeNull();
  });

  it("keeps the initiating allowance button focusable while its disabled peer cannot activate", async () => {
    const firstBudget = view.budgets[0];

    if (!firstBudget) {
      throw new Error("The test requires one budget");
    }

    const twoBudgets = {
      ...view,
      budgets: [
        firstBudget,
        { ...firstBudget, id: "budget-2", scopeId: "other" },
      ],
    };

    let finishMutation:
      | ((value: ReturnType<typeof response>) => void)
      | undefined;

    const pendingResponse = new Promise<ReturnType<typeof response>>(
      (resolve) => {
        finishMutation = resolve;
      },
    );

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST" ? await pendingResponse : response(twoBudgets),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    const [initiator, peer] = await screen.findAllByRole("button", {
      name: /^Add one request for 1 hour to /,
    });

    if (!initiator || !peer) {
      throw new Error("The test requires two allowance buttons");
    }

    initiator.focus();
    fireEvent.click(initiator);
    await waitFor(() =>
      expect(initiator.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(initiator.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(initiator);
    expect(peer.hasAttribute("disabled")).toBe(true);
    fireEvent.click(initiator);
    fireEvent.click(peer);
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    await act(async () => finishMutation?.(response(twoBudgets)));
    await waitFor(() =>
      expect(initiator.hasAttribute("aria-disabled")).toBe(false),
    );
  });

  it("submits the rendered budget's scope type and ID", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => response(view),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Add one request for 1 hour to model_role: review",
      }),
    );

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "POST",
      );

      expect(post).toBeDefined();
      expect(JSON.parse(z.string().parse(post?.[1]?.body))).toMatchObject({
        action: "override_budget",
        scopeId: "review",
        scopeType: "model_role",
      });
    });
  });
});

test("requests approval for the selected action", async () => {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) => response(view),
  );

  vi.stubGlobal("fetch", fetchMock);
  renderPanel();

  const action = await screen.findByRole("combobox", {
    name: /Fixed app-owned action/,
  });

  expect(action.textContent).toContain("Write engineering review artifact");
  action.focus();
  fireEvent.click(action);
  expect(screen.getByRole("listbox")).toBeTruthy();
  fireEvent.pointerDown(
    screen.getByRole("option", { name: "Attempt stricter donor-data class" }),
    { pointerType: "mouse" },
  );
  fireEvent.click(
    screen.getByRole("option", { name: "Attempt stricter donor-data class" }),
  );
  await waitFor(() =>
    expect(action.textContent).toContain("Attempt stricter donor-data class"),
  );
  await waitFor(() => expect(document.activeElement).toBe(action));
  fireEvent.click(
    screen.getByRole("button", { name: "Request required approval" }),
  );
  await waitFor(() => {
    const post = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "POST",
    );

    expect(JSON.parse(z.string().parse(post?.[1]?.body))).toEqual({
      action: "request_approval",
      actionId: "product.donor.write",
      targetKey: "review:tracer",
    });
  });
});

describe("Eve policy tracer form", () => {
  it.each([
    ["just before expiry", -1, { approvalId: approval.id }],
    ["at expiry before the timer runs", 0, {}],
  ] as const)(
    "checks the approval again on submission %s",
    async (_, offset, expected) => {
      const expiry = Date.parse(approval.expiresAt);
      vi.useFakeTimers({ now: expiry - 10_000, toFake: ["Date"] });

      const policy = {
        ...view,
        approvals: [{ ...approval, status: "approved" as const }],
      };

      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          response(policy),
      );

      vi.stubGlobal("fetch", fetchMock);
      getQueryClient().setQueryData(queryKey, policy);
      renderPanel();

      vi.setSystemTime(expiry + offset);
      fireEvent.click(
        screen.getByRole("button", { name: "Consult and execute tracer" }),
      );
      await waitFor(() => {
        const post = fetchMock.mock.calls.find(
          ([, init]) => init?.method === "POST",
        );

        expect(JSON.parse(z.string().parse(post?.[1]?.body))).toEqual({
          action: "execute",
          actionId: approval.actionId,
          targetKey: approval.targetKey,
          ...expected,
        });
      });
    },
  );

  it("submits the tracer with Enter from the target key", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => response(view),
    );

    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    const target = await screen.findByRole("textbox", {
      name: "Non-sensitive target key",
    });

    expect(target.closest("form")).not.toBeNull();
    fireEvent.submit(target);
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "POST",
      );

      expect(JSON.parse(z.string().parse(post?.[1]?.body))).toMatchObject({
        action: "execute",
        actionId: "engineering.review_artifact.write",
        targetKey: "review:tracer",
      });
    });
  });

  it.each([
    ["", "Enter a target key."],
    [
      "review tracer",
      "Use only letters, numbers, colons, underscores and hyphens.",
    ],
  ])(
    "reports target key %j on the field instead of sending it",
    async (value, message) => {
      const fetchMock = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          response(view),
      );

      vi.stubGlobal("fetch", fetchMock);
      renderPanel();

      const target = await screen.findByRole("textbox", {
        name: "Non-sensitive target key",
      });

      fireEvent.change(target, { target: { value } });

      for (const name of [
        "Consult and execute tracer",
        "Request required approval",
      ]) {
        const button = screen.getByRole("button", { name });
        expect(button.hasAttribute("disabled")).toBe(false);
        await act(async () => {
          fireEvent.click(button);
        });
        expect(target.getAttribute("aria-invalid")).toBe("true");
        expect(
          document.querySelector(
            `[id="${target.getAttribute("aria-describedby")}"]`,
          )?.textContent,
        ).toBe(message);
        expect(document.activeElement).toBe(target);
      }

      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
      ).toHaveLength(0);
    },
  );
});
