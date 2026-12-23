// @vitest-environment jsdom
import {
  CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
  NO_STAGED_GIFT_NEXT_STEP,
  NO_STAGED_GIFT_REASON,
} from "@asym/api/admin/contribution-operations/catalog";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  createLocaleFormatters,
  LocaleFormatProvider,
} from "@asym/lib/hooks/use-locale-format";
import {
  cleanup,
  fireEvent,
  render as renderBase,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { readActionBody } from "./contribution-action-answer-fixture";
import { fullContributionDetail } from "./contribution-detail-fixture";
import {
  flushContributionTestDomEffects,
  installContributionTestDom,
  restoreContributionTestDom,
} from "./contribution-test-dom";
import type { ContributionTestDom } from "./contribution-test-dom";
import { buildContributionCrmPostState } from "../../../../../packages/api/src/admin/contribution-operations/crm-post-state";

type ContributionDetailOverlayComponent =
  typeof import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay").ContributionDetailOverlay;

type ContributionDetailSheetComponent =
  typeof import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet").ContributionDetailSheet;

type ContributionsDataModule =
  typeof import("../../../../../apps/admin/app/(app)/contributions/data");

let ContributionDetailOverlay: ContributionDetailOverlayComponent;
let ContributionDetailSheet: ContributionDetailSheetComponent;
let boneyardContributionsFixture: ContributionsDataModule["boneyardContributionsFixture"];
let firstContribution: ContributionsDataModule["boneyardContributionsFixture"][number];

function render(ui: Parameters<typeof renderBase>[0]) {
  return renderBase(ui, { wrapper: QueryProvider });
}

let testDom: ContributionTestDom | undefined;

beforeAll(async () => {
  testDom = installContributionTestDom();

  const [detailOverlayModule, detailSheetModule, dataModule] =
    await Promise.all([
      import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-overlay"),
      import("../../../../../apps/admin/app/(app)/contributions/contribution-detail-sheet"),
      import("../../../../../apps/admin/app/(app)/contributions/data"),
    ]);

  ContributionDetailOverlay = detailOverlayModule.ContributionDetailOverlay;
  ContributionDetailSheet = detailSheetModule.ContributionDetailSheet;
  boneyardContributionsFixture = dataModule.boneyardContributionsFixture;
  const [first] = boneyardContributionsFixture;
  assert.isDefined(first);
  firstContribution = first;
});

afterEach(async () => {
  cleanup();
  getQueryClient().clear();
  await flushContributionTestDomEffects();
});

afterAll(() => {
  restoreContributionTestDom(testDom);
  testDom = undefined;
});

function detailFieldValue(
  view: ReturnType<typeof render>,
  label: string,
): string {
  const term = view.getAllByText(label).find((node) => node.tagName === "DT");

  if (!term) {
    throw new Error(`No detail field labelled ${label}`);
  }

  return term.nextElementSibling?.textContent ?? "";
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("ContributionDetailSheet a11y", () => {
  it("exposes an accessible name on the close button and calls onClose", () => {
    const onClose = vi.fn<() => void>();
    const contribution = firstContribution;

    const view = render(
      <ContributionDetailSheet contribution={contribution} onClose={onClose} />,
    );

    const closeButton = view.getByRole("button", {
      name: /close contribution details/i,
    });

    expect(closeButton).toBeTruthy();

    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("ContributionDetailSheet gift calendar date", () => {
  it.each(["UTC", "America/Los_Angeles", "Asia/Bangkok"])(
    "keeps the gift day when the visitor formats dates in %s",
    (timeZone) => {
      const formatters = createLocaleFormatters(
        { locale: "en-US", timeZone },
        true,
      );

      const contribution = {
        ...firstContribution,
        shared: { ...firstContribution.shared, giftDate: "2026-07-01" },
        date: "2026-07-01",
      };

      const view = render(
        <LocaleFormatProvider value={formatters}>
          <ContributionDetailSheet
            contribution={contribution}
            onClose={vi.fn<() => void>()}
          />
        </LocaleFormatProvider>,
      );

      expect(view.getByText("Wed, Jul 1, 2026")).toBeTruthy();
      expect(view.queryByText("Tue, Jun 30, 2026")).toBeNull();
    },
  );
});

describe("ContributionDetailSheet loading and error states", () => {
  it("explains when the lookup finished without contribution details", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={null}
        isOpen
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(
      view.getByText("Contribution details are unavailable."),
    ).toBeTruthy();
  });

  it("keeps the sheet open while contribution details are loading", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={null}
        isOpen
        isLoading
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(view.getByRole("status").textContent).toMatch(
      /loading contribution details/i,
    );
    expect(
      view.getByRole("button", { name: /close contribution details/i }),
    ).toBeTruthy();
  });

  it("renders inline fetch failures with retry instead of unmounting", () => {
    const onRetry = vi.fn<() => void>();

    const view = render(
      <ContributionDetailSheet
        contribution={null}
        isOpen
        errorMessage="Could not load contribution detail."
        onClose={vi.fn<() => void>()}
        onRetry={onRetry}
      />,
    );

    expect(view.getByText("Could not load contribution detail.")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: /retry/i }));

    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("ContributionDetailSheet stale detail after a failed refresh", () => {
  it("keeps the last loaded gift and says it could not refresh, with retry", () => {
    const onRetry = vi.fn<() => void>();
    const contribution = firstContribution;

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        isOpen
        errorMessage="Could not load contribution detail."
        onClose={vi.fn<() => void>()}
        onRetry={onRetry}
      />,
    );

    const notice = view.getByRole("alert");
    expect(notice.textContent).toMatch(/couldn.t refresh this contribution/i);
    expect(notice.textContent).toMatch(/last loaded details/i);
    fireEvent.click(within(notice).getByRole("button", { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows no stale notice when the detail loaded cleanly", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        isOpen
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(view.queryByText(/couldn.t refresh/i)).toBeNull();
  });
});

describe("ContributionDetailSheet staged gift workflow", () => {
  const noStagedGiftAvailability = [
    {
      actionType: "approve_staged_gift" as const,
      available: false,
      blockedReason: NO_STAGED_GIFT_REASON,
      nextStep: NO_STAGED_GIFT_NEXT_STEP,
      riskLevel: "low" as const,
    },
    {
      actionType: "resend_receipt" as const,
      available: false,
      blockedReason: NO_STAGED_GIFT_REASON,
      nextStep: NO_STAGED_GIFT_NEXT_STEP,
      riskLevel: "low" as const,
    },
  ];

  it("explains why an unstaged gift is read-only without suggesting a duplicate entry", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: null,
      stagedGiftStatus: null,
      receiptSent: false,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={noStagedGiftAvailability}
      />,
    );

    const note = view.getByRole("note");
    expect(note.textContent).toMatch(/no finance review record/i);
    expect(note.textContent).toMatch(/approve it or send a receipt/i);
    expect(note.textContent).toMatch(/the gift record is valid and read-only/i);
    expect(note.textContent).toMatch(/check its payment status/i);
    expect(note.textContent).toMatch(/don't enter the gift again/i);
    expect(note.textContent).not.toMatch(/donation|staged gift|import|create/i);

    expect(view.queryByRole("button", { name: /send receipt/i })).toBeNull();
    expect(view.queryByRole("button", { name: /approve/i })).toBeNull();

    // Financial truth, donor context, and designations still render fully:
    // a missing staged gift never degrades the read-only detail (#258).
    expect(view.getAllByText(/\$250\.00/).length).toBeGreaterThan(0);
    expect(view.getAllByText("Sarah Mitchell").length).toBeGreaterThan(0);
    expect(view.getAllByText(/general fund/i).length).toBeGreaterThan(0);
    expect(view.queryByText(/invalid|missing donation|not found/i)).toBeNull();
  });

  it("shows approval and receipt actions together for a staged gift awaiting review", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged-1",
      stagedGiftStatus: "needs_review" as const,
      receiptSent: false,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[
          {
            actionType: "approve_staged_gift",
            available: true,
            blockedReason: null,
            nextStep: null,
            riskLevel: "low",
          },
          {
            actionType: "resend_receipt",
            available: true,
            blockedReason: null,
            nextStep: null,
            riskLevel: "low",
          },
        ]}
      />,
    );

    const actions = within(view.getByRole("region", { name: "Actions" }));
    expect(actions.getByRole("button", { name: /approve/i })).toBeTruthy();
    expect(actions.getByRole("button", { name: /send receipt/i })).toBeTruthy();
  });
});

describe("ContributionDetailSheet honest presentation", () => {
  it("copies the gift ID when a gift has no transaction ID, and says so", () => {
    const contribution = {
      ...firstContribution,
      transactionId: null,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(
      view.queryByRole("button", { name: "Copy transaction ID" }),
    ).toBeNull();
    expect(view.getByRole("button", { name: "Copy gift ID" })).toBeTruthy();
    // The internal gift id never stands in for a processor reference.
    expect(detailFieldValue(view, "Transaction ID")).toBe("Unavailable");
    expect(view.queryByText(contribution.id)).toBeNull();
  });

  it.each([
    ["failed", "Failed"],
    ["not_sent", "Not sent"],
    ["pending", "Queued"],
    ["sent", "Sent"],
  ] as const)(
    "shows a %s receipt as %s, not a sent/pending boolean",
    (receiptStatus, label) => {
      const base = boneyardContributionsFixture[0];
      assert.isDefined(base);

      const contribution = {
        ...base,
        receiptSent: receiptStatus === "sent",
        shared: { ...base.shared, receiptStatus },
      };

      const view = render(
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn<() => void>()}
        />,
      );

      expect(detailFieldValue(view, "Receipt")).toBe(label);
    },
  );

  describe("a value an unconfirmed write may have changed says it is not confirmed (AL-2674 note 2)", () => {
    function holding(thing: string) {
      return {
        unavailable: true,
        held: (candidate: string) => candidate === thing,
        write: {
          thing,
          incomplete: false,
          message: "The change may have been made.",
        },
        readFailed: false,
        readAgain: vi.fn(),
        afterWriteError: vi.fn(),
      };
    }

    it.each([
      ["resend_receipt", "Receipt"],
      ["approve_staged_gift", "Posting"],
    ])("after an unconfirmed %s, %s", (thing, label) => {
      const contribution = {
        ...firstContribution,
        stagedGiftStatus: "needs_review" as const,
      };

      const view = render(
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn<() => void>()}
          writeHold={holding(thing)}
        />,
      );

      expect(detailFieldValue(view, label)).toBe("Not confirmed");
    });

    it("after an unconfirmed direct amount correction, the amount", () => {
      const view = render(
        <ContributionDetailSheet
          contribution={firstContribution}
          onClose={vi.fn<() => void>()}
          writeHold={holding("amount_correction")}
        />,
      );

      expect(view.baseElement.querySelector("p.text-3xl")?.textContent).toBe(
        "Not confirmed",
      );
    });
  });

  it("translates staged-gift review codes into staff wording", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftReviewReason: "donor_match_missing,allocation_missing",
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(
      view.getByText("No matching donor record, No fund or missionary chosen"),
    ).toBeTruthy();
    expect(view.queryByText(/donor_match_missing/)).toBeNull();
  });

  it("passes a free-text staff review note through unchanged", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftReviewReason: "Check the cheque scan",
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(view.getByText("Check the cheque scan")).toBeTruthy();
  });

  it("names the fund without printing its internal fund id", () => {
    const fundUuid = "a5cbf3d4-5798-4ed6-999f-103e02890c84";

    const contribution = {
      ...firstContribution,
      fundCode: fundUuid,
      fundName: "General Fund",
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(view.getByText("General Fund")).toBeTruthy();
    expect(view.queryByText(fundUuid)).toBeNull();
  });

  it("shows how much of a partially refunded gift went back to the donor", () => {
    const base = boneyardContributionsFixture[0];
    assert.isDefined(base);

    const contribution = {
      ...base,
      shared: { ...base.shared, refundedAmountCents: 5000 },
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(view.getByText("Refunded $50.00")).toBeTruthy();
    view.rerender(
      <ContributionDetailSheet
        contribution={base}
        onClose={vi.fn<() => void>()}
      />,
    );
    expect(view.queryByText(/^Refunded \$/)).toBeNull();
  });
});

describe("ContributionDetailSheet refund entry point", () => {
  const availableRefundEntry = {
    actionType: "refund" as const,
    available: true,
    blockedReason: null,
    nextStep: null,
    riskLevel: "high" as const,
  };

  const blockedRefundEntry = {
    actionType: "refund" as const,
    available: false,
    blockedReason:
      "This gift has no payment provider charge to refund against.",
    nextStep:
      "Offline gifts are corrected through adjustments rather than provider refunds.",
    riskLevel: "high" as const,
  };

  it("enables Refund gift and reports the contribution id when refund is available", () => {
    const onRefund = vi.fn<() => void>();
    const contribution = boneyardContributionsFixture[0];
    assert.isDefined(contribution);

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[availableRefundEntry]}
        onRefund={onRefund}
      />,
    );

    const refundButton = view.getByRole("button", { name: /refund gift/i });
    expect(refundButton).toHaveProperty("disabled", false);

    fireEvent.click(refundButton);
    expect(onRefund).toHaveBeenCalledWith(contribution.id);
  });

  it("renders a blocked refund disabled with the server reason inline", () => {
    const onRefund = vi.fn<() => void>();

    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[blockedRefundEntry]}
        onRefund={onRefund}
      />,
    );

    const refundButton = view.getByRole("button", { name: /refund gift/i });
    expect(refundButton).toHaveProperty("disabled", true);

    expect(
      view.getByText(/no payment provider charge to refund against/i),
    ).toBeTruthy();
    expect(
      view.getByText(/corrected through adjustments rather than provider/i),
    ).toBeTruthy();
    // A blocked action that renders keeps its reason inline beside it.
    const actions = view.getByRole("region", { name: "Actions" });

    const refundReason = within(actions).getByText(
      /no payment provider charge to refund against/i,
    );

    expect(refundReason.closest('[data-slot="collapsible"]')).toBeNull();

    const describedBy = refundButton.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(
      document.querySelector(`[id="${describedBy ?? ""}"]`)?.textContent,
    ).toContain("This gift has no payment provider charge to refund against.");

    fireEvent.click(refundButton);
    expect(onRefund).not.toHaveBeenCalled();
  });

  it("does not make blocked refund focusable while another action is pending", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[blockedRefundEntry]}
        onRefund={vi.fn<() => void>()}
        isActionPending
      />,
    );

    const refundButton = view.getByRole("button", { name: /refund gift/i });
    expect(refundButton).toHaveProperty("disabled", true);
    expect(refundButton.getAttribute("tabindex")).not.toBe("0");
  });

  it("does not make a missing-staged-gift receipt action focusable while another action is pending", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: null,
      receiptSent: false,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        onSendReceipt={vi.fn<() => void>()}
        isActionPending
      />,
    );

    const receiptButton = view.getByRole("button", { name: /send receipt/i });
    expect(receiptButton).toHaveProperty("disabled", true);
    expect(receiptButton.getAttribute("tabindex")).not.toBe("0");
  });

  it("renders no refund affordance without an onRefund handler or refund entry", () => {
    const withoutHandler = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[availableRefundEntry]}
      />,
    );

    expect(
      withoutHandler.queryByRole("button", { name: /refund gift/i }),
    ).toBeNull();
    cleanup();

    const withoutEntry = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[]}
        onRefund={vi.fn<() => void>()}
      />,
    );

    expect(
      withoutEntry.queryByRole("button", { name: /refund gift/i }),
    ).toBeNull();
  });
});

