// @vitest-environment jsdom

import { OPERATION_DEFINITIONS } from "@asym/api/admin/contribution-operations/catalog";
import type { ContributionSourceSurface } from "@asym/api/admin/contribution-operations/types";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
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
import { ContributionOperationShell } from "../../../../../apps/admin/app/(app)/contributions/operation-shell";

const STAGED_GIFT_UPDATED_AT = "2026-06-01T10:00:00.000Z";

function unlinkedGiftDetail(donationId: string) {
  const base = fullContributionDetail(donationId);

  const shared: typeof base.shared = {
    ...base.shared,
    donorId: null,
    donorName: "Anonymous donor",
    receiptStatus: "pending",
  };

  return {
    ...base,
    shared,
    donor: null,
    stagedGift: {
      id: "00000000-0000-4000-8000-0000000005a1",
      status: "needs_review",
      receiptStatus: "pending",
      crmPostStatus: null,
      reviewReason: null,
      twentyRecordId: null,
      updatedAt: STAGED_GIFT_UPDATED_AT,
      holds: [hold("possible_duplicate", STAGED_GIFT_UPDATED_AT)],
    },
    revision: "2026-06-01T10:00:00.000Z#0",
    actionAvailability: [
      {
        actionType: "approve_staged_gift" as const,
        available: false,
        blockedReason:
          "This gift needs a linked donor before it can be posted.",
        nextStep: "Use Link donor first.",
        riskLevel: "medium" as const,
      },
      {
        actionType: "donor_relink" as const,
        available: true,
        blockedReason: null,
        nextStep: null,
        riskLevel: "high" as const,
      },
    ],
  };
}

const hold = (reason: string, resolvedAt: string | null) => ({
  id: `hold-${reason}`,
  reason,
  label: null,
  createdAt: STAGED_GIFT_UPDATED_AT,
  resolvedAt,
  resolutionReason: resolvedAt && "Checked",
});

function crmRow(
  id: string,
  displayName: string,
  lifecycleStatus: string,
  primaryContactLine: string | null = null,
) {
  return {
    id,
    recordType: "individual",
    displayName,
    primaryContactLine,
    lifecycleStatus,
  };
}

type SearchAnswer = ReturnType<typeof crmRow>[];

interface SearchPage {
  rows: SearchAnswer;
  nextCursor: string | null;
  hasMore: boolean;
}

type SearchReply = SearchAnswer | SearchPage | "refused";

function relinkFetch(
  detail: ReturnType<typeof unlinkedGiftDetail>,
  search: (
    term: string,
    after: string | null,
  ) => SearchReply | Promise<SearchReply>,
  result?: Parameters<typeof actionAnswer>[0],
) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith("/api/admin/crm/records")) {
      const params = new URL(url, "http://admin.test").searchParams;
      const reply = await search(params.get("q") ?? "", params.get("after"));

      if (reply === "refused") {
        return Response.json({ error: "CRM search failed." }, { status: 500 });
      }

      return Response.json(
        Array.isArray(reply)
          ? { rows: reply, nextCursor: null, hasMore: false }
          : reply,
      );
    }

    if (url.includes("/actions")) {
      return Response.json(actionAnswer(result ?? { correctionId: "corr-1" }));
    }

    return Response.json({ contribution: detail, requestId: "req-relink" });
  });
}

function renderRelinkShell(
  donationId: string,
  sourceSurface: ContributionSourceSurface = "contribution_hub",
) {
  return render(
    <QueryProvider>
      <ContributionOperationShell
        open
        onClose={vi.fn<() => void>()}
        operation={OPERATION_DEFINITIONS.donor_relink}
        donationId={donationId}
        sourceSurface={sourceSurface}
      />
    </QueryProvider>,
  );
}

async function searchFor(view: ReturnType<typeof render>, term: string) {
  const input = await view.findByLabelText("Find the donor", undefined, {
    timeout: 10_000,
  });

  fireEvent.change(input, { target: { value: term } });
  fireEvent.click(view.getByRole("button", { name: "Search" }));
}

async function donorNotice(view: ReturnType<typeof render>) {
  const notice = (await view.findByText("What the donor will see")).closest(
    '[role="note"]',
  );

  assert.instanceOf(notice, HTMLElement);

  return notice;
}

