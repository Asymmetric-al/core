"use client";

import { OPERATION_DEFINITIONS } from "@asym/api/admin/contribution-operations/catalog";
import {
  formatSharedContributionAmount,
  resolveSharedDesignationLabel,
  SHARED_CORRECTION_STATE_LABELS,
  SHARED_NO_RECEIPT_FROM_ASYM_LABEL,
  SHARED_REFUND_STATE_LABELS,
  sharedGiftDatePhrase,
  sharedGiftDateText,
  sharedGiftStatus,
  sharedReceiptDisplay,
} from "@asym/api/admin/contribution-shared";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Fragment, useId } from "react";

import { formatCrmDate } from "./crm-display";
import {
  GiftInlineActionControls,
  resolveGiftRowAction,
} from "./gift-inline-action-controls";
import {
  ContributionDisputeState,
  ContributionStatusBadge,
  RecordedOutsideAsymBadge,
} from "../contributions/contribution-status";
import { ASKED_TO_BE_ANONYMOUS } from "../contributions/hub-model";

import type { OperationDefinition } from "@asym/api/admin/contribution-operations/catalog";
import type {
  CrmGiftHistoryRow,
  CrmGiftHistoryViewSettings,
  CrmTablePreferencesResponse,
} from "@asym/database/types";

type StatusTone = "ok" | "warning" | "destructive-subtle";

interface StatusSegment {
  key: "receipt";
  text: string;
  tone: StatusTone;
}

const RECEIPT_TONES = new Map<string, StatusTone>([
  ["sent", "ok"],
  ["pending", "warning"],
  ["not_sent", "warning"],
  ["unavailable", "warning"],
  ["failed", "destructive-subtle"],
]);

function crmDateText(value: string): string {
  return formatCrmDate(value) ?? value;
}

const TONE_RANK: Record<StatusTone, number> = {
  ok: 0,
  warning: 1,
  "destructive-subtle": 2,
};

/**
 * The gift's receipt state. CRM posting is retired (Asym Postgres is the
 * CRM), so a stale post state stays history in the gift sheet rather than a
 * status here that staff cannot act on.
 */
function giftStatusSegments(gift: CrmGiftHistoryRow): StatusSegment[] {
  const { shared } = gift;

  if (gift.recordedOutsideAsym) {
    return [
      { key: "receipt", text: SHARED_NO_RECEIPT_FROM_ASYM_LABEL, tone: "ok" },
    ];
  }

  if (shared.receiptDue) {
    return [
      {
        key: "receipt",
        text:
          shared.receiptDue === "not_yet"
            ? "Receipt not yet due"
            : "Receipt not due",
        tone: "ok",
      },
    ];
  }

  const receipt = gift.receiptLabel ?? sharedReceiptDisplay(shared, null).label;

  return [
    {
      key: "receipt",
      text: `Receipt ${receipt.toLowerCase()}`,
      tone:
        RECEIPT_TONES.get(gift.receiptDisplayStatus ?? shared.receiptStatus) ??
        "ok",
    },
  ];
}

/**
 * "Receipt sent". A receipt that failed or is still pending carries a state
 * badge; a sent receipt stays plain text.
 */
function GiftStatusLine({ id, gift }: { id: string; gift: CrmGiftHistoryRow }) {
  const segments = giftStatusSegments(gift);

  let flagged: StatusSegment | null = null;

  for (const segment of segments) {
    if (
      segment.tone !== "ok" &&
      (!flagged || TONE_RANK[segment.tone] > TONE_RANK[flagged.tone])
    ) {
      flagged = segment;
    }
  }

  return (
    <span
      id={id}
      className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground"
    >
      {segments.map((segment, index) => (
        <Fragment key={segment.key}>
          {index > 0 ? <span aria-hidden="true"> · </span> : null}
          {segment === flagged && flagged.tone !== "ok" ? (
            <Badge variant={flagged.tone}>
              {segment.text.charAt(0).toUpperCase() + segment.text.slice(1)}
            </Badge>
          ) : (
            <span>{segment.text}</span>
          )}
        </Fragment>
      ))}
    </span>
  );
}