describe("ContributionDetailSheet closed gift whose whole amount went back", () => {
  const closedReason =
    "This gift is closed: its whole amount went back before posting.";

  const closedNextStep =
    "No action is left on it. Its history and holds stay as a record.";

  const closedEntries = (
    ["approve_staged_gift", "resend_receipt", "refund"] as const
  ).map((actionType) => ({
    actionType,
    available: false,
    blockedReason: closedReason,
    nextStep: closedNextStep,
    riskLevel: "high" as const,
  }));

  function firstFixture() {
    const base = boneyardContributionsFixture[0];

    if (!base) {
      throw new Error("The contributions fixture is empty.");
    }

    return base;
  }

  function workflowDot(view: ReturnType<typeof render>) {
    const term = view
      .getAllByText("Posting")
      .find((node) => node.tagName === "DT");

    return term?.nextElementSibling?.querySelector('[aria-hidden="true"]');
  }

  function renderClosed() {
    const base = firstFixture();

    const contribution = {
      ...base,
      status: "completed" as const,
      stagedGiftId: "staged-closed",
      stagedGiftStatus: "voided" as const,
      shared: { ...base.shared, paymentStatus: "reversed" as const },
    };

    return render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={closedEntries}
        onRefund={vi.fn<() => void>()}
      />,
    );
  }

  it("says once why approval, receipt and refund are unavailable, naming all three", () => {
    const view = renderClosed();
    const actions = within(view.getByRole("region", { name: "Actions" }));

    expect(actions.getAllByText(closedReason)).toHaveLength(1);
    expect(actions.getAllByText(closedNextStep)).toHaveLength(1);
    expect(
      actions.getByText(
        "Gift approval and posting · Send receipt · Refund gift",
      ),
    ).toBeTruthy();
    expect(actions.queryByRole("button", { name: /approve/i })).toBeNull();
    expect(actions.queryByRole("button", { name: /send receipt/i })).toBeNull();
  });

  it("describes the disabled Refund button with the closed-gift reason", () => {
    const view = renderClosed();
    const refundButton = view.getByRole("button", { name: /refund gift/i });

    expect(refundButton).toHaveProperty("disabled", true);
    const describedBy = refundButton.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(
      document.querySelector(`[id="${describedBy ?? ""}"]`)?.textContent,
    ).toContain(closedReason);
  });

  it("shows the gift as Reversed with a muted workflow dot", () => {
    const view = renderClosed();

    expect(view.getAllByText("Reversed")).toHaveLength(2);
    expect(detailFieldValue(view, "Posting")).toBe("Reversed");

    const dot = workflowDot(view);

    expect(dot?.className).toContain("bg-muted-foreground");
    expect(dot?.className).not.toContain("bg-warning");
  });

  it("keeps the warning dot for a gift still in review", () => {
    const base = firstFixture();

    const view = render(
      <ContributionDetailSheet
        contribution={{
          ...base,
          stagedGiftId: "staged-open",
          stagedGiftStatus: "needs_review" as const,
        }}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(workflowDot(view)?.className).toContain("bg-warning");
  });
});

