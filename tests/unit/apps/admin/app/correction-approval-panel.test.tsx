/** @vitest-environment jsdom */

import { CORRECTED_RECEIPT_BOUNDARY_MESSAGE } from "@asym/api/admin/contribution-operations/catalog";
import { QueryProvider, getQueryClient } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  actionResult,
  decisionAnswer,
} from "./contribution-action-answer-fixture";
// eslint-disable-next-line no-restricted-imports -- AL-1894: App panel regression test at its public UI boundary.
import { CorrectionApprovalPanel } from "../../../../../apps/admin/app/(app)/contributions/correction-approval-panel";

import type {
  ContributionActionResult,
  ContributionReceiptDeliveryView,
} from "@asym/api/admin/contribution-operations";

// eslint-disable-next-line no-restricted-imports -- AL-1894: App panel regression test at its public UI boundary.
import type { ContributionCorrectionRequestView } from "../../../../../apps/admin/app/(app)/contributions/correction-approval-panel";

// WP2b, AL-2675: the updated-receipt PDF is an own-API download; only the
// download itself is replaced, ownApiFetch stays real.
const { ownApiDownloadMock } = vi.hoisted(() => ({
  ownApiDownloadMock: vi.fn(async () => undefined),
}));
vi.mock("@asym/database/own-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/database/own-api")>()),
  ownApiDownload: ownApiDownloadMock,
}));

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
const DECISION_URL = `/api/admin/contribution-operations/correction-requests/${REQUEST_ID}/decision`;

function makeReceiptDelivery(
  overrides: Partial<ContributionReceiptDeliveryView> = {},
): ContributionReceiptDeliveryView {
  return {
    options: [
      { choice: "email", available: true, blockedReason: null },
      { choice: "pdf", available: true, blockedReason: null },
      { choice: "defer", available: true, blockedReason: null },
    ],
    defaultChoice: "email",
    deferReasonRequired: true,
    requireDeliveryAction: false,
    donor: { email: "donor@example.org", doNotEmail: false },
    approverChoosesFor: [],
    ...overrides,
  };
}

function makeRequest(
  overrides: Partial<ContributionCorrectionRequestView> = {},
): ContributionCorrectionRequestView {
  return {
    id: REQUEST_ID,
    actionType: "amount_correction",
    status: "pending",
    reason: "Donor reported the wrong amount",
    requestedByProfileId: "profile-9",
    requestedByName: "Joel Ramirez",
    createdAt: "2026-06-30T12:00:00.000Z",
    proposedChange: [{ label: "Amount", from: "$1,000.00", to: "$1,500.00" }],
    receiptDeliveryProposal: { choice: "pdf", deferReason: null },
    receiptAffectedFields: ["amount"],
    viewerCanDecide: true,
    ...overrides,
  };
}

function decisionFetchMock(
  result: Partial<ContributionActionResult> | null = null,
) {
  return vi
    .fn()
    .mockImplementation(async (_url: string, init?: RequestInit) => {
      const { decision } = JSON.parse(String(init?.body)) as {
        decision: "approve" | "reject";
      };
      return {
        ok: true,
        json: async () =>
          decisionAnswer({
            id: REQUEST_ID,
            status: decision === "approve" ? "approved" : "rejected",
            result: result ? actionResult(result) : null,
          }),
      };
    });
}

function renderPanel({
  correctionRequests = [makeRequest()],
  receiptDelivery = makeReceiptDelivery(),
}: {
  correctionRequests?: ContributionCorrectionRequestView[];
  receiptDelivery?: ContributionReceiptDeliveryView | null;
} = {}) {
  return render(
    <QueryProvider>
      <CorrectionApprovalPanel
        correctionRequests={correctionRequests}
        receiptDelivery={receiptDelivery}
      />
    </QueryProvider>,
  );
}

let fetchDescriptor: PropertyDescriptor | undefined;

