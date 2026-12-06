/** @vitest-environment jsdom */

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actionAnswer } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import { ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import { READ_FAILED_TOO } from "../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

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

const DONATION_ID = "00000000-0000-4000-8000-0000000000e1";
const UNKNOWN =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

function detailAnswer() {
  const base = fullContributionDetail(DONATION_ID);
  return {
    requestId: "req-overlay",
    contribution: {
      ...base,
      shared: { ...base.shared, receiptStatus: "pending" as const },
      stagedGift: {
        id: "staged-1",
        status: "received",
        receiptStatus: "pending",
        crmPostStatus: null,
        reviewReason: null,
        twentyRecordId: null,
      },
      actionAvailability: [
        {
          actionType: "resend_receipt" as const,
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "low" as const,
        },
        {
          actionType: "approve_staged_gift" as const,
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "medium" as const,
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
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/actions")) return answerAction();
    detailReads += 1;
    if (detailReads > 1) await reread.opened;
    return Response.json(detailAnswer());
  });
  vi.stubGlobal("fetch", fetchMock);
  return { reread, detailReads: () => detailReads };
}

function renderOverlay() {
  return render(
    <QueryProvider>
      <ContributionDetailOverlay
        donationId={DONATION_ID}
        sourceSurface="contribution_hub"
        onClose={vi.fn()}
      />
    </QueryProvider>,
  );
}

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
  getQueryClient().setQueryDefaults(ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY, {
    retry: false,
  });
});

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe("The contribution overlay's writes read their route's answer (rule A)", () => {
  it.each([
    ["a 2xx of the wrong shape", async () => Response.json({ ok: true })],
    [
      "a 2xx whose approval status the screen does not know",
      async () =>
        Response.json(actionAnswer({ approvalStatus: "queued" as never })),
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
    "says a receipt send answered by %s may have been sent, reads the gift again and holds the send until that read succeeds",
    async (_case, answerAction) => {
      const routes = stubRoutes(answerAction);
      const view = renderOverlay();

      fireEvent.click(
        await view.findByRole("button", { name: /send receipt/i }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Receipt may have been sent", {
          description: UNKNOWN,
        }),
      );
      expect(toast.success).not.toHaveBeenCalled();
      await waitFor(() => expect(routes.detailReads()).toBeGreaterThan(1));
      expect(
        view.getByRole("button", { name: /send receipt/i }),
      ).toHaveProperty("disabled", true);

      routes.reread.open();
      await waitFor(() =>
        expect(
          view.getByRole("button", { name: /send receipt/i }),
        ).toHaveProperty("disabled", false),
      );
    },
  );

  it("keeps saying a receipt send is unconfirmed when the read after it fails, and Read again confirms it", async () => {
    let readsFail = true;
    let detailReads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/actions")) {
          return Response.json(
            { error: "Internal error", requestId: "req-5xx" },
            { status: 500 },
          );
        }
        detailReads += 1;
        return detailReads > 1 && readsFail
          ? Response.json({ error: "Unavailable" }, { status: 503 })
          : Response.json(detailAnswer());
      }),
    );
    const view = renderOverlay();
    fireEvent.click(await view.findByRole("button", { name: /send receipt/i }));

    expect(await view.findByText(READ_FAILED_TOO)).toBeTruthy();
    expect(view.getByText("Receipt may have been sent")).toBeTruthy();
    expect(view.getByRole("button", { name: /send receipt/i })).toHaveProperty(
      "disabled",
      true,
    );

    readsFail = false;
    fireEvent.click(view.getByRole("button", { name: "Read again" }));

    await waitFor(() => expect(view.queryByText(READ_FAILED_TOO)).toBeNull());
    expect(view.queryByText("Receipt may have been sent")).toBeNull();
    expect(view.getByRole("button", { name: /send receipt/i })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("says an approval whose answer cannot be read may have been made", async () => {
    stubRoutes(async () => Response.json({ ok: true }));
    const view = renderOverlay();

    fireEvent.click(
      await view.findByRole("button", { name: /approve and post/i }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Gift may have been approved", {
        description: UNKNOWN,
      }),
    );
  });

  it("reports a refused receipt send in the route's words and leaves the send available", async () => {
    const routes = stubRoutes(async () =>
      Response.json(
        { error: "The receipt can't be sent for this gift." },
        { status: 422 },
      ),
    );
    const view = renderOverlay();

    fireEvent.click(await view.findByRole("button", { name: /send receipt/i }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "The receipt can't be sent for this gift.",
      ),
    );
    expect(routes.detailReads()).toBe(1);
    await waitFor(() =>
      expect(
        view.getByRole("button", { name: /send receipt/i }),
      ).toHaveProperty("disabled", false),
    );
  });

  it("records a receipt send whose answer is its receipt", async () => {
    const routes = stubRoutes(async () => Response.json(actionAnswer()));
    routes.reread.open();
    const view = renderOverlay();

    fireEvent.click(await view.findByRole("button", { name: /send receipt/i }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Receipt send recorded."),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
});