function hasPaymentState({
  shared,
  recordedOutsideAsym,
  isAnonymous,
}: CrmGiftHistoryRow) {
  return (
    sharedGiftStatus(shared) !== "completed" ||
    shared.refundState === "partial_refund" ||
    shared.correctionState !== "none" ||
    Boolean(shared.dispute) ||
    isAnonymous !== false ||
    recordedOutsideAsym === true
  );
}

function GiftPaymentState({
  id,
  gift,
}: {
  id: string;
  gift: CrmGiftHistoryRow;
}) {
  const { shared } = gift;
  const status = sharedGiftStatus(shared);
  const partlyRefunded = shared.refundState === "partial_refund";

  if (!hasPaymentState(gift)) {
    return null;
  }

  let payment = null;

  if (gift.voided) {
    payment = <Badge variant="outline">Voided</Badge>;
  } else if (status !== "completed") {
    payment = <ContributionStatusBadge status={status} />;
  }

  return (
    <span id={id} className="flex flex-wrap items-center gap-1">
      {payment}
      {gift.isAnonymous === undefined ? (
        <Badge variant="warning">Anonymity unknown</Badge>
      ) : null}
      {gift.isAnonymous ? (
        <Badge variant="outline">{ASKED_TO_BE_ANONYMOUS}</Badge>
      ) : null}
      {partlyRefunded ? (
        <Badge variant="outline">
          {SHARED_REFUND_STATE_LABELS.partial_refund}
        </Badge>
      ) : null}
      {shared.correctionState === "none" ? null : (
        <Badge
          variant={shared.correctionState === "pending" ? "warning" : "outline"}
        >
          {SHARED_CORRECTION_STATE_LABELS[shared.correctionState]}
        </Badge>
      )}
      <ContributionDisputeState shared={shared} />
      <RecordedOutsideAsymBadge shown={gift.recordedOutsideAsym} />
    </span>
  );
}

function GiftHistoryRow({
  gift,
  onOpenGift,
  onPinRowAction,
  onRunOperation,
  tablePreferences,
  viewSettings,
}: {
  gift: CrmGiftHistoryRow;
  onOpenGift: (donationId: string) => void;
  onPinRowAction: (actionId: string | null) => void;
  onRunOperation: (donationId: string, operation: OperationDefinition) => void;
  tablePreferences: CrmTablePreferencesResponse | undefined;
  viewSettings: CrmGiftHistoryViewSettings;
}) {
  const statusId = useId();
  const dateId = useId();
  const paymentId = useId();
  const shared = gift.shared;

  const formattedAmount = formatSharedContributionAmount(
    shared.amountCents,
    shared.currencyCode,
  );

  const { date, started } = sharedGiftDateText(shared, crmDateText);
  const { designation, statusLine } = viewSettings.columns;

  // Names the row's actions menu, so each gift's menu is told apart.
  const designationLabel = resolveSharedDesignationLabel(
    shared.designationSummary,
  );

  const giftLabel = `${formattedAmount} gift ${sharedGiftDatePhrase(shared, crmDateText)} to ${designationLabel}`;

  const details = (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-sm font-semibold text-foreground tabular-nums underline-offset-4 group-hover:underline">
          {formattedAmount}
        </span>
        <GiftPaymentState id={paymentId} gift={gift} />
      </span>
      <span className="flex max-w-full min-w-0 flex-wrap items-baseline gap-x-1 text-xs text-muted-foreground">
        <span
          id={dateId}
          className="flex flex-wrap items-baseline gap-x-1 tabular-nums"
        >
          <span>{date}</span>
          {started ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{started}</span>
            </>
          ) : null}
        </span>
        {designation ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="max-w-full truncate">{designationLabel}</span>
          </>
        ) : null}
      </span>
      {statusLine ? <GiftStatusLine id={statusId} gift={gift} /> : null}
    </>
  );

  return (
    // Phones stack the row action under the gift so the designation keeps
    // the full width; wider sheets keep it on the same line.
    <li className="flex flex-col gap-2 px-3 py-2.5 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      {gift.postedOnly ? (
        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          {details}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onOpenGift(gift.donationId)}
          className="group flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-md text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          aria-label={`Open gift detail for ${formattedAmount} to ${designationLabel}`}
          // The date tells same-amount gifts to the same fund apart.
          aria-describedby={
            [
              hasPaymentState(gift) ? paymentId : null,
              dateId,
              statusLine ? statusId : null,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
        >
          {details}
        </button>
      )}
      <GiftInlineActionControls
        giftLabel={giftLabel}
        inlineActions={gift.inlineActions}
        preferences={tablePreferences}
        receiptSent={shared.receiptStatus === "sent"}
        onPinChange={onPinRowAction}
        onRunOperation={(operation) =>
          onRunOperation(gift.donationId, operation)
        }
      />
    </li>
  );
}

