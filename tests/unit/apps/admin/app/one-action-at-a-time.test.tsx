// @vitest-environment jsdom

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

import { ParkedWorkQueue } from "../../../../../apps/admin/app/(app)/contributions/parked-work-queue";
import { LinkedReceiptResendForm } from "../../../../../apps/admin/app/(app)/contributions/receipt-file-field";
import { RecurringCommitmentsPanel } from "../../../../../apps/admin/app/(app)/contributions/recurring-commitments-panel";
import { DeductibilityDialog } from "../../../../../apps/admin/features/mission-control/deductibility-dialog";

const REFUSAL = "The change could not be saved right now.";

const PARKED_CASE = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "event_case",
  provenance: "reconciliation",
  generation: 0,
  state: "effect_missing_at_provider",
  createdAt: "2026-12-07T00:00:00Z",
  account: "acct_123",
  paymentObject: "pi_123",
};

const GIFT_GROUP = "10000000-0000-4000-8000-000000000001";

const MONTHLY_GIFT = {
  group_id: GIFT_GROUP,
  donor_id: "20000000-0000-4000-8000-000000000002",
  donor_label: "Maria Chen",
  needs_proof: false,
  status: "active",
  revision: 3,
  ctrl_state: "managed",
  has_subscription: true,
  amount_cents: 2500,
  currency: "usd",
  giving_tz: "UTC",
  anchor_date: "2026-10-03",
  next_date: "2027-01-03",
  invoice_status: "paid",
  cases: [],
  lines: [
    {
      line_id: "30000000-0000-4000-8000-000000000003",
      label: "General",
      amount_cents: 2500,
      is_fee_cover: false,
    },
  ],
};

function show(children: ReactNode, read: unknown = {}) {
  const sent: string[] = [];
  const waiting: ((answer: Response) => void)[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET") {
        return Response.json(read);
      }

      sent.push(input instanceof Request ? input.url : String(input));

      return await new Promise<Response>((resolve) => {
        waiting.push(resolve);
      });
    }),
  );

  const view = render(<QueryProvider>{children}</QueryProvider>);

  const fill = (label: string, value: string) =>
    fireEvent.change(view.getByLabelText(label), { target: { value } });

  const submitTwiceInOneTick = async (name: string) => {
    const button = view.getByRole("button", { name });

    await act(async () => {
      button.click();
      button.click();

      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  };

  const refuse = async () => {
    waiting.shift()?.(
      Response.json({ error: REFUSAL, requestId: "req-1" }, { status: 422 }),
    );
    await view.findByText(REFUSAL);
  };

  return { ...view, sent, fill, submitTwiceInOneTick, refuse };
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe("AL-2671 FR-144: two submits in one tick send one request, and a refusal lets it be sent again", () => {
  it("the decision on a parked payment", async () => {
    const screen = show(<ParkedWorkQueue />, {
      items: [PARKED_CASE],
      next: null,
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Dismiss case" }),
    );
    screen.fill("Decision reason", "Checked in Stripe: nothing to record");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Confirm this decision" }),
    );

    await screen.submitTwiceInOneTick("Save decision");
    expect(screen.sent).toHaveLength(1);

    await screen.refuse();
    await screen.submitTwiceInOneTick("Save decision");
    expect(screen.sent).toHaveLength(2);
  });

  it("the resend of a linked receipt", async () => {
    const screen = show(
      <LinkedReceiptResendForm
        contributionId="00000000-0000-4000-8000-000000000101"
        stagedGiftId="00000000-0000-4000-8000-000000000102"
        parentId="00000000-0000-4000-8000-000000000103"
        revision="revision-1"
        sourceSurface="contribution_hub"
        disabled={false}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Review linked resend" }),
    );
    screen.fill("Provider message ID or submission key", "message-1");
    screen.fill("Evidence reference", "case-1042");

    await screen.submitTwiceInOneTick("Authorize one resend");
    expect(screen.sent).toEqual(["/api/admin/contribution-operations/actions"]);

    await screen.refuse();
    await screen.submitTwiceInOneTick("Authorize one resend");
    expect(screen.sent).toHaveLength(2);
  });

  it("the cancellation of a monthly gift", async () => {
    const screen = show(<RecurringCommitmentsPanel />, {
      commitments: [MONTHLY_GIFT],
      canCancel: true,
      canAdopt: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    await screen.findByRole("button", { name: "Cancel monthly gift" });
    screen.fill("Reason to cancel", "The donor phoned the office");

    await screen.submitTwiceInOneTick("Cancel monthly gift");
    expect(screen.sent).toEqual([`/api/admin/recurring/${GIFT_GROUP}/cancel`]);

    await screen.refuse();
    await screen.submitTwiceInOneTick("Cancel monthly gift");
    expect(screen.sent).toHaveLength(2);
  });

  it("the answer on what the donor received", async () => {
    const screen = show(
      <DeductibilityDialog
        title="Banquet"
        description="What the donor received."
        legend="What did the donor receive?"
        choices={["fully_deductible", "non_deductible"]}
        noneLabel="No answer for this line"
        current={null}
        currency="usd"
        save={async () => {
          const answer = await fetch("/api/admin/answer", { method: "POST" });

          if (!answer.ok) {
            throw new Error(REFUSAL);
          }
        }}
        onSettled={async () => undefined}
        onClose={vi.fn<() => void>()}
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: "Nothing in return" }));
    screen.fill("Reason", "Checked with the donor");

    await screen.submitTwiceInOneTick("Save answer");
    expect(screen.sent).toHaveLength(1);

    await screen.refuse();
    await screen.submitTwiceInOneTick("Save answer");
    expect(screen.sent).toHaveLength(2);
  });
});
