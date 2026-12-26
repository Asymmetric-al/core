// @vitest-environment jsdom

import { OPERATION_DEFINITIONS } from "@asym/api/admin/contribution-operations/catalog";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { Toaster } from "@asym/ui/components/shadcn/sonner";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Activity } from "react";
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
import {
  ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
  contributionDetailQueryKey,
  useContributionDetail,
} from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

import type { OperationDefinition } from "@asym/api/admin/contribution-operations/catalog";
import type { ActivityProps, ReactNode } from "react";

const GIFT_A = "00000000-0000-4000-8000-0000000000a1";
const GIFT_B = "00000000-0000-4000-8000-0000000000b2";

const GIFTS = {
  [GIFT_A]: { donorName: "Ada Early", amountCents: 12_050 },
  [GIFT_B]: { donorName: "Ben Later", amountCents: 34_075 },
};

const FIRST_REFUND =
  /^Refund gift: gift of \$120\.50 from Ada Early on May 1, 2026$/;

function detailAnswer(giftId: keyof typeof GIFTS) {
  const base = fullContributionDetail(giftId);
  const gift = GIFTS[giftId];

  return {
    requestId: "req-late",
    contribution: {
      ...base,
      shared: {
        ...base.shared,
        ...gift,
        donationId: giftId,
        currencyCode: "USD",
        giftDate: "2026-05-01",
        receiptStatus: "sent" as const,
      },
      original: { ...base.original, amountCents: gift.amountCents },
      actionAvailability: (["refund", "resend_receipt"] as const).map(
        (actionType) => ({
          actionType,
          available: true,
          blockedReason: null,
          nextStep: null,
          riskLevel: "high" as const,
        }),
      ),
    },
  };
}

function stubRoutes() {
  const sent: {
    body: ReturnType<typeof readActionBody>;
    answer: (response: Response) => void;
  }[] = [];

  const reads: string[] = [];

  const read = vi.fn<(giftId: keyof typeof GIFTS) => Promise<Response>>(
    async (giftId) => Response.json(detailAnswer(giftId)),
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.includes("/actions")) {
        return await new Promise<Response>((resolve) => {
          sent.push({ body: readActionBody(init), answer: resolve });
        });
      }

      const giftId = url.includes(GIFT_B) ? GIFT_B : GIFT_A;
      reads.push(giftId);

      return await read(giftId);
    }),
  );

  return { sent, reads, read };
}

const onRowRefresh = vi.fn<() => void>();

function draftShell(
  donationId: string | null,
  operation: OperationDefinition = OPERATION_DEFINITIONS.refund,
) {
  return (
    <QueryProvider>
      <ContributionOperationShell
        open={donationId !== null}
        onClose={vi.fn<() => void>()}
        operation={donationId === null ? null : operation}
        donationId={donationId}
        sourceSurface="donor_crm_record"
        onRowRefresh={onRowRefresh}
      />
    </QueryProvider>
  );
}

function shell(donationId: string | null, operation?: OperationDefinition) {
  return (
    <>
      {draftShell(donationId, operation)}
      <Toaster theme="light" />
    </>
  );
}

function FirstGiftSheet() {
  useContributionDetail(GIFT_A);

  return null;
}

function withSheet(dialog: ReactNode) {
  return (
    <>
      <QueryProvider>
        <FirstGiftSheet />
      </QueryProvider>
      {dialog}
    </>
  );
}

function route(mode: ActivityProps["mode"], page: ReactNode) {
  return (
    <>
      <Activity mode={mode}>{page}</Activity>
      <Toaster theme="light" />
    </>
  );
}

type View = ReturnType<typeof render>;

async function fillRefund(view: View, amount: string, reason: string) {
  await waitFor(() =>
    expect(view.getByLabelText("Amount (USD)")).toHaveProperty("value", amount),
  );
  fireEvent.change(view.getByLabelText("Reason"), {
    target: { value: reason },
  });
  fireEvent.click(view.getByRole("checkbox"));
}

async function sendFirstRefund(routes: ReturnType<typeof stubRoutes>) {
  const view = render(shell(GIFT_A));
  await fillRefund(view, "120.50", "First gift reason");
  fireEvent.click(view.getByRole("button", { name: "Refund gift" }));
  await waitFor(() => expect(routes.sent).toHaveLength(1));

  return view;
}

