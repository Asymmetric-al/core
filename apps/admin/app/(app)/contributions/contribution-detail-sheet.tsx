"use client";

import {
  CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
  contributionActionName,
  NO_STAGED_GIFT_NEXT_STEP,
  NO_STAGED_GIFT_REASON,
  receiptDeliveryIsResolved,
} from "@asym/api/admin/contribution-operations/catalog";
import {
  formatSharedContributionAmount,
  receiptDeliveryAction,
  receiptDeliveryCoarseStatus,
  receiptDeliveryLabel,
  receiptDeliveryMessage,
  resolveSharedDesignationLabel,
  sharedGiftDateText,
  sharedReceiptDisplay,
  sharedReviewReasonLabel,
} from "@asym/api/admin/contribution-shared";
import type { ReceiptDeliveryActionCopy } from "@asym/api/admin/contribution-shared";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { getInitials } from "@asym/lib/utils";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Copy,
  ExternalLink,
  Info,
  Receipt,
  RefreshCcw,
  TriangleAlert,
  Undo2,
  UserRoundPlus,
  X,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";

import {
  ContributionDisputeState,
  ContributionReceiptStatus,
  ContributionStatusBadge,
  RecordedOutsideAsymBadge,
} from "./contribution-status";
import { formatPaymentMethod } from "./data";
import { GiftDeductibilityPanel } from "./gift-deductibility-panel";
import { GiftHoldsPanel } from "./gift-holds-panel";
import type { GiftHoldView } from "./gift-holds-panel";
import {
  ASKED_TO_BE_ANONYMOUS,
  contributionAskedForAnonymity,
  effectiveContributionStatus,
} from "./hub-model";
import { PostedGiftApprovalPanel } from "./posted-gift-approval-panel";
import {
  ReceiptFileField,
  LinkedReceiptResendForm,
} from "./receipt-file-field";
import { heldWriteTitle } from "./unknown-outcome-title";

import type { Contribution, GiftWriteHold } from "./types";
import type {
  ContributionActionAvailability,
  ContributionProviderProof,
  ContributionSourceSurface,
} from "@asym/api/admin/contribution-operations";
import type {
  ContributionDesignationFundType,
  ContributionDesignationLine,
  ContributionDesignationSet,
} from "@asym/database/types";
import type { ReactNode } from "react";

import { RESTRICTION_CLASS_LABELS } from "@/features/mission-control/components/organization-fund-shortcuts";
import {
  NOT_CONFIRMED,
  UnconfirmedWriteAlert,
} from "@/features/mission-control/unconfirmed-write-alert";
import { runDetached } from "@/lib/detached";

/* ------------------------------------------------------------------ */
/*  Staged gift review labels                                          */
/* ------------------------------------------------------------------ */

const STAGED_GIFT_STATUS_LABELS: Record<
  NonNullable<Contribution["stagedGiftStatus"]>,
  string
> = {
  received: "Received",
  needs_review: "Needs review",
  ready_to_post: "Ready to post",
  posted: "Posted",
  failed: "Failed",
  refunded: "Refunded",
  voided: "Reversed",
};

function stagedGiftDotColor(status: Contribution["stagedGiftStatus"]) {
  if (status === "posted") {
    return "bg-success";
  }

  if (status === "failed") {
    return "bg-destructive";
  }

  if (status === "refunded" || status === "voided") {
    return "bg-muted-foreground";
  }

  return "bg-warning";
}

/* ------------------------------------------------------------------ */
/*  Recurring agreement labels                                         */
/* ------------------------------------------------------------------ */

const AGREEMENT_STATUS_LABELS = new Map<string, string>([
  ["active", "Active"],
  ["pending", "Pending"],
  ["paused", "Paused"],
  ["past_due", "Past due"],
  ["canceled", "Canceled"],
  ["cancelled", "Canceled"],
  ["completed", "Completed"],
]);

function agreementStatusLabel(status: string | null): string {
  if (!status) {
    return "Status unknown";
  }

  const known = AGREEMENT_STATUS_LABELS.get(status.toLowerCase());

  if (known) {
    return known;
  }

  // Unrecognized stored values still read as words, never snake_case.
  const words = status.replaceAll(/[_-]+/g, " ").trim().toLowerCase();

  return words.charAt(0).toUpperCase() + words.slice(1);
}

/* ------------------------------------------------------------------ */
/*  Layout parts                                                        */
/* ------------------------------------------------------------------ */

function StatusDot({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("size-2 shrink-0 rounded-full", className)}
    />
  );
}

/**
 * One titled section of the sheet. Sections share a hairline divider and a
 * heading level so screen-reader users can jump between them.
 */
