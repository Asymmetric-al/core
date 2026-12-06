/** @vitest-environment jsdom */

import { OPERATION_DEFINITIONS } from "@asym/api/admin/contribution-operations/catalog";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { actionAnswer } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";

vi.mock("@asym/database/hooks", () => ({
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY: ["admin", "crm", "records", "detail"],
  ADMIN_CRM_RECORDS_QUERY_KEY: ["admin", "crm", "records"],
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY: [
    "admin",
    "mission-control",
    "needs-attention",
  ],
}));

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

const DONATION_ID = "00000000-0000-4000-8000-0000000000f1";
const UNKNOWN =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";
const NO_CONNECTED_ACCOUNT =
  "This organization has no connected Stripe account for this gift, so no refund was sent. Process the refund in Stripe and record it with a contribution correction.";

function refundableDetailAnswer() {
  const base = fullContributionDetail(DONATION_ID);
  return {
    requestId: "req-shell",
    contribution: {
      ...base,
      shared: {
        ...base.shared,
        refundState: "partial_refund" as const,
        refundedAmountCents: 5_000,
      },
      actionAvailability: [
        {
          actionType: "refund" as const,
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "high" as const,
        },
      ],
    },
  };
}

function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

function stubRoutes(answerAction: () => Promise<Response>) {
  const reread = gate();
  let detailReads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/actions")) return answerAction();
      detailReads += 1;
      if (detailReads > 1) await reread.opened;
      return Response.json(refundableDetailAnswer());
    }),
  );
  return { reread, detailReads: () => detailReads };
}

async function submitRefund() {
  const view = render(
    <QueryProvider>
      <ContributionOperationShell
        open
        onClose={vi.fn()}
        operation={OPERATION_DEFINITIONS.refund!}
        donationId={DONATION_ID}
        sourceSurface="contribution_hub"
      />
    </QueryProvider>,
  );
  await view.findByText("Refunded so far");
  await waitFor(() =>
    expect(
      (view.getByLabelText("Amount (USD)") as HTMLInputElement).value,
    ).toBe("200.00"),
  );
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Donor requested a refund" },
  });
  fireEvent.click(view.getByRole("checkbox"));
  fireEvent.click(view.getByRole("button", { name: "Refund gift" }));
  return view;
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe("A refund reads its route's answer (rule A, money)", () => {
  it.each([
    ["a 2xx of the wrong shape", async () => Response.json({ ok: true })],
    [
      "a 2xx whose provider the screen does not know",
      async () =>
        Response.json(
          actionAnswer({
            approvalStatus: "applied",
            providerOutcome: {
              provider: "paypal" as never,
              status: "succeeded",
            },
          }),
        ),
    ],
    [
      "a 5xx",
      async () =>
        Response.json(
          { error: "Internal error", requestId: "req-5xx" },
          { status: 500 },
        ),
    ],
    [
      "a request that threw after it was sent",
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])(
    "says a refund answered by %s may have been sent, reads the gift again and holds Retry until that read succeeds",
    async (_case, answerAction) => {
      const routes = stubRoutes(answerAction);
      const view = await submitRefund();

      expect(await view.findByText("Refund may have been sent")).toBeTruthy();
      expect(view.getByText(UNKNOWN)).toBeTruthy();
      expect(view.queryByTestId("operation-result-panel")).toBeNull();
      await waitFor(() => expect(routes.detailReads()).toBeGreaterThan(1));
      expect(view.getByRole("button", { name: "Retry" })).toHaveProperty(
        "disabled",
        true,
      );

      routes.reread.open();
      await waitFor(() =>
        expect(view.getByRole("button", { name: "Retry" })).toHaveProperty(
          "disabled",
          false,
        ),
      );
    },
    15_000,
  );

  it("reports a refund the route refused because no account is connected, and leaves Retry available", async () => {
    stubRoutes(async () =>
      Response.json(
        { error: NO_CONNECTED_ACCOUNT, requestId: "req-503" },
        { status: 503 },
      ),
    );
    const view = await submitRefund();

    expect(await view.findByText(NO_CONNECTED_ACCOUNT)).toBeTruthy();
    expect(view.queryByText("Refund may have been sent")).toBeNull();
    expect(view.getByRole("button", { name: "Retry" })).toHaveProperty(
      "disabled",
      false,
    );
  }, 15_000);

  it("shows the result of a refund whose answer is its receipt", async () => {
    const routes = stubRoutes(async () =>
      Response.json(
        actionAnswer({
          approvalStatus: "applied",
          providerOutcome: {
            provider: "stripe",
            status: "succeeded",
            referenceId: "re_1",
          },
        }),
      ),
    );
    routes.reread.open();
    const view = await submitRefund();

    expect(await view.findByTestId("operation-result-panel")).toBeTruthy();
  }, 15_000);
});