describe("ContributionDetailSheet pending action focus", () => {
  const receiptEntry = {
    actionType: "resend_receipt" as const,
    available: true,
    blockedReason: null,
    nextStep: null,
    riskLevel: "low" as const,
  };

  const refundEntry = {
    actionType: "refund" as const,
    available: true,
    blockedReason: null,
    nextStep: null,
    riskLevel: "high" as const,
  };

  it("keeps only the receipt initiator focusable and blocks repeat or peer activation (D-18, AL-2681: a send now also carries no parent and the request key made for the click)", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged-receipt",
      receiptSent: false,
    };

    const onSendReceipt = vi.fn();
    const onRefund = vi.fn();

    const props = {
      contribution,
      onClose: vi.fn(),
      actionAvailability: [receiptEntry, refundEntry],
      onSendReceipt,
      onRefund,
    };

    const view = render(<ContributionDetailSheet {...props} />);
    const receipt = view.getByRole("button", { name: "Send receipt" });
    const refund = view.getByRole("button", { name: "Refund gift" });
    receipt.focus();
    fireEvent.click(receipt);
    expect(onSendReceipt).toHaveBeenCalledExactlyOnceWith(
      "staged-receipt",
      contribution.id,
      undefined,
      expect.stringMatching(UUID_PATTERN),
    );

    view.rerender(
      <ContributionDetailSheet
        {...props}
        isActionPending
        pendingAction={{
          actionType: "resend_receipt",
          contributionId: contribution.id,
          stagedGiftId: "staged-receipt",
        }}
      />,
    );

    expect(document.activeElement).toBe(receipt);
    expect(receipt).toHaveProperty("disabled", false);
    expect(receipt.getAttribute("aria-disabled")).toBe("true");
    expect(refund).toHaveProperty("disabled", true);
    fireEvent.click(receipt);
    fireEvent.click(refund);
    expect(onSendReceipt).toHaveBeenCalledOnce();
    expect(onRefund).not.toHaveBeenCalled();

    view.rerender(<ContributionDetailSheet {...props} />);
    expect(receipt.getAttribute("aria-disabled")).not.toBe("true");
    expect(refund).toHaveProperty("disabled", false);
    fireEvent.click(receipt);
    expect(onSendReceipt).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["bounced", "Bounced"],
    ["complained", "Reported as spam"],
    [
      "unknown",
      "Delivery unknown. Resend is unavailable until the mail provider confirms the outcome.",
    ],
  ])(
    "shows the stored %s outcome and holds an unresolved resend",
    (status, line) => {
      const contribution = {
        ...firstContribution,
        stagedGiftId: "staged-sent",
        receiptSent: true,
      };

      const view = render(
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn<() => void>()}
          actionAvailability={[receiptEntry]}
          onSendReceipt={vi.fn<() => void>()}
          receiptAttempt={{ id: "reviewed", status }}
        />,
      );

      expect(view.getByText(line)).toBeTruthy();
      expect(
        view.getByRole("button", { name: "Resend receipt" }),
      ).toHaveProperty("disabled", status === "unknown");
    },
  );

  it("shows the retired corrected-receipt boundary and disables resend on a legacy corrected gift without snapshot PDF download", () => {
    const send = vi.fn<() => void>();

    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged",
      receiptSent: false,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[receiptEntry]}
        onSendReceipt={send}
        receiptFileVisible
        hasLegacyCorrectionReceipt
        receiptAttempt={{ id: "earlier", status: "failed" }}
      />,
    );

    expect(
      view.getByText(
        "No corrected receipt is issued for legacy corrections; corrected receipts are issued only with posted corrections",
      ),
    ).toBeTruthy();
    expect(
      view.queryByRole("button", { name: /download current receipt pdf/i }),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: /download updated receipt pdf/i }),
    ).toBeNull();
    const resendButton = view.getByRole("button", { name: "Resend receipt" });
    expect(resendButton).toHaveProperty("disabled", true);
    fireEvent.click(resendButton);
    expect(view.queryByRole("alertdialog")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("disables resend for a completed legacy gift with an applied correction and ordinary sent receipt while keeping resend enabled for uncorrected gifts (D-18, AL-2681: the confirmed resend also carries the request key made when its confirmation opened)", async () => {
    const correctedSend = vi.fn<() => void>();

    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged-sent-legacy",
      receiptSent: true,
    };

    const correctedView = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[receiptEntry]}
        onSendReceipt={correctedSend}
        hasLegacyCorrectionReceipt
        receiptAttempt={{ id: "sent-1", status: "sent" }}
      />,
    );

    expect(
      correctedView.getByText(CORRECTED_RECEIPT_BOUNDARY_MESSAGE),
    ).toBeTruthy();

    const disabledResend = correctedView.getByRole("button", {
      name: "Resend receipt",
    });

    expect(disabledResend).toHaveProperty("disabled", true);
    fireEvent.click(disabledResend);
    expect(correctedView.queryByRole("alertdialog")).toBeNull();
    expect(correctedSend).not.toHaveBeenCalled();
    correctedView.unmount();

    const uncorrectedSend = vi.fn<() => void>();

    const uncorrectedView = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[receiptEntry]}
        onSendReceipt={uncorrectedSend}
        hasLegacyCorrectionReceipt={false}
        receiptAttempt={{ id: "sent-1", status: "sent" }}
      />,
    );

    const enabledResend = uncorrectedView.getByRole("button", {
      name: "Resend receipt",
    });

    expect(enabledResend).toHaveProperty("disabled", false);
    fireEvent.click(enabledResend);
    fireEvent.click(
      within(await uncorrectedView.findByRole("alertdialog")).getByRole(
        "button",
        { name: "Resend receipt" },
      ),
    );
    expect(uncorrectedSend).toHaveBeenCalledWith(
      "staged-sent-legacy",
      contribution.id,
      "sent-1",
      expect.stringMatching(UUID_PATTERN),
    );
  });

  it("shows why a re-completed gift with an outstanding corrected receipt is waiting for its current file", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged-recompleted",
      receiptSent: false,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[receiptEntry]}
        onSendReceipt={vi.fn<() => void>()}
        receiptFileVisible
        correctedReceiptPending
      />,
    );

    expect(
      view.getByText("The corrected receipt is waiting for its verified PDF."),
    ).toBeTruthy();
    expect(view.getByRole("button", { name: "Send receipt" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(view.queryByRole("button", { name: "Download PDF" })).toBeNull();
  });

  it("shows a receipt manager the terminal outcome and outstanding corrected PDF without file access", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={{
          ...firstContribution,
          stagedGiftId: "corrected",
          receiptSent: false,
        }}
        onClose={vi.fn<() => void>()}
        receiptAttempt={{
          id: "reissue",
          status: "not_sent",
          refusal: "corrected_receipt_file_unavailable",
        }}
        receiptFileVisible={false}
        correctedReceiptPending
      />,
    );

    expect(view.getByText("Not sent")).toBeTruthy();
    expect(
      view.getByText(
        "The corrected receipt has no verified PDF. No email was sent.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText("The corrected receipt is waiting for its verified PDF."),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: /download/i })).toBeNull();
  });

  it("shows Being reissued in the staff file field and no download for the held file", async () => {
    const prior = globalThis.fetch;
    globalThis.fetch = async () =>
      Response.json({
        state: "pending",
        reason: "awaiting_safe_reissue",
        receiptNumber: 51,
        factsVersion: 2,
      });

    try {
      const view = render(
        <ContributionDetailSheet
          contribution={{
            ...firstContribution,
            id: "receipt-held-51",
          }}
          onClose={vi.fn<() => void>()}
          receiptFileVisible
        />,
      );

      await expect(view.findByText("Being reissued")).resolves.toBeTruthy();
      expect(view.queryByRole("button", { name: "Download PDF" })).toBeNull();
    } finally {
      globalThis.fetch = prior;
    }
  });

  it("hides both send actions when the server refuses receipts for an older gift", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={{
          ...firstContribution,
          stagedGiftId: "80000000-0000-4000-8000-000000000003",
        }}
        actionAvailability={[
          {
            actionType: "resend_receipt",
            available: false,
            blockedReason:
              "Receipts cannot be sent for gifts in the older format.",
            nextStep:
              "Check the gift's receipt history before contacting the donor.",
            riskLevel: "low",
          },
        ]}
        receiptAttempt={{
          id: "80000000-0000-4000-8000-000000000001",
          status: "unknown",
          reconciliation: { kind: "ordinary" },
        }}
        linkedResend={{
          sourceSurface: "contribution_hub",
          onQueued: vi.fn<() => void>(),
        }}
        onSendReceipt={vi.fn<() => void>()}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(view.queryByRole("button", { name: /send receipt/i })).toBeNull();
    expect(
      view.queryByRole("button", { name: "Review linked resend" }),
    ).toBeNull();
  });

  it("requires non-delivery evidence and explicit confirmation for one linked send, and retains its key after a lost response (D-18, AL-2681: the host now hands the sheet its source surface, which the linked send names)", async () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: "80000000-0000-4000-8000-000000000003",
    };

    const parent = "80000000-0000-4000-8000-000000000001";

    const resend = z.looseObject({
      payload: z.looseObject({ currentReceipt: z.unknown().optional() }),
      idempotencyKey: z.string(),
    });

    const calls: z.infer<typeof resend>[] = [];
    const prior = globalThis.fetch;

    const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.body === undefined || init.body === null || init.body === "") {
        return Response.json({});
      }

      calls.push(resend.parse(JSON.parse(z.string().parse(init.body))));

      if (calls.length === 1) {
        throw new Error("network unavailable");
      }

      return Response.json(
        {
          error:
            "The provider evidence does not establish non-delivery for this receipt.",
        },
        { status: 400 },
      );
    });

    globalThis.fetch = request;

    try {
      const view = render(
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn<() => void>()}
          receiptAttempt={{
            id: parent,
            status: "unknown",
            reconciliation: { kind: "ordinary" },
          }}
          linkedResend={{
            sourceSurface: "contribution_hub",
            onQueued: vi.fn<() => void>(),
          }}
        />,
      );

      fireEvent.click(
        view.getByRole("button", { name: "Review linked resend" }),
      );

      const confirm = view.getByRole("button", {
        name: "Authorize one resend",
      });

      expect(confirm).toHaveProperty("disabled", true);
      expect(view.getByText(/one email will go to the donor/i)).toBeTruthy();
      fireEvent.change(
        view.getByLabelText("Provider message ID or submission key"),
        { target: { value: "exact-submission" } },
      );
      expect(confirm).toHaveProperty("disabled", true);
      fireEvent.change(view.getByLabelText("Evidence reference"), {
        target: { value: "case-327" },
      });
      expect(calls).toEqual([]);
      expect(confirm).toHaveProperty("disabled", false);
      fireEvent.click(confirm);
      await view.findByRole("alert");
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      fireEvent.click(confirm);
      await view.findByText(
        "The provider evidence does not establish non-delivery for this receipt.",
      );
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({
        actionType: "resend_receipt",
        sourceSurface: "contribution_hub",
        stagedGiftId: contribution.stagedGiftId,
        payload: {
          resendOf: parent,
        },
        receiptEvidence: {
          kind: "provider_case",
          identifier: "exact-submission",
          reference: "case-327",
        },
      });
      expect(calls[0]?.payload.currentReceipt).toBeUndefined();
      expect(calls[0]?.idempotencyKey).toEqual(
        expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        ),
      );
      expect(calls[1]?.idempotencyKey).toBe(calls[0]?.idempotencyKey);
    } finally {
      globalThis.fetch = prior;
    }
  });

  it("shows a posted corrected delivery's hold without the evidence action", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        receiptAttempt={{
          id: "posted",
          status: "unknown",
          postedFileUnlinked: true,
        }}
      />,
    );

    expect(
      view.queryByRole("button", { name: "Review linked resend" }),
    ).toBeNull();
    expect(
      view.getByText(/no verified file linked to this correction/i),
    ).toBeTruthy();
  });

  it("names a repeat send Resend receipt and confirms before resending (D-18, AL-2681: each opened confirmation makes its own request key, which the resend carries)", async () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged-sent",
      receiptSent: true,
    };

    const onSendReceipt = vi.fn<() => void>();

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        actionAvailability={[receiptEntry]}
        onSendReceipt={onSendReceipt}
        receiptAttempt={{ id: "reviewed", status: "sent" }}
      />,
    );

    expect(view.queryByRole("button", { name: "Send receipt" })).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Resend receipt" }));
    expect(onSendReceipt).not.toHaveBeenCalled();

    const dialog = await view.findByRole("alertdialog");
    expect(within(dialog).getByText("Resend receipt?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onSendReceipt).not.toHaveBeenCalled();
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());

    fireEvent.click(view.getByRole("button", { name: "Resend receipt" }));
    const reopened = await view.findByRole("alertdialog");
    fireEvent.click(
      within(reopened).getByRole("button", { name: "Resend receipt" }),
    );
    expect(onSendReceipt).toHaveBeenCalledExactlyOnceWith(
      "staged-sent",
      contribution.id,
      "reviewed",
      expect.stringMatching(UUID_PATTERN),
    );
  });

  it("keeps readiness-blocked receipt and refund controls natively disabled during another action", () => {
    const onSendReceipt = vi.fn<() => void>();
    const onRefund = vi.fn<() => void>();

    const contribution = {
      ...firstContribution,
      stagedGiftId: null,
      receiptSent: false,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        onSendReceipt={onSendReceipt}
        onRefund={onRefund}
        isActionPending
      />,
    );

    const receipt = view.getByRole("button", { name: "Send receipt" });
    expect(receipt).toHaveProperty("disabled", true);
    fireEvent.click(receipt);
    expect(onSendReceipt).not.toHaveBeenCalled();

    view.rerender(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        onRefund={onRefund}
        actionAvailability={[{ ...refundEntry, available: false }]}
        isActionPending
      />,
    );
    const refund = view.getByRole("button", { name: "Refund gift" });
    expect(refund).toHaveProperty("disabled", true);
    fireEvent.click(refund);
    expect(onRefund).not.toHaveBeenCalled();
  });

  it("does not retain another gift's pending receipt as a focusable action", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged-current",
      receiptSent: false,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        onSendReceipt={vi.fn<() => void>()}
        actionAvailability={[receiptEntry]}
        isActionPending
        pendingAction={{
          actionType: "resend_receipt",
          contributionId: "previous-contribution",
          stagedGiftId: "staged-current",
        }}
      />,
    );

    expect(view.getByRole("button", { name: "Send receipt" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("does not retain a stale staged-gift action on the current contribution", () => {
    const contribution = {
      ...firstContribution,
      stagedGiftId: "staged-current",
      receiptSent: false,
    };

    const onSendReceipt = vi.fn<() => void>();

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        onSendReceipt={onSendReceipt}
        actionAvailability={[receiptEntry]}
        isActionPending
        pendingAction={{
          actionType: "resend_receipt",
          contributionId: contribution.id,
          stagedGiftId: "staged-previous",
        }}
      />,
    );

    const receipt = view.getByRole("button", { name: "Send receipt" });
    expect(receipt).toHaveProperty("disabled", true);
    fireEvent.click(receipt);
    expect(onSendReceipt).not.toHaveBeenCalled();
  });
});

