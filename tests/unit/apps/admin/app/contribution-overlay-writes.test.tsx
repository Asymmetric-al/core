// @vitest-environment jsdom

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
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
    if (
      (input instanceof Request ? input.url : String(input)).includes(
        "/actions",
      )
    ) {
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
        onClose={vi.fn<() => void>()}
      />
    </QueryProvider>
  );
}

function renderOverlay() {
  return render(overlayOf(DONATION_ID));
}

const notificationId: unknown = expect.any(Number);
let toastStart = 0;

beforeEach(() => {
  toastStart = toast.getHistory().length;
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
      async () => {
        const answer = actionAnswer();

        return Response.json({
          ...answer,
          result: { ...answer.result, approvalStatus: "queued" },
        });
      },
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
        expect(toast.getHistory().slice(toastStart)).toContainEqual({
          type: "error",
          title: "Receipt may have been sent",
          description: UNKNOWN,
          dismissible: true,
          id: notificationId,
        }),
      );
      expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
        expect.objectContaining({ type: "success" }),
      );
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
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Receipt may have been sent",
        description: UNKNOWN,
        dismissible: true,
        id: notificationId,
      }),
    );
    await waitFor(() => expect(routes.detailReads()).toBeGreaterThan(1));
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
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
        if (
          (input instanceof Request ? input.url : String(input)).includes(
            "/actions",
          )
        ) {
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

    const statusRow = () => {
      const row = view.getByText("Amount").parentElement;
      assert.isNotNull(row);

      return within(row);
    };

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
        const url = input instanceof Request ? input.url : String(input);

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

    const statusRow = () => {
      const row = view.getByText("Amount").parentElement;
      assert.isNotNull(row);

      return within(row);
    };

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
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Gift may have been approved",
        description: UNKNOWN,
        dismissible: true,
        id: notificationId,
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
          onClose={vi.fn<() => void>()}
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

  it("while a receipt send is unconfirmed, only the receipt waits: approving the gift stays available (note 4)", async () => {
    stubRoutes(async () => {
      throw new TypeError("Failed to fetch");
    });
    const view = renderOverlay();
    fireEvent.click(await view.findByRole("button", { name: /send receipt/i }));
    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Receipt may have been sent",
        description: UNKNOWN,
        dismissible: true,
        id: notificationId,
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

  it("says an approval whose answer cannot be read may have been made", async () => {
    stubRoutes(async () => Response.json({ ok: true }));
    const view = renderOverlay();

    fireEvent.click(
      await view.findByRole("button", { name: /approve and post/i }),
    );

    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Gift may have been approved",
        description: UNKNOWN,
        dismissible: true,
        id: notificationId,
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
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "The receipt can't be sent for this gift.",
        dismissible: true,
        id: notificationId,
      }),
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
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "success",
        title: "Receipt send recorded.",
        dismissible: true,
        id: notificationId,
      }),
    );
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
      expect.objectContaining({ type: "error" }),
    );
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
          (input instanceof Request ? input.url : String(input)).includes(
            "posted-changes",
          )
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

      const empty = allowed
        ? await view.findByText("No change requests.")
        : view.queryByText("No change requests.");

      expect(empty !== null).toBe(allowed === true);
      expect(
        view.queryByRole("region", { name: "Posted gift requests" }) !== null,
      ).toBe(allowed === true);
      expect(readPosted).toHaveBeenCalledTimes(allowed ? 1 : 0);
    },
  );
});