async function answer(
  routes: ReturnType<typeof stubRoutes>,
  index: number,
  response: Response,
) {
  const request = routes.sent[index];
  assert.isDefined(request);

  await act(async () => {
    request.answer(response);
  });
}

function readsOf(routes: ReturnType<typeof stubRoutes>, giftId: string) {
  return routes.reads.filter((read) => read === giftId).length;
}

function toastOf(title: HTMLElement) {
  const item = title.closest<HTMLElement>("[data-sonner-toast]");
  assert.isNotNull(item);

  return item;
}

const refunded = () =>
  Response.json(
    actionAnswer({
      auditEventId: "audit-first",
      approvalStatus: "applied",
      providerOutcome: {
        provider: "stripe",
        status: "succeeded",
        referenceId: "re_first",
      },
    }),
  );

const OUTCOMES = [
  {
    outcome: "success",
    response: refunded,
    says: "Operation completed.",
    rowRefreshes: 1,
    stays: false,
  },
  {
    outcome: "refund Stripe made but Core did not record",
    response: () =>
      Response.json(
        actionAnswer({
          providerOutcome: {
            provider: "stripe",
            status: "local_update_failed",
            referenceId: "re_unrecorded",
          },
        }),
      ),
    says: /Do not submit the refund again.*Provider reference: re_unrecorded$/,
    rowRefreshes: 1,
    stays: true,
  },
  {
    outcome: "refusal",
    response: () =>
      Response.json(
        { error: "The first refund was refused." },
        { status: 422 },
      ),
    says: "The first refund was refused.",
    rowRefreshes: 0,
    stays: true,
  },
  {
    outcome: "answer that confirms nothing",
    response: () => Response.json({ error: "Internal error" }, { status: 500 }),
    says: /^Refund may have been sent\. /,
    rowRefreshes: 0,
    stays: true,
  },
];

beforeEach(() => {
  getQueryClient().setQueryDefaults(ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY, {
    retry: false,
  });
});