describe("ContributionDetailSheet provider proof", () => {
  it("shows role-gated provider proof with dashboard links when provided", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        providerProof={{
          paymentIntentId: "pi_proof",
          chargeId: "ch_proof",
          refundIds: ["re_1", "re_2"],
          replayContext: null,
          dashboardUrls: {
            paymentIntent: "https://dashboard.stripe.com/payments/pi_proof",
            charge: "https://dashboard.stripe.com/charges/ch_proof",
          },
        }}
      />,
    );

    const proofTrigger = view.getByRole("button", { name: "Provider proof" });
    expect(proofTrigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(proofTrigger);
    expect(proofTrigger.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("pi_proof")).toBeTruthy();
    expect(view.getByText("ch_proof")).toBeTruthy();
    expect(view.getByText("Refund IDs")).toBeTruthy();
    expect(view.getByText("re_1, re_2")).toBeTruthy();
    // Both dashboard links open a new tab and say so to screen readers.
    expect(
      view.getByRole("link", {
        name: /^open payment in stripe\s*\(opens in a new tab\)$/i,
      }),
    ).toBeTruthy();
    expect(
      view.getByRole("link", {
        name: /^open charge in stripe\s*\(opens in a new tab\)$/i,
      }),
    ).toBeTruthy();
  });

  it("renders no provider proof section for unauthorized viewers", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        providerProof={null}
      />,
    );

    expect(view.queryByText("Provider proof")).toBeNull();
    expect(view.queryByText("pi_proof")).toBeNull();
  });
});