/**
 * A pinned row action shows on every gift that allows it, whatever the
 * gift's state (e.g. "Send receipt" beside "Receipt sent"), so the pin is
 * said once above the list, with a way to undo it.
 */
function GiftHistoryPinnedActionNote({
  giftRows,
  onPinRowAction,
  tablePreferences,
}: {
  giftRows: CrmGiftHistoryRow[];
  onPinRowAction: (actionId: string | null) => void;
  tablePreferences: CrmTablePreferencesResponse | undefined;
}) {
  if (!tablePreferences?.user?.actionId) {
    return null;
  }

  const pinned = giftRows
    .map(
      (gift) =>
        resolveGiftRowAction(gift.inlineActions, tablePreferences).resolved,
    )
    .find((resolved) => resolved.source === "user_pin");

  // A pinned receipt action reads "Send receipt" or "Resend receipt" per
  // row (by receipt state), so the note names both.
  let title: string | undefined;

  if (pinned?.actionType === "resend_receipt") {
    title = "Send or resend receipt";
  } else if (pinned?.actionType) {
    title = OPERATION_DEFINITIONS[pinned.actionType]?.title;
  }

  if (!title) {
    return null;
  }

  // One muted line (each pinned row action already carries the pin glyph)
  // and, beside it or under it on phones, a small button back to each
  // gift's own next step (the unpinned default).
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <p className="text-xs text-muted-foreground">
        <span className="text-foreground">{title}</span> is the action on every
        gift.
      </p>
      <Button variant="outline" size="xs" onClick={() => onPinRowAction(null)}>
        Use suggested actions
      </Button>
    </div>
  );
}

function giftListSummary(
  count: number,
  viewSettings: CrmGiftHistoryViewSettings,
): string {
  const { sortField, sortDirection } = viewSettings.filtersSort;
  let order: string;

  if (sortField === "amountCents") {
    order =
      sortDirection === "desc"
        ? "largest amount first"
        : "smallest amount first";
  } else {
    order = sortDirection === "desc" ? "newest first" : "oldest first";
  }

  return `Showing ${count} ${count === 1 ? "gift" : "gifts"}, ${order}`;
}

export function GiftHistoryRows({
  giftRows,
  onOpenGift,
  onPinRowAction,
  onRunOperation,
  tablePreferences,
  viewSettings,
}: {
  giftRows: CrmGiftHistoryRow[];
  onOpenGift: (donationId: string) => void;
  onPinRowAction: (actionId: string | null) => void;
  onRunOperation: (donationId: string, operation: OperationDefinition) => void;
  tablePreferences: CrmTablePreferencesResponse | undefined;
  viewSettings: CrmGiftHistoryViewSettings;
}) {
  const isEmpty = giftRows.length === 0;

  return (
    <div className="flex flex-col gap-2">
      {/* One status for every state, so a re-sort, filter or empty view is
        announced once instead of reading the changed rows aloud. */}
      <p
        role="status"
        className={
          isEmpty
            ? "rounded-lg border border-dashed p-4 text-sm text-muted-foreground"
            : "sr-only"
        }
      >
        {isEmpty
          ? "No gifts match the current view filters."
          : giftListSummary(giftRows.length, viewSettings)}
      </p>
      {isEmpty ? null : (
        <>
          <GiftHistoryPinnedActionNote
            giftRows={giftRows}
            onPinRowAction={onPinRowAction}
            tablePreferences={tablePreferences}
          />
          <ul className="flex flex-col divide-y rounded-lg border">
            {giftRows.map((gift) => (
              <GiftHistoryRow
                key={gift.id}
                gift={gift}
                onOpenGift={onOpenGift}
                onPinRowAction={onPinRowAction}
                onRunOperation={onRunOperation}
                tablePreferences={tablePreferences}
                viewSettings={viewSettings}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
