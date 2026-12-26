// @vitest-environment jsdom

import { z } from "zod";
import { MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY } from "@asym/database/hooks";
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

import { fullContributionDetail } from "./contribution-detail-fixture";
import { ContributionDetailOverlay } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay";
import { ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";
import { ADMIN_CONTRIBUTIONS_QUERY_KEY } from "../../../../../apps/admin/app/(app)/contributions/use-admin-contributions";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const DONATION_ID = "00000000-0000-4000-8000-0000000000e1";
const STAGED_GIFT_ID = "00000000-0000-4000-8000-0000000000f1";
const OPEN_HOLD_ID = "00000000-0000-4000-8000-0000000000a1";
const RESOLVED_HOLD_ID = "00000000-0000-4000-8000-0000000000a2";
const RESOLVE_URL = "/api/admin/contributions/resolve-hold";
const REASON_REQUIRED = "A reason of 3 to 500 characters is required.";

const openHold = {
  id: OPEN_HOLD_ID,
  reason: "large_gift",
  label: null,
  createdAt: "2026-05-01T10:00:00.000Z",
  resolvedAt: null,
  resolutionReason: null,
};

const resolvedHold = {
  id: RESOLVED_HOLD_ID,
  reason: "name_mismatch",
  label: null,
  createdAt: "2026-05-01T09:00:00.000Z",
  resolvedAt: "2026-05-01T09:30:00.000Z",
  resolutionReason: "Married name confirmed",
};

function detailAnswer({
  holds,
  canResolveHolds,
  status = "needs_review",
}: {
  holds: (typeof openHold | typeof resolvedHold)[];
  canResolveHolds?: boolean;
  status?: string;
}) {
  const base = fullContributionDetail(DONATION_ID);

  if (canResolveHolds !== undefined) {
    base.canResolveHolds = canResolveHolds;
  }

  return {
    requestId: "req-holds",
    contribution: {
      ...base,
      stagedGift: {
        id: STAGED_GIFT_ID,
        status,
        receiptStatus: "pending",
        crmPostStatus: null,
        reviewReason: null,
        twentyRecordId: null,
        updatedAt: "2026-05-01T10:00:00.000Z",
        holds,
      },
      actionAvailability: [
        {
          actionType: "approve_staged_gift" as const,
          available: false,
          blockedReason:
            "This gift has an open hold that blocks posting. Resolve the hold before approving and posting.",
          nextStep: null,
          riskLevel: "medium" as const,
        },
      ],
    },
  };
}

function stubRoutes({
  detailReads,
  resolve,
}: {
  detailReads: ReturnType<typeof detailAnswer>[];
  resolve?: (body: unknown) => Response | Promise<Response>;
}) {
  let reads = 0;

  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.includes(RESOLVE_URL)) {
      if (!resolve) {
        throw new Error("Unexpected resolve-hold request");
      }

      const body = z.string().parse(init?.body);

      return await resolve(JSON.parse(body));
    }

    const answer =
      detailReads[Math.min(reads, detailReads.length - 1)] ?? detailReads[0];

    reads += 1;

    return Response.json(answer);
  });

  vi.stubGlobal("fetch", fetchMock);

  return {
    fetchMock,
    detailReads: () => reads,
    resolveCalls: () =>
      fetchMock.mock.calls.filter(([input]) => input.includes(RESOLVE_URL)),
  };
}

function renderOverlay() {
  return render(
    <QueryProvider>
      <ContributionDetailOverlay
        donationId={DONATION_ID}
        sourceSurface="contribution_hub"
        onClose={vi.fn<() => void>()}
      />
    </QueryProvider>,
  );
}

async function holdsRegion(view: ReturnType<typeof renderOverlay>) {
  return await view.findByRole("region", { name: "Gift holds" });
}

const toastId: unknown = expect.any(Number);
let beforeHold: number;