describe("ContributionDetailSheet recurring agreement context", () => {
  const linkedAgreement = {
    id: "pledge-1",
    status: "active",
    frequency: "monthly",
    amountCents: 5000,
    currencyCode: "USD",
    fundName: "Monthly Support",
    missionaryName: "John Martinez",
    nextExpectedGiftAt: "2026-07-15T12:00:00.000Z",
    stripeSubscriptionId: "sub_agreement",
    linkedGiftCount: 6,
    lastLinkedGiftAt: "2026-06-15T12:00:00.000Z",
  };

  it("renders the linked agreement card with terms, designation, and gift history", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        recurring={{
          isRecurring: true,
          interval: "month",
          pledgeId: "pledge-1",
          agreement: linkedAgreement,
          providerRecurrenceWithoutAgreement: false,
        }}
      />,
    );

    expect(view.getByText("Recurring giving")).toBeTruthy();
    expect(view.getByText(/\$50\.00 monthly/)).toBeTruthy();
    expect(
      view.getByText(
        /Monthly Support · John Martinez · Active · Next expected/,
      ),
    ).toBeTruthy();
    expect(
      view.getByText(/Gifts under this agreement: 6 · Last gift/),
    ).toBeTruthy();
    expect(
      view.getByText("Subscription reference: sub_agreement"),
    ).toBeTruthy();
    expect(view.queryByText(/Stripe evidence/)).toBeNull();
    expect(
      view.queryByText(/no internal recurring agreement is linked/i),
    ).toBeNull();
    expect(
      view.queryByText("This gift is linked to a recurring agreement."),
    ).toBeNull();
  });

  function renderAgreement(overrides: {
    fundName?: string | null;
    missionaryName?: string | null;
    status?: string | null;
    frequency?: string | null;
    nextExpectedGiftAt?: string | null;
  }) {
    return render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        recurring={{
          isRecurring: true,
          interval: "month",
          pledgeId: "pledge-1",
          agreement: {
            ...linkedAgreement,
            nextExpectedGiftAt: null,
            ...overrides,
          },
          providerRecurrenceWithoutAgreement: false,
        }}
      />,
    );
  }

  it("shows a monthly commitment by its own labels, currency and calendar dates", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        recurring={{
          isRecurring: true,
          interval: null,
          pledgeId: null,
          agreement: {
            ...linkedAgreement,
            status: "stop_pending",
            amountCents: 5000,
            currencyCode: "EUR",
            fundName: "Mission General, Field partner",
            missionaryName: null,
            nextExpectedGiftAt: "2027-01-31",
            stripeSubscriptionId: null,
            linkedGiftCount: 1,
            lastLinkedGiftAt: "2026-12-01",
          },
          providerRecurrenceWithoutAgreement: false,
        }}
      />,
    );

    expect(view.getByText("€50.00 monthly")).toBeTruthy();
    expect(
      view.getByText(
        "Mission General, Field partner · Stop pending · Next expected Jan 31, 2027",
      ),
    ).toBeTruthy();
    expect(
      view.getByText("Gifts under this agreement: 1 · Last gift Dec 1, 2026"),
    ).toBeTruthy();
    expect(view.queryByText(/Subscription reference/)).toBeNull();
  });

  it("never invents a fund for an agreement without one", () => {
    const view = renderAgreement({ fundName: null });

    // The whole line is exactly these values: no invented "General Fund".
    expect(view.getByText("John Martinez · Active")).toBeTruthy();
  });

  it("says the status is unknown instead of inventing active", () => {
    const view = renderAgreement({ status: null });

    expect(
      view.getByText("Monthly Support · John Martinez · Status unknown"),
    ).toBeTruthy();
    expect(view.queryByText(/active/i)).toBeNull();
  });

  it.each([
    ["past_due", "Past due"],
    ["cancelled", "Canceled"],
    ["canceled", "Canceled"],
    ["on_hold", "On hold"],
  ])("labels a stored %s status as %s", (status, label) => {
    const view = renderAgreement({ status });

    expect(
      view.getByText(`Monthly Support · John Martinez · ${label}`),
    ).toBeTruthy();
  });

  it("says when the agreement has no recorded frequency", () => {
    const view = renderAgreement({ frequency: null });

    expect(view.getByText("$50.00 · frequency not recorded")).toBeTruthy();
    expect(view.queryByText(/\$50\.00 recurring/)).toBeNull();
  });

  it("warns about provider-only recurrence without an internal agreement", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        recurring={{
          isRecurring: true,
          interval: "month",
          pledgeId: null,
          agreement: null,
          providerRecurrenceWithoutAgreement: true,
        }}
      />,
    );

    expect(view.getByText("Recurring giving")).toBeTruthy();
    expect(
      view.getByText(/no internal recurring agreement is linked/i),
    ).toBeTruthy();
    expect(
      view.queryByText("This gift is linked to a recurring agreement."),
    ).toBeNull();
    expect(view.queryByText(/Gifts under this agreement/)).toBeNull();
  });

  it("says a monthly gift is linked when its commitment details are not loaded", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        recurring={{
          isRecurring: true,
          interval: null,
          pledgeId: null,
          agreement: null,
          providerRecurrenceWithoutAgreement: false,
        }}
      />,
    );

    expect(view.getByText("Recurring giving")).toBeTruthy();
    expect(
      view.getByText("This gift is linked to a recurring agreement."),
    ).toBeTruthy();
    expect(
      view.queryByText(/no internal recurring agreement is linked/i),
    ).toBeNull();
    expect(view.queryByText(/Gifts under this agreement/)).toBeNull();
  });

  it("renders no recurring section for one-time gifts without recurrence", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        recurring={{
          isRecurring: false,
          interval: null,
          pledgeId: null,
          agreement: null,
          providerRecurrenceWithoutAgreement: false,
        }}
      />,
    );

    expect(view.queryByText("Recurring giving")).toBeNull();
    expect(view.queryByText(/Gifts under this agreement/)).toBeNull();
  });

  it("shows agreement context for a one-time gift linked to a recurring agreement", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        recurring={{
          isRecurring: false,
          interval: null,
          pledgeId: "pledge-1",
          agreement: linkedAgreement,
          providerRecurrenceWithoutAgreement: false,
        }}
      />,
    );

    expect(view.getByText("Recurring giving")).toBeTruthy();
    expect(
      view.getByText(/This gift is linked to a recurring agreement/),
    ).toBeTruthy();
    expect(
      view.getByText(/Gifts under this agreement: 6 · Last gift/),
    ).toBeTruthy();
  });
});