afterEach(() => {
  toast.dismiss();
  cleanup();
  forgetUnconfirmedWrites();
  getQueryClient().clear();
  onRowRefresh.mockClear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("A reply that arrives after its dialog was closed (ISM-06)", () => {
  it.each(OUTCOMES)(
    "leaves the next gift's draft alone and names the first gift in a message: $outcome",
    async ({ response, says, rowRefreshes, stays }) => {
      const routes = stubRoutes();
      const view = await sendFirstRefund(routes);

      view.rerender(shell(null));
      view.rerender(shell(GIFT_B));
      await fillRefund(view, "340.75", "Second gift reason");

      await answer(routes, 0, response());

      const message = toastOf(await view.findByText(FIRST_REFUND));
      expect(within(message).getByText(says)).toBeTruthy();
      expect(
        within(message).queryByRole("button", { name: "Dismiss" }) !== null,
      ).toBe(stays);

      const dialog = within(view.getByTestId("contribution-operation-shell"));
      expect(dialog.queryByTestId("operation-result-panel")).toBeNull();
      expect(dialog.queryByRole("alert")).toBeNull();
      expect(dialog.getByLabelText("Amount (USD)")).toHaveProperty(
        "value",
        "340.75",
      );
      expect(dialog.getByLabelText("Reason")).toHaveProperty(
        "value",
        "Second gift reason",
      );
      expect(dialog.getByRole("button", { name: "Refund gift" })).toBeTruthy();
      expect(onRowRefresh).toHaveBeenCalledTimes(rowRefreshes);
    },
    15_000,
  );

  it("reads the first gift again wherever it is still shown", async () => {
    const routes = stubRoutes();
    const view = render(withSheet(shell(GIFT_A)));
    await fillRefund(view, "120.50", "First gift reason");
    fireEvent.click(view.getByRole("button", { name: "Refund gift" }));
    await waitFor(() => expect(routes.sent).toHaveLength(1));

    view.rerender(withSheet(shell(null)));
    view.rerender(withSheet(shell(GIFT_B)));
    await fillRefund(view, "340.75", "Second gift reason");
    const before = readsOf(routes, GIFT_A);

    await answer(routes, 0, refunded());

    await waitFor(() =>
      expect(readsOf(routes, GIFT_A)).toBeGreaterThan(before),
    );
  }, 15_000);

  it("says how the operation ended when no other gift was opened", async () => {
    const routes = stubRoutes();
    const view = await sendFirstRefund(routes);

    view.rerender(shell(null));
    await answer(routes, 0, refunded());

    await expect(view.findByText(FIRST_REFUND)).resolves.toBeTruthy();
    expect(onRowRefresh).toHaveBeenCalledOnce();
  }, 15_000);

  it("shows the result in the dialog alone while that dialog is still open", async () => {
    const routes = stubRoutes();
    const view = await sendFirstRefund(routes);

    await answer(routes, 0, refunded());

    await expect(
      view.findByTestId("operation-result-panel"),
    ).resolves.toBeTruthy();
    expect(view.queryByText(FIRST_REFUND)).toBeNull();
  }, 15_000);

  it("sends the next gift under its own retry key", async () => {
    const routes = stubRoutes();
    const view = await sendFirstRefund(routes);

    view.rerender(shell(null));
    view.rerender(shell(GIFT_B));
    await fillRefund(view, "340.75", "Second gift reason");
    await answer(routes, 0, refunded());
    fireEvent.click(view.getByRole("button", { name: "Refund gift" }));
    await waitFor(() => expect(routes.sent).toHaveLength(2));

    const [first, second] = routes.sent.map(({ body }) => body);
    expect(first?.contributionId).toBe(GIFT_A);
    expect(second?.contributionId).toBe(GIFT_B);
    expect(first?.idempotencyKey).toBeTruthy();
    expect(second?.idempotencyKey).toBeTruthy();
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
    expect(second?.confirmationToken).not.toBe(first?.confirmationToken);
  }, 15_000);

  it("keeps watching the first gift's queued receipt after another gift opens", async () => {
    const routes = stubRoutes();
    const view = render(shell(GIFT_A, OPERATION_DEFINITIONS.resend_receipt));
    const resend = await view.findByRole("button", { name: "Resend receipt" });
    await waitFor(() => expect(resend).toHaveProperty("disabled", false));
    fireEvent.click(resend);
    await waitFor(() => expect(routes.sent).toHaveLength(1));

    view.rerender(shell(null));
    view.rerender(shell(GIFT_B));
    await fillRefund(view, "340.75", "Second gift reason");
    const before = readsOf(routes, GIFT_A);

    await answer(
      routes,
      0,
      Response.json(
        actionAnswer({
          providerOutcome: {
            provider: "resend",
            status: "queued",
            referenceId: null,
          },
        }),
      ),
    );

    await waitFor(
      () => expect(readsOf(routes, GIFT_A)).toBeGreaterThan(before),
      {
        timeout: 6000,
      },
    );
  }, 20_000);

  it.each(["fails", "succeeds"])(
    "leaves the next gift's draft alone when a reload of the first gift %s late",
    async (ending) => {
      const routes = stubRoutes();
      const view = render(withSheet(shell(GIFT_A)));
      await fillRefund(view, "120.50", "First gift reason");

      const changed = detailAnswer(GIFT_A);
      changed.contribution.revision = "changed-elsewhere";
      act(() => {
        getQueryClient().setQueryData(
          contributionDetailQueryKey(GIFT_A),
          changed.contribution,
        );
      });

      let finishRead: (response: Response) => void = () => undefined;
      routes.read.mockImplementationOnce(
        async () =>
          await new Promise<Response>((resolve) => {
            finishRead = resolve;
          }),
      );
      fireEvent.click(
        await view.findByRole("button", { name: "Reload latest gift" }),
      );
      await waitFor(() => expect(routes.read).toHaveBeenCalledTimes(2));

      view.rerender(withSheet(shell(null)));
      view.rerender(withSheet(shell(GIFT_B)));
      await fillRefund(view, "340.75", "Second gift reason");

      await act(async () => {
        finishRead(
          ending === "fails"
            ? Response.json({ error: "First read failed" }, { status: 503 })
            : Response.json(changed),
        );
      });
      await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));

      expect(view.getByLabelText("Reason")).toHaveProperty(
        "value",
        "Second gift reason",
      );
      expect(view.queryByRole("alert")).toBeNull();
      expect(view.getByRole("button", { name: "Refund gift" })).toBeTruthy();
    },
    15_000,
  );

  it.each(OUTCOMES)(
    "keeps a problem on screen past the usual time and lets a routine result go: $outcome",
    async ({ response, stays }) => {
      const routes = stubRoutes();
      const view = await sendFirstRefund(routes);
      view.rerender(shell(null));

      vi.useFakeTimers();
      await answer(routes, 0, response());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(view.getByText(FIRST_REFUND)).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(view.queryByText(FIRST_REFUND) !== null).toBe(stays);
    },
    15_000,
  );

  it("does not turn a new draft of the same gift into the first draft's result", async () => {
    const routes = stubRoutes();
    const receipt = OPERATION_DEFINITIONS.resend_receipt;
    const view = render(shell(GIFT_A, receipt));
    const send = await view.findByRole("button", { name: "Resend receipt" });
    await waitFor(() => expect(send).toHaveProperty("disabled", false));
    fireEvent.click(send);
    await waitFor(() => expect(routes.sent).toHaveLength(1));

    view.rerender(shell(null));
    view.rerender(shell(GIFT_A, receipt));
    await answer(routes, 0, Response.json(actionAnswer()));

    await expect(
      view.findByText(
        /^Resend receipt: gift of \$120\.50 from Ada Early on May 1, 2026$/,
      ),
    ).resolves.toBeTruthy();
    expect(view.queryByTestId("operation-result-panel")).toBeNull();
    expect(view.getByRole("button", { name: "Resend receipt" })).toBeTruthy();
    expect(routes.sent).toHaveLength(1);
  }, 15_000);

  it("says how the operation ended when the screen went away with its dialog open", async () => {
    const routes = stubRoutes();
    const view = await sendFirstRefund(routes);

    view.rerender(<Toaster theme="light" />);
    await answer(routes, 0, refunded());

    await expect(view.findByText(FIRST_REFUND)).resolves.toBeTruthy();
  }, 15_000);

  it.each([
    {
      outcome: "success",
      response: refunded,
      shows: /^Operation completed\.$/,
      button: "Close operation result",
    },
    {
      outcome: "refusal",
      response: () =>
        Response.json({ error: "The refund was refused." }, { status: 422 }),
      shows: /^The refund was refused\.$/,
      button: "Retry",
    },
  ])(
    "reports a $outcome that lands while the route is hidden, and shows it in the dialog on return",
    async ({ response, shows, button }) => {
      const routes = stubRoutes();
      const page = draftShell(GIFT_A);
      const view = render(route("visible", page));
      await fillRefund(view, "120.50", "First gift reason");
      fireEvent.click(view.getByRole("button", { name: "Refund gift" }));
      await waitFor(() => expect(routes.sent).toHaveLength(1));

      view.rerender(route("hidden", page));
      await answer(routes, 0, response());
      await expect(view.findByText(FIRST_REFUND)).resolves.toBeTruthy();

      view.rerender(route("visible", page));
      const dialog = within(view.getByTestId("contribution-operation-shell"));
      await expect(dialog.findByText(shows)).resolves.toBeTruthy();
      expect(dialog.getByRole("button", { name: button })).toBeTruthy();
      expect(dialog.queryByText("Submitting…")).toBeNull();
    },
    15_000,
  );

  it("starts the draft again on return when its reload lands while the route is hidden", async () => {
    const routes = stubRoutes();
    const page = withSheet(draftShell(GIFT_A));
    const view = render(route("visible", page));
    await fillRefund(view, "120.50", "First gift reason");

    const changed = detailAnswer(GIFT_A);
    changed.contribution.revision = "changed-elsewhere";
    act(() => {
      getQueryClient().setQueryData(
        contributionDetailQueryKey(GIFT_A),
        changed.contribution,
      );
    });

    const reload = Promise.withResolvers<Response>();
    routes.read.mockImplementationOnce(async () => await reload.promise);
    fireEvent.click(
      await view.findByRole("button", { name: "Reload latest gift" }),
    );
    await waitFor(() => expect(routes.read).toHaveBeenCalledTimes(2));

    view.rerender(route("hidden", page));
    await act(async () => reload.resolve(Response.json(changed)));
    view.rerender(route("visible", page));

    await waitFor(() =>
      expect(view.getByLabelText("Reason")).toHaveProperty("value", ""),
    );
    expect(
      view.queryByRole("button", { name: "Reload latest gift" }),
    ).toBeNull();
  }, 15_000);
});
