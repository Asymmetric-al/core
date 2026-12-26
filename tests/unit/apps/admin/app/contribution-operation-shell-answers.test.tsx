// @vitest-environment jsdom

import { OPERATION_DEFINITIONS } from "@asym/api/admin/contribution-operations/catalog";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actionAnswer } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import {
  ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
  contributionDetailQueryKey,
} from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";
import { UnknownOutcomeError } from "../../../../../apps/admin/features/mission-control/route-answer";
import {
  NOT_CONFIRMED,
  READ_FAILED_TOO,
} from "../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import {
  forgetUnconfirmedWrites,
  useRereadAfterUnknown,
} from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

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
        refundedAmountCents: 5000,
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

      return Response.json(refundableDetailAnswer());
    }),
  );

  return { reread, detailReads: () => detailReads };
}

function shell(open: boolean, donationId = DONATION_ID) {
  return (
    <QueryProvider>
      <ContributionOperationShell
        open={open}
        onClose={vi.fn<() => void>()}
        operation={OPERATION_DEFINITIONS.refund}
        donationId={donationId}
        sourceSurface="contribution_hub"
      />
    </QueryProvider>
  );
}

async function submitRefund() {
  const view = render(shell(true));
  await view.findByText("Refunded so far");
  await waitFor(() =>
    expect(view.getByLabelText("Amount (USD)")).toHaveProperty(
      "value",
      "200.00",
    ),
  );
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: "Donor requested a refund" },
  });
  fireEvent.click(view.getByRole("checkbox"));
  fireEvent.click(view.getByRole("button", { name: "Refund gift" }));

  return view;
}

