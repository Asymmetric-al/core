// @vitest-environment jsdom

import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GiftHistoryRows } from "../../../../../apps/admin/app/(app)/crm/gift-history-rows";
import {
  buildCrmGiftHistoryRow,
  buildCrmPostedGiftHistoryRow,
} from "../../../../../packages/api/src/admin/crm/detail/gift-history";
import { crmRecordDetailSchema } from "../../../../../packages/database/hooks/crm-record-detail-schema";

import type { BuildCrmGiftHistoryRowInput } from "../../../../../packages/api/src/admin/crm/detail/gift-history";
import type {
  CrmGiftHistoryRow,
  SharedContributionCorrectionState,
} from "@asym/database/types";

const STARTED = "2026-12-22T12:00:00.000Z";

function gift({
  staged = { status: "needs_review", giftDate: null },
  worker = null,
  amount = 5000,
  ...overrides
}: {
  staged?: { status: string; giftDate: string | null };
  worker?: string | null;
  amount?: number;
} & Pick<
  Partial<BuildCrmGiftHistoryRowInput>,
  | "askedForAnonymity"
  | "corrections"
  | "dispute"
  | "isPostedLineBasedGift"
  | "isLineBasedGift"
  | "currentReceipt"
>) {
  return buildCrmGiftHistoryRow({
    donation: {
      id: "gift-1",
      donor_id: "donor-1",
      missionary_id: worker ? "worker-1" : null,
      fund_id: worker ? null : "fund-1",
      amount,
      currency: "usd",
      status: "completed",
      intake_format:
        overrides.isLineBasedGift === false ? "legacy_header" : "line_based",
      gift_date: STARTED,
      refund_amount: 0,
      refunded_at: null,
      created_at: STARTED,
      updated_at: STARTED,
    },
    donor: { id: "donor-1", name: "Ada Giver", email: "ada@example.invalid" },
    fund: worker ? null : { id: "fund-1", name: "General Fund" },
    missionary: worker ? { id: "worker-1", display_name: worker } : null,
    refundBasis: { originalAmountCents: 5000 },
    isLineBasedGift: true,
    stagedGift: {
      id: "staged-1",
      status: staged.status,
      crm_post_status: null,
      gift_date: staged.giftDate,
    },
    ...overrides,
  });
}

function importedGift(
  correctionState: SharedContributionCorrectionState,
  currentCents = 5000,
) {
  const line = { fund_id: "fund-1", missionary_id: null };

  return buildCrmPostedGiftHistoryRow({
    gift: {
      id: "posted-1",
      donation_id: null,
      gift_date: "2024-08-01",
      posted_at: STARTED,
      currency: "usd",
      posted_cents: 5000,
      current_cents: currentCents,
      recorded_outside_asym: true,
      lines: [{ ...line, cents: currentCents }],
    },
    posted: {
      donationId: "posted-1",
      correctionState,
      lineCount: 1,
      lines: [
        {
          ...line,
          donation_id: "posted-1",
          line_number: 1,
          fund_name: "General Fund",
          worker_public_name: null,
          is_fee_cover: false,
          amount: currentCents,
        },
      ],
      correctionCents: 0,
    },
    donor: { id: "donor-1", name: "Ada Giver", email: null },
    funds: new Map(),
    missionaries: new Map(),
  });
}

function rowOf(row: CrmGiftHistoryRow) {
  const view = render(
    <GiftHistoryRows
      giftRows={[row]}
      onOpenGift={vi.fn<() => void>()}
      onPinRowAction={vi.fn<() => void>()}
      onRunOperation={vi.fn<() => void>()}
      tablePreferences={undefined}
      viewSettings={{
        columns: { designation: true, statusLine: true },
        filtersSort: {
          sortField: "giftDate",
          sortDirection: "desc",
          paymentStatus: "all",
          issue: "all",
        },
      }}
    />,
  );

  return within(view.getByRole("listitem"));
}

const describedBy = (button: HTMLElement) =>
  (button.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" | ");

const POSTED = { status: "posted", giftDate: "2026-12-21" };

afterEach(() => {
  cleanup();
});

