/** @vitest-environment jsdom */

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  correctionRequestRecord,
  decisionAnswer,
} from "./contribution-action-answer-fixture";
// eslint-disable-next-line no-restricted-imports -- AL-1894: App panel regression test at its public UI boundary.
import { CorrectionApprovalPanel } from "../../../../../apps/admin/app/(app)/contributions/correction-approval-panel";
import {
  forgetUnconfirmedWrites,
  useRereadAfterUnknown,
} from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

// eslint-disable-next-line no-restricted-imports -- AL-1894: App panel regression test at its public UI boundary.
import type { ContributionCorrectionRequestView } from "../../../../../apps/admin/app/(app)/contributions/correction-approval-panel";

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

const REQUEST_ID = "req-1";
const UNKNOWN =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";
const DONOR_RELINK_REFUSAL =
  "Approving a donor relink request through the correction decision endpoint is not supported until database-enforced relink approvals ship.";

const request: ContributionCorrectionRequestView = {
  id: REQUEST_ID,
  actionType: "amount_correction",
  status: "pending",
  reason: "Donor reported the wrong amount",
  requestedByProfileId: "profile-9",
  requestedByName: "Joel Ramirez",
  createdAt: "2026-06-30T12:00:00.000Z",
  proposedChange: [{ label: "Amount", from: "$1,000.00", to: "$1,500.00" }],
  receiptDeliveryProposal: null,
  receiptAffectedFields: [],
  viewerCanDecide: true,
};

function reads() {
  const answers: Array<(isSuccess: boolean) => void> = [];
  const refetch = vi.fn(
    () =>
      new Promise<{ isSuccess: boolean }>((resolve) => {
        answers.push((isSuccess) => resolve({ isSuccess }));
      }),
  );
  return {
    refetch,
    async answerLatest(isSuccess: boolean) {
      await act(async () => answers.at(-1)!(isSuccess));
    },
  };
}

function GiftPanel({
  refetch,
  requests,
}: {
  refetch: () => Promise<{ isSuccess: boolean }>;
  requests: ContributionCorrectionRequestView[];
}) {
  const writeHold = useRereadAfterUnknown(
    ["admin", "contribution-detail", "gift-1"],
    { refetch },
  );
  return (
    <CorrectionApprovalPanel
      correctionRequests={requests}
      writeHold={writeHold}
    />
  );
}

function panel(
  refetch: () => Promise<{ isSuccess: boolean }>,
  requests = [request],
) {
  return (
    <QueryProvider>
      <GiftPanel refetch={refetch} requests={requests} />
    </QueryProvider>
  );
}

function answerDecision(answer: () => Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answer()),
  );
}

function buttons(view: ReturnType<typeof render>) {
  const card = view.getByTestId(`correction-request-${REQUEST_ID}`);
  return {
    approve: within(card).getByRole("button", { name: "Approve" }),
    reject: within(card).getByRole("button", { name: "Reject" }),
  };
}

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
});