beforeEach(() => {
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

describe("A refund reads its route's answer (rule A, money)", () => {
  it.each([
    ["a 2xx of the wrong shape", async () => Response.json({ ok: true })],
    [
      "a 2xx whose provider the screen does not know",
      async () =>
        Response.json({
          ...actionAnswer(),
          result: {
            ...actionAnswer({ approvalStatus: "applied" }).result,
            providerOutcome: { provider: "paypal", status: "succeeded" },
          },
        }),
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

      await expect(
        view.findByText("Refund may have been sent"),
      ).resolves.toBeTruthy();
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

  it("keeps the refund warning on reopen and reloads gift details without sending another refund", async () => {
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
          : Response.json(refundableDetailAnswer());
      }),
    );
    const view = await submitRefund();
    await expect(view.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();

    view.rerender(shell(false));
    view.rerender(shell(true));

    await expect(
      view.findByText("Refund may have been sent"),
    ).resolves.toBeTruthy();
    expect(view.getByText(UNKNOWN)).toBeTruthy();
    expect(view.getByText(READ_FAILED_TOO)).toBeTruthy();

    readsFail = false;
    const reload = view.getByRole("button", { name: "Reload gift details" });
    expect(reload).toHaveProperty("type", "button");
    const readsBeforeReload = detailReads;
    fireEvent.click(reload);

    await waitFor(() =>
      expect(view.queryByText("Refund may have been sent")).toBeNull(),
    );
    expect(view.queryByText(READ_FAILED_TOO)).toBeNull();
    expect(detailReads).toBeGreaterThan(readsBeforeReload);
    expect(actions).toBe(1);
  }, 15_000);

  it("a refund whose answer arrives after the shell moved to another gift stays held for its own gift: a read of the other gift does not release it (note 1)", async () => {
    const OTHER_ID = "00000000-0000-4000-8000-0000000000f2";
    const action = gate();
    const heldRead = gate();
    const reads = { own: 0, other: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = input instanceof Request ? input.url : String(input);

        if (url.includes("/actions")) {
          await action.opened;

          return Response.json(
            { error: "Internal error", requestId: "req-late" },
            { status: 500 },
          );
        }

        if (url.includes(OTHER_ID)) {
          reads.other += 1;
          const other = refundableDetailAnswer();

          return Response.json({
            ...other,
            contribution: { ...other.contribution, id: OTHER_ID },
          });
        }

        reads.own += 1;

        if (reads.own > 1) {
          await heldRead.opened;
        }

        return Response.json(refundableDetailAnswer());
      }),
    );
    const view = await submitRefund();

    view.rerender(shell(true, OTHER_ID));
    await waitFor(() => expect(reads.other).toBe(1));
    action.open();
    await waitFor(() => {
      expect(reads.other).toBeGreaterThan(1);
      expect(getQueryClient().isFetching()).toBe(0);
    });

    view.rerender(shell(true, DONATION_ID));

    await expect(view.findByText(UNKNOWN)).resolves.toBeTruthy();
    heldRead.open();
    await waitFor(() => expect(view.queryByText(UNKNOWN)).toBeNull());
  }, 15_000);

  it("while a refund is not confirmed, the form's refunded and remaining figures say so, until a read releases it (note 2)", async () => {
    const routes = stubRoutes(async () =>
      Response.json(
        { error: "Internal error", requestId: "req-5xx" },
        { status: 500 },
      ),
    );

    const view = await submitRefund();
    await view.findByText(UNKNOWN);

    const figure = (label: string) =>
      view.getByText(label).nextElementSibling?.textContent;

    expect(figure("Refunded so far")).toBe(NOT_CONFIRMED);
    expect(figure("Remaining refundable")).toBe(NOT_CONFIRMED);

    routes.reread.open();
    await waitFor(() =>
      expect(figure("Refunded so far")).not.toBe(NOT_CONFIRMED),
    );
    expect(figure("Remaining refundable")).not.toBe(NOT_CONFIRMED);
  }, 15_000);

  it("a refund stays available while another act on the gift is unconfirmed, and the shell speaks only of its own (note 4)", async () => {
    stubRoutes(async () => Response.json(actionAnswer()));

    function HeldElsewhere() {
      const reread = useRereadAfterUnknown(
        contributionDetailQueryKey(DONATION_ID),
        { refetch: () => new Promise<never>(() => {}) },
      );

      return (
        <button
          type="button"
          onClick={() =>
            reread.afterWriteError(
              new UnknownOutcomeError(UNKNOWN),
              "resend_receipt",
            )
          }
        >
          Hold the receipt
        </button>
      );
    }

    const view = render(
      <>
        {shell(true)}
        <QueryProvider>
          <HeldElsewhere />
        </QueryProvider>
      </>,
    );

    await view.findByText("Refunded so far");
    fireEvent.click(view.getByText("Hold the receipt"));
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Donor requested a refund" },
    });
    fireEvent.click(view.getByRole("checkbox"));

    await waitFor(() =>
      expect(view.getByRole("button", { name: "Refund gift" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(view.queryByText("Receipt may have been sent")).toBeNull();
  }, 15_000);

  it("when a background read of the gift fails, its cached figures are not called current and nothing is submitted on them until a fresh read (note 3)", async () => {
    let readsFail = false;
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

        return Response.json(
          readsFail ? { unexpected: true } : refundableDetailAnswer(),
        );
      }),
    );
    const view = render(shell(true));
    await view.findByText("Current amount");
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Donor requested a refund" },
    });

    readsFail = true;
    await act(async () => {
      await getQueryClient().invalidateQueries({
        queryKey: ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
      });
    });

    await waitFor(() => expect(view.queryByText("Current amount")).toBeNull());
    expect(view.queryByRole("button", { name: "Refund gift" })).toBeNull();

    readsFail = false;
    fireEvent.click(view.getByRole("button", { name: "Reload latest gift" }));

    await expect(
      view.findByRole("button", { name: "Refund gift" }),
    ).resolves.toBeTruthy();
    expect(view.getByText("Current amount")).toBeTruthy();
    expect(view.getByLabelText("Reason")).toHaveProperty(
      "value",
      "Donor requested a refund",
    );
  }, 15_000);

  it("reports a refund the route refused because no account is connected, and leaves Retry available", async () => {
    stubRoutes(async () =>
      Response.json(
        { error: NO_CONNECTED_ACCOUNT, requestId: "req-503" },
        { status: 503 },
      ),
    );
    const view = await submitRefund();

    await expect(view.findByText(NO_CONNECTED_ACCOUNT)).resolves.toBeTruthy();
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

    await expect(
      view.findByTestId("operation-result-panel"),
    ).resolves.toBeTruthy();
  }, 15_000);
});