describe("ContributionDetailSheet designation set", () => {
  it("renders every designation line equally with expandable context", () => {
    const contribution = firstContribution;

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        designations={{
          lines: [
            {
              id: "alloc-1",
              amountCents: 10_000,
              currencyCode: "USD",
              fundId: "fund-1",
              fundName: "Clean Water Initiative",
              fundType: "project",
              missionaryId: null,
              missionaryName: null,
              memo: "water project",
              restriction: null,
              correctionState: "none",
            },
            {
              id: "alloc-2",
              amountCents: 15_000,
              currencyCode: "USD",
              fundId: "fund-2",
              fundName: "Martinez Family Support",
              fundType: "missionary",
              missionaryId: "missionary-1",
              missionaryName: "John Martinez",
              memo: null,
              restriction: null,
              correctionState: "none",
            },
          ],
          totalAmountCents: 25_000,
          reconcilesToGiftAmount: true,
          issues: [],
        }}
      />,
    );

    expect(view.getByText("Clean Water Initiative")).toBeTruthy();
    expect(view.getByText("Martinez Family Support")).toBeTruthy();
    expect(view.getByText("$100.00")).toBeTruthy();
    expect(view.getByText("$150.00")).toBeTruthy();
    expect(view.getByText(/water project/i)).toBeTruthy();
    expect(view.getByText("John Martinez")).toBeTruthy();
    expect(view.queryByText(/primary/i)).toBeNull();
  });

  it("offers a disclosure only on designation lines that have context to show", () => {
    const contribution = firstContribution;

    const line = {
      currencyCode: "USD",
      missionaryId: null,
      missionaryName: null,
      memo: null,
      restriction: null,
      correctionState: "none" as const,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        designations={{
          lines: [
            {
              ...line,
              id: "alloc-1",
              amountCents: 10_000,
              fundId: "fund-1",
              fundName: "Disaster Relief Fund",
              fundType: "general",
              memo: "for the flood response",
            },
            {
              ...line,
              id: "alloc-2",
              amountCents: 15_000,
              fundId: "fund-2",
              fundName: "Clean Water Initiative",
              fundType: "project",
            },
          ],
          totalAmountCents: 25_000,
          reconcilesToGiftAmount: true,
          issues: [],
        }}
      />,
    );

    const withContext = view.getByText("Disaster Relief Fund");
    const lineTrigger = withContext.closest("button");
    assert.isNotNull(lineTrigger);
    expect(lineTrigger.getAttribute("aria-expanded")).toBe("false");
    // A line with nothing to expand is a plain row: no toggle for keyboard
    // or screen-reader users to press to no effect.
    const withoutContext = view.getByText("Clean Water Initiative");
    expect(withoutContext.closest("button")).toBeNull();
    expect(withoutContext.closest('[data-slot="collapsible"]')).toBeNull();

    // Both rows share one geometry: fund name, amount and chevron (or its
    // spacer) sit on the first line, never centred against the fund type.
    const plainRow = withoutContext.closest("li")?.firstElementChild;
    assert.exists(plainRow);

    for (const row of [lineTrigger, plainRow]) {
      const classes = row.className.split(" ");
      expect(classes).toContain("items-start");
      expect(classes).not.toContain("items-center");
    }

    const chevron = lineTrigger.querySelector(":scope > svg");
    expect(chevron).not.toBeNull();
    expect(lineTrigger.className.split(" ")).toContain("[&>svg]:mt-0.5");
    // Only some lines open, so the list says what the arrow is for.
    expect(
      view.getByText(
        "Lines with an arrow open who they support and any donor memo or restriction.",
      ),
    ).toBeTruthy();
  });

  it("needs no arrow note when every designation line is plain", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={firstContribution}
        onClose={vi.fn<() => void>()}
        designations={{
          lines: [
            {
              id: "alloc-1",
              amountCents: 10_000,
              currencyCode: "USD",
              fundId: "fund-1",
              fundName: "Disaster Relief Fund",
              fundType: "general",
              missionaryId: null,
              missionaryName: null,
              memo: null,
              restriction: null,
              correctionState: "none",
            },
          ],
          totalAmountCents: 10_000,
          reconcilesToGiftAmount: true,
          issues: [],
        }}
      />,
    );

    expect(view.queryByText(/Lines with an arrow/)).toBeNull();
  });

  it("warns when designation lines do not reconcile to the gift amount", () => {
    const contribution = firstContribution;

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        designations={{
          lines: [
            {
              id: "alloc-1",
              amountCents: 10_000,
              currencyCode: "USD",
              fundId: "fund-1",
              fundName: "Clean Water Initiative",
              fundType: "project",
              missionaryId: null,
              missionaryName: null,
              memo: null,
              restriction: null,
              correctionState: "none",
            },
          ],
          totalAmountCents: 10_000,
          reconcilesToGiftAmount: false,
          issues: [
            "Designation lines total 10000 and do not reconcile to the effective gift amount 25000.",
          ],
        }}
      />,
    );

    expect(view.getByText(/do not reconcile/i)).toBeTruthy();
  });
});

