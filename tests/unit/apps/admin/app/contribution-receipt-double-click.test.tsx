// @vitest-environment jsdom

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import { GiftHoldsPanel } from "../../../../../apps/admin/app/(app)/contributions/gift-holds-panel";
import { fullContributionDetail } from "./contribution-detail-fixture";

const GIFT = {
  donationId: "00000000-0000-4000-8000-000000000a31",
  stagedGiftId: "00000000-0000-4000-8000-000000000a32",
};

const OTHER_GIFT = {
  donationId: "00000000-0000-4000-8000-000000000b41",
  stagedGiftId: "00000000-0000-4000-8000-000000000b42",
};

const HOLD = "00000000-0000-4000-8000-000000000c51";

function detailOf(gift: typeof GIFT) {
  const detail = fullContributionDetail(gift.donationId);

  return {
    ...detail,
    shared: { ...detail.shared, receiptStatus: "pending" as const },
    receipt: { status: "pending", statementStatus: null },
    isLineBasedGift: true,
    isPostedLineBasedGift: true,
    receiptState: null,
    stagedGift: {
      id: gift.stagedGiftId,
      status: "posted",
      receiptStatus: "pending",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: "2026-12-01T08:00:00.000000+00:00",
    },
    actionAvailability: [
      {
        actionType: "resend_receipt" as const,
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "low" as const,
      },
    ],
  };
}

const sentBody = z.looseObject({
  contributionId: z.string().optional(),
  idempotencyKey: z.string().optional(),
  holdId: z.string().optional(),
});

function stubRoutes() {
  const sent: { about: string | undefined; key: string | undefined }[] = [];
  const answers: ((answer: Response) => void)[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      if (
        url.endsWith("/api/admin/contribution-operations/actions") ||
        url.endsWith("/api/admin/contributions/resolve-hold")
      ) {
        const body = sentBody.parse(JSON.parse(z.string().parse(init?.body)));
        sent.push({
          about: body.contributionId ?? body.holdId,
          key: body.idempotencyKey,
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
    gifts: () => sent.map((request) => request.about),
    answer(response: Response) {
      const next = answers.shift();

      if (!next) {
        throw new Error("No request is waiting for an answer");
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

async function readyToSend(view: View) {
  const button = await view.findByRole("button", { name: "Send receipt" });

  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).not.toBe("true"),
  );

  return button;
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

const refused = () =>
  Response.json(
    { error: "The mail service is busy.", requestId: "req-1" },
    { status: 503 },
  );

beforeEach(() => {
  vi.spyOn(toast, "error");
  vi.spyOn(toast, "success");
  vi.spyOn(toast, "info");
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AL-2671 FR-134: the first Send receipt sends one request at a time", () => {
  it("two clicks in one tick send one request (red: two requests with two different keys)", async () => {
    const routes = stubRoutes();
    const view = render(overlayOf(GIFT));

    await clickInOneTick(await readyToSend(view), 2);
    expect(routes.gifts()).toEqual([GIFT.donationId]);
  });

  it("once the request settles, the next click sends again with a key of its own", async () => {
    const routes = stubRoutes();
    const view = render(overlayOf(GIFT));

    await clickInOneTick(await readyToSend(view), 1);
    routes.answer(refused());
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());

    await clickInOneTick(await readyToSend(view), 2);
    expect(routes.gifts()).toEqual([GIFT.donationId, GIFT.donationId]);
    expect(new Set(routes.sent.map((request) => request.key)).size).toBe(2);
  });

  it("a request that settles after another gift was opened leaves that gift ready to send, once", async () => {
    const routes = stubRoutes();
    const view = render(overlayOf(GIFT));

    await clickInOneTick(await readyToSend(view), 1);
    view.rerender(overlayOf(OTHER_GIFT));
    routes.answer(refused());
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());

    await clickInOneTick(await readyToSend(view), 2);
    expect(routes.gifts()).toEqual([GIFT.donationId, OTHER_GIFT.donationId]);
  });

  it("a request that fails before it is sent leaves the button working", async () => {
    const routes = stubRoutes();
    const view = render(overlayOf(GIFT));
    const button = await readyToSend(view);
    const reported = vi.fn<(event: ErrorEvent) => void>();
    window.addEventListener("error", reported);

    const stopThrowing = getQueryClient()
      .getMutationCache()
      .subscribe(() => {
        throw new Error("The request could not start");
      });

    await clickInOneTick(button, 1);
    stopThrowing();
    window.removeEventListener("error", reported);
    expect(reported).toHaveBeenCalledOnce();
    expect(routes.sent).toEqual([]);

    await clickInOneTick(await readyToSend(view), 2);
    expect(routes.gifts()).toEqual([GIFT.donationId]);
  });
});

describe("AL-2671 FR-134: the same guard on Resolve hold, on the same sheet", () => {
  it("two submits in one tick resolve the hold once, and a refusal lets it be sent again", async () => {
    const routes = stubRoutes();

    const view = render(
      <QueryProvider>
        <GiftHoldsPanel
          canResolve
          holds={[
            {
              id: HOLD,
              reason: "name_mismatch",
              label: null,
              createdAt: "2026-12-01T08:00:00.000Z",
              resolvedAt: null,
            },
          ]}
        />
      </QueryProvider>,
    );

    fireEvent.change(view.getByLabelText("Resolution reason"), {
      target: { value: "Checked with the bank" },
    });

    const button = view.getByRole("button", { name: "Resolve hold" });

    await clickInOneTick(button, 2);
    expect(routes.sent).toHaveLength(1);

    routes.answer(refused());
    await view.findByRole("alert");

    await clickInOneTick(view.getByRole("button", { name: "Resolve hold" }), 2);
    expect(routes.sent).toHaveLength(2);
  });
});