beforeEach(() => {
  beforeHold = toast.getHistory().length;
  getQueryClient().setQueryDefaults(ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY, {
    retry: false,
  });
});

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AL-2681: resolving an open gift hold from the contribution detail", () => {
  it("shows the open hold, resolves it on the server with the trimmed reason, and reads the gift again so Approve and post can unblock", async () => {
    const routes = stubRoutes({
      detailReads: [
        detailAnswer({
          holds: [resolvedHold, openHold],
          canResolveHolds: true,
        }),
        detailAnswer({
          holds: [
            resolvedHold,
            {
              ...openHold,
              resolvedAt: "2026-05-02T10:00:00.000Z",
              resolutionReason: "Confirmed with the donor",
            },
          ],
          canResolveHolds: true,
        }),
      ],
      resolve: () =>
        Response.json({
          requestId: "req-resolve",
          result: {
            holdId: OPEN_HOLD_ID,
            stagedGiftId: STAGED_GIFT_ID,
            holdReason: "large_gift",
            openHolds: 0,
          },
        }),
    });

    const view = renderOverlay();

    const region = await holdsRegion(view);
    const card = within(region).getByRole("group", { name: "Large gift" });
    expect(card.getAttribute("data-slot")).toBe("card");
    expect(card.querySelector('[data-slot="card-content"]')).not.toBeNull();
    expect(within(region).queryByText("Married name confirmed")).toBeNull();
    expect(within(region).queryByRole("group", { name: /name/i })).toBeNull();

    fireEvent.change(within(card).getByLabelText("Resolution reason"), {
      target: { value: "  Confirmed with the donor  " },
    });
    fireEvent.click(within(card).getByRole("button", { name: "Resolve hold" }));

    await waitFor(() => expect(routes.resolveCalls()).toHaveLength(1));
    const entry = routes.resolveCalls()[0];
    assert.isDefined(entry);
    const [url, init] = entry;
    expect(url).toContain(RESOLVE_URL);
    expect(init?.method).toBe("POST");
    const body = z.string().parse(init?.body);
    expect(JSON.parse(body)).toEqual({
      holdId: OPEN_HOLD_ID,
      reason: "Confirmed with the donor",
    });

    await waitFor(() =>
      expect(toast.getHistory().slice(beforeHold)).toContainEqual({
        type: "success",
        title: "Hold resolved.",
        id: toastId,
        dismissible: true,
      }),
    );
    await waitFor(() => expect(routes.detailReads()).toBe(2));
    await waitFor(() =>
      expect(view.queryByRole("region", { name: "Gift holds" })).toBeNull(),
    );
  });

  it("keeps the reason length rule in the field's description while staff type, not only in the placeholder (UI-115)", async () => {
    stubRoutes({
      detailReads: [detailAnswer({ holds: [openHold], canResolveHolds: true })],
    });

    const view = renderOverlay();

    const card = within(await holdsRegion(view)).getByRole("group", {
      name: "Large gift",
    });

    const field =
      within(card).getByLabelText<HTMLTextAreaElement>("Resolution reason");

    const description = () =>
      (field.getAttribute("aria-describedby") ?? "")
        .split(/\s+/u)
        .filter(Boolean)
        .map(
          (id) =>
            card.ownerDocument.querySelector(`[id="${id}"]`)?.textContent ?? "",
        )
        .join(" ");

    expect(description()).toContain("3 to 500 characters");
    expect(field.placeholder).not.toMatch(/\d/u);

    fireEvent.change(field, { target: { value: "Confirmed with" } });

    expect(field.value).toBe("Confirmed with");
    expect(description()).toContain("3 to 500 characters");
    expect(within(card).getByText(/3 to 500 characters/u)).toBeTruthy();

    fireEvent.change(field, { target: { value: "ab" } });
    fireEvent.click(within(card).getByRole("button", { name: "Resolve hold" }));

    await expect(
      within(card).findByText(REASON_REQUIRED),
    ).resolves.toBeTruthy();
    expect(description()).toContain("3 to 500 characters");
    expect(description()).toContain(REASON_REQUIRED);
  });

  it.each([
    ["shorter than 3 characters after trimming", "  ab  "],
    ["longer than 500 characters", "x".repeat(501)],
  ])("refuses a reason %s before sending anything", async (_, reason) => {
    const routes = stubRoutes({
      detailReads: [detailAnswer({ holds: [openHold], canResolveHolds: true })],
      resolve: () => Response.json({}),
    });

    const view = renderOverlay();

    const card = within(await holdsRegion(view)).getByRole("group", {
      name: "Large gift",
    });

    const field =
      within(card).getByLabelText<HTMLTextAreaElement>("Resolution reason");

    fireEvent.change(field, { target: { value: reason } });
    fireEvent.click(within(card).getByRole("button", { name: "Resolve hold" }));

    await expect(
      within(card).findByText(REASON_REQUIRED),
    ).resolves.toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(routes.resolveCalls()).toHaveLength(0);
  });

  it("keeps the typed reason, shows the server's refusal, and invalidates contribution queries on a 409 refusal", async () => {
    const refusal =
      "This hold is already resolved. Reload the gift to see its current holds.";

    const invalidateSpy = vi.spyOn(getQueryClient(), "invalidateQueries");

    const routes = stubRoutes({
      detailReads: [detailAnswer({ holds: [openHold], canResolveHolds: true })],
      resolve: () =>
        Response.json(
          { error: refusal, requestId: "req-409" },
          { status: 409 },
        ),
    });

    const view = renderOverlay();

    const card = within(await holdsRegion(view)).getByRole("group", {
      name: "Large gift",
    });

    const field =
      within(card).getByLabelText<HTMLTextAreaElement>("Resolution reason");

    fireEvent.change(field, { target: { value: "Confirmed with the donor" } });
    fireEvent.click(within(card).getByRole("button", { name: "Resolve hold" }));

    expect((await within(card).findByRole("alert")).textContent).toContain(
      refusal,
    );
    expect(field.value).toBe("Confirmed with the donor");
    expect(routes.resolveCalls()).toHaveLength(1);
    expect(toast.getHistory().slice(beforeHold)).not.toContainEqual(
      expect.objectContaining({ type: "success" }),
    );
    expect(
      within(card).getByRole<HTMLButtonElement>("button", {
        name: "Resolve hold",
      }).disabled,
    ).toBe(false);

    const invalidatedKeys = invalidateSpy.mock.calls.map(
      ([filters]) => filters?.queryKey,
    );

    expect(invalidatedKeys).toContainEqual(ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY);
    expect(invalidatedKeys).toContainEqual(ADMIN_CONTRIBUTIONS_QUERY_KEY);
    expect(invalidatedKeys).toContainEqual(
      MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
    );
    await waitFor(() => expect(routes.detailReads()).toBe(2));
  });

  it.each([
    ["the server withholds the capability", false],
    ["the answer does not say", undefined],
  ])(
    "shows open holds without a resolve control when %s",
    async (_, canResolveHolds) => {
      stubRoutes({
        detailReads: [detailAnswer({ holds: [openHold], canResolveHolds })],
      });
      const view = renderOverlay();

      const card = within(await holdsRegion(view)).getByRole("group", {
        name: "Large gift",
      });

      expect(within(card).queryByLabelText("Resolution reason")).toBeNull();
      expect(
        within(card).queryByRole("button", { name: "Resolve hold" }),
      ).toBeNull();
    },
  );

  it.each(["refunded", "voided", "failed"])(
    "on a %s gift says the gift is closed and its holds stay as evidence, and offers no resolve control",
    async (status) => {
      stubRoutes({
        detailReads: [
          detailAnswer({ holds: [openHold], canResolveHolds: true, status }),
        ],
      });
      const view = renderOverlay();

      const region = await holdsRegion(view);
      const card = within(region).getByRole("group", { name: "Large gift" });

      expect(
        within(region).getByText(
          "This gift is closed. Its holds stay as evidence.",
        ),
      ).toBeTruthy();
      expect(
        within(region).queryByText(
          "Approve and post stays blocked until every hold is resolved.",
        ),
      ).toBeNull();
      expect(within(card).queryByLabelText("Resolution reason")).toBeNull();
      expect(
        within(card).queryByRole("button", { name: "Resolve hold" }),
      ).toBeNull();

      const badge = within(region).getByText("1 on record");
      expect(badge.className).not.toContain("text-warning");
      expect(within(region).queryByText("1 open")).toBeNull();
    },
  );

  it("counts the open holds of an open gift as open work", async () => {
    stubRoutes({
      detailReads: [
        detailAnswer({
          holds: [openHold],
          canResolveHolds: true,
          status: "needs_review",
        }),
      ],
    });
    const view = renderOverlay();

    const region = await holdsRegion(view);

    expect(within(region).getByText("1 open").className).toContain(
      "text-warning",
    );
    expect(within(region).queryByText("1 on record")).toBeNull();
  });

  it("shows nothing for a gift whose holds are all resolved", async () => {
    const routes = stubRoutes({
      detailReads: [
        detailAnswer({ holds: [resolvedHold], canResolveHolds: true }),
      ],
    });

    const view = renderOverlay();
    await waitFor(() => expect(routes.detailReads()).toBe(1));
    await view.findByText("Shell Donor");
    expect(view.queryByRole("region", { name: "Gift holds" })).toBeNull();
  });
});
