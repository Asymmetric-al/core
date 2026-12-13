/** @vitest-environment jsdom */

import { SHARED_PAYMENT_STATUS_LABELS } from "@asym/api/admin/contribution-shared";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actionAnswer } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import {
  ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
  contributionDetailQueryKey,
} from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import { UnknownOutcomeError } from "../../../../../apps/admin/features/mission-control/route-answer";
import {
  NOT_CONFIRMED,
  READ_FAILED_TOO,
} from "../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import {
  forgetUnconfirmedWrites,
  useRereadAfterUnknown,
} from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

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

const OTHER_DONATION_ID = "00000000-0000-4000-8000-0000000000e2";

function detailAnswer(donationId = DONATION_ID) {
  const base = fullContributionDetail(donationId);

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
    if (String(input).includes("/actions")) {
      return await answerAction();
    }

    detailReads += 1;

    if (detailReads > 1) {
      await reread.opened;
    }

    return Response.json(detailAnswer());
  });

  vi.stubGlobal("fetch", fetchMock);

  return { reread, detailReads: () => detailReads };
}

function overlayOf(donationId: string) {
  return (
    <QueryProvider>
      <ContributionDetailOverlay
        donationId={donationId}
        sourceSurface="contribution_hub"
        onClose={vi.fn()}
      />
    </QueryProvider>
  );
}