describe("ContributionDetailSheet CRM post state (ADR-CD-012)", () => {
  const contributionWithStagedGift = () => ({
    ...firstContribution,
    stagedGiftId: "staged-1",
    stagedGiftStatus: "posted" as const,
    crmPostStatus: "failed" as const,
  });

  it("renders parent and child post state with per-line errors", async () => {
    const view = render(
      <ContributionDetailSheet
        contribution={contributionWithStagedGift()}
        onClose={vi.fn<() => void>()}
        crmPostState={{
          parent: {
            status: "posted",
            twentyRecordId: "twenty-parent-1",
            lastError: null,
          },
          designationRecords: [
            {
              allocationId: "alloc-1",
              status: "posted",
              twentyRecordId: "twenty-child-1",
              lastError: null,
            },
            {
              allocationId: "alloc-2",
              status: "failed",
              twentyRecordId: null,
              lastError: "Twenty rejected the designation record.",
            },
          ],
          failedScopes: [{ scope: "designation", allocationId: "alloc-2" }],
          adapterLimitation: null,
        }}
      />,
    );

    expect(view.getByText("Historical CRM posting")).toBeTruthy();

    // Scope to the CRM section: the gift's own staged review status also
    // reads "Posted" in the details grid.
    const crmSection = within(
      view.getByRole("region", { name: "Historical CRM posting" }),
    );

    const rows = crmSection.getAllByRole("listitem");
    expect(rows[0]?.textContent).toMatch(/Parent gift record/);
    expect(crmSection.getAllByText("Posted")).toHaveLength(2);
    expect(crmSection.getByText("Failed")).toBeTruthy();
    expect(view.getByText("Designation alloc-2")).toBeTruthy();
    expect(view.getByText(/rejected the designation record/i)).toBeTruthy();

    // Retired record IDs are audit detail: folded away, not on each row.
    expect(rows.some((row) => row.textContent?.includes("twenty-"))).toBe(
      false,
    );

    const trigger = crmSection.getByRole("button", {
      name: "Historical record IDs",
    });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(crmSection.getByText("twenty-parent-1")).toBeTruthy();
    expect(crmSection.getByText("twenty-child-1")).toBeTruthy();
    await expect(
      crmSection.findByRole("button", {
        name: "Copy parent gift record ID",
      }),
    ).resolves.toBeTruthy();
    expect(
      crmSection.getByRole("button", {
        name: "Copy Designation alloc-1 record ID",
      }),
    ).toBeTruthy();
  });

  it("copies a historical record ID and says when the copy fails", async () => {
    const { toast } = await import("sonner");
    const success = vi.spyOn(toast, "success").mockReturnValue("");
    const failure = vi.spyOn(toast, "error").mockReturnValue("");
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("denied"));

    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      const view = render(
        <ContributionDetailSheet
          contribution={contributionWithStagedGift()}
          onClose={vi.fn<() => void>()}
          crmPostState={{
            parent: {
              status: "posted",
              twentyRecordId: "twenty-parent-1",
              lastError: null,
            },
            designationRecords: [],
            failedScopes: [],
            adapterLimitation: null,
          }}
        />,
      );

      fireEvent.click(
        view.getByRole("button", { name: "Historical record IDs" }),
      );

      const copy = await view.findByRole("button", {
        name: "Copy parent gift record ID",
      });

      fireEvent.click(copy);
      await waitFor(() =>
        expect(success).toHaveBeenCalledWith("Record ID copied"),
      );
      expect(writeText).toHaveBeenCalledWith("twenty-parent-1");
      fireEvent.click(copy);
      await waitFor(() =>
        expect(failure).toHaveBeenCalledWith("Could not copy to clipboard"),
      );
    } finally {
      success.mockRestore();
      failure.mockRestore();

      if (clipboard) {
        Object.defineProperty(navigator, "clipboard", clipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });

  it("offers no record ID disclosure when the history has no IDs", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={contributionWithStagedGift()}
        onClose={vi.fn<() => void>()}
        crmPostState={{
          parent: {
            status: "failed",
            twentyRecordId: null,
            lastError: "Timed out while creating the gift record.",
          },
          designationRecords: [],
          failedScopes: [{ scope: "parent" }],
          adapterLimitation: null,
        }}
      />,
    );

    const history = within(
      view.getByRole("region", { name: "Historical CRM posting" }),
    );

    expect(history.getByText(/timed out while creating/i)).toBeTruthy();
    expect(
      history.queryByRole("button", { name: "Historical record IDs" }),
    ).toBeNull();
  });

  it("labels child records with the matching designation fund name", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={contributionWithStagedGift()}
        onClose={vi.fn<() => void>()}
        designations={{
          lines: [
            {
              id: "alloc-2",
              amountCents: 15_000,
              currencyCode: "USD",
              fundId: "fund-2",
              fundName: "Martinez Family Support",
              fundType: "missionary",
              missionaryId: "missionary-1",
              missionaryName: "John Martinez",
              memo: null,
              restriction: null,
              correctionState: "none",
            },
          ],
          totalAmountCents: 15_000,
          reconcilesToGiftAmount: true,
          issues: [],
        }}
        crmPostState={{
          parent: {
            status: "posted",
            twentyRecordId: null,
            lastError: null,
          },
          designationRecords: [
            {
              allocationId: "alloc-2",
              status: "failed",
              twentyRecordId: null,
              lastError: "Twenty rejected the designation record.",
            },
          ],
          failedScopes: [{ scope: "designation", allocationId: "alloc-2" }],
          adapterLimitation: null,
        }}
      />,
    );

    expect(view.getAllByText("Martinez Family Support")).toHaveLength(2);
    expect(view.queryByText("Designation alloc-2")).toBeNull();
  });

  it("surfaces the adapter limitation as an informational note", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={contributionWithStagedGift()}
        onClose={vi.fn<() => void>()}
        crmPostState={{
          parent: {
            status: "posted",
            twentyRecordId: "twenty-parent-1",
            lastError: null,
          },
          designationRecords: [],
          failedScopes: [],
          adapterLimitation:
            "The historical CRM posting record represents this gift as a single parent record and has no child record for each designation line.",
        }}
      />,
    );

    const limitation = view.getByText(/single parent record/i);

    // History, not an alarm: no live alert region, and the limitation sits
    // in the one "CRM posting is retired" note instead of a second callout.
    const history = view.getByRole("region", {
      name: "Historical CRM posting",
    });

    expect(within(history).queryAllByRole("alert")).toHaveLength(0);
    const note = limitation.closest("[data-slot='crm-history-note']");
    assert.isNotNull(note);

    const trigger = within(history).getByRole("button", {
      name: /CRM posting is retired/i,
    });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const disclosure = trigger.closest('[data-slot="collapsible"]');
    expect(disclosure?.contains(limitation)).toBe(true);
    assert.isNotNull(disclosure);
    expect(disclosure.querySelector("details")).toBeNull();
    expect(note.textContent).toContain(
      "CRM posting is retired; posting state is shown for history only.",
    );
    expect(
      history.querySelectorAll("[data-slot='crm-history-note']"),
    ).toHaveLength(1);
  });

  it("keeps the scalar CRM post-status field when no CRM post state is provided", () => {
    const contribution = {
      ...firstContribution,
      crmPostStatus: "not_required" as const,
    };

    const view = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        crmPostState={null}
      />,
    );

    expect(view.queryByText("Historical CRM posting")).toBeNull();
    expect(view.queryByText("Twenty")).toBeNull();
    expect(view.getByText("CRM post status")).toBeTruthy();
    expect(view.getByText("Not required")).toBeTruthy();
  });

  it.each([1, 2])(
    "shows no CRM history for the staging default (designation count %i)",
    (designationLineCount) => {
      const contribution = {
        ...contributionWithStagedGift(),
        crmPostStatus: "not_required" as const,
      };

      const view = render(
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn<() => void>()}
          crmPostState={buildContributionCrmPostState({
            stagedGiftCrmPostStatus: contribution.crmPostStatus,
            stagedGiftTwentyRecordId: null,
            links: [],
            designationLineCount,
          })}
        />,
      );

      expect(view.queryByText("Historical CRM posting")).toBeNull();
      expect(view.queryByText("CRM post status")).toBeNull();
      expect(view.getByText("Posted")).toBeTruthy();
    },
  );

  it("keeps a recorded failure without a section when detailed history is empty", () => {
    const view = render(
      <ContributionDetailSheet
        contribution={contributionWithStagedGift()}
        onClose={vi.fn<() => void>()}
        crmPostState={{
          parent: { status: null, twentyRecordId: null, lastError: null },
          designationRecords: [],
          failedScopes: [],
          adapterLimitation: null,
        }}
      />,
    );

    expect(view.queryByText("Historical CRM posting")).toBeNull();
    expect(view.queryByText("Parent gift record")).toBeNull();
    expect(detailFieldValue(view, "CRM post status")).toBe("Failed");
  });
});