afterEach(() => {
  cleanup();
  forgetUnconfirmedWrites();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("A correction decision reads its route's answer (rule A)", () => {
  it.each([
    ["a 2xx of the wrong shape", async () => Response.json({ ok: true })],
    [
      "a 2xx whose request is still pending, so no receipt of the decision",
      async () =>
        Response.json(decisionAnswer({ id: REQUEST_ID, status: "pending" })),
    ],
    [
      "a 2xx for another request",
      async () =>
        Response.json(decisionAnswer({ id: "req-other", status: "approved" })),
    ],
    [
      "a 2xx whose request status the screen does not know",
      async () =>
        Response.json({
          ...decisionAnswer({ id: REQUEST_ID, status: "approved" }),
          request: {
            ...correctionRequestRecord({ id: REQUEST_ID, status: "approved" }),
            status: "escalated",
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
    "says an approval answered by %s may have been made, reads the gift again and holds both decisions until a read begun after it succeeds",
    async (_case, answer) => {
      answerDecision(answer);
      const invalidate = vi.spyOn(getQueryClient(), "invalidateQueries");
      const read = reads();
      const view = render(panel(read.refetch));

      fireEvent.click(buttons(view).approve);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          "Correction may have been approved",
          { description: UNKNOWN },
        ),
      );
      expect(toast.success).not.toHaveBeenCalled();
      expect(invalidate).toHaveBeenCalledWith(
        { queryKey: ["admin", "contribution-detail"] },
        expect.anything(),
      );
      await waitFor(() =>
        expect(buttons(view).approve).toHaveProperty("disabled", true),
      );
      expect(buttons(view).reject).toHaveProperty("disabled", true);
      expect(read.refetch).toHaveBeenCalledTimes(1);

      await read.answerLatest(true);

      expect(buttons(view).approve).toHaveProperty("disabled", false);
      expect(buttons(view).reject).toHaveProperty("disabled", false);
    },
  );

  it("keeps both decisions held when the panel is mounted again after an unknown decision, until a read begun after it succeeds", async () => {
    answerDecision(async () =>
      Response.json(
        { error: "Internal error", requestId: "req-5xx" },
        { status: 500 },
      ),
    );
    const read = reads();
    const before = render(panel(read.refetch));
    fireEvent.click(buttons(before).approve);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Correction may have been approved",
        { description: UNKNOWN },
      ),
    );
    before.unmount();

    const after = render(panel(read.refetch));

    expect(buttons(after).approve).toHaveProperty("disabled", true);
    expect(buttons(after).reject).toHaveProperty("disabled", true);
    await read.answerLatest(true);
    expect(buttons(after).approve).toHaveProperty("disabled", false);
    expect(buttons(after).reject).toHaveProperty("disabled", false);
  });

  it("holds only the request whose decision is unconfirmed: another pending request on the gift can still be decided (note 4)", async () => {
    answerDecision(async () => {
      throw new TypeError("Failed to fetch");
    });
    const other: ContributionCorrectionRequestView = {
      ...request,
      id: "req-2",
      actionType: "fund_correction",
      proposedChange: [{ label: "Fund", from: "General", to: "Missions" }],
    };
    const view = render(panel(reads().refetch, [request, other]));

    fireEvent.click(buttons(view).approve);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Correction may have been approved",
        { description: UNKNOWN },
      ),
    );
    const otherCard = within(view.getByTestId("correction-request-req-2"));
    await waitFor(() =>
      expect(otherCard.getByRole("button", { name: "Approve" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(otherCard.getByRole("button", { name: "Reject" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(buttons(view).approve).toHaveProperty("disabled", true);
    expect(buttons(view).reject).toHaveProperty("disabled", true);
  });

  it("says a rejection whose answer cannot be read may have been made", async () => {
    answerDecision(async () => Response.json({ ok: true }));
    const view = render(panel(reads().refetch));
    fireEvent.change(view.getByLabelText("Decision reason"), {
      target: { value: "Wrong gift" },
    });

    fireEvent.click(buttons(view).reject);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Correction may have been rejected",
        { description: UNKNOWN },
      ),
    );
  });

  it.each([
    ["a refusal", 409, "This correction request was already rejected."],
    ["the donor relink refusal", 501, DONOR_RELINK_REFUSAL],
  ])(
    "reports %s in the route's words and leaves the decisions available",
    async (_case, status, words) => {
      answerDecision(async () =>
        Response.json({ error: words, requestId: "req-refused" }, { status }),
      );
      const view = render(panel(reads().refetch));

      fireEvent.click(buttons(view).approve);

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(words));
      await waitFor(() =>
        expect(buttons(view).approve).toHaveProperty("disabled", false),
      );
    },
  );

  it("records the rejection of a stored request whose action is an older word, from its receipt", async () => {
    answerDecision(async () =>
      Response.json({
        ...decisionAnswer({ id: REQUEST_ID, status: "rejected" }),
        request: {
          ...correctionRequestRecord({ id: REQUEST_ID, status: "rejected" }),
          actionType: "missionary_reassignment",
        },
      }),
    );
    const view = render(panel(reads().refetch));
    fireEvent.change(view.getByLabelText("Decision reason"), {
      target: { value: "Wrong gift" },
    });

    fireEvent.click(buttons(view).reject);

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Correction request rejected.",
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("records an approval whose answer is its receipt", async () => {
    answerDecision(async () =>
      Response.json(decisionAnswer({ id: REQUEST_ID, status: "approved" })),
    );
    const view = render(panel(reads().refetch));

    fireEvent.click(buttons(view).approve);

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Correction request approved.",
      ),
    );
    expect(view.getByTestId("correction-decision-result")).toBeTruthy();
  });
});