describe("CorrectionApprovalPanel", () => {
  beforeEach(() => {
    fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    if (fetchDescriptor) {
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "fetch");
    }
  });

  it("shows an actionable error when an upstream approval failure returns HTML", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          giftId: "10000000-0000-4000-8000-000000000001",
          currency: "usd",
          imported: false,
          funds: [],
          canRequest: false,
          canRefund: false,
          requests: [
            {
              id: "10000000-0000-4000-8000-000000000002",
              action: "amount_correction",
              proposal: { amountCents: 150 },
              reason: "Check donation",
              status: "pending",
              decisionReason: null,
              canDecide: true,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        new Response("<html>Unavailable</html>", { status: 502 }),
      );
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });
    const view = render(
      <QueryProvider>
        <CorrectionApprovalPanel
          postedChangeIntakeId="10000000-0000-4000-8000-000000000003"
          correctionRequests={[]}
          receiptDelivery={null}
        />
      </QueryProvider>,
    );
    fireEvent.change(await view.findByLabelText("Decision reason"), {
      target: { value: "Checked request" },
    });
    fireEvent.click(
      view.getByRole("checkbox", { name: "Confirm this decision" }),
    );
    fireEvent.click(view.getByRole("button", { name: "Approve request" }));
    expect((await view.findByRole("alert")).textContent).toContain(
      "Could not save the request.",
    );
    expect(
      within(view.getByRole("listitem")).getByText("Check donation"),
    ).toBeTruthy();
    expect(
      fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET"),
    ).toEqual(["GET", "PATCH"]);
  });

  it("keeps the decidable donation request beside the posted request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          giftId: "10000000-0000-4000-8000-000000000011",
          currency: "usd",
          imported: false,
          funds: [],
          canRequest: false,
          canRefund: false,
          requests: [
            {
              id: "10000000-0000-4000-8000-000000000012",
              action: "amount_correction",
              proposal: { amountCents: 150 },
              reason: "Posted request",
              status: "pending",
              decisionReason: null,
              canDecide: true,
            },
          ],
        }),
      ),
    );
    const view = render(
      <QueryProvider>
        <CorrectionApprovalPanel
          postedChangeIntakeId="10000000-0000-4000-8000-000000000013"
          correctionRequests={[makeRequest()]}
        />
      </QueryProvider>,
    );
    expect(await view.findByText("Posted request")).toBeTruthy();
    expect(view.getAllByText("Donor reported the wrong amount")).toHaveLength(
      1,
    );
  });

  it("keeps the submitted draft and its error while the request is in flight", async () => {
    const response = Promise.withResolvers<Response>();
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST"
          ? response.promise
          : Response.json({
              giftId: "10000000-0000-4000-8000-000000000021",
              currency: "usd",
              imported: false,
              revision: 0,
              funds: [],
              canRequest: true,
              canRefund: false,
              requests: [],
            }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const view = render(
      <QueryProvider>
        <CorrectionApprovalPanel
          postedChangeIntakeId="10000000-0000-4000-8000-000000000022"
          correctionRequests={[]}
        />
      </QueryProvider>,
    );
    const amount = await view.findByLabelText("Amount in cents");
    fireEvent.change(amount, { target: { value: "150" } });
    fireEvent.change(view.getByLabelText("Request reason"), {
      target: { value: "Check amount" },
    });
    fireEvent.click(
      view.getByRole("checkbox", { name: "Confirm this request" }),
    );
    fireEvent.click(view.getByRole("button", { name: "Submit for approval" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect.soft(amount.matches(":disabled")).toBe(true);
    response.resolve(
      Response.json({ error: "Please try again" }, { status: 503 }),
    );
    expect((await view.findByRole("alert")).textContent).toContain(
      "Please try again",
    );
    expect((amount as HTMLInputElement).value).toBe("150");
    expect(
      fetchMock.mock.calls.map(([, init]) => init?.method ?? "GET"),
    ).toEqual(["GET", "POST", "GET"]);
  });

  it("retains the draft and key when a successful execution response is indeterminate", async () => {
    const giftId = "10000000-0000-4000-8000-000000000001";
    const postReplies = [
      () => Response.json({ accepted: true }),
      () => Response.json({ id: giftId, status: "applied" }),
    ];
    let postIndex = 0;
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST"
          ? postReplies[postIndex++]!()
          : Response.json({
              giftId,
              currency: "usd",
              imported: false,
              funds: [],
              lines: [],
              revision: 0,
              directActions: ["amount_correction"],
              canRequest: true,
              canRefund: false,
              requests: [],
            }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const v = render(
      <QueryProvider>
        <CorrectionApprovalPanel
          postedChangeIntakeId={giftId}
          correctionRequests={[]}
          receiptDelivery={null}
        />
      </QueryProvider>,
    );
    const input = await v.findByLabelText("Amount in cents");
    fireEvent.change(input, { target: { value: "800" } });
    fireEvent.change(v.getByLabelText("Request reason"), {
      target: { value: "Reviewed amount" },
    });
    fireEvent.click(v.getByRole("checkbox", { name: "Confirm this request" }));
    fireEvent.click(v.getByRole("button", { name: "Apply correction" }));
    expect((await v.findByRole("alert")).textContent).toMatch(
      /could not confirm/i,
    );
    expect((input as HTMLInputElement).value).toBe("800");
    fireEvent.click(v.getByRole("button", { name: "Apply correction" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3),
    );
    const posted = fetchMock.mock.calls
      .filter((c) => c[1]?.method === "POST")
      .map((c) => JSON.parse(c[1].body));
    expect(posted).toHaveLength(2);
    expect(posted[1]).toEqual(posted[0]);
    expect(posted[0]).toMatchObject({ execute: true, revision: 0 });
  });
  const postedGiftId = "10000000-0000-4000-8000-000000000021";
  const postedView = {
    giftId: postedGiftId,
    currency: "usd",
    imported: false,
    funds: [],
    lines: [],
    revision: 1,
    canRequest: false,
    canRefund: true,
    requests: [],
  };
  const renderPosted = (intakeId = postedGiftId) =>
    render(
      <QueryProvider>
        <CorrectionApprovalPanel
          postedChangeIntakeId={intakeId}
          correctionRequests={[]}
          receiptDelivery={null}
        />
      </QueryProvider>,
    );
  it.each([false, true])(
    "binds a Named confirmation to the reviewed revision (retry=%s)",
    async (retry) => {
      const gift = { ...postedView, directActions: ["anonymity_correction"] };
      const client = getQueryClient();
      client.removeQueries({ queryKey: ["posted-gift-requests"] });
      const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
        init?.method === "POST"
          ? Response.json({ accepted: true })
          : Response.json(gift),
      );
      vi.stubGlobal("fetch", fetchMock);
      const view = render(
        <QueryProvider>
          <CorrectionApprovalPanel
            postedChangeIntakeId={"visibility-review-" + String(retry)}
            correctionRequests={[]}
          />
        </QueryProvider>,
      );
      fireEvent.mouseDown(await view.findByLabelText("Donor visibility"));
      const named = await view.findByRole("option", { name: "Named" });
      fireEvent.pointerDown(named, { pointerType: "mouse", buttons: 1 });
      fireEvent.click(named);
      fireEvent.change(view.getByLabelText("Request reason"), {
        target: { value: "Reviewed donor visibility" },
      });
      const checkbox = view.getByRole("checkbox", {
        name: "Confirm this request",
      });
      const submit = view.getByRole("button", { name: "Apply correction" });
      fireEvent.click(checkbox);
      expect(submit).toHaveProperty("disabled", false);
      if (retry) {
        fireEvent.click(submit);
        expect((await view.findByRole("alert")).textContent).toMatch(
          /could not confirm/i,
        );
      }
      await act(async () => {
        client.setQueriesData(
          { queryKey: ["posted-gift-requests"] },
          {
            ...gift,
            revision: 2,
            requests: [
              {
                id: postedGiftId,
                action: "anonymity_correction",
                proposal: { anonymous: true },
                reason: "Intervening anonymity decision",
                status: "approved",
                canDecide: false,
              },
            ],
          },
        );
      });
      await view.findByText("Intervening anonymity decision");
      const submissions = () =>
        fetchMock.mock.calls
          .filter(([, init]) => init?.method === "POST")
          .map(([, init]) => JSON.parse(String(init?.body)));
      if (retry) {
        fireEvent.click(submit);
        await waitFor(() => expect(submissions()).toHaveLength(2));
        expect(submissions()[1]).toEqual(submissions()[0]);
        expect(submissions()[1]).toMatchObject({
          revision: 1,
          proposal: { anonymous: false },
        });
      } else {
        expect(checkbox.getAttribute("aria-checked")).toBe("false");
        expect(submit).toHaveProperty("disabled", true);
        fireEvent.submit(submit.closest("form")!);
        expect(submissions()).toEqual([]);
      }
    },
  );
  it("refreshes the CRM contribution list after applying a posted correction", async () => {
    const client = getQueryClient();
    const list = ["admin", "crm", "records", "donations"];
    client.setQueryData(list, []);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) =>
        init?.method === "POST"
          ? Response.json({ id: postedGiftId, status: "applied" })
          : Response.json({
              ...postedView,
              directActions: ["amount_correction"],
            }),
      ),
    );
    const view = renderPosted("shared-consumers");
    fireEvent.change(await view.findByLabelText("Amount in cents"), {
      target: { value: "1000" },
    });
    fireEvent.change(view.getByLabelText("Request reason"), {
      target: { value: "Reviewed amount" },
    });
    fireEvent.click(
      view.getByRole("checkbox", { name: "Confirm this request" }),
    );
    fireEvent.click(view.getByRole("button", { name: "Apply correction" }));
    await view.findByText("Correction applied.");
    expect(client.getQueryState(list)?.isInvalidated).toBe(true);
  });
  it("starts on the permitted refund and switches away when the refreshed choices remove it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ ...postedView, directActions: ["refund"] }),
      )
      .mockResolvedValueOnce(
        Response.json({ id: postedGiftId, status: "queued" }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ...postedView,
          canRefund: false,
          directActions: ["amount_correction"],
          revision: 2,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const v = renderPosted();
    fireEvent.change(await v.findByLabelText("Amount in cents"), {
      target: { value: "250" },
    });
    fireEvent.change(v.getByLabelText("Request reason"), {
      target: { value: "Reviewed refund" },
    });
    fireEvent.click(v.getByRole("checkbox", { name: "Confirm this request" }));
    fireEvent.click(await v.findByRole("button", { name: "Queue refund" }));
    expect(
      await v.findByRole("button", { name: "Apply correction" }),
    ).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toMatchObject({
      action: "refund",
      execute: true,
    });
  });
  it("keeps a posted conflict message, reloads the gift revision and requires a new confirmation", async () => {
    const view = { ...postedView, directActions: ["amount_correction"] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(view))
      .mockResolvedValueOnce(
        Response.json(
          { error: "The reviewed gift revision changed." },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ ...view, revision: 2 }))
      .mockResolvedValueOnce(
        Response.json({ id: postedGiftId, status: "applied" }),
      )
      .mockResolvedValueOnce(Response.json({ ...view, revision: 3 }));
    vi.stubGlobal("fetch", fetchMock);
    const v = renderPosted("10000000-0000-4000-8000-000000000023");
    fireEvent.change(await v.findByLabelText("Amount in cents"), {
      target: { value: "1250" },
    });
    fireEvent.change(v.getByLabelText("Request reason"), {
      target: { value: "Reviewed amount" },
    });
    const confirm = v.getByRole("checkbox", { name: "Confirm this request" });
    fireEvent.click(confirm);
    const submit = v.getByRole("button", { name: "Apply correction" });
    fireEvent.click(submit);
    expect((await v.findByRole("alert")).textContent).toContain(
      "The reviewed gift revision changed.",
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.click(confirm);
    fireEvent.click(submit);
    await v.findByText("Correction applied.");
    expect(
      fetchMock.mock.calls
        .filter((c) => c[1]?.method === "POST")
        .map((c) => JSON.parse(c[1].body).revision),
    ).toEqual([1, 2]);
  });
  it("renders nothing when no pending request is decidable by the viewer", () => {
    const view = renderPanel({
      correctionRequests: [
        makeRequest({ viewerCanDecide: false }),
        makeRequest({ id: "req-2", status: "approved" }),
      ],
    });

    expect(view.queryByTestId("correction-approval-panel")).toBeNull();
  });

  it("shows the request's own change and who asked", () => {
    const view = renderPanel();
    const card = view.getByTestId(`correction-request-${REQUEST_ID}`);

    // The request name matches its Needs attention summary.
    expect(within(card).getByText("Amount correction").className).toContain(
      "font-medium",
    );
    const change = within(card).getByRole("list", { name: "Proposed change" });
    expect(change.textContent).toContain("Amount");
    expect(change.textContent).toContain("$1,000.00");
    expect(change.textContent).toContain("$1,500.00");
    expect(card.textContent).toContain("Joel Ramirez");
  });

  it("keeps the title of a historical provider replay request", () => {
    const view = renderPanel({
      correctionRequests: [
        makeRequest({ id: "req-replay", actionType: "stripe_replay" }),
      ],
    });
    const card = view.getByTestId("correction-request-req-replay");
    expect(within(card).getByText("Replay provider webhook")).toBeTruthy();
  });

  it("titles fund corrections from the catalog and unknown keys generically", () => {
    const view = renderPanel({
      correctionRequests: [
        makeRequest({ id: "req-fund", actionType: "fund_correction" }),
        makeRequest({ id: "req-odd", actionType: "legacy_adjustment" }),
      ],
    });

    expect(
      within(view.getByTestId("correction-request-req-fund")).getByText(
        "Correct fund designation",
      ),
    ).toBeTruthy();
    const unknownCard = view.getByTestId("correction-request-req-odd");
    expect(within(unknownCard).getByText("Correction request")).toBeTruthy();
    expect(unknownCard.textContent).not.toMatch(/legacy adjustment/i);
  });

  it("keeps both decision buttons in place while a decision submits", async () => {
    // Never resolves, so the decision stays pending for the assertions.
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderPanel();
    const card = view.getByTestId(`correction-request-${REQUEST_ID}`);
    const approve = within(card).getByRole("button", { name: "Approve" });
    approve.focus();
    fireEvent.click(approve);

    await waitFor(() => expect(approve.getAttribute("aria-busy")).toBe("true"));
    // The clicked button stays mounted, focused and named for its progress;
    // nothing drops focus to the page body.
    expect(approve.isConnected).toBe(true);
    expect(document.activeElement).toBe(approve);
    expect(approve.textContent).toContain("Approving…");
    expect(approve.getAttribute("aria-disabled")).toBe("true");
    const reject = within(card).getByRole("button", { name: "Reject" });
    expect(reject).toHaveProperty("disabled", true);
    expect(within(card).getByRole("status").textContent).toBe(
      "Approving correction…",
    );

    // A second click while pending posts nothing more.
    fireEvent.click(approve);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps each pending request's change with its own request", () => {
    const view = renderPanel({
      correctionRequests: [
        makeRequest(),
        makeRequest({
          id: "req-2",
          actionType: "fund_correction",
          proposedChange: [
            { label: "Fund", from: "General Fund", to: "Clean Water" },
          ],
        }),
      ],
    });

    expect(
      view.getByTestId(`correction-request-${REQUEST_ID}`).textContent,
    ).not.toContain("Clean Water");
    expect(view.getByTestId("correction-request-req-2").textContent).toContain(
      "General Fund",
    );
    expect(view.getByTestId("correction-request-req-2").textContent).toContain(
      "Clean Water",
    );
  });

  it("does not offer approval when the request's change cannot be read", () => {
    const view = renderPanel({
      correctionRequests: [makeRequest({ proposedChange: null })],
    });
    const card = view.getByTestId(`correction-request-${REQUEST_ID}`);

    expect(
      (
        within(card).getByRole("button", {
          name: "Approve",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(card.textContent).toContain("can't be read");
    expect(
      (
        within(card).getByRole("button", {
          name: "Reject",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("shows affected receipt fields and the posted-correction boundary with no delivery choice radios", () => {
    const view = renderPanel();

    expect(view.getByText("Amount correction")).toBeTruthy();
    expect(view.getByText("Donor reported the wrong amount")).toBeTruthy();
    expect(view.getByText(/^requested /i)).toBeTruthy();
    expect(
      view.getByText(
        /this correction changes amount\. no corrected receipt is issued for legacy corrections; corrected receipts are issued only with posted corrections\./i,
      ),
    ).toBeTruthy();
    expect(view.queryAllByRole("radio")).toHaveLength(0);
    expect(view.queryByLabelText("Defer reason")).toBeNull();
  });

  it("omits retired receiptDelivery on approval even when a legacy defer proposal had no defer reason (N4)", async () => {
    const fetchMock = decisionFetchMock({
      receiptOutcome: {
        status: "not_required",
        reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
        snapshotId: null,
        affectedFields: ["amount"],
        requested: null,
        confirmed: null,
      },
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderPanel({
      correctionRequests: [
        makeRequest({
          receiptDeliveryProposal: { choice: "defer", deferReason: null },
        }),
      ],
    });

    const approve = view.getByRole("button", { name: "Approve" });
    expect(approve).toHaveProperty("disabled", false);
    fireEvent.click(approve);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(DECISION_URL);
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toEqual({
      decision: "approve",
      reason: null,
    });
    expect("receiptDelivery" in body).toBe(false);

    const result = await view.findByTestId("correction-decision-result");
    expect(
      within(result).getByText(/correction request approved/i),
    ).toBeTruthy();
    expect(
      within(result).getByText(CORRECTED_RECEIPT_BOUNDARY_MESSAGE),
    ).toBeTruthy();
    expect(
      view.queryByRole("button", { name: /download updated receipt pdf/i }),
    ).toBeNull();
    expect(ownApiDownloadMock).not.toHaveBeenCalled();
  });

  it("requires a decision reason to reject and posts the rejection", async () => {
    const fetchMock = decisionFetchMock(null);
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderPanel();
    fireEvent.click(view.getByRole("button", { name: "Reject" }));

    const reason = view.getByRole("textbox", { name: "Decision reason" });
    expect(reason.getAttribute("aria-invalid")).toBe("true");
    const errorId = reason.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId!)?.textContent).toMatch(
      /a reason is required to reject this correction request/i,
    );

    expect(
      view.getByText(/a reason is required to reject this correction request/i),
    ).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(view.getByLabelText("Decision reason"), {
      target: { value: "Not a valid correction" },
    });
    fireEvent.click(view.getByRole("button", { name: "Reject" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const body = JSON.parse(
      (fetchMock.mock.calls[0]![1] as RequestInit).body as string,
    );
    expect(body).toEqual({
      decision: "reject",
      reason: "Not a valid correction",
    });
    expect("receiptDelivery" in body).toBe(false);
  });

  it("does not render a legacy snapshot PDF download button after approval", async () => {
    const fetchMock = decisionFetchMock({
      receiptOutcome: {
        status: "not_required",
        reason: CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
        snapshotId: null,
        affectedFields: ["amount"],
        requested: null,
        confirmed: null,
      },
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const view = renderPanel();
    fireEvent.click(view.getByRole("button", { name: "Approve" }));

    const result = await view.findByTestId("correction-decision-result");
    expect(
      within(result).getByText(CORRECTED_RECEIPT_BOUNDARY_MESSAGE),
    ).toBeTruthy();
    expect(
      view.queryByRole("button", { name: /download updated receipt pdf/i }),
    ).toBeNull();
    expect(ownApiDownloadMock).not.toHaveBeenCalled();
  });
});