function submitButton(view: ReturnType<typeof render>) {
  const button = view.getByRole("button", { name: "Link donor" });
  assert.instanceOf(button, HTMLButtonElement);

  return button;
}

function useFetch(fetchMock: ReturnType<typeof relinkFetch>) {
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: fetchMock,
  });
}

describe("Link donor on an unlinked unposted gift (ISM-20)", () => {
  let fetchDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  });

  afterEach(() => {
    cleanup();
    getQueryClient().clear();
    vi.restoreAllMocks();

    if (fetchDescriptor) {
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    }
  });

  it("links the donor staff chose by name, after they confirm the donor and the gift", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d1";
    const detail = unlinkedGiftDetail(donationId);

    const fetchMock = relinkFetch(detail, () => [
      crmRow("donor-7", "Ruth Ames", "active", "ruth@example.org"),
      crmRow("donor-8", "Ruth Archer", "archived", "archer@example.org"),
    ]);

    useFetch(fetchMock);

    const view = renderRelinkShell(donationId);
    await searchFor(view, "  Ruth ");

    const choices = await view.findByRole("radiogroup", {
      name: "Donor to link",
    });

    const searchCall = fetchMock.mock.calls.find(([url]) =>
      url.startsWith("/api/admin/crm/records"),
    );

    assert.isDefined(searchCall);
    expect(
      new URL(searchCall[0], "http://admin.test").searchParams.get("q"),
    ).toBe("Ruth");

    expect(within(choices).getByText("Ruth Ames")).toBeTruthy();
    expect(within(choices).queryByText("Ruth Archer")).toBeNull();
    expect(view.queryByTestId("donor-link-summary")).toBeNull();
    expect(submitButton(view).disabled).toBe(true);

    fireEvent.click(within(choices).getByRole("radio", { name: /Ruth Ames/ }));

    const summary = await view.findByTestId("donor-link-summary");
    expect(summary.textContent).toContain("Ruth Ames");
    expect(summary.textContent).toContain("ruth@example.org");
    expect(summary.textContent).toContain("$250.00");
    expect(summary.textContent).toContain("Clean Water Initiative");

    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Guest checkout gift from Ruth Ames" },
    });
    fireEvent.click(view.getByRole("checkbox"));

    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    fireEvent.click(submitButton(view));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url.includes("/actions")),
      ).toBe(true),
    );

    const actionCall = fetchMock.mock.calls.find(([url]) =>
      url.includes("/actions"),
    );

    assert.isDefined(actionCall);

    const body = readActionBody(actionCall[1]);

    expect(body).toMatchObject({
      actionType: "donor_relink",
      contributionId: donationId,
      stagedGiftId: detail.stagedGift.id,
      sourceSurface: "contribution_hub",
      reason: "Guest checkout gift from Ruth Ames",
      expectedRevision: detail.revision,
      expectedStagedGiftUpdatedAt: STAGED_GIFT_UPDATED_AT,
      payload: { donorId: "donor-7" },
    });
    expect(body.confirmationToken).toBe(body.idempotencyKey);
  });

  it.each([
    [
      "the current server",
      {
        reference: { kind: "correction" as const, id: "corr-1" },
        auditEventId: "corr-1",
        correctionId: "corr-1",
      },
    ],
    [
      "a server that names no kind yet",
      { auditEventId: "corr-1", correctionId: "corr-1" },
    ],
  ])(
    "confirms the link with a correction ID from %s",
    async (_name, result) => {
      const donationId = "00000000-0000-4000-8000-0000000005d2";

      useFetch(
        relinkFetch(
          unlinkedGiftDetail(donationId),
          () => [crmRow("donor-7", "Ruth Ames", "active")],
          result,
        ),
      );

      const view = renderRelinkShell(donationId);
      await searchFor(view, "Ruth");
      fireEvent.click(await view.findByRole("radio", { name: /Ruth Ames/ }));
      await view.findByTestId("donor-link-summary");
      fireEvent.change(view.getByLabelText("Reason"), {
        target: { value: "Guest checkout gift from Ruth Ames" },
      });
      fireEvent.click(view.getByRole("checkbox"));
      await waitFor(() => expect(submitButton(view).disabled).toBe(false));
      fireEvent.click(submitButton(view));

      await expect(
        view.findByText("Correction ID: corr-1"),
      ).resolves.toBeTruthy();
      expect(view.queryByText(/audit event/i)).toBeNull();
    },
  );

  it("says what the donor will see and where the gift was opened, and takes the tick only after a donor is chosen", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005e1";

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), () => [
        crmRow("donor-7", "Ruth Ames", "active"),
        crmRow("donor-9", "Ruth Reyes", "active"),
      ]),
    );

    const view = renderRelinkShell(donationId, "donor_crm_record");
    await searchFor(view, "Ruth");
    const first = await view.findByRole("radio", { name: /Ruth Ames/ });
    const tick = view.getByRole("checkbox");

    expect(tick.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(tick);
    expect(tick.getAttribute("aria-checked")).toBe("false");
    expect(
      view.getByText(
        "Choose a donor to see what they will see. Then you can confirm.",
      ),
    ).toBeTruthy();

    fireEvent.click(first);

    const notice = await donorNotice(view);

    expect(
      [...notice.querySelectorAll("p")].map(({ textContent }) =>
        textContent.replaceAll(/\s+/g, " ").trim(),
      ),
    ).toEqual([
      "This gift then shows in Ruth Ames’s giving history.",
      "Linking sends no receipt. A receipt made when the gift is posted is made out to Ruth Ames.",
      "You opened this gift from the donor’s record.",
    ]);
    expect(tick.getAttribute("aria-describedby")).toBe(
      notice.parentElement?.id,
    );

    fireEvent.click(tick);
    await waitFor(() => expect(tick.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(view.getByRole("radio", { name: /Ruth Reyes/ }));
    await waitFor(() =>
      expect(tick.getAttribute("aria-checked")).toBe("false"),
    );
    expect((await donorNotice(view)).textContent).toContain(
      "This gift then shows in Ruth Reyes’s giving history.",
    );
  });

  it("says that a gift under review shows later, and that it leaves the donor it is linked to now", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005e2";
    const detail = unlinkedGiftDetail(donationId);

    useFetch(
      relinkFetch(
        {
          ...detail,
          shared: { ...detail.shared, donorId: "donor-1" },
          stagedGift: {
            ...detail.stagedGift,
            holds: [hold("name_mismatch", null)],
          },
        },
        () => [crmRow("donor-7", "Ruth Ames", "active")],
      ),
    );

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");
    fireEvent.click(await view.findByRole("radio", { name: /Ruth Ames/ }));

    const notice = await donorNotice(view);

    expect(notice.textContent).toContain(
      "Once its review is finished, this gift shows in Ruth Ames’s giving history.",
    );
    expect(notice.textContent).toContain(
      "It no longer shows in the giving history of the donor it is linked to now.",
    );
    expect(notice.textContent).toContain(
      "You opened this gift from Contributions.",
    );
  });

  it("never picks a donor for staff, even when the search finds only one", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d2";

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), () => [
        crmRow("donor-7", "Ruth Ames", "active"),
      ]),
    );

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");

    const radio = await view.findByRole("radio", { name: /Ruth Ames/ });

    expect(radio.getAttribute("aria-checked")).toBe("false");
    expect(view.queryByTestId("donor-link-summary")).toBeNull();
    expect(submitButton(view).disabled).toBe(true);
  });

  it("drops the chosen donor and the confirmation as soon as the search text changes", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d3";

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), (term) =>
        term === "Ruth"
          ? [crmRow("donor-7", "Ruth Ames", "active")]
          : [crmRow("donor-9", "Mark Reyes", "active")],
      ),
    );

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");

    fireEvent.click(await view.findByRole("radio", { name: /Ruth Ames/ }));
    await view.findByTestId("donor-link-summary");

    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Guest checkout gift" },
    });
    fireEvent.click(view.getByRole("checkbox"));
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));

    fireEvent.change(view.getByLabelText("Find the donor"), {
      target: { value: "Mark" },
    });

    expect(view.queryByTestId("donor-link-summary")).toBeNull();
    expect(view.queryByRole("radio", { name: /Ruth Ames/ })).toBeNull();
    expect(view.getByRole("checkbox").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(submitButton(view).disabled).toBe(true);

    fireEvent.click(view.getByRole("button", { name: "Search" }));

    const mark = await view.findByRole("radio", { name: /Mark Reyes/ });
    expect(mark.getAttribute("aria-checked")).toBe("false");
  });

  it("shows only the latest search's donors when an earlier search answers late", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d4";

    const { promise: ruthAnswer, resolve: answerRuth } =
      Promise.withResolvers<SearchAnswer>();

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), (term) =>
        term === "Ruth"
          ? ruthAnswer
          : [crmRow("donor-9", "Mark Reyes", "active")],
      ),
    );

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");
    await searchFor(view, "Mark");

    await view.findByRole("radio", { name: /Mark Reyes/ });

    answerRuth([crmRow("donor-7", "Ruth Ames", "active")]);

    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(view.queryByRole("radio", { name: /Ruth Ames/ })).toBeNull();
    expect(view.getByRole("radio", { name: /Mark Reyes/ })).toBeTruthy();
  });

  it("runs the donor search on Enter instead of submitting the form", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d5";

    const fetchMock = relinkFetch(unlinkedGiftDetail(donationId), () => [
      crmRow("donor-7", "Ruth Ames", "active"),
    ]);

    useFetch(fetchMock);

    const view = renderRelinkShell(donationId);

    const input = await view.findByLabelText("Find the donor", undefined, {
      timeout: 10_000,
    });

    fireEvent.change(input, { target: { value: "Ruth" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await view.findByRole("radio", { name: /Ruth Ames/ });
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/actions"))).toBe(
      false,
    );
  });

  it("says so when no active donor matches", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d6";

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), () => [
        crmRow("donor-8", "Ruth Archer", "archived"),
      ]),
    );

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");

    await expect(
      view.findByText(/No active donor matches “Ruth”/),
    ).resolves.toBeTruthy();
    expect(view.queryByRole("radio")).toBeNull();
  });

  it("tells staff to choose a donor before Link donor can submit", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d7";

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), () => [
        crmRow("donor-7", "Ruth Ames", "active"),
      ]),
    );

    const view = renderRelinkShell(donationId);

    await expect(
      view.findByText(
        "Choose a donor, add a reason and confirm the change to submit.",
        undefined,
        { timeout: 10_000 },
      ),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Choose the donor to link.")).toBeNull();

    await searchFor(view, "Ruth");
    await view.findByRole("radio", { name: /Ruth Ames/ });

    expect(view.getByText("Choose the donor to link.")).toBeTruthy();
    expect(
      view.getByLabelText("Find the donor").getAttribute("aria-describedby"),
    ).toContain(view.getByText("Choose the donor to link.").id);

    fireEvent.click(view.getByRole("radio", { name: /Ruth Ames/ }));

    await waitFor(() =>
      expect(view.queryByText("Choose the donor to link.")).toBeNull(),
    );
    expect(
      view.getByText("Add a reason and confirm the change to submit."),
    ).toBeTruthy();
  });

  it("pages past a first page of archived donors instead of saying none match", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d8";

    const fetchMock = relinkFetch(
      unlinkedGiftDetail(donationId),
      (_term, after) =>
        after === "cursor-1"
          ? {
              rows: [crmRow("donor-7", "Ruth Ames", "active")],
              nextCursor: null,
              hasMore: false,
            }
          : {
              rows: [
                crmRow("donor-8", "Ruth Archer", "archived"),
                crmRow("donor-9", "Ruth Arden", "Archived"),
              ],
              nextCursor: "cursor-1",
              hasMore: true,
            },
    );

    useFetch(fetchMock);

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");

    await expect(
      view.findByText(/No active donor in the matches so far/),
    ).resolves.toBeTruthy();
    expect(view.queryByText(/No active donor matches/)).toBeNull();
    expect(view.queryByRole("radio")).toBeNull();

    fireEvent.click(view.getByRole("button", { name: "Show more matches" }));

    const ruth = await view.findByRole("radio", { name: /Ruth Ames/ });
    expect(ruth.getAttribute("aria-checked")).toBe("false");
    expect(
      view.queryByRole("button", { name: "Show more matches" }),
    ).toBeNull();

    const pageCalls = fetchMock.mock.calls
      .map(([url]) => new URL(url, "http://admin.test"))
      .filter((url) => url.pathname === "/api/admin/crm/records");

    expect(pageCalls.map((url) => url.searchParams.get("after"))).toEqual([
      null,
      "cursor-1",
    ]);
    expect(pageCalls.every((url) => url.searchParams.get("q") === "Ruth")).toBe(
      true,
    );
  });

  it("offers more matches whenever the server has more, and announces what it found", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005d9";

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), () => ({
        rows: [
          crmRow("donor-7", "Ruth Ames", "active"),
          crmRow("donor-8", "Ruth Archer", "archived"),
        ],
        nextCursor: "cursor-1",
        hasMore: true,
      })),
    );

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");

    await view.findByRole("radio", { name: /Ruth Ames/ });
    expect(
      view.getByRole("button", { name: "Show more matches" }),
    ).toBeTruthy();
    expect(
      view
        .getAllByRole("status")
        .some((node) =>
          (node.textContent ?? "").includes(
            "1 active donor found so far. Archived donors are not listed.",
          ),
        ),
    ).toBe(true);
  });

  it("announces a failed donor search", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005da";

    useFetch(relinkFetch(unlinkedGiftDetail(donationId), () => "refused"));

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");

    await waitFor(
      () =>
        expect(
          view
            .getAllByRole("alert")
            .some((node) => node.textContent?.includes("CRM search failed.")),
        ).toBe(true),
      { timeout: 10_000 },
    );
  });

  it("drops the chosen donor and the confirmation when fresh results no longer list them", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005db";
    let ruthListed = true;

    useFetch(
      relinkFetch(unlinkedGiftDetail(donationId), () =>
        ruthListed
          ? [crmRow("donor-7", "Ruth Ames", "active")]
          : [crmRow("donor-10", "Ruth Avery", "active")],
      ),
    );

    const view = renderRelinkShell(donationId);
    await searchFor(view, "Ruth");

    fireEvent.click(await view.findByRole("radio", { name: /Ruth Ames/ }));
    await view.findByTestId("donor-link-summary");
    fireEvent.change(view.getByLabelText("Reason"), {
      target: { value: "Guest checkout gift" },
    });
    fireEvent.click(view.getByRole("checkbox"));
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));

    ruthListed = false;
    await getQueryClient().refetchQueries({
      queryKey: ["admin", "contribution-operations", "donor-matches"],
    });

    await view.findByRole("radio", { name: /Ruth Avery/ });
    await waitFor(() =>
      expect(view.queryByTestId("donor-link-summary")).toBeNull(),
    );
    expect(view.getByRole("checkbox").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(submitButton(view).disabled).toBe(true);
  });

  it.each([
    { id: "6a1", reason: "ok", accepted: false },
    { id: "6a2", reason: "  ok  ", accepted: false },
    { id: "6a3", reason: "x".repeat(501), accepted: false },
    { id: "6a4", reason: "  Guest checkout gift  ", accepted: true },
    { id: "6a5", reason: "x".repeat(500), accepted: true },
  ])(
    "holds the relink reason to 3 to 500 characters before submit ($id: $accepted)",
    async ({ id, reason, accepted }) => {
      const donationId = `00000000-0000-4000-8000-000000000${id}`;

      useFetch(
        relinkFetch(unlinkedGiftDetail(donationId), () => [
          crmRow("donor-7", "Ruth Ames", "active"),
        ]),
      );

      const view = renderRelinkShell(donationId);
      await searchFor(view, "Ruth");
      fireEvent.click(await view.findByRole("radio", { name: /Ruth Ames/ }));

      const reasonField = view.getByLabelText("Reason");
      fireEvent.change(reasonField, { target: { value: reason } });
      fireEvent.blur(reasonField);
      fireEvent.click(view.getByRole("checkbox"));

      await waitFor(() => expect(submitButton(view).disabled).toBe(!accepted));
      expect(
        view.queryByText("Enter a reason between 3 and 500 characters.") ===
          null,
      ).toBe(accepted);
    },
  );

  it("warns that a monthly payment's next renewal may still need review again (ADR-0215)", async () => {
    const donationId = "00000000-0000-4000-8000-0000000005dc";
    const monthly = unlinkedGiftDetail(donationId);
    monthly.recurring = {
      isRecurring: true,
      interval: "month",
      pledgeId: null,
      agreement: null,
      providerRecurrenceWithoutAgreement: false,
    };

    useFetch(
      relinkFetch(monthly, () => [crmRow("donor-7", "Ruth Ames", "active")]),
    );

    const view = renderRelinkShell(donationId);

    await expect(
      view.findByText(
        "This links only this payment. The next monthly payment may need review again.",
        undefined,
        { timeout: 10_000 },
      ),
    ).resolves.toBeTruthy();
  });
});