describe("AL-2671 FR-68, FR-77, FR-116: a gift's state in CRM gift history", () => {
  it("a paid gift under review says Needs review, no date yet and no receipt due yet (red: a plain received gift)", () => {
    const row = rowOf(gift({}));

    expect(row.getByText("Needs review")).toBeTruthy();
    expect(row.getByText("No gift date yet")).toBeTruthy();
    expect(row.getByText("Started Dec 22, 2026")).toBeTruthy();
    expect(row.getByText("Receipt not yet due")).toBeTruthy();
    expect(row.queryByText(/queued/i)).toBeNull();

    expect(
      describedBy(row.getByRole("button", { name: /^Open gift detail/ })),
    ).toMatch(/Needs review.*No gift date yet.*Started Dec 22, 2026/);
  });

  it("a gift that is ready to post says so under its own date", () => {
    const row = rowOf(
      gift({ staged: { status: "ready_to_post", giftDate: "2026-12-22" } }),
    );

    expect(row.getByText("Ready to post")).toBeTruthy();
    expect(row.getByText("Dec 22, 2026")).toBeTruthy();
    expect(row.queryByText("No gift date yet")).toBeNull();
  });

  it("marks missing anonymity evidence on linked and imported gifts", () => {
    const linked = gift({ staged: POSTED, isPostedLineBasedGift: true });
    const imported = importedGift("none");

    expect(linked.isAnonymous).toBeUndefined();
    expect(imported.isAnonymous).toBeUndefined();
    expect(rowOf(linked).getByText("Anonymity unknown")).toBeTruthy();
  });

  it("distinguishes a known public gift from an old reply missing the flag", () => {
    const posted = gift({
      staged: POSTED,
      isPostedLineBasedGift: true,
      askedForAnonymity: false,
    });

    expect(posted.isAnonymous).toBe(false);
    expect(rowOf(posted).queryByText("Anonymity unknown")).toBeNull();
  });

  it("shows the anonymity request beside the amount and describes it when opening the gift", () => {
    const posted = gift({ staged: POSTED, isPostedLineBasedGift: true });
    const row = rowOf({ ...posted, isAnonymous: true });
    const words = "Asked to be anonymous";

    expect(row.getByText(words)).toBeTruthy();
    expect(
      describedBy(row.getByRole("button", { name: /^Open gift detail/ })),
    ).toContain(words);
  });

  it("marks an anonymous import without requiring a detail button", () => {
    const row = rowOf({ ...importedGift("none"), isAnonymous: true });

    expect(row.getByText("Asked to be anonymous")).toBeTruthy();
  });

  it("a posted gift needs no payment badge, and a posted gift that lost everything reads Reversed with no receipt due", () => {
    const posted = rowOf(gift({ staged: POSTED, isPostedLineBasedGift: true }));

    expect(posted.queryByText("Asked to be anonymous")).toBeNull();
    expect(posted.queryByText("Needs review")).toBeNull();
    expect(posted.queryByText("Completed")).toBeNull();
    cleanup();

    const lost = rowOf(
      gift({
        staged: POSTED,
        isPostedLineBasedGift: true,
        amount: 0,
        currentReceipt: {
          receiptStatus: "not_sent",
          delivery: {
            state: "not_due",
            factsVersion: 2,
            receiptNumber: 1,
            attemptedAt: null,
            reason: null,
            nextAttemptAt: null,
          },
        },
      }),
    );

    expect(lost.getByText("Reversed")).toBeTruthy();
    expect(lost.getByText("Receipt not due")).toBeTruthy();
  });

  it("a dispute is named with its amount, and read with the gift", () => {
    const row = rowOf(
      gift({
        staged: POSTED,
        isPostedLineBasedGift: true,
        dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
      }),
    );

    expect(row.getByText("Dispute open · $40.00 held")).toBeTruthy();
    expect(
      describedBy(row.getByRole("button", { name: /^Open gift detail/ })),
    ).toContain("Dispute open · $40.00 held");
  });

  it("what a dispute takes above the gift is read with the gift", () => {
    const row = rowOf(
      gift({
        staged: POSTED,
        isPostedLineBasedGift: true,
        dispute: {
          state: "lost",
          amountCents: 6300,
          disputedCents: 10_300,
          currencyCode: "USD",
        },
      }),
    );

    expect(
      describedBy(row.getByRole("button", { name: /^Open gift detail/ })),
    ).toContain(
      "$103.00 disputed, $63.00 of it from this gift. The remaining $40.00 exceeded the gift balance when each dispute was lost.",
    );
  });

  it.each([
    { state: "pending" as const, words: "Correction pending" },
    { state: "applied" as const, words: "Correction applied" },
  ])(
    "an online and an imported gift both print $words, as Contributions names it",
    ({ state, words }) => {
      const online = rowOf(
        gift({
          staged: POSTED,
          isPostedLineBasedGift: true,
          corrections: [{ status: state }],
        }),
      );

      expect(online.getByText(words)).toBeTruthy();
      expect(
        describedBy(online.getByRole("button", { name: /^Open gift detail/ })),
      ).toContain(words);
      cleanup();

      const imported = rowOf(importedGift(state));

      expect(imported.getByText(words)).toBeTruthy();
      expect(imported.getByText("Recorded outside Asym")).toBeTruthy();
    },
  );

  it("a gift nobody corrected, or whose waiting request the reader may not see, names no correction", () => {
    const online = rowOf(gift({ staged: POSTED, isPostedLineBasedGift: true }));

    expect(online.queryByText(/correction/i)).toBeNull();
    cleanup();

    expect(rowOf(importedGift("none")).queryByText(/correction/i)).toBeNull();
  });

  it("a voided imported gift keeps Voided beside its applied correction", () => {
    const row = rowOf(importedGift("applied", 0));

    expect(row.getByText("Voided")).toBeTruthy();
    expect(row.getByText("Correction applied")).toBeTruthy();
  });

  it("an unposted gift for a worker whose name is withheld still shows only the public alias", () => {
    const row = rowOf(gift({ worker: "Field Worker 12" }));

    expect(row.getByText("Field Worker 12")).toBeTruthy();
    expect(row.getByText("Needs review")).toBeTruthy();
  });

  it.each([
    ["failed", "Receipt failed"],
    ["unknown", "Receipt delivery unknown"],
    ["queued", "Receipt queued"],
  ] as const)(
    "flags a %s resend while preserving the earlier accepted delivery",
    (state, text) => {
      const entry = gift({
        staged: POSTED,
        isPostedLineBasedGift: true,
        currentReceipt: {
          receiptStatus: "sent",
          delivery: {
            state,
            factsVersion: 2,
            receiptNumber: 1,
            previouslyAccepted: state === "queued" ? undefined : true,
            attemptedAt: STARTED,
            reason: null,
            nextAttemptAt: null,
          },
        },
      });

      expect(entry.shared.receiptStatus).toBe("sent");
      expect(entry.receiptStatus).toBe("sent");
      const label = rowOf(entry).getByText(text);
      expect(label.closest('[data-slot="badge"]')).not.toBeNull();
    },
  );

  it("a gift in the older format has its date and says that the state of its receipt is unavailable", () => {
    const row = rowOf(gift({ isLineBasedGift: false }));

    expect(row.queryByText("Needs review")).toBeNull();
    expect(row.queryByText("No gift date yet")).toBeNull();
    expect(row.getByText("Dec 22, 2026")).toBeTruthy();
    expect(row.getByText("Receipt unavailable")).toBeTruthy();
    expect(row.queryByText(/queued|not due|sent/i)).toBeNull();
  });

  it("the browser's answer check keeps every new fact", () => {
    const row = gift({
      dispute: { state: "open", amountCents: 4000, currencyCode: "USD" },
    });

    const answer = {
      donor: {
        id: "donor-1",
        name: "Ada Giver",
        title: null,
        email: null,
        phone: null,
        primaryOrganization: null,
        location: null,
        status: null,
        kind: null,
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
      giftHistory: [row],
      giftHistoryTruncated: false,
      timeline: [
        {
          id: "gift:gift-1",
          kind: "gift",
          occurredAt: STARTED,
          dateKind: "started",
          title: "Gift waiting for review",
          description: "General Fund",
          amountCents: 5000,
          currencyCode: "USD",
          paymentStatus: "pending",
          source: "platform",
          visibility: "standard",
        },
      ],
      timelineActivityTruncated: false,
      timelineCommunicationTruncated: false,
      duplicateWarnings: [],
      support: {
        lifetimeGivingCents: 0,
        lastGiftAt: null,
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

    const parsed = crmRecordDetailSchema.parse(answer);

    expect(parsed.giftHistory[0]).toEqual(row);
    expect(
      crmRecordDetailSchema.safeParse({
        ...answer,
        giftHistory: [{ ...row, isAnonymous: "no" }],
      }).success,
    ).toBe(false);
    expect(
      crmRecordDetailSchema.safeParse({
        ...answer,
        giftHistory: [{ ...row, receiptDisplayStatus: "invalid" }],
      }).success,
    ).toBe(false);
    expect(parsed.timeline[0]?.dateKind).toBe("started");
    expect(parsed).not.toHaveProperty("duplicateWarningsTruncated");
    expect(
      crmRecordDetailSchema.parse({
        ...answer,
        duplicateWarningsTruncated: true,
      }).duplicateWarningsTruncated,
    ).toBe(true);
    expect(
      crmRecordDetailSchema.safeParse({
        ...answer,
        duplicateWarningsTruncated: "yes",
      }).success,
    ).toBe(false);
    expect(
      crmRecordDetailSchema.safeParse({
        ...answer,
        giftHistory: [
          { ...row, shared: { ...row.shared, postingState: "somewhere" } },
        ],
      }).success,
    ).toBe(false);
  });
});
