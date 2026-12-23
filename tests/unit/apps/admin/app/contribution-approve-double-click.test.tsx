// @vitest-environment jsdom

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import {
  actionAnswer,
  readActionBody,
} from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";

const GIFT = {
  donationId: "00000000-0000-4000-8000-000000000a31",
  stagedGiftId: "00000000-0000-4000-8000-000000000a32",
};

const OTHER_GIFT = {
  donationId: "00000000-0000-4000-8000-000000000b41",
  stagedGiftId: "00000000-0000-4000-8000-000000000b42",
};

const HELD =
  "This gift has an open hold that blocks posting. Resolve the hold before approving and posting.";

function detailOf(gift: typeof GIFT) {
  return {
    ...fullContributionDetail(gift.donationId),
    stagedGift: {
      id: gift.stagedGiftId,
      status: "needs_review",
      receiptStatus: "pending",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: "2026-12-01T08:00:00.000000+00:00",
    },
    actionAvailability: [
      {
        actionType: "approve_staged_gift" as const,
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "medium" as const,
      },
    ],
  };
}

function approvalOf(gift: typeof GIFT) {
  return {
    actionType: "approve_staged_gift",
    contributionId: gift.donationId,
    stagedGiftId: gift.stagedGiftId,
  };
}

function stubRoutes() {
  const sent: {
    actionType: unknown;
    contributionId: unknown;
    stagedGiftId: unknown;
  }[] = [];

  const answers: ((answer: Response) => void)[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      if (url.endsWith("/api/admin/contribution-operations/actions")) {
        const body = readActionBody(init);
        sent.push({
          actionType: body.actionType,
          contributionId: body.contributionId,
          stagedGiftId: body.stagedGiftId,
        });

        return await new Promise<Response>((resolve) => {
          answers.push(resolve);
        });
      }

      return Response.json({
        requestId: "req-detail",
        contribution: detailOf(
          url.includes(OTHER_GIFT.donationId) ? OTHER_GIFT : GIFT,
        ),
      });
    }),
  );

  return {
    sent,
    answer(response: Response) {
      const next = answers.shift();

      if (!next) {
        throw new Error("No approval is waiting for an answer");
      }

      next(response);
    },
  };
}

function overlayOf(gift: typeof GIFT) {
  return (
    <QueryProvider>
      <ContributionDetailOverlay
        donationId={gift.donationId}
        sourceSurface="contribution_hub"
        onClose={vi.fn<() => void>()}
      />
    </QueryProvider>
  );
}

type View = ReturnType<typeof render>;

async function openApproveDialog(view: View) {
  await waitFor(() => {
    if (view.queryByRole("alertdialog")?.hasAttribute("data-closed")) {
      throw new Error("The answered dialog is still closing");
    }
  });
  const existing = view.queryByRole("alertdialog");

  if (existing) {
    return existing;
  }

  const trigger = await view.findByRole("button", {
    name: "Approve and post",
  });

  await waitFor(() => {
    if (
      trigger.hasAttribute("disabled") ||
      trigger.getAttribute("aria-disabled") === "true"
    ) {
      throw new Error("Approve trigger is still disabled");
    }
  });

  await act(async () => {
    trigger.click();
  });

  return await view.findByRole("alertdialog");
}

async function readyToApprove(view: View) {
  const dialog = await openApproveDialog(view);

  const confirm = await within(dialog).findByRole("button", {
    name: "Approve and post",
  });

  await waitFor(() => expect(confirm).toHaveProperty("disabled", false));

  return confirm;
}

async function clickInOneTick(button: HTMLElement, clicks: number) {
  await act(async () => {
    for (let click = 0; click < clicks; click += 1) {
      button.click();
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

const posted = () => Response.json(actionAnswer());

const refused = () =>
  Response.json({ error: HELD, requestId: "req-held" }, { status: 409 });

beforeEach(() => {
  vi.spyOn(toast, "error");
  vi.spyOn(toast, "success");
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AL-2671 FR-103: Approve and post sends one request at a time", () => {
  it.each([
    ["posted", posted, () => vi.mocked(toast.success)],
    ["refused", refused, () => vi.mocked(toast.error)],
  ])(
    "two clicks in one tick send one request, and once it is %s the next click sends again (red: two requests, the second answered 409)",
    async (_outcome, answer, announced) => {
      const routes = stubRoutes();
      const view = render(overlayOf(GIFT));

      await clickInOneTick(await readyToApprove(view), 2);
      expect(routes.sent).toEqual([approvalOf(GIFT)]);

      routes.answer(answer());
      await waitFor(() => expect(announced()).toHaveBeenCalledOnce());

      await clickInOneTick(await readyToApprove(view), 2);
      expect(routes.sent).toEqual([approvalOf(GIFT), approvalOf(GIFT)]);
    },
  );

  it("an approval that settles after another gift was opened leaves that gift ready to approve, once", async () => {
    const routes = stubRoutes();
    const view = render(overlayOf(GIFT));

    await clickInOneTick(await readyToApprove(view), 1);
    view.rerender(overlayOf(OTHER_GIFT));
    routes.answer(refused());
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());

    await clickInOneTick(await readyToApprove(view), 2);
    expect(routes.sent).toEqual([approvalOf(GIFT), approvalOf(OTHER_GIFT)]);
  });

  it("closing the gift while its approval is unanswered does not block an approval after it is opened again", async () => {
    const routes = stubRoutes();
    const closed = render(overlayOf(GIFT));

    await clickInOneTick(await readyToApprove(closed), 1);
    closed.unmount();

    await clickInOneTick(await readyToApprove(render(overlayOf(GIFT))), 2);
    expect(routes.sent).toEqual([approvalOf(GIFT), approvalOf(GIFT)]);
  });

  it("an approval that fails before it is sent leaves the button working", async () => {
    const routes = stubRoutes();
    const view = render(overlayOf(GIFT));
    const button = await readyToApprove(view);
    const reported = vi.fn<(event: ErrorEvent) => void>();
    window.addEventListener("error", reported);

    const stopThrowing = getQueryClient()
      .getMutationCache()
      .subscribe(() => {
        throw new Error("The approval could not start");
      });

    await clickInOneTick(button, 1);
    stopThrowing();
    window.removeEventListener("error", reported);
    expect(reported).toHaveBeenCalledOnce();
    expect(routes.sent).toEqual([]);

    await clickInOneTick(await readyToApprove(view), 2);
    expect(routes.sent).toEqual([approvalOf(GIFT)]);
  });
});