function SheetSection({
  title,
  children,
  action,
}: {
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t pt-6"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-medium text-foreground">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function DetailField({
  label,
  children,
  mono = false,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  mono?: boolean;
  wide?: boolean;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", wide && "col-span-2")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "text-sm wrap-anywhere text-foreground",
          mono && "font-mono text-xs break-all",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Sheet                                                               */
/* ------------------------------------------------------------------ */

interface ContributionDetailSheetProps {
  contribution: Contribution | null;
  onClose: () => void;
  isOpen?: boolean;
  isLoading?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
  onApproveStagedGift?: (stagedGiftId: string, contributionId: string) => void;
  onLinkDonor?: (contributionId: string) => void;
  onSendReceipt?: (
    stagedGiftId: string,
    contributionId: string,
    resendOf: string | undefined,
    requestKey: string,
  ) => void;
  linkedResend?: {
    sourceSurface: ContributionSourceSurface;
    onQueued: (contributionId: string, since: string) => void;
  };
  sourceSurface?: ContributionSourceSurface;
  hasLegacyCorrectionReceipt?: boolean;
  receiptAttempt?: {
    reconciliation?: { kind: "ordinary" };
    postedFileUnlinked?: boolean;
    id: string;
    status: string;
    refusal?:
      | "corrected_receipt_file_unavailable"
      | "receipt_delivery_requires_review";
  } | null;
  /**
   * Opens the shared refund operation shell for this gift (issue #265).
   * The affordance only renders when server availability includes a refund
   * entry; a present-but-blocked entry renders disabled with the server's
   * blocked reason inline.
   */
  onRefund?: (contributionId: string) => void;
  isActionPending?: boolean;
  pendingAction?: ContributionDetailPendingAction | null;
  /**
   * Server-computed action availability (ADR-CD-017 / ADR-CD-018). When
   * provided it is the authority for which workflow actions render; the
   * legacy client-side gating below only applies when it is absent.
   */
  actionAvailability?: ContributionActionAvailability[];
  /**
   * The gift's complete designation set (ADR-CD-008 / ADR-CD-011). Lines
   * render equally — compact rows with expandable per-line context.
   */
  designations?: ContributionDesignationSet;
  /**
   * Role-gated provider proof (ADR-CD-014). Null/undefined for staff
   * without provider access — the section then never renders.
   */
  providerProof?: ContributionProviderProof | null;
  /** Recurring agreement context (ADR-CD-007). */
  recurring?: {
    isRecurring: boolean;
    interval: string | null;
    pledgeId: string | null;
    agreement: {
      id: string;
      status: string | null;
      frequency: string | null;
      amountCents: number;
      currencyCode: string;
      fundName: string | null;
      missionaryName: string | null;
      nextExpectedGiftAt: string | null;
      stripeSubscriptionId: string | null;
      linkedGiftCount: number;
      lastLinkedGiftAt: string | null;
    } | null;
    providerRecurrenceWithoutAgreement: boolean;
  };
  postedChangeIntakeId?: string | null;
  postedOnly?: boolean;
  deductibilityIntakeId?: string | null;
  detailRevision?: string | null;
  receiptFileVisible?: boolean;
  correctedReceiptPending?: boolean;
  writeHold?: GiftWriteHold;
  giftHolds?: readonly GiftHoldView[];
  canResolveGiftHolds?: boolean;
}

export type ContributionDetailPendingAction =
  | {
      actionType: "approve_staged_gift";
      contributionId: string;
      stagedGiftId: string;
    }
  | {
      actionType: "resend_receipt";
      contributionId: string;
      stagedGiftId: string;
    };

const FUND_TYPE_LABELS: Record<ContributionDesignationFundType, string> = {
  missionary: "Missionary fund",
  project: "Project fund",
  campaign: "Campaign",
  general: "General fund",
};

function ContributionDetailSheetFrame({
  children,
  donorDisplayName,
  onClose,
  open,
}: {
  children: ReactNode;
  donorDisplayName: string;
  onClose: () => void;
  open: boolean;
}) {
  // Open on the content rather than the close button, so the first thing a
  // pointer user sees is the gift (not a focus ring) and Tab still reaches
  // every action in order.
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <SheetContent
        showCloseButton={false}
        initialFocus={contentRef}
        className="w-full sm:max-w-xl"
      >
        <div className="@container/gift-sheet flex min-h-0 flex-1 flex-col text-left">
          <div className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b px-4 @max-2xs/gift-sheet:gap-1 @max-2xs/gift-sheet:px-2 sm:px-6">
            <SheetTitle className="text-base">
              <span className="wrap-anywhere">Contribution details</span>
            </SheetTitle>
            <SheetDescription className="sr-only">
              Contribution details for {donorDisplayName}, including donor,
              receipt, staged gift, and payment information.
            </SheetDescription>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onClose}
              aria-label="Close contribution details"
            >
              <X aria-hidden="true" />
            </Button>
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <div ref={contentRef} tabIndex={-1} className="outline-none">
              {children}
            </div>
          </ScrollArea>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ContributionDetailLoadingState() {
  return (
    <div className="flex flex-col gap-6 p-4 sm:p-6">
      <p role="status" aria-live="polite" className="sr-only">
        Loading contribution details...
      </p>
      <div aria-hidden="true" className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-full" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-52" />
        </div>
      </div>
      <Skeleton aria-hidden="true" className="h-28 w-full rounded-xl" />
      <div aria-hidden="true" className="grid grid-cols-2 gap-x-6 gap-y-4">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex flex-col gap-1.5">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-4 w-28" />
          </div>
        ))}
      </div>
    </div>
  );
}

function ContributionDetailErrorState({
  errorMessage,
  onRetry,
}: {
  errorMessage: string;
  onRetry?: () => void;
}) {
  return (
    <div className="p-4 sm:p-6">
      <Alert variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>Couldn&apos;t load this contribution</AlertTitle>
        <AlertDescription>
          <p>{errorMessage}</p>
          {onRetry && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={onRetry}
            >
              <RefreshCcw aria-hidden="true" />
              Retry
            </Button>
          )}
        </AlertDescription>
      </Alert>
    </div>
  );
}

/**
 * A refresh that fails after the gift already loaded (for example right after
 * an action) keeps the last loaded details on screen, and says so.
 */
