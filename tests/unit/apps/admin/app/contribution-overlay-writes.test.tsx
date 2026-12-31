// @vitest-environment jsdom

import {
  partyQuery,
  partyRow,
} from "../../../packages/database/party-list-fixtures";
import { SHARED_PAYMENT_STATUS_LABELS } from "@asym/api/admin/contribution-shared";
import {
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY,
  ADMIN_CRM_RECORDS_QUERY_KEY,
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
  useAdminCrmRecordDetail,
  useCrmParties,
} from "@asym/database/hooks";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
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

import {
  actionAnswer,
  readActionBody,
} from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import { LinkedReceiptResendForm } from "../../../../../apps/admin/app/(app)/contributions/receipt-file-field";
import { RECEIPT_QUEUED_MESSAGE } from "../../../../../apps/admin/app/(app)/contributions/queued-receipt";
import {
  ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
  contributionDetailQueryKey,
  useContributionDetail,
} from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import { ADMIN_CONTRIBUTIONS_QUERY_KEY } from "../../../../../apps/admin/app/(app)/contributions/use-admin-contributions";
import { QueryObserver } from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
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
  const { promise: opened, resolve: open }: PromiseWithResolvers<void> =
    Promise.withResolvers();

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

async function confirmApproval(view: ReturnType<typeof renderOverlay>) {
  fireEvent.click(
    await view.findByRole("button", { name: "Approve and post" }),
  );
  fireEvent.click(
    within(await view.findByRole("alertdialog")).getByRole("button", {
      name: "Approve and post",
    }),
  );
  await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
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
  vi.useRealTimers();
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

  it("keeps the receipt send unconfirmed until gift details reload", async () => {
    let readsFail = true;
    let detailReads = 0;
    let actions = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (
          (input instanceof Request ? input.url : String(input)).includes(
            "/actions",
          )
        ) {
          actions += 1;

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
    const readsBeforeReload = detailReads;
    fireEvent.click(view.getByRole("button", { name: "Reload gift details" }));

    await waitFor(() => expect(view.queryByText(READ_FAILED_TOO)).toBeNull());
    expect(detailReads).toBeGreaterThan(readsBeforeReload);
    expect(actions).toBe(1);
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

    await confirmApproval(view);

    await expect(
      waitFor(() => statusRow().getByText(NOT_CONFIRMED)),
    ).resolves.toBeTruthy();
    const approve = view.getByRole("button", { name: "Approve and post" });
    expect(approve).toHaveProperty("disabled", true);
    fireEvent.click(approve);
    expect(view.queryByRole("alertdialog")).toBeNull();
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

    await confirmApproval(view);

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

  it("keeps an unconfirmed amount out of the posting confirmation", async () => {
    const view = renderWithHoldElsewhere("amount_correction", (gift) => gift);
    await view.findByRole("button", { name: "Approve and post" });
    fireEvent.click(view.getByText("Hold the write"));
    fireEvent.click(view.getByRole("button", { name: "Approve and post" }));

    const review = within(await view.findByRole("alertdialog"));
    expect(review.queryByText(/\$250\.00/)).toBeNull();
    expect(review.getByText(/amount.*not confirmed/i)).toBeTruthy();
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

    await confirmApproval(view);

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

  it("records a receipt send whose answer is its receipt (D-18, AL-2681: the send is now queued, so the success says queued, never sent)", async () => {
    const routes = stubRoutes(async () => Response.json(actionAnswer()));
    routes.reread.open();
    const view = renderOverlay();

    fireEvent.click(await view.findByRole("button", { name: /send receipt/i }));

    await waitFor(() =>
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "success",
        title: RECEIPT_QUEUED_MESSAGE,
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

const PARENT_ID = "00000000-0000-4000-8000-0000000000c2";
const NEW_DELIVERY_ID = "00000000-0000-4000-8000-0000000000c3";
const DISPATCH_ID = "00000000-0000-4000-8000-0000000000c4";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REFETCH_INTERVAL_MS = 3000;
const REFETCH_TRIES = 10;

type Attempt = { id: string; status: string } | null;

const RECEIPT_DONOR_ID = "00000000-0000-4000-8000-0000000000da";

function receiptDetailAnswer(attempt: Attempt, donorId = RECEIPT_DONOR_ID) {
  const base = fullContributionDetail(DONATION_ID);

  return {
    requestId: "req-queued",
    contribution: {
      ...base,
      donor: base.donor && { ...base.donor, id: donorId },
      shared: {
        ...base.shared,
        donorId,
        receiptStatus: attempt ? ("sent" as const) : ("pending" as const),
      },
      stagedGift: {
        id: "staged-1",
        status: "posted",
        receiptStatus: attempt ? "sent" : "pending",
        crmPostStatus: null,
        reviewReason: null,
        twentyRecordId: null,
      },
      receiptAttempt: attempt,
      actionAvailability: [
        {
          actionType: "resend_receipt" as const,
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "low" as const,
        },
      ],
    },
  };
}

function queuedAnswer() {
  return actionAnswer({
    auditEventId: DISPATCH_ID,
    providerOutcome: {
      provider: "resend",
      status: "queued",
      referenceId: DISPATCH_ID,
    },
  });
}

type HubReceiptState = "queued" | "sending" | "sent" | null;

type StateForRead = (
  read: number,
) => HubReceiptState | Promise<HubReceiptState>;

function stubReceiptRoutes(input: {
  attemptForRead: (read: number) => Attempt;
  donorForRead?: (read: number) => string;
  factsVersion?: number;
  receiptState?: "sent" | "failed";
  stateForRead?: StateForRead;
  previouslyAccepted?: true;
  answer?: () => Response;
}) {
  const bodies: ReturnType<typeof readActionBody>[] = [];
  let reads = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (
        (url instanceof Request ? url.url : String(url)).includes("/actions")
      ) {
        bodies.push(readActionBody(init));

        return input.answer ? input.answer() : Response.json(queuedAnswer());
      }

      reads += 1;

      const answer = receiptDetailAnswer(
        input.attemptForRead(reads),
        input.donorForRead?.(reads),
      );

      const state = input.stateForRead
        ? await input.stateForRead(reads)
        : (input.receiptState ?? "sent");

      return Response.json({
        ...answer,
        contribution: {
          ...answer.contribution,
          ...(state === null ||
          input.factsVersion === undefined ||
          input.factsVersion === 0 ||
          Number.isNaN(input.factsVersion)
            ? undefined
            : {
                receiptState: {
                  state,
                  previouslyAccepted: input.previouslyAccepted,
                  factsVersion: input.factsVersion,
                  receiptNumber: 18,
                  attemptedAt: null,
                  nextAttemptAt: null,
                  reason: null,
                },
              }),
        },
      });
    }),
  );

  return { bodies, reads: () => reads };
}

async function confirmResend(view: ReturnType<typeof renderOverlay>) {
  fireEvent.click(await view.findByRole("button", { name: "Resend receipt" }));
  fireEvent.click(
    within(await view.findByRole("alertdialog")).getByRole("button", {
      name: "Resend receipt",
    }),
  );
  await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
}

function useStepTimers() {
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: ["setTimeout", "clearTimeout"],
  });
}

async function settle(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function stepTo(routes: { reads: () => number }, reads: number) {
  await settle(REFETCH_INTERVAL_MS);
  await waitFor(() => expect(routes.reads()).toBe(reads));
}

describe("a receipt send from the gift detail is queued", () => {
  it("names the screen it came from and a request key made for the click, and says queued, never sent", async () => {
    const routes = stubReceiptRoutes({ attemptForRead: () => null });
    const view = renderOverlay();

    fireEvent.click(await view.findByRole("button", { name: "Send receipt" }));

    const successes = () =>
      toast
        .getHistory()
        .slice(toastStart)
        .filter((item) => "type" in item && item.type === "success");

    await waitFor(() => expect(successes()).toHaveLength(1));
    const [success] = successes();
    assert.isDefined(success);
    assert("title" in success);
    expect(success.title).toMatch(/queued/i);
    expect(success.title).not.toMatch(/\bsent\b/i);
    expect(routes.bodies).toHaveLength(1);
    expect(routes.bodies[0]?.idempotencyKey).toEqual(
      expect.stringMatching(UUID),
    );
    expect(routes.bodies[0]).toMatchObject({
      actionType: "resend_receipt",
      sourceSurface: "contribution_hub",
    });
  });

  it.each([
    { status: "sent", state: "sent" },
    { status: "not_sent", state: "sent" },
    { status: "sent", state: "failed" },
  ] as const)(
    "sends the reviewed leaf and version only as a confirmed copy (leaf $status, request $state)",
    async ({ status, state }) => {
      const routes = stubReceiptRoutes({
        factsVersion: 2,
        receiptState: state,
        previouslyAccepted: state === "failed" ? true : undefined,
        attemptForRead: () => ({ id: PARENT_ID, status }),
      });

      const view = renderOverlay();
      await confirmResend(view);
      await waitFor(() => expect(routes.bodies).toHaveLength(1));
      expect(routes.bodies[0]?.payload).toEqual({
        resendOf: PARENT_ID,
        expectedFactsVersion: 2,
        copy: true,
      });
    },
  );

  it("confirms a failed receipt retry without authorizing another copy", async () => {
    const routes = stubReceiptRoutes({
      factsVersion: 2,
      receiptState: "failed",
      attemptForRead: () => ({ id: PARENT_ID, status: "failed" }),
    });

    const view = renderOverlay();
    const name = "Send receipt v2";
    fireEvent.click(await view.findByRole("button", { name }));
    fireEvent.click(
      within(await view.findByRole("alertdialog")).getByRole("button", {
        name,
      }),
    );
    await waitFor(() => expect(routes.bodies).toHaveLength(1));
    expect(routes.bodies[0]?.payload).toEqual({
      resendOf: PARENT_ID,
      expectedFactsVersion: 2,
      copy: false,
    });
  });

  it("makes a resend's request key when its confirmation opens, so each new confirmation sends a new key", async () => {
    const routes = stubReceiptRoutes({
      attemptForRead: () => ({ id: PARENT_ID, status: "sent" }),
    });

    const view = renderOverlay();

    await confirmResend(view);
    await waitFor(() => expect(routes.bodies).toHaveLength(1));
    await waitFor(() =>
      expect(
        view.getByRole("button", { name: "Resend receipt" }),
      ).toHaveProperty("disabled", false),
    );
    await confirmResend(view);
    await waitFor(() => expect(routes.bodies).toHaveLength(2));

    const [first, second] = routes.bodies;
    expect(first?.idempotencyKey).toEqual(expect.stringMatching(UUID));
    expect(first).toMatchObject({
      payload: { resendOf: PARENT_ID },
      sourceSurface: "contribution_hub",
    });
    expect(second?.idempotencyKey).toEqual(expect.stringMatching(UUID));
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });

  it("re-reads the gift on a timer after a queued send and stops once the new delivery has left pending", async () => {
    useStepTimers();
    let deliveredFrom = Number.POSITIVE_INFINITY;

    const routes = stubReceiptRoutes({
      attemptForRead: (read) =>
        read >= deliveredFrom ? { id: NEW_DELIVERY_ID, status: "sent" } : null,
    });

    const view = renderOverlay();

    fireEvent.click(await view.findByRole("button", { name: "Send receipt" }));
    await waitFor(() => expect(routes.reads()).toBe(2));

    await stepTo(routes, 3);
    deliveredFrom = 4;
    await stepTo(routes, 4);
    await view.findByRole("button", { name: "Resend receipt" });

    await settle(REFETCH_INTERVAL_MS * 5);
    expect(routes.reads()).toBe(4);
  });

  it("keeps re-reading the gift while the new delivery is submitting and stops once it is sent", async () => {
    useStepTimers();

    const routes = stubReceiptRoutes({
      attemptForRead: (read) =>
        read < 3
          ? null
          : {
              id: NEW_DELIVERY_ID,
              status: read >= 5 ? "sent" : "submitting",
            },
    });

    const view = renderOverlay();

    fireEvent.click(await view.findByRole("button", { name: "Send receipt" }));
    await waitFor(() => expect(routes.reads()).toBe(2));

    await stepTo(routes, 3);
    await stepTo(routes, 4);
    await stepTo(routes, 5);
    await view.findByRole("button", { name: "Resend receipt" });

    await settle(REFETCH_INTERVAL_MS * 5);
    expect(routes.reads()).toBe(5);
  });

  it("re-reads the gift a fixed number of times when the delivery never leaves pending, then stops", async () => {
    useStepTimers();
    const routes = stubReceiptRoutes({ attemptForRead: () => null });
    const view = renderOverlay();

    fireEvent.click(await view.findByRole("button", { name: "Send receipt" }));
    await waitFor(() => expect(routes.reads()).toBe(2));

    for (let poll = 1; poll <= REFETCH_TRIES; poll += 1) {
      await stepTo(routes, 2 + poll);
    }

    await settle(REFETCH_INTERVAL_MS * 10);
    expect(routes.reads()).toBe(2 + REFETCH_TRIES);
  });
});

describe("a linked resend is queued", () => {
  function linkedForm(onQueued = vi.fn<() => void>()) {
    return render(
      <QueryProvider>
        <LinkedReceiptResendForm
          contributionId={DONATION_ID}
          stagedGiftId="00000000-0000-4000-8000-0000000000c5"
          parentId={PARENT_ID}
          expectedFactsVersion={2}
          revision="rev-1"
          sourceSurface="donor_crm_record"
          onQueued={onQueued}
          disabled={false}
        />
      </QueryProvider>,
    );
  }

  function fillEvidence(view: ReturnType<typeof linkedForm>) {
    fireEvent.change(
      view.getByLabelText("Provider message ID or submission key"),
      { target: { value: "msg-1" } },
    );
    fireEvent.change(view.getByLabelText("Evidence reference"), {
      target: { value: "case-1" },
    });
  }

  it("names its screen, makes its key when the confirmation opens, and says queued", async () => {
    const routes = stubReceiptRoutes({ attemptForRead: () => null });
    const onQueued = vi.fn<() => void>();
    const view = linkedForm(onQueued);

    fireEvent.click(view.getByRole("button", { name: "Review linked resend" }));
    fillEvidence(view);
    fireEvent.click(view.getByRole("button", { name: "Authorize one resend" }));

    await waitFor(() => expect(onQueued).toHaveBeenCalledOnce());
    expect(routes.bodies[0]?.idempotencyKey).toEqual(
      expect.stringMatching(UUID),
    );
    expect(routes.bodies[0]).toMatchObject({
      sourceSurface: "donor_crm_record",
      payload: { resendOf: PARENT_ID, expectedFactsVersion: 2 },
    });
    expect(view.getByText(/queued/i)).toBeTruthy();
    expect(view.queryByText(/accepted for delivery/i)).toBeNull();
  });

  it("keeps the key for a retry in the same confirmation and makes a new one when the confirmation opens again", async () => {
    let answers = 0;

    const routes = stubReceiptRoutes({
      attemptForRead: () => null,
      answer: () => {
        answers += 1;

        return Response.json(
          { error: "Retry with the same request." },
          { status: 503 },
        );
      },
    });

    const view = linkedForm();

    fireEvent.click(view.getByRole("button", { name: "Review linked resend" }));
    fillEvidence(view);
    fireEvent.click(view.getByRole("button", { name: "Authorize one resend" }));
    await waitFor(() => expect(answers).toBe(1));
    fireEvent.click(view.getByRole("button", { name: "Authorize one resend" }));
    await waitFor(() => expect(answers).toBe(2));

    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        view.queryByRole("button", { name: "Authorize one resend" }),
      ).toBeNull(),
    );
    fireEvent.click(view.getByRole("button", { name: "Review linked resend" }));
    fillEvidence(view);
    fireEvent.click(view.getByRole("button", { name: "Authorize one resend" }));
    await waitFor(() => expect(answers).toBe(3));

    const [first, retry, reopened] = routes.bodies.map(
      (body) => body.idempotencyKey,
    );

    expect(first).toEqual(expect.stringMatching(UUID));
    expect(retry).toBe(first);
    expect(reopened).toEqual(expect.stringMatching(UUID));
    expect(reopened).not.toBe(first);
  });
});

describe("a queued receipt that settles while the gift is open (ISM-17)", () => {
  const HUB_POLL_MS = 5000;

  function usePollTimers() {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
  }

  function stubHubReceipt(stateForRead: StateForRead) {
    return stubReceiptRoutes({
      attemptForRead: () => null,
      factsVersion: 1,
      stateForRead,
    });
  }

  function openCrmGiftHistory() {
    let reads = 0;

    const observer = new QueryObserver(getQueryClient(), {
      queryKey: [...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, RECEIPT_DONOR_ID],
      queryFn: () => {
        reads += 1;

        return { giftHistory: [] };
      },
      staleTime: Number.POSITIVE_INFINITY,
    });

    const unsubscribe = observer.subscribe(() => {});

    return { reads: () => reads, unsubscribe };
  }

  function drawerAnswer(donorId: string, status?: "pending" | "sent") {
    const shared = fullContributionDetail(DONATION_ID).shared;

    return {
      donor: {
        id: donorId,
        name: "Donor",
        title: null,
        email: null,
        phone: null,
        primaryOrganization: null,
        location: null,
        status: null,
        kind: "person",
        orgType: null,
        detailsWithheld: false,
        hasLogin: false,
        profileId: null,
        notesPreview: null,
        tags: [],
        avatarUrl: null,
        createdAt: null,
        updatedAt: null,
      },
      giftHistory: status
        ? [
            {
              ...shared,
              id: DONATION_ID,
              stagedGiftId: null,
              receiptStatus: status,
              twentyRecordId: null,
              ...shared.designationSummary,
              shared: { ...shared, donorId, receiptStatus: status },
            },
          ]
        : [],
      giftHistoryTruncated: false,
      timeline: [],
      timelineActivityTruncated: false,
      timelineCommunicationTruncated: false,
      duplicateWarnings: [],
      support: {
        lifetimeGivingCents: status ? shared.amountCents : 0,
        lastGiftAt: status ? shared.giftDate : null,
        activeRecurringCommitments: 0,
        lapsedCommitments: 0,
        atRiskCommitments: 0,
        byFund: [],
        byMissionary: [],
      },
      privacy: {
        roleGate: "staff",
        restrictedNotesVisible: false,
        missionaryContactDataExposed: false,
      },
      reconciliation: { crmWriteMode: "enabled", platformPaymentTruth: true },
    };
  }

  it.each([
    { cache: "cold", relinked: false },
    { cache: "cached", relinked: false },
    { cache: "cold", relinked: true },
    { cache: "cached", relinked: true },
  ])(
    "refreshes only the gift's donor histories during simultaneous $cache CRM loads (relinked $relinked)",
    async ({ cache, relinked }) => {
      usePollTimers();
      const former = RECEIPT_DONOR_ID;
      const current = "00000000-0000-4000-8000-0000000000db";
      const other = "00000000-0000-4000-8000-0000000000dc";
      const initialDonor = relinked ? former : current;
      const client = getQueryClient();
      const delayed = gate();

      const gridPage = {
        rows: [{ ...partyRow, id: other }],
        limit: 50,
        nextCursor: null,
        hasMore: false,
      };

      if (cache === "cached") {
        for (const id of [former, current, other]) {
          client.setQueryData(
            [...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, id.toUpperCase()],
            drawerAnswer(id, id === initialDonor ? "pending" : undefined),
            { updatedAt: 1 },
          );
        }

        client.setQueryData(
          [...ADMIN_CRM_RECORDS_QUERY_KEY, "listing", partyQuery],
          {
            pages: [{ ...gridPage, rows: [] }],
            pageParams: [{ after: null, earlier: [] }],
          },
          { updatedAt: 1 },
        );
      }

      function load(initial: unknown, replacement?: unknown) {
        const signals: AbortSignal[] = [];

        return {
          signals,
          async read(signal: AbortSignal) {
            signals.push(signal);

            if (signals.length === 1) {
              await delayed.opened;

              return Response.json(initial);
            }

            return replacement === undefined
              ? Response.json({ error: "Unavailable" }, { status: 403 })
              : Response.json(replacement);
          },
        };
      }

      const previousDrawer = load(
        drawerAnswer(former, relinked ? "pending" : undefined),
        drawerAnswer(former),
      );

      const currentDrawer = load(
        drawerAnswer(current, relinked ? undefined : "pending"),
        drawerAnswer(current, "sent"),
      );

      const otherDrawer = load(drawerAnswer(other));
      const grid = load(gridPage);

      const requests = new Map([
        [former, previousDrawer],
        [current, currentDrawer],
        [other, otherDrawer],
        ["parties", grid],
      ]);

      stubReceiptRoutes({
        attemptForRead: (read) =>
          read === 1 ? null : { id: NEW_DELIVERY_ID, status: "sent" },
        donorForRead: (read) => (read === 1 ? initialDonor : current),
        factsVersion: 1,
        stateForRead: (read) => (read === 1 ? "queued" : "sent"),
      });
      const giftFetch = globalThis.fetch;

      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input,
          "http://localhost",
        );

        const request = requests.get(
          url.pathname.split("/").at(-1)?.toLowerCase() ?? "",
        );

        if (request) {
          assert(init?.signal);

          return request.read(init.signal);
        }

        return giftFetch(input, init);
      });

      const { result } = renderHook(
        () => ({
          gift: useContributionDetail(DONATION_ID),
          former: useAdminCrmRecordDetail(former.toUpperCase()),
          recipient: useAdminCrmRecordDetail(current.toUpperCase()),
          other: useAdminCrmRecordDetail(other.toUpperCase()),
          grid: useCrmParties(partyQuery),
        }),
        { wrapper: QueryProvider },
      );

      await waitFor(() =>
        expect(result.current.gift.data?.receiptState?.state).toBe("queued"),
      );

      expect(result.current.recipient.isRefetching).toBe(cache === "cached");
      expect(result.current.other.isRefetching).toBe(cache === "cached");
      expect(result.current.grid.isLoading).toBe(cache === "cold");

      for (const { signals } of requests.values()) {
        expect(signals).toHaveLength(1);
      }

      await settle(HUB_POLL_MS);
      await waitFor(() =>
        expect(result.current.gift.data?.receiptState?.state).toBe("sent"),
      );
      await waitFor(() =>
        expect(
          result.current.recipient.data?.giftHistory[0]?.shared.receiptStatus,
        ).toBe("sent"),
      );
      expect(result.current.former.isFetching).toBe(!relinked);
      delayed.open();
      await settle(HUB_POLL_MS * 20);

      expect(previousDrawer.signals.map((signal) => signal.aborted)).toEqual(
        relinked ? [true, false] : [false],
      );
      expect(currentDrawer.signals.map((signal) => signal.aborted)).toEqual([
        true,
        false,
      ]);

      expect(
        result.current.recipient.data?.giftHistory[0]?.shared.receiptStatus,
      ).toBe("sent");
      expect(result.current.former.data?.giftHistory).toEqual([]);
      expect({
        donorAborted: otherDrawer.signals.map((signal) => signal.aborted),
        donorStatus: result.current.other.status,
        gridAborted: grid.signals.map((signal) => signal.aborted),
        gridError: Boolean(
          result.current.grid.tableError ?? result.current.grid.refreshError,
        ),
      }).toEqual({
        donorAborted: [false],
        donorStatus: "success",
        gridAborted: [false],
        gridError: false,
      });
      expect(result.current.other.data?.donor.id).toBe(other);
      expect(result.current.grid.rows.map((row) => row.id)).toEqual([other]);
    },
  );

  it("replaces slow first reads on a cold gift link only for active receipt views", async ({
    onTestFinished,
  }) => {
    usePollTimers();
    const client = getQueryClient();
    const delayed = gate();

    function observe(
      queryKey: readonly unknown[],
      staleTime: number | "static" = 30_000,
    ) {
      const reads: AbortSignal[] = [];

      const observer = new QueryObserver(client, {
        queryKey,
        staleTime,
        queryFn: async ({ signal }) => {
          reads.push(signal);

          if (reads.length === 1) {
            await delayed.opened;

            return "queued";
          }

          return "sent";
        },
      });

      onTestFinished(observer.subscribe(() => {}));

      return { queryKey, reads, observer };
    }

    const projections = [
      observe([...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, RECEIPT_DONOR_ID]),
      observe(ADMIN_CONTRIBUTIONS_QUERY_KEY),
      observe(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY),
    ];

    const unrelated = observe(["admin", "crm", "notes"]);

    const fixed = observe(
      [...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, RECEIPT_DONOR_ID.toUpperCase()],
      "static",
    );

    const inactiveKey = [...ADMIN_CONTRIBUTIONS_QUERY_KEY, "prefetch"];

    const prefetch = client.query({
      queryKey: inactiveKey,
      queryFn: async () => {
        await delayed.opened;

        return "prefetched";
      },
    });

    stubHubReceipt((read) => (read === 1 ? "queued" : "sent"));
    renderOverlay();

    const { result } = renderHook(() => useContributionDetail(DONATION_ID), {
      wrapper: QueryProvider,
    });

    await waitFor(() =>
      expect(result.current.data?.receiptState?.state).toBe("queued"),
    );

    for (const { observer, reads } of projections) {
      expect(observer.getCurrentResult().data).toBeUndefined();
      expect(reads).toHaveLength(1);
    }

    await settle(HUB_POLL_MS);
    await waitFor(() =>
      expect(result.current.data?.receiptState?.state).toBe("sent"),
    );

    for (const { observer } of projections) {
      expect(observer.getCurrentResult().data).toBe("sent");
    }

    delayed.open();
    await prefetch;
    await settle(HUB_POLL_MS * 20);

    for (const { queryKey, reads, observer } of projections) {
      expect(observer.getCurrentResult().data).toBe("sent");
      expect(reads.map((signal) => signal.aborted)).toEqual([true, false]);
      expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);
    }

    for (const { reads, observer } of [unrelated, fixed]) {
      expect(reads.map((signal) => signal.aborted)).toEqual([false]);
      expect(observer.getCurrentResult().data).toBe("queued");
    }

    expect(client.getQueryData(inactiveKey)).toBe("prefetched");
  });

  it("replaces the slow CRM read from Send once when two gift views see delivery", async ({
    onTestFinished,
  }) => {
    usePollTimers();
    const client = getQueryClient();
    const queryKey = [...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, RECEIPT_DONOR_ID];
    const delayed = gate();
    const sendReads: AbortSignal[] = [];
    let delivered = false;
    let freshReads = 0;

    const history = (receiptStatus: string) => ({
      giftHistory: [{ donationId: DONATION_ID, shared: { receiptStatus } }],
    });

    client.setQueryData(queryKey, history("not_sent"));

    const crm = new QueryObserver(client, {
      queryKey,
      staleTime: 30_000,
      queryFn: async ({ signal }) => {
        if (!delivered) {
          sendReads.push(signal);
          await delayed.opened;

          return history("pending");
        }

        freshReads += 1;

        return history("sent");
      },
    });

    onTestFinished(crm.subscribe(() => {}));

    const routes = stubReceiptRoutes({
      attemptForRead: () =>
        delivered ? { id: NEW_DELIVERY_ID, status: "sent" } : null,
      factsVersion: 1,
      stateForRead: (read) => {
        if (read === 1) {
          return null;
        }

        if (read === 2) {
          return "queued";
        }

        return delivered ? "sent" : "sending";
      },
    });

    const view = renderOverlay();
    fireEvent.click(await view.findByRole("button", { name: "Send receipt" }));
    await waitFor(() => expect(routes.reads()).toBe(2));

    const inline = renderHook(
      () => useContributionDetail(DONATION_ID.toUpperCase()),
      {
        wrapper: QueryProvider,
      },
    );

    await waitFor(() =>
      expect(inline.result.current.data?.receiptState?.state).toBe("queued"),
    );
    const started = sendReads.length;
    expect(sendReads.filter((signal) => !signal.aborted)).toHaveLength(1);

    await settle(HUB_POLL_MS);
    await waitFor(() =>
      expect(inline.result.current.data?.receiptState?.state).toBe("sending"),
    );
    expect(sendReads).toHaveLength(started);

    delivered = true;
    await settle(HUB_POLL_MS);
    await waitFor(() =>
      expect(inline.result.current.data?.receiptState?.state).toBe("sent"),
    );
    expect(crm.getCurrentResult().data).toEqual(history("sent"));
    expect(sendReads.every((signal) => signal.aborted)).toBe(true);
    delayed.open();
    await settle(HUB_POLL_MS * 20);

    expect(crm.getCurrentResult().data).toEqual(history("sent"));
    expect(freshReads).toBe(1);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(false);
  });

  it("ignores a late sent answer from a cancelled gift poll", async ({
    onTestFinished,
  }) => {
    usePollTimers();
    const delayed = gate();
    const crm = openCrmGiftHistory();
    onTestFinished(crm.unsubscribe);

    const routes = stubHubReceipt(async (read) => {
      if (read === 1) {
        return "queued";
      }

      await delayed.opened;

      return "sent";
    });

    const { result } = renderHook(() => useContributionDetail(DONATION_ID), {
      wrapper: QueryProvider,
    });

    await waitFor(() =>
      expect(result.current.data?.receiptState?.state).toBe("queued"),
    );
    await settle(HUB_POLL_MS);
    expect(routes.reads()).toBe(2);
    await getQueryClient().cancelQueries({
      queryKey: contributionDetailQueryKey(DONATION_ID),
    });
    delayed.open();
    await settle(1);

    expect(result.current.data?.receiptState?.state).toBe("queued");
    expect(crm.reads()).toBe(1);
  });

  it("reads the CRM gift history again once, when the Hub receipt leaves queued (red: it kept saying Receipt queued after the gift said sent)", async () => {
    usePollTimers();
    const crm = openCrmGiftHistory();
    await waitFor(() => expect(crm.reads()).toBe(1));

    const routes = stubHubReceipt((read) => (read >= 2 ? "sent" : "queued"));
    renderOverlay();
    await waitFor(() => expect(routes.reads()).toBe(1));
    expect(crm.reads()).toBe(1);

    await settle(HUB_POLL_MS);
    await waitFor(() => expect(routes.reads()).toBe(2));
    await waitFor(() => expect(crm.reads()).toBe(2));

    await settle(HUB_POLL_MS * 20);
    expect(routes.reads()).toBe(2);
    expect(crm.reads()).toBe(2);
    crm.unsubscribe();
  });

  it("leaves the CRM gift history alone while the Hub receipt stays queued", async () => {
    usePollTimers();
    const crm = openCrmGiftHistory();
    await waitFor(() => expect(crm.reads()).toBe(1));

    const routes = stubHubReceipt(() => "queued");
    renderOverlay();
    await waitFor(() => expect(routes.reads()).toBe(1));

    await settle(HUB_POLL_MS);
    await waitFor(() => expect(routes.reads()).toBe(2));
    await settle(HUB_POLL_MS * 2);
    expect(crm.reads()).toBe(1);
    crm.unsubscribe();
  });

  it("does not read the CRM gift history again for a gift opened with its receipt already sent", async () => {
    usePollTimers();
    const crm = openCrmGiftHistory();
    await waitFor(() => expect(crm.reads()).toBe(1));

    const routes = stubHubReceipt(() => "sent");
    renderOverlay();
    await waitFor(() => expect(routes.reads()).toBe(1));
    await settle(HUB_POLL_MS * 2);
    expect(crm.reads()).toBe(1);
    crm.unsubscribe();
  });
});