describe("ContributionDetailSheet receipt file field (note 9)", () => {
  const receiptFileTerms = (view: ReturnType<typeof render>) =>
    view.queryAllByText("Receipt file").filter((node) => node.tagName === "DT");

  it("shows the Receipt file field only when the server says the viewer may download receipt files", () => {
    const contribution = firstContribution;

    const hidden = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(receiptFileTerms(hidden)).toHaveLength(0);
    cleanup();

    const shown = render(
      <ContributionDetailSheet
        contribution={contribution}
        onClose={vi.fn<() => void>()}
        receiptFileVisible
      />,
    );

    expect(receiptFileTerms(shown)).toHaveLength(1);
  });

  it("with a ready answer, sits right after Receipt, moves no other field, and offers Download PDF", async () => {
    const contribution = firstContribution;

    const fetchDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "fetch",
    );

    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          state: "ready",
          receiptNumber: 1042,
          factsVersion: 1,
          byteSize: 2048,
        },
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });

    const terms = (view: ReturnType<typeof render>) =>
      [...view.container.ownerDocument.querySelectorAll("dt")].map(
        (node) => node.textContent ?? "",
      );

    try {
      const hidden = render(
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn<() => void>()}
        />,
      );

      const before = terms(hidden);
      cleanup();

      const shown = render(
        <ContributionDetailSheet
          contribution={contribution}
          onClose={vi.fn<() => void>()}
          receiptFileVisible
        />,
      );

      const after = terms(shown);
      expect(after.indexOf("Receipt file")).toBe(after.indexOf("Receipt") + 1);
      expect(after.filter((term) => term !== "Receipt file")).toEqual(before);

      const [term] = receiptFileTerms(shown);
      const field = term?.nextElementSibling;
      assert.instanceOf(field, HTMLElement);
      await expect(
        within(field).findByRole("button", { name: "Download PDF" }),
      ).resolves.toBeTruthy();
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/admin/contributions/${encodeURIComponent(contribution.id)}/receipt-file`,
        expect.anything(),
      );
    } finally {
      if (fetchDescriptor) {
        Object.defineProperty(globalThis, "fetch", fetchDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "fetch");
      }
    }
  });
});

describe("ContributionDetailSheet posted vs retired legacy approval panel", () => {
  it("mounts PostedGiftApprovalPanel when postedChangeIntakeId is set", async () => {
    const giftId = "10000000-0000-4000-8000-000000000501";

    const fetchMock = vi.fn(async () =>
      Response.json({
        giftId,
        currency: "USD",
        imported: false,
        funds: [],
        canRequest: false,
        canRefund: false,
        requests: [],
      }),
    );

    vi.stubGlobal("fetch", fetchMock);

    try {
      const view = render(
        <ContributionDetailSheet
          contribution={firstContribution}
          onClose={vi.fn<() => void>()}
          postedChangeIntakeId={giftId}
        />,
      );

      const region = await view.findByRole("region", {
        name: "Posted gift requests",
      });

      await expect(
        within(region).findByText("No change requests."),
      ).resolves.toBeTruthy();
      expect(view.queryByTestId("correction-approval-panel")).toBeNull();
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/admin/contribution-operations/posted-changes?donationId=${encodeURIComponent(giftId)}`,
        expect.anything(),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders no legacy approval panel and posts nothing when a gift carries only legacy pending requests", async () => {
    const donationId = "10000000-0000-4000-8000-000000000502";
    const base = fullContributionDetail(donationId);

    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        requestId: "req-legacy-only",
        contribution: {
          ...base,
          canReviewPostedChanges: false,
          correctionRequests: [
            {
              id: "10000000-0000-4000-8000-000000000503",
              actionType: "amount_correction",
              status: "pending",
              reason: "Legacy pending request",
              requestedByProfileId: "profile-requester",
              createdAt: "2026-12-01T07:30:00.000Z",
            },
          ],
        },
      }),
    );

    vi.stubGlobal("fetch", fetchMock);

    try {
      const view = render(
        <ContributionDetailOverlay
          donationId={donationId}
          sourceSurface="contribution_hub"
          onClose={vi.fn<() => void>()}
        />,
      );

      await view.findByText("Shell Donor");
      expect(view.queryByTestId("correction-approval-panel")).toBeNull();
      expect(
        view.queryByRole("heading", { name: /correction approvals/i }),
      ).toBeNull();
      expect(
        view.queryByRole("region", { name: "Posted gift requests" }),
      ).toBeNull();
      expect(view.queryByRole("button", { name: /^approve$/i })).toBeNull();
      expect(view.queryByRole("button", { name: /^reject$/i })).toBeNull();
      expect(
        fetchMock.mock.calls.filter(
          ([, init]) => (init?.method ?? "GET") !== "GET",
        ),
      ).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("ContributionDetailSheet current receipt state after money went back (AL-2681)", () => {
  const receiptEntry = {
    actionType: "resend_receipt" as const,
    available: true,
    blockedReason: null,
    nextStep: null,
    riskLevel: "low" as const,
  };

  type ReceiptState = NonNullable<typeof firstContribution.receiptState>;

  function returnedGift(
    receiptState: Pick<
      ReceiptState,
      "state" | "attemptId" | "previouslyAccepted"
    > & { reason?: string },
  ) {
    return {
      ...firstContribution,
      stagedGiftId: "staged-returned",
      receiptSent: true,
      receiptState: {
        factsVersion: 2,
        receiptNumber: 41,
        reason: null,
        attemptedAt: null,
        nextAttemptAt: null,
        ...receiptState,
      },
    };
  }

  it("requires explicit approval for another copy when the last copy is unknown and preserves it on retry", async () => {
    const parent = "80000000-0000-4000-8000-000000000001";
    const requests: ReturnType<typeof readActionBody>[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
      if (init?.body !== undefined && init.body !== null && init.body !== "") {
        requests.push(readActionBody(init));
        throw new Error("Lost response");
      }

      return Response.json({});
    });

    try {
      const view = render(
        <ContributionDetailSheet
          contribution={returnedGift({
            state: "unknown",
            attemptId: parent,
            previouslyAccepted: true,
          })}
          onClose={vi.fn<() => void>()}
          receiptAttempt={{
            id: parent,
            status: "unknown",
            reconciliation: { kind: "ordinary" },
          }}
          linkedResend={{
            sourceSurface: "contribution_hub",
            onQueued: vi.fn<() => void>(),
          }}
        />,
      );

      fireEvent.click(
        view.getByRole("button", { name: "Review linked resend" }),
      );

      const dialog = within(
        view.getByRole("dialog", { name: /authorize one linked resend/i }),
      );

      const submit = dialog.getByRole("button", {
        name: "Authorize one resend",
      });

      fireEvent.change(
        dialog.getByLabelText("Provider message ID or submission key"),
        {
          target: { value: "copy-submission" },
        },
      );
      fireEvent.change(dialog.getByLabelText("Evidence reference"), {
        target: { value: "CASE-729" },
      });
      expect(submit).toHaveProperty("disabled", true);

      const confirm = dialog.getByRole("checkbox", {
        name: /another copy of (?:receipt )?version 2/i,
      });

      expect(confirm.getAttribute("aria-checked")).toBe("false");
      const form = submit.closest("form");
      assert.isNotNull(form);
      fireEvent.submit(form);
      expect(requests).toEqual([]);
      fireEvent.click(confirm);
      expect(submit).toHaveProperty("disabled", false);
      fireEvent.click(submit);
      await dialog.findByRole("alert");
      fireEvent.click(submit);
      await waitFor(() => expect(requests).toHaveLength(2));
      expect(requests[0]?.idempotencyKey).toEqual(
        expect.stringMatching(UUID_PATTERN),
      );
      expect(requests[0]).toMatchObject({
        payload: { resendOf: parent, expectedFactsVersion: 2, copy: true },
        receiptEvidence: {
          kind: "provider_case",
          identifier: "copy-submission",
          reference: "CASE-729",
        },
      });
      expect(requests[1]).toEqual(requests[0]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows a held replacement receipt with its version, says nothing is emailed yet, and sends that version only after the staff member reads what will happen", async () => {
    const send = vi.fn<() => void>();

    const view = render(
      <ContributionDetailSheet
        contribution={returnedGift({ state: "held" })}
        onClose={vi.fn<() => void>()}
        actionAvailability={[receiptEntry]}
        onSendReceipt={send}
        receiptAttempt={{ id: "first-sent", status: "sent" }}
      />,
    );

    expect(detailFieldValue(view, "Receipt")).toContain("Held · v2");
    expect(detailFieldValue(view, "Receipt")).toContain(
      "Receipt #41 version 2 is owed and held. Automatic receipt email is not switched on yet, so nothing is emailed until it is or until you send it.",
    );
    expect(view.queryByRole("button", { name: "Resend receipt" })).toBeNull();

    fireEvent.click(view.getByRole("button", { name: "Send receipt v2" }));

    const dialog = within(await view.findByRole("alertdialog"));

    expect(
      dialog.getByText(
        "Asks the mail service to email version 2 of the receipt to the donor now. If its PDF cannot be attached or the donor’s email is blocked, nothing is sent and the reason shows here.",
      ),
    ).toBeTruthy();
    expect(send).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByRole("button", { name: "Send receipt v2" }));

    expect(send).toHaveBeenCalledExactlyOnceWith(
      "staged-returned",
      firstContribution.id,
      "first-sent",
      expect.stringMatching(UUID_PATTERN),
    );
  });

  it.each([
    ["queued", "Queued · v2"],
    ["sending", "Sending · v2"],
    ["not_due", "Not due"],
  ] as const)(
    "shows a %s receipt as %s and offers no send while nothing more can be asked for",
    (state, label) => {
      const send = vi.fn<() => void>();

      const view = render(
        <ContributionDetailSheet
          contribution={returnedGift({ state })}
          onClose={vi.fn<() => void>()}
          actionAvailability={[receiptEntry]}
          onSendReceipt={send}
          receiptAttempt={{ id: "first-sent", status: "sent" }}
        />,
      );

      expect(detailFieldValue(view, "Receipt")).toContain(label);

      const action = view.getByRole("button", { name: /send receipt/i });

      expect(action).toHaveProperty("disabled", true);
      fireEvent.click(action);
      expect(view.queryByRole("alertdialog")).toBeNull();
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("says why a replacement receipt was withheld and names the version that failed", () => {
    const withheld = render(
      <ContributionDetailSheet
        contribution={returnedGift({
          state: "withheld",
          reason: "contact_blocked",
        })}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(detailFieldValue(withheld, "Receipt")).toContain(
      "Receipt #41 version 2 was not sent because the donor’s email is blocked by their contact preferences or a suppression.",
    );
    withheld.unmount();

    const failed = render(
      <ContributionDetailSheet
        contribution={returnedGift({
          state: "failed",
          reason: "provider_rejected",
        })}
        onClose={vi.fn<() => void>()}
      />,
    );

    expect(detailFieldValue(failed, "Receipt")).toContain("Failed · v2");
    expect(detailFieldValue(failed, "Receipt")).toContain(
      "The email of receipt #41 version 2 failed. Fix the cause, then send it again.",
    );
  });
});