function ContributionDetailStaleNotice({ onRetry }: { onRetry?: () => void }) {
  return (
    <Alert variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Couldn&apos;t refresh this contribution</AlertTitle>
      <AlertDescription>
        <p>Showing the last loaded details, which may be out of date.</p>
        {onRetry && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-2"
            onClick={onRetry}
          >
            <RefreshCcw aria-hidden="true" />
            Retry
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

function resolveDonorDisplayName(contribution: Contribution | null): string {
  if (!contribution) {
    return "selected contribution";
  }

  if (contribution.giverWithheld) {
    return "Anonymous";
  }

  return contribution.donorName ?? "Unknown";
}

/**
 * One disclosure for the sheet, on the shared Base UI Collapsible: a real
 * button that reports aria-expanded, a chevron that turns when open, and a
 * panel kept in the page (hidden until found) so find-in-page still reaches
 * the folded detail.
 */
function DetailDisclosure({
  trigger,
  framed = false,
  triggerClassName,
  children,
}: {
  trigger: ReactNode;
  /** Draws the bordered panel used for standalone disclosures. */
  framed?: boolean;
  triggerClassName?: string;
  children: ReactNode;
}) {
  return (
    <div className={framed ? "rounded-lg border" : undefined}>
      <Collapsible>
        <CollapsibleTrigger
          render={
            <button
              type="button"
              className={cn(
                "flex w-full cursor-pointer items-center rounded-lg text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50",
                triggerClassName,
              )}
            >
              {trigger}
              <ChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground transition-transform in-data-panel-open:rotate-90"
              />
            </button>
          }
        />
        <CollapsibleContent hiddenUntilFound>{children}</CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function designationLineLabel(line: ContributionDesignationLine): string {
  return resolveSharedDesignationLabel({ ...line, lineCount: 1 });
}

function designationLineType(line: ContributionDesignationLine): string | null {
  if (line.fundId === null) {
    return null;
  }

  return line.restrictionClass
    ? `${RESTRICTION_CLASS_LABELS[line.restrictionClass]} fund`
    : FUND_TYPE_LABELS[line.fundType];
}

function designationLineSupports(
  line: ContributionDesignationLine,
): string | null {
  return line.fundId === null ? null : line.missionaryName;
}

function designationLineHasContext(line: ContributionDesignationLine) {
  return Boolean(
    line.memo || line.restriction || designationLineSupports(line),
  );
}

/** Only some lines open, so an arrow on one row and not the next needs a word. */
function hasMixedLineContext(lines: ContributionDesignationLine[]) {
  const withContext = lines.filter(designationLineHasContext).length;

  return withContext > 0 && withContext < lines.length;
}

function workflowActionTabIndex(
  isActionPending: boolean,
  isInitiator: boolean,
) {
  return isActionPending && !isInitiator ? -1 : undefined;
}

interface UnconfirmedFigures {
  status: boolean;
  refunded: boolean;
  amount: boolean;
  receipt: boolean;
  importReview: boolean;
}

function ContributionDonorSummary({
  donorAvatar,
  resolvedDonorDisplayName,
  giverWithheld,
  donorEmail,
  contribution,
  unconfirmed,
}: {
  donorAvatar: Contribution["donorAvatar"];
  resolvedDonorDisplayName: string;
  giverWithheld: Contribution["giverWithheld"];
  donorEmail: Contribution["donorEmail"];
  contribution: Contribution;
  unconfirmed: UnconfirmedFigures;
}) {
  let refundedLine: ReactNode = null;

  if (unconfirmed.refunded) {
    refundedLine = (
      <p className="text-sm text-muted-foreground">Refunded: {NOT_CONFIRMED}</p>
    );
  } else if (contribution.shared.refundedAmountCents > 0) {
    refundedLine = (
      <p className="text-sm text-muted-foreground tabular-nums">
        Refunded{" "}
        {formatSharedContributionAmount(
          contribution.shared.refundedAmountCents,
          contribution.shared.currencyCode,
        )}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Avatar aria-hidden="true" className="size-10">
          {!giverWithheld && donorAvatar ? (
            <AvatarImage src={donorAvatar} alt="" />
          ) : null}
          <AvatarFallback>
            {giverWithheld ? "?" : getInitials(resolvedDonorDisplayName)}
          </AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-col">
          <h3 className="text-base font-semibold wrap-anywhere text-foreground">
            {giverWithheld ? "Anonymous donor" : resolvedDonorDisplayName}
          </h3>
          {contributionAskedForAnonymity(contribution) ? (
            <Badge variant="outline">{ASKED_TO_BE_ANONYMOUS}</Badge>
          ) : null}
          {!giverWithheld && donorEmail && (
            <p className="text-sm wrap-anywhere text-muted-foreground">
              {donorEmail}
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 rounded-xl border bg-muted/30 p-4 @max-2xs/gift-sheet:px-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">Amount</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {unconfirmed.status ? (
              <Badge variant="outline">{NOT_CONFIRMED}</Badge>
            ) : (
              <>
                <ContributionStatusBadge
                  status={effectiveContributionStatus(contribution)}
                />
                <ContributionDisputeState shared={contribution.shared} />
              </>
            )}
            <RecordedOutsideAsymBadge
              shown={contribution.shared.recordedOutsideAsym}
            />
            <Badge variant="outline">{contribution.type}</Badge>
          </div>
        </div>
        <p className="text-3xl font-semibold tracking-tight wrap-anywhere text-foreground tabular-nums">
          {unconfirmed.amount
            ? NOT_CONFIRMED
            : formatSharedContributionAmount(
                contribution.shared.amountCents,
                contribution.shared.currencyCode,
              )}
        </p>
        {refundedLine}
      </div>
    </div>
  );
}

const RECEIPT_ATTEMPT_LABELS = new Map<string, string>([
  ["sent", "Accepted by the mail provider"],
  ["bounced", "Bounced"],
  ["complained", "Reported as spam"],
  [
    "unknown",
    "Delivery unknown. Resend is unavailable until the mail provider confirms the outcome.",
  ],
  ["failed", "Delivery failed"],
  ["not_sent", "Not sent"],
  ["suppressed", "Blocked by contact preferences or suppression"],
  ["submitting", "Awaiting a provider answer"],
  ["pending", "Waiting to be sent"],
]);

function ReceiptStatusField({ contribution }: { contribution: Contribution }) {
  if (!contribution.receiptState) {
    return (
      <ContributionReceiptStatus
        {...sharedReceiptDisplay(contribution.shared, null)}
      />
    );
  }

  return (
    <span className="flex flex-col gap-1">
      <ContributionReceiptStatus
        status={receiptDeliveryCoarseStatus(contribution.receiptState.state)}
        label={receiptDeliveryLabel(contribution.receiptState)}
      />
      <span className="text-sm text-muted-foreground">
        {receiptDeliveryMessage(contribution.receiptState)}
      </span>
    </span>
  );
}

function ContributionDetailsGrid({
  correctedReceiptPending,
  receiptAttempt,
  formatDate,
  contribution,
  designations,
  receiptFileVisible,
  hasLegacyCorrectionReceipt,
  unconfirmed,
}: {
  formatDate: ReturnType<typeof useLocaleFormat>["formatDate"];
  contribution: Contribution;
  designations: ContributionDetailSheetProps["designations"];
  receiptFileVisible: boolean;
  hasLegacyCorrectionReceipt: boolean;
  receiptAttempt: ContributionDetailSheetProps["receiptAttempt"];
  correctedReceiptPending: boolean;
  unconfirmed: UnconfirmedFigures;
}) {
  const { date, started } = sharedGiftDateText(
    contribution.shared,
    (giftDate) =>
      formatDate(giftDate, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
  );

  return (
    <SheetSection title="Details">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
        <DetailField label="Date">
          <span className="block">{date}</span>
          {started ? (
            <span className="block text-muted-foreground">{started}</span>
          ) : null}
        </DetailField>

        <DetailField label="Payment method">
          {formatPaymentMethod(contribution.paymentMethod)}
        </DetailField>

        <DetailField label="Source">{contribution.source}</DetailField>

        {!designations && (
          // `fundCode` carries the fund's UUID in live data; the name is the
          // staff-facing identity, so no internal id renders under it.
          <DetailField label="Fund">{contribution.fundName}</DetailField>
        )}

        <DetailField label="Receipt">
          {unconfirmed.receipt ? (
            NOT_CONFIRMED
          ) : (
            <ReceiptStatusField contribution={contribution} />
          )}
        </DetailField>

        {hasLegacyCorrectionReceipt && !unconfirmed.receipt && (
          <DetailField label="Corrected receipt">
            {CORRECTED_RECEIPT_BOUNDARY_MESSAGE}
          </DetailField>
        )}

        {receiptAttempt && !unconfirmed.receipt && (
          <DetailField label="Email delivery">
            {RECEIPT_ATTEMPT_LABELS.get(receiptAttempt.status) ??
              "Review this delivery before sending again."}
            {receiptAttempt.refusal && (
              <span role="status" className="flex items-center gap-1">
                <Info aria-hidden className="size-4" />
                {receiptAttempt.refusal === "corrected_receipt_file_unavailable"
                  ? "The corrected receipt has no verified PDF. No email was sent."
                  : "A receipt manager must review the previous delivery before another copy can be sent."}
              </span>
            )}
          </DetailField>
        )}

        {(receiptFileVisible ||
          (correctedReceiptPending &&
            !unconfirmed.receipt &&
            receiptAttempt?.status === "not_sent")) && (
          <DetailField label="Receipt file">
            {correctedReceiptPending ? (
              "The corrected receipt is waiting for its verified PDF."
            ) : (
              <ReceiptFileField contributionId={contribution.id} />
            )}
          </DetailField>
        )}

        {contribution.stagedGiftStatus && (
          <DetailField label="Posting">
            {unconfirmed.importReview ? (
              NOT_CONFIRMED
            ) : (
              <span className="flex items-center gap-2">
                <StatusDot
                  className={stagedGiftDotColor(contribution.stagedGiftStatus)}
                />
                {STAGED_GIFT_STATUS_LABELS[contribution.stagedGiftStatus] ??
                  contribution.stagedGiftStatus}
              </span>
            )}
          </DetailField>
        )}

        {contribution.missionaryName && (
          <DetailField label="Missionary">
            {contribution.missionaryName}
          </DetailField>
        )}

        <DetailField label="Transaction ID" mono wide>
          {contribution.transactionId ?? "Unavailable"}
        </DetailField>
      </dl>
    </SheetSection>
  );
}

function ContributionDesignationsSection({
  designations,
}: {
  designations: ContributionDetailSheetProps["designations"];
}) {
  return (
    designations && (
      <SheetSection title="Designations">
        {!designations.reconcilesToGiftAmount && (
          <Alert>
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              Designation lines do not reconcile to the gift amount. Review the
              designation set before relying on these allocations.
            </AlertDescription>
          </Alert>
        )}
        <ul className="flex flex-col divide-y rounded-lg border">
          {designations.lines.map((line) => {
            const hasContext = designationLineHasContext(line);
            const lineType = designationLineType(line);
            const supports = designationLineSupports(line);

            const lineSummary = (
              <span className="flex min-w-0 flex-1 gap-3 @max-xs/gift-sheet:flex-col @max-xs/gift-sheet:gap-1">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-medium wrap-anywhere text-foreground">
                    {designationLineLabel(line)}
                  </span>
                  {lineType ? (
                    <span className="text-xs wrap-anywhere text-muted-foreground">
                      {lineType}
                    </span>
                  ) : null}
                </span>
                <span className="max-w-full shrink-0 text-sm font-medium wrap-anywhere text-foreground tabular-nums">
                  {formatSharedContributionAmount(
                    line.amountCents,
                    line.currencyCode,
                  )}
                </span>
              </span>
            );

            // Only lines with context to reveal are disclosures; a line with
            // nothing to expand is a plain row, so keyboard and screen-reader
            // users never meet a toggle that opens nothing.
            return (
              <li key={line.id}>
                {hasContext ? (
                  <DetailDisclosure
                    triggerClassName="items-start gap-3 px-3 py-2.5 [&>svg]:mt-0.5"
                    trigger={lineSummary}
                  >
                    <div className="flex flex-col gap-1 border-t bg-muted/30 px-3 py-2.5">
                      {supports && (
                        <p className="text-xs text-muted-foreground">
                          Supports{" "}
                          <span className="font-medium text-foreground">
                            {supports}
                          </span>
                        </p>
                      )}
                      {line.memo && (
                        <p className="text-xs text-muted-foreground">
                          Donor memo: “{line.memo}”
                        </p>
                      )}
                      {line.restriction && (
                        <p className="text-xs text-muted-foreground">
                          Restriction: {line.restriction}
                        </p>
                      )}
                    </div>
                  </DetailDisclosure>
                ) : (
                  // Same row geometry as a summary, with the chevron's width
                  // kept so amounts stay aligned down the list.
                  <div className="flex items-start gap-3 px-3 py-2.5">
                    {lineSummary}
                    <span aria-hidden="true" className="size-4 shrink-0" />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {hasMixedLineContext(designations.lines) ? (
          <p className="text-xs text-muted-foreground">
            Lines with an arrow open who they support and any donor memo or
            restriction.
          </p>
        ) : null}
      </SheetSection>
    )
  );
}

function ContributionNotesSection({
  contribution,
}: {
  contribution: Contribution;
}) {
  return (
    <>
      {contribution.notes && (
        <SheetSection title="Notes">
          <p className="rounded-lg border bg-muted/30 p-3 text-sm text-foreground">
            {contribution.notes}
          </p>
        </SheetSection>
      )}

      {contribution.stagedGiftReviewReason && (
        <SheetSection title="Review reason">
          <Alert>
            <Info aria-hidden="true" />
            <AlertDescription>
              {sharedReviewReasonLabel(contribution.stagedGiftReviewReason)}
            </AlertDescription>
          </Alert>
        </SheetSection>
      )}
    </>
  );
}

/**
 * Groups blocked-action reasons that say the same thing, so staff read each
 * reason once.
 */
function groupBlockedEntries(entries: ContributionActionAvailability[]) {
  const groups = new Map<
    string,
    {
      actionTypes: ContributionActionAvailability["actionType"][];
      names: string[];
      reason: string;
      nextStep: string | null;
    }
  >();

  for (const entry of entries) {
    const key = `${entry.blockedReason}\u0000${entry.nextStep ?? ""}`;
    const existing = groups.get(key);
    const name = contributionActionName(entry.actionType);

    if (existing) {
      existing.actionTypes.push(entry.actionType);
      existing.names.push(name);
    } else {
      groups.set(key, {
        actionTypes: [entry.actionType],
        names: [name],
        reason: entry.blockedReason ?? "",
        nextStep: entry.nextStep ?? null,
      });
    }
  }

  return [...groups.entries()].map(([key, group]) => ({ key, ...group }));
}

function ReceiptAction({
  alreadySent,
  copy,
  disabled,
  isActionPending,
  receiptActionPending,
  onSend,
}: {
  alreadySent: boolean;
  copy: ReceiptDeliveryActionCopy | null;
  disabled: boolean;
  isActionPending: boolean;
  receiptActionPending: boolean;
  onSend: (requestKey: string) => void;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [requestKey, setRequestKey] = useState("");

  const label =
    copy?.label ?? (alreadySent ? "Resend receipt" : "Send receipt");

  const confirms = copy ? !copy.blocked : alreadySent;

  return (
    <>
      <Button
        focusableWhenDisabled={receiptActionPending}
        variant="outline"
        size="sm"
        disabled={disabled}
        tabIndex={workflowActionTabIndex(isActionPending, receiptActionPending)}
        onClick={() => {
          if (!confirms) {
            onSend(crypto.randomUUID());

            return;
          }

          setRequestKey(crypto.randomUUID());
          setConfirmOpen(true);
        }}
      >
        <Receipt aria-hidden="true" />
        {label}
      </Button>
      {confirms ? (
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{label}?</AlertDialogTitle>
              <AlertDialogDescription>
                {copy?.description ??
                  "Send the current receipt to the donor’s current email address?"}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={disabled}
                onClick={() => onSend(requestKey)}
              >
                {label}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}

function ContributionActionsSection({
  correctedReceiptPending,
  hasLegacyCorrectionReceipt,
  missingStagedGiftWorkflow,
  handleCopyTxn,
  canSendReceipt,
  receiptAttempt,
  detailRevision,
  receiptActionPending,
  stagedGiftId,
  isActionPending,
  held,
  onSendReceipt,
  linkedResend,
  contribution,
  canApproveGift,
  approveActionPending,
  onApproveStagedGift,
  showRefundAction,
  canRefund,
  onRefund,
  showLinkDonorAction,
  canLinkDonor,
  onLinkDonor,
  visibleBlockedEntries,
}: {
  missingStagedGiftWorkflow: boolean;
  handleCopyTxn: () => Promise<void>;
  canSendReceipt: boolean;
  detailRevision?: string | null;
  receiptAttempt: ContributionDetailSheetProps["receiptAttempt"];
  correctedReceiptPending: boolean;
  hasLegacyCorrectionReceipt: boolean;
  receiptActionPending: boolean;
  stagedGiftId: Contribution["stagedGiftId"];
  isActionPending: boolean;
  held: (thing: string) => boolean;
  onSendReceipt: ContributionDetailSheetProps["onSendReceipt"];
  linkedResend: ContributionDetailSheetProps["linkedResend"];
  contribution: Contribution;
  canApproveGift: boolean;
  approveActionPending: boolean;
  onApproveStagedGift: ContributionDetailSheetProps["onApproveStagedGift"];
  showRefundAction: boolean;
  canRefund: boolean;
  onRefund: ContributionDetailSheetProps["onRefund"];
  showLinkDonorAction: boolean;
  canLinkDonor: boolean;
  onLinkDonor: ContributionDetailSheetProps["onLinkDonor"];
  visibleBlockedEntries: ContributionActionAvailability[];
}) {
  const blockedGroups = groupBlockedEntries(visibleBlockedEntries);
  const blockedReasonIdBase = useId();
  const blockedReasonId = (index: number) => `${blockedReasonIdBase}-${index}`;

  const refundReasonIndex = blockedGroups.findIndex((group) =>
    group.actionTypes.includes("refund"),
  );

  const refundDescribedBy =
    !canRefund && refundReasonIndex !== -1
      ? blockedReasonId(refundReasonIndex)
      : undefined;

  const receiptUnavailable = isActionPending || held("resend_receipt");

  const receiptCopy = contribution.receiptState
    ? receiptDeliveryAction(contribution.receiptState)
    : null;

  const approveUnavailable = isActionPending || held("approve_staged_gift");
  const refundUnavailable = isActionPending || held("refund");
  const linkDonorUnavailable = isActionPending || held("donor_relink");

  return (
    <SheetSection title="Actions">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => runDetached(handleCopyTxn())}
        >
          <Copy aria-hidden="true" />
          {contribution.transactionId ? "Copy transaction ID" : "Copy gift ID"}
        </Button>
        {receiptAttempt?.postedFileUnlinked && (
          <span
            role="status"
            className="inline-flex items-center gap-1 text-muted-foreground"
          >
            <Info aria-hidden className="size-4" />
            There is no verified file linked to this correction. A linked email
            resend is unavailable.
          </span>
        )}
        {stagedGiftId && receiptAttempt?.reconciliation && linkedResend && (
          <LinkedReceiptResendForm
            key={`${receiptAttempt.id}/${contribution.receiptState?.factsVersion}/${contribution.receiptState?.previouslyAccepted}`}
            parentId={receiptAttempt.id}
            expectedFactsVersion={contribution.receiptState?.factsVersion}
            previouslyAccepted={contribution.receiptState?.previouslyAccepted}
            previousVersion={
              contribution.receiptState?.reason ===
              "previous_receipt_unresolved"
            }
            contributionId={contribution.id}
            stagedGiftId={stagedGiftId}
            revision={detailRevision}
            sourceSurface={linkedResend.sourceSurface}
            onQueued={() =>
              linkedResend.onQueued(contribution.id, receiptAttempt.id)
            }
            disabled={receiptUnavailable}
          />
        )}
        {canSendReceipt && (
          <ReceiptAction
            key={`${contribution.id}/${contribution.receiptState?.factsVersion}/${receiptAttempt?.id}/${contribution.receiptState?.state}/${receiptCopy?.sendsCopy}`}
            alreadySent={Boolean(receiptAttempt) || contribution.receiptSent}
            copy={receiptCopy}
            disabled={
              !stagedGiftId ||
              receiptUnavailable ||
              Boolean(receiptCopy?.blocked) ||
              Boolean(
                contribution.receiptState &&
                ((contribution.receiptState.factsVersion ?? 0) <= 0 ||
                  (receiptCopy?.sendsCopy && !receiptAttempt)),
              ) ||
              correctedReceiptPending ||
              hasLegacyCorrectionReceipt ||
              Boolean(
                receiptAttempt &&
                !receiptDeliveryIsResolved(receiptAttempt.status),
              )
            }
            isActionPending={receiptUnavailable}
            receiptActionPending={receiptActionPending}
            onSend={(requestKey) => {
              if (stagedGiftId) {
                onSendReceipt?.(
                  stagedGiftId,
                  contribution.id,
                  receiptAttempt?.id,
                  requestKey,
                );
              }
            }}
          />
        )}
        {showLinkDonorAction && (
          <Button
            variant="outline"
            disabled={!canLinkDonor || linkDonorUnavailable}
            tabIndex={linkDonorUnavailable ? -1 : undefined}
            onClick={() => onLinkDonor?.(contribution.id)}
          >
            <UserRoundPlus aria-hidden="true" />
            Link donor
          </Button>
        )}
        {canApproveGift && stagedGiftId && (
          <AlertDialog
            key={`${contribution.id}/${stagedGiftId}/${detailRevision}`}
          >
            <AlertDialogTrigger
              disabled={approveUnavailable}
              render={
                <Button
                  focusableWhenDisabled={approveActionPending}
                  variant="outline"
                  tabIndex={workflowActionTabIndex(
                    approveUnavailable,
                    approveActionPending,
                  )}
                >
                  <CheckCircle2 aria-hidden="true" />
                  Approve and post
                </Button>
              }
            />
            <AlertDialogContent scrollable>
              <AlertDialogHeader>
                <AlertDialogTitle>Approve and post this gift?</AlertDialogTitle>
                <AlertDialogDescription>
                  Gift from{" "}
                  <span className="wrap-anywhere">
                    {resolveDonorDisplayName(contribution)}
                  </span>{" "}
                  ·{" "}
                  {held("amount_correction")
                    ? "Amount not confirmed"
                    : formatSharedContributionAmount(
                        contribution.shared.amountCents,
                        contribution.shared.currencyCode,
                      )}
                  <br />
                  Posting adds this gift to the contribution ledger. Eligible
                  gifts receive a receipt number.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  disabled={approveUnavailable}
                  onClick={() =>
                    onApproveStagedGift?.(stagedGiftId, contribution.id)
                  }
                >
                  Approve and post
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        {showRefundAction && (
          <Button
            variant="outline"
            disabled={!canRefund || refundUnavailable}
            aria-describedby={refundDescribedBy}
            tabIndex={refundUnavailable ? -1 : undefined}
            onClick={() => onRefund?.(contribution.id)}
          >
            <Undo2 aria-hidden="true" />
            Refund gift
          </Button>
        )}
      </div>

      {missingStagedGiftWorkflow && (
        <div
          role="note"
          className="flex gap-2 rounded-lg border bg-muted/30 p-3"
        >
          <Info
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          />
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground">
              {NO_STAGED_GIFT_REASON}
            </p>
            <p className="text-xs text-muted-foreground">
              {NO_STAGED_GIFT_NEXT_STEP}
            </p>
          </div>
        </div>
      )}

      {blockedGroups.length > 0 && (
        <ul className="flex flex-col gap-2">
          {blockedGroups.map((group, index) => (
            <li
              key={group.key}
              id={blockedReasonId(index)}
              className="flex gap-2 rounded-lg border bg-muted/30 p-3"
            >
              <Info
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              />
              <div className="flex min-w-0 flex-col gap-1 text-xs">
                <p className="font-medium text-foreground">
                  {group.names.join(" · ")}
                </p>
                <p className="text-muted-foreground">{group.reason}</p>
                {group.nextStep ? (
                  <p className="text-muted-foreground">{group.nextStep}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </SheetSection>
  );
}

function ContributionRecurringSection({
  recurring,
  showRecurringSection,
  isOneTimeGiftWithAgreement,
  formatDate,
}: {
  recurring: ContributionDetailSheetProps["recurring"];
  showRecurringSection: boolean;
  isOneTimeGiftWithAgreement: boolean;
  formatDate: ReturnType<typeof useLocaleFormat>["formatDate"];
}) {
  return (
    recurring &&
    showRecurringSection && (
      <SheetSection title="Recurring giving">
        {(isOneTimeGiftWithAgreement ||
          (!recurring.providerRecurrenceWithoutAgreement &&
            !recurring.agreement)) && (
          <p className="text-sm text-muted-foreground">
            This gift is linked to a recurring agreement.
          </p>
        )}
        {recurring.providerRecurrenceWithoutAgreement && (
          <Alert>
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              The payment provider reports this gift as recurring, but no
              internal recurring agreement is linked. Review and link the
              recurring agreement to close this reconciliation gap.
            </AlertDescription>
          </Alert>
        )}
        {recurring.agreement && (
          <div className="flex flex-col gap-1 rounded-lg border p-3">
            <p className="text-sm font-medium text-foreground tabular-nums">
              {formatSharedContributionAmount(
                recurring.agreement.amountCents,
                recurring.agreement.currencyCode,
              )}{" "}
              {recurring.agreement.frequency ?? "· frequency not recorded"}
            </p>
            <p className="text-xs text-muted-foreground">
              {[
                recurring.agreement.fundName,
                recurring.agreement.missionaryName,
                agreementStatusLabel(recurring.agreement.status),
              ]
                .filter(Boolean)
                .join(" · ")}
              {recurring.agreement.nextExpectedGiftAt
                ? ` · Next expected ${formatDate(
                    recurring.agreement.nextExpectedGiftAt.slice(0, 10),
                    {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    },
                  )}`
                : null}
            </p>
            <p className="text-xs text-muted-foreground">
              Gifts under this agreement: {recurring.agreement.linkedGiftCount}
              {recurring.agreement.lastLinkedGiftAt
                ? ` · Last gift ${formatDate(
                    recurring.agreement.lastLinkedGiftAt,
                    {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    },
                  )}`
                : null}
            </p>
            {recurring.agreement.stripeSubscriptionId && (
              <p className="font-mono text-xs break-all text-muted-foreground">
                Subscription reference:{" "}
                {recurring.agreement.stripeSubscriptionId}
              </p>
            )}
          </div>
        )}
      </SheetSection>
    )
  );
}

function ContributionProviderSection({
  providerProof,
}: {
  providerProof: ContributionDetailSheetProps["providerProof"];
}) {
  return (
    providerProof && (
      <section className="border-t pt-6">
        <DetailDisclosure
          framed
          triggerClassName="gap-2 px-3 py-2.5 text-sm font-medium text-foreground"
          trigger={<span className="min-w-0 flex-1">Provider proof</span>}
        >
          <div className="flex flex-col gap-3 border-t p-3">
            <dl className="flex flex-col gap-3">
              <DetailField label="Payment intent" mono>
                {providerProof.paymentIntentId ?? "—"}
              </DetailField>
              <DetailField label="Charge" mono>
                {providerProof.chargeId ?? "—"}
              </DetailField>
              {providerProof.refundIds.length > 0 && (
                <DetailField label="Refund IDs" mono>
                  {providerProof.refundIds.join(", ")}
                </DetailField>
              )}
            </dl>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {providerProof.dashboardUrls.paymentIntent && (
                <a
                  href={providerProof.dashboardUrls.paymentIntent}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline underline-offset-2"
                >
                  Open payment in Stripe
                  <span className="sr-only"> (opens in a new tab)</span>
                  <ExternalLink aria-hidden="true" className="size-3" />
                </a>
              )}
              {providerProof.dashboardUrls.charge && (
                <a
                  href={providerProof.dashboardUrls.charge}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline underline-offset-2"
                >
                  Open charge in Stripe
                  <span className="sr-only"> (opens in a new tab)</span>
                  <ExternalLink aria-hidden="true" className="size-3" />
                </a>
              )}
            </div>
          </div>
        </DetailDisclosure>
      </section>
    )
  );
}

function ContributionMetadataSection({
  formatDateTime,
  contribution,
}: {
  formatDateTime: ReturnType<typeof useLocaleFormat>["formatDateTime"];
  contribution: Contribution;
}) {
  const stamp = (value: string | null) =>
    value === null
      ? "time unavailable"
      : formatDateTime(value, {
          month: "short",
          day: "numeric",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });

  return (
    <div className="flex flex-col gap-1 border-t pt-4 text-xs text-muted-foreground">
      <p>Created {stamp(contribution.createdAt)}</p>
      {contribution.updatedAt !== contribution.createdAt && (
        <p>Updated {stamp(contribution.updatedAt)}</p>
      )}
    </div>
  );
}

function getContributionDetailWorkflow(
  contribution: Contribution,
  {
    actionAvailability,
    onRefund,
    onLinkDonor,
    recurring,
    pendingAction,
  }: Pick<
    ContributionDetailSheetProps,
    | "actionAvailability"
    | "onRefund"
    | "onLinkDonor"
    | "recurring"
    | "pendingAction"
  >,
) {
  const stagedGiftId = contribution.stagedGiftId;

  const availabilityByAction = actionAvailability
    ? new Map(actionAvailability.map((entry) => [entry.actionType, entry]))
    : null;

  const approveEntry = availabilityByAction?.get("approve_staged_gift") ?? null;
  const receiptEntry = availabilityByAction?.get("resend_receipt") ?? null;
  const refundEntry = availabilityByAction?.get("refund") ?? null;
  const linkDonorEntry = availabilityByAction?.get("donor_relink") ?? null;

  const withoutStagedGift = Boolean(availabilityByAction) && !stagedGiftId;

  const blockedWorkflowEntries = availabilityByAction
    ? [approveEntry, receiptEntry].filter(
        (entry): entry is ContributionActionAvailability =>
          Boolean(entry && !entry.available && entry.blockedReason),
      )
    : [];

  // Refunds are provider-charge based, not staged-gift based, so the refund
  // affordance and its blocked reason render independently of the staged
  // gift workflow gating below.
  const showRefundAction = Boolean(onRefund && refundEntry);
  const canRefund = Boolean(refundEntry?.available);

  const refundBlockedEntry =
    showRefundAction && refundEntry && !refundEntry.available
      ? refundEntry
      : null;

  const shownWorkflowEntries = withoutStagedGift ? [] : blockedWorkflowEntries;

  const visibleBlockedEntries = [
    ...shownWorkflowEntries,
    ...(refundBlockedEntry?.blockedReason ? [refundBlockedEntry] : []),
  ];

  const canApproveGift = availabilityByAction
    ? Boolean(stagedGiftId && approveEntry?.available)
    : Boolean(
        stagedGiftId &&
        (contribution.stagedGiftStatus === "received" ||
          contribution.stagedGiftStatus === "needs_review"),
      );

  const canSendReceipt = availabilityByAction
    ? Boolean(stagedGiftId && receiptEntry?.available)
    : !contribution.receiptSent;

  const showLinkDonorAction = Boolean(onLinkDonor && linkDonorEntry);
  const canLinkDonor = Boolean(stagedGiftId && linkDonorEntry?.available);

  const pendingActionMatches = (
    actionType: ContributionDetailPendingAction["actionType"],
  ) =>
    pendingAction?.actionType === actionType &&
    pendingAction.contributionId === contribution.id &&
    pendingAction.stagedGiftId === stagedGiftId;

  const receiptActionPending = pendingActionMatches("resend_receipt");
  const approveActionPending = pendingActionMatches("approve_staged_gift");

  // Recurring context renders whenever the gift is recurring OR has an
  // internal agreement link — a one-time gift inside a recurring series
  // still shows its agreement context (ADR-CD-007).
  const hasAgreementLink = Boolean(recurring?.pledgeId || recurring?.agreement);

  const showRecurringSection = recurring?.isRecurring || hasAgreementLink;

  const isOneTimeGiftWithAgreement = Boolean(
    recurring && !recurring.isRecurring && hasAgreementLink,
  );

  return {
    missingStagedGiftWorkflow:
      withoutStagedGift && !contribution.shared.recordedOutsideAsym,
    canSendReceipt,
    receiptActionPending,
    canApproveGift,
    approveActionPending,
    showRefundAction,
    canRefund,
    showLinkDonorAction,
    canLinkDonor,
    visibleBlockedEntries,
    showRecurringSection,
    isOneTimeGiftWithAgreement,
  };
}

export function ContributionDetailSheet({
  contribution,
  onClose,
  isOpen,
  isLoading = false,
  errorMessage,
  onRetry,
  onApproveStagedGift,
  onLinkDonor,
  onSendReceipt,
  onRefund,
  isActionPending = false,
  pendingAction = null,
  actionAvailability,
  designations,
  providerProof,
  recurring,
  postedChangeIntakeId,
  postedOnly = false,
  deductibilityIntakeId,
  detailRevision,
  receiptFileVisible = false,
  correctedReceiptPending = false,
  receiptAttempt = null,
  hasLegacyCorrectionReceipt = false,
  writeHold,
  giftHolds,
  canResolveGiftHolds = false,
  linkedResend,
  sourceSurface,
}: ContributionDetailSheetProps) {
  const { formatDate, formatDateTime } = useLocaleFormat();
  const open = isOpen ?? Boolean(contribution);

  const donorDisplayName = resolveDonorDisplayName(contribution);

  if (!open && !contribution) {
    return null;
  }

  if (!contribution) {
    let emptyContent: ReactNode = (
      <div className="p-4 sm:p-6">
        <p className="text-sm text-muted-foreground">
          Contribution details are unavailable.
        </p>
      </div>
    );

    if (isLoading) {
      emptyContent = <ContributionDetailLoadingState />;
    } else if (errorMessage) {
      emptyContent = (
        <ContributionDetailErrorState
          errorMessage={errorMessage}
          onRetry={onRetry}
        />
      );
    }

    return (
      <ContributionDetailSheetFrame
        donorDisplayName={donorDisplayName}
        onClose={onClose}
        open={open}
      >
        {emptyContent}
      </ContributionDetailSheetFrame>
    );
  }

  const { donorName, donorEmail, donorAvatar, giverWithheld } = contribution;

  const resolvedDonorDisplayName = giverWithheld
    ? "Anonymous"
    : (donorName ?? "Unknown");

  const stagedGiftId = contribution.stagedGiftId;

  const {
    missingStagedGiftWorkflow,
    canSendReceipt,
    receiptActionPending,
    canApproveGift,
    approveActionPending,
    showRefundAction,
    canRefund,
    showLinkDonorAction,
    canLinkDonor,
    visibleBlockedEntries,
    showRecurringSection,
    isOneTimeGiftWithAgreement,
  } = getContributionDetailWorkflow(contribution, {
    actionAvailability,
    onRefund,
    onLinkDonor,
    recurring,
    pendingAction,
  });

  // Same fallback as the row menu: a gift without a processor transaction
  // copies its gift ID, and the button says which one it copies.
  const handleCopyTxn = async () => {
    const value = contribution.transactionId ?? contribution.id;

    try {
      await navigator.clipboard.writeText(value);
      toast.success(
        contribution.transactionId ? "Transaction ID copied" : "Gift ID copied",
      );
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };

  const held = (thing: string) => writeHold?.held(thing) ?? false;

  const unconfirmed: UnconfirmedFigures = {
    status: writeHold?.unavailable ?? false,
    refunded: held("refund"),
    amount: held("amount_correction"),
    receipt: held("resend_receipt"),
    importReview: held("approve_staged_gift"),
  };

  return (
    <ContributionDetailSheetFrame
      donorDisplayName={resolvedDonorDisplayName}
      onClose={onClose}
      open={open}
    >
      <div className="flex flex-col gap-6 p-4 @max-2xs/gift-sheet:px-2 sm:p-6">
        {writeHold?.write ? (
          <UnconfirmedWriteAlert
            title={heldWriteTitle(writeHold.write.thing)}
            write={writeHold.write}
            readFailed={writeHold.readFailed}
            readLabel="Reload gift details"
            onReadAgain={writeHold.readAgain}
          />
        ) : null}
        {errorMessage && <ContributionDetailStaleNotice onRetry={onRetry} />}
        <ContributionDonorSummary
          donorAvatar={donorAvatar}
          resolvedDonorDisplayName={resolvedDonorDisplayName}
          giverWithheld={giverWithheld}
          donorEmail={donorEmail}
          contribution={contribution}
          unconfirmed={unconfirmed}
        />

        <ContributionDetailsGrid
          formatDate={formatDate}
          contribution={contribution}
          designations={designations}
          receiptFileVisible={receiptFileVisible}
          hasLegacyCorrectionReceipt={hasLegacyCorrectionReceipt}
          receiptAttempt={receiptAttempt}
          correctedReceiptPending={correctedReceiptPending}
          unconfirmed={unconfirmed}
        />

        {/* ---- Designations (ADR-CD-008 / ADR-CD-011) ---- */}
        <ContributionDesignationsSection designations={designations} />

        <ContributionActionsSection
          missingStagedGiftWorkflow={missingStagedGiftWorkflow}
          handleCopyTxn={handleCopyTxn}
          canSendReceipt={canSendReceipt}
          receiptAttempt={receiptAttempt}
          correctedReceiptPending={correctedReceiptPending}
          hasLegacyCorrectionReceipt={hasLegacyCorrectionReceipt}
          detailRevision={detailRevision}
          receiptActionPending={receiptActionPending}
          stagedGiftId={stagedGiftId}
          isActionPending={isActionPending}
          held={held}
          onSendReceipt={onSendReceipt}
          linkedResend={
            !actionAvailability || canSendReceipt ? linkedResend : undefined
          }
          contribution={contribution}
          canApproveGift={canApproveGift}
          approveActionPending={approveActionPending}
          onApproveStagedGift={onApproveStagedGift}
          showRefundAction={showRefundAction && !postedChangeIntakeId}
          canRefund={canRefund}
          onRefund={onRefund}
          showLinkDonorAction={showLinkDonorAction}
          canLinkDonor={canLinkDonor}
          onLinkDonor={onLinkDonor}
          visibleBlockedEntries={visibleBlockedEntries}
        />

        <GiftHoldsPanel
          holds={giftHolds}
          canResolve={canResolveGiftHolds}
          closed={["refunded", "voided", "failed"].includes(
            contribution.stagedGiftStatus ?? "",
          )}
        />

        {deductibilityIntakeId && (
          <GiftDeductibilityPanel
            key={`received:${deductibilityIntakeId}`}
            donationId={deductibilityIntakeId}
          />
        )}

        {postedChangeIntakeId && (
          <PostedGiftApprovalPanel
            key={postedChangeIntakeId}
            donationId={postedChangeIntakeId}
            postedOnly={postedOnly}
            sourceSurface={sourceSurface}
          />
        )}

        <ContributionNotesSection contribution={contribution} />

        {/* ---- Recurring agreement context (ADR-CD-007) ---- */}
        <ContributionRecurringSection
          recurring={recurring}
          showRecurringSection={showRecurringSection}
          isOneTimeGiftWithAgreement={isOneTimeGiftWithAgreement}
          formatDate={formatDate}
        />

        {/* ---- Provider proof (ADR-CD-014, role-gated) ---- */}
        <ContributionProviderSection providerProof={providerProof} />

        <ContributionMetadataSection
          formatDateTime={formatDateTime}
          contribution={contribution}
        />
      </div>
    </ContributionDetailSheetFrame>
  );
}