function renderOverlay() {
  return render(overlayOf(DONATION_ID));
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

  it("holds a receipt send on a gift opened from a link that spells its id in capitals, so Send receipt stays unavailable until the gift is read again (red: the hold sat under the stored spelling, and Send receipt came back while the read was pending)", async () => {
    const routes = stubRoutes(async () =>
      Response.json(
        { error: "Internal error", requestId: "req-5xx" },
        { status: 500 },
      ),
    );

    const view = render(overlayOf(DONATION_ID.toUpperCase()));

    fireEvent.click(await view.findByRole("button", { name: /send receipt/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Receipt may have been sent", {
        description: UNKNOWN,
      }),
    );
    await waitFor(() => expect(routes.detailReads()).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.getByRole("button", { name: /send receipt/i })).toHaveProperty(
      "disabled",
      true,
    );

    routes.reread.open();
    await waitFor(() =>
      expect(
        view.getByRole("button", { name: /send receipt/i }),
      ).toHaveProperty("disabled", false),
    );
  });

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

    await expect(view.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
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

  it("while an approval's outcome is unknown, the gift's status says Not confirmed instead of its old status, until the gift is read again (red: the old status shown as current)", async () => {
    const routes = stubRoutes(async () => Response.json({ ok: true }));
    const view = renderOverlay();
    const statusRow = () => within(view.getByText("Amount").parentElement!);
    await view.findByText("Amount");
    expect(
      statusRow().getByText(SHARED_PAYMENT_STATUS_LABELS.completed),
    ).toBeTruthy();

    fireEvent.click(
      await view.findByRole("button", { name: /approve and post/i }),
    );

    await expect(
      waitFor(() => statusRow().getByText(NOT_CONFIRMED)),
    ).resolves.toBeTruthy();
    expect(
      statusRow().queryByText(SHARED_PAYMENT_STATUS_LABELS.completed),
    ).toBeNull();

    routes.reread.open();
    await waitFor(() =>
      expect(
        statusRow().getByText(SHARED_PAYMENT_STATUS_LABELS.completed),
      ).toBeTruthy(),
    );
    expect(statusRow().queryByText(NOT_CONFIRMED)).toBeNull();
  });

  it("an approval whose outcome is unknown is held on the gift it was sent for, even when another gift is open when its answer is lost (red: held on the gift open at the time)", async () => {
    const approval = gate();
    const rereadOfSent = gate();
    let readsOfSent = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);

        if (url.includes("/actions")) {
          await approval.opened;

          return Response.json(
            { error: "Internal error", requestId: "req-5xx" },
            { status: 500 },
          );
        }

        if (url.includes(OTHER_DONATION_ID)) {
          return Response.json(detailAnswer(OTHER_DONATION_ID));
        }

        readsOfSent += 1;

        if (readsOfSent > 1) {
          await rereadOfSent.opened;
        }

        return Response.json(detailAnswer());
      }),
    );
    const view = renderOverlay();
    const statusRow = () => within(view.getByText("Amount").parentElement!);
    fireEvent.click(
      await view.findByRole("button", { name: /approve and post/i }),
    );

    view.rerender(overlayOf(OTHER_DONATION_ID));
    await waitFor(() =>
      expect(
        getQueryClient().getQueryData(
          contributionDetailQueryKey(OTHER_DONATION_ID),
        ),
      ).toBeDefined(),
    );
    approval.open();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Gift may have been approved", {
        description: UNKNOWN,
      }),
    );
    expect(
      statusRow().getByText(SHARED_PAYMENT_STATUS_LABELS.completed),
    ).toBeTruthy();
    expect(statusRow().queryByText(NOT_CONFIRMED)).toBeNull();

    view.rerender(overlayOf(DONATION_ID));
    await expect(
      waitFor(() => statusRow().getByText(NOT_CONFIRMED)),
    ).resolves.toBeTruthy();
    expect(
      statusRow().queryByText(SHARED_PAYMENT_STATUS_LABELS.completed),
    ).toBeNull();

    rereadOfSent.open();
    await waitFor(() =>
      expect(
        statusRow().getByText(SHARED_PAYMENT_STATUS_LABELS.completed),
      ).toBeTruthy(),
    );
    expect(statusRow().queryByText(NOT_CONFIRMED)).toBeNull();
  });

  function renderWithHoldElsewhere(
    thing: string,
    patch: (
      contribution: ReturnType<typeof detailAnswer>["contribution"],
    ) => object,
  ) {
    const answer = detailAnswer();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ ...answer, contribution: patch(answer.contribution) }),
      ),
    );

    function HeldElsewhere() {
      const reread = useRereadAfterUnknown(
        contributionDetailQueryKey(DONATION_ID),
        { refetch: () => new Promise<never>(() => {}) },
      );

      return (
        <button
          type="button"
          onClick={() =>
            reread.afterWriteError(new UnknownOutcomeError(UNKNOWN), thing)
          }
        >
          Hold the write
        </button>
      );
    }

    return render(
      <QueryProvider>
        <ContributionDetailOverlay
          donationId={DONATION_ID}
          sourceSurface="contribution_hub"
          onClose={vi.fn()}
        />
        <HeldElsewhere />
      </QueryProvider>,
    );
  }

  it("while a refund's outcome is unknown, the refunded figure says Not confirmed instead of the old figure (red: the old figure shown as current)", async () => {
    const view = renderWithHoldElsewhere("refund", (contribution) => ({
      ...contribution,
      shared: { ...contribution.shared, refundedAmountCents: 5000 },
    }));

    await expect(view.findByText("Refunded $50.00")).resolves.toBeTruthy();

    fireEvent.click(view.getByText("Hold the write"));

    await expect(
      view.findByText(`Refunded: ${NOT_CONFIRMED}`),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Refunded $50.00")).toBeNull();
    expect(view.getByText("Refund may have been sent")).toBeTruthy();
  });

  it("while the approval of a pending amount correction is unknown, the amount says Not confirmed instead of the old amount (red: the old amount shown as current)", async () => {
    const view = renderWithHoldElsewhere(
      "correction-approve:request-amount",
      (contribution) => ({
        ...contribution,
        correctionRequests: [
          {
            id: "request-amount",
            actionType: "amount_correction",
            status: "pending",
            reason: "Typed amount was wrong",
            requestedByProfileId: "profile-requester",
            requestedByName: "Staff Requester",
            createdAt: "2026-12-01T07:30:00.000Z",
            proposedChange: [
              { label: "Gift amount", from: "$250.00", to: "$200.00" },
            ],
            viewerCanDecide: true,
          },
        ],
      }),
    );

    const amountBlock = () =>
      within(view.getByText("Amount").parentElement!.parentElement!);

    await view.findByText("Amount");
    expect(amountBlock().getByText("$250.00")).toBeTruthy();

    fireEvent.click(view.getByText("Hold the write"));

    await waitFor(() =>
      expect(amountBlock().queryByText("$250.00")).toBeNull(),
    );
    expect(amountBlock().getAllByText(NOT_CONFIRMED)).toHaveLength(2);
    expect(view.getByText("Correction may have been approved")).toBeTruthy();
  });

  it("while a receipt send is unconfirmed, only the receipt waits: approving the gift stays available (note 4)", async () => {
    stubRoutes(async () => {
      throw new TypeError("Failed to fetch");
    });
    const view = renderOverlay();
    fireEvent.click(await view.findByRole("button", { name: /send receipt/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Receipt may have been sent", {
        description: UNKNOWN,
      }),
    );

    await waitFor(() =>
      expect(
        view.getByRole("button", { name: /approve and post/i }),
      ).toHaveProperty("disabled", false),
    );
    expect(view.getByRole("button", { name: /send receipt/i })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("an unconfirmed approval of one correction request holds that request only, and masks the amount only when that request is the amount correction (note 4)", async () => {
    const reread = gate();
    let detailReads = 0;

    const pending = (id: string, actionType: string, label: string) => ({
      id,
      actionType,
      status: "pending",
      reason: "Typed wrong",
      requestedByProfileId: "profile-requester",
      requestedByName: "Staff Requester",
      createdAt: "2026-12-01T07:30:00.000Z",
      proposedChange: [{ label, from: "Before", to: "After" }],
      viewerCanDecide: true,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/decision")) {
          throw new TypeError("Failed to fetch");
        }

        detailReads += 1;

        if (detailReads > 1) {
          await reread.opened;
        }

        const answer = detailAnswer();

        return Response.json({
          ...answer,
          contribution: {
            ...answer.contribution,
            correctionRequests: [
              pending("request-amount", "amount_correction", "Gift amount"),
              pending("request-fund", "fund_correction", "Fund"),
            ],
          },
        });
      }),
    );
    const view = renderOverlay();

    const amountBlock = () =>
      within(view.getByText("Amount").parentElement!.parentElement!);

    const card = (id: string) =>
      within(view.getByTestId(`correction-request-${id}`));

    await view.findByTestId("correction-request-request-fund");

    fireEvent.click(
      card("request-fund").getByRole("button", { name: "Approve" }),
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Correction may have been approved",
        { description: UNKNOWN },
      ),
    );

    await waitFor(() =>
      expect(
        card("request-amount").getByRole("button", { name: "Approve" }),
      ).toHaveProperty("disabled", false),
    );
    expect(
      card("request-fund").getByRole("button", { name: "Approve" }),
    ).toHaveProperty("disabled", true);
    expect(amountBlock().getByText("$250.00")).toBeTruthy();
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

describe("Posted changes in the contribution detail", () => {
  it.each([true, false, undefined])(
    "honors the route's review permission %s",
    async (allowed) => {
      const detail = detailAnswer();

      const readPosted = vi.fn(() =>
        Response.json({
          giftId: DONATION_ID,
          currency: "USD",
          funds: [],
          imported: false,
          requests: [],
          canRequest: false,
          canRefund: false,
        }),
      );

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) =>
          String(input).includes("posted-changes")
            ? readPosted()
            : Response.json({
                ...detail,
                contribution: {
                  ...detail.contribution,
                  isPostedLineBasedGift: true,
                  canReviewPostedChanges: allowed,
                },
              }),
        ),
      );
      const view = renderOverlay();
      await view.findByRole("button", { name: /send receipt/i });

      if (allowed) {
        await expect(
          view.findByText("No change requests."),
        ).resolves.toBeTruthy();
      } else {
        expect(
          view.queryByRole("region", { name: "Posted gift requests" }),
        ).toBeNull();
        expect(readPosted).not.toHaveBeenCalled();
      }
    },
  );
});
