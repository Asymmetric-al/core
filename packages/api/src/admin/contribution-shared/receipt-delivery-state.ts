import { z } from "zod";

import { sharedContributionReceiptStatusSchema } from "./row-schema";
import { ApiHttpError } from "../../shared/api-http-error";

import type { RequestSessionClient } from "../../shared/request-session-client";

import type { SharedContributionReceiptStatus } from "@asym/database/types";

export const RECEIPT_DELIVERY_STATES = [
  "not_due",
  "held",
  "owed",
  "queued",
  "sending",
  "sent",
  "failed",
  "unknown",
  "withheld",
  "unavailable",
] as const;

export type ReceiptDeliveryStateName = (typeof RECEIPT_DELIVERY_STATES)[number];

export const receiptDeliveryStateSchema = z.object({
  state: z.enum(RECEIPT_DELIVERY_STATES),
  factsVersion: z.number().int().positive().nullable(),
  receiptNumber: z.number().int().positive().nullable(),
  reason: z.string().nullable(),
  attemptedAt: z.string().nullable(),
  attemptId: z.guid().optional(),
  canRetrySuppressed: z.literal(true).optional(),
  previouslyAccepted: z.literal(true).optional(),
  nextAttemptAt: z.string().nullable(),
});

export type ReceiptDeliveryState = z.infer<typeof receiptDeliveryStateSchema>;

const COARSE_STATUS: Record<
  ReceiptDeliveryStateName,
  SharedContributionReceiptStatus
> = {
  not_due: "not_sent",
  held: "pending",
  owed: "pending",
  queued: "pending",
  sending: "pending",
  sent: "sent",
  failed: "failed",
  unknown: "failed",
  withheld: "not_sent",
  unavailable: "unavailable",
};

export function receiptDeliveryCoarseStatus(
  state: ReceiptDeliveryStateName,
): SharedContributionReceiptStatus {
  return COARSE_STATUS[state];
}

export interface StaffReceiptDeliveryAnswer {
  receiptStatus: SharedContributionReceiptStatus;
  delivery: ReceiptDeliveryState | null;
}

export const STAFF_RECEIPT_DELIVERY_STATES_RPC =
  "staff_receipt_delivery_states";

const MAX_IDS = 500;

export function staffReceiptDeliveryStatesArgs(ids: readonly string[]) {
  return {
    p_contribution_ids: [...new Set(ids)].slice(0, MAX_IDS),
    p_include_attempts: true,
  };
}

const rowSchema = z.object({
  contribution_id: z.string(),
  state: z.enum(RECEIPT_DELIVERY_STATES).nullable(),
  receipt_status: sharedContributionReceiptStatusSchema,
  facts_version: z.number().int().positive().nullable(),
  receipt_number: z.number().int().positive().nullable(),
  reason: z.string().nullable(),
  attempted_at: z.string().nullable(),
  attempt_id: z.guid().nullish(),
  can_retry_suppressed: z.boolean().nullish(),
  next_attempt_at: z.string().nullable(),
});

type RpcClient = Pick<RequestSessionClient, "rpc">;

const NO_RECEIPT_YET: StaffReceiptDeliveryAnswer = {
  receiptStatus: "pending",
  delivery: null,
};

export async function loadStaffReceiptDeliveryStates(
  client: RpcClient,
  ids: readonly string[],
): Promise<Map<string, StaffReceiptDeliveryAnswer>> {
  const args = staffReceiptDeliveryStatesArgs(ids);

  if (args.p_contribution_ids.length === 0) {
    return new Map();
  }

  const { data, error } = await client.rpc(
    STAFF_RECEIPT_DELIVERY_STATES_RPC,
    args,
  );

  if (error) {
    throw new ApiHttpError(500, "Could not read the gifts' receipt status.");
  }

  const wanted = new Set(args.p_contribution_ids);
  const answers = new Map<string, StaffReceiptDeliveryAnswer>();

  for (const raw of Array.isArray(data) ? data : []) {
    const row = rowSchema.parse(raw);

    if (!wanted.has(row.contribution_id)) {
      continue;
    }

    if (row.state === null) {
      answers.set(
        row.contribution_id,
        row.reason === null
          ? NO_RECEIPT_YET
          : {
              receiptStatus: "unavailable",
              delivery: {
                state: "unavailable",
                factsVersion: row.facts_version,
                receiptNumber: row.receipt_number,
                reason: row.reason,
                attemptedAt: null,
                nextAttemptAt: null,
              },
            },
      );
      continue;
    }

    const attempt: Pick<
      ReceiptDeliveryState,
      "attemptId" | "canRetrySuppressed" | "previouslyAccepted"
    > = {};

    if (row.attempt_id) {
      attempt.attemptId = row.attempt_id;

      if (
        row.can_retry_suppressed &&
        row.state === "withheld" &&
        row.reason === "contact_blocked" &&
        row.receipt_status === "not_sent" &&
        row.facts_version !== null
      ) {
        attempt.canRetrySuppressed = true;
      }
    }

    if (
      row.receipt_status === "sent" &&
      (row.state === "failed" || row.state === "unknown")
    ) {
      attempt.previouslyAccepted = true;
    }

    answers.set(row.contribution_id, {
      receiptStatus: row.receipt_status,
      delivery: {
        state: row.state,
        factsVersion: row.facts_version,
        receiptNumber: row.receipt_number,
        reason: row.reason,
        attemptedAt: row.attempted_at,
        ...attempt,
        nextAttemptAt: row.next_attempt_at,
      },
    });
  }

  return answers;
}

export function receiptDeliveryStateForViewer(
  delivery: ReceiptDeliveryState | null,
  seesReceipt: boolean,
): ReceiptDeliveryState | null {
  if (!delivery || seesReceipt) {
    return delivery;
  }

  return {
    ...delivery,
    attemptId: undefined,
    canRetrySuppressed: undefined,
    factsVersion: null,
    receiptNumber: null,
    reason: delivery.state === "unavailable" ? delivery.reason : null,
    attemptedAt: null,
  };
}

function versionOf(delivery: ReceiptDeliveryState) {
  return delivery.factsVersion === null ? "" : ` · v${delivery.factsVersion}`;
}

const STATE_LABELS: Record<ReceiptDeliveryStateName, string> = {
  not_due: "Not due",
  held: "Held",
  owed: "Owed",
  queued: "Queued",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
  unknown: "Delivery unknown",
  withheld: "Withheld",
  unavailable: "Unavailable",
};

export function receiptDeliveryLabel(delivery: ReceiptDeliveryState) {
  return delivery.state === "not_due" || delivery.state === "unavailable"
    ? STATE_LABELS[delivery.state]
    : `${STATE_LABELS[delivery.state]}${versionOf(delivery)}`;
}

interface ReceiptReasonText {
  readonly [code: string]: string | undefined;
}

const NO_RECEIPT_REASON_TEXT: ReceiptReasonText = {
  issuer_tax_id_missing: "the organization had no tax ID when it was posted",
  issuer_not_supported:
    "Asym does not issue receipts for the organization that received it",
  donor_legal_name_missing: "the donor had no legal name when it was posted",
};

const FILE_FAILURE_TEXT: ReceiptReasonText = {
  render_failed: "its PDF could not be made",
  template_unknown: "its PDF has no known template",
};

const REASON_TEXT: ReceiptReasonText = {
  ...NO_RECEIPT_REASON_TEXT,
  receipt_preparation_failed: "the request failed before sending",
  receipt_request_expired: "the request expired before sending",
  not_taken_up: "the send window expired before the first attempt",
  recipient_invalid: "there is no eligible email address",
  recipient_changed: "the gift’s donor changed",
  contact_blocked:
    "the donor’s email is blocked by their contact preferences or a suppression",
  needs_review: "it needs review",
  receipt_delivery_requires_review: "it needs review",
  receipt_superseded: "a newer version replaced it",
  receipt_not_due: "no receipt was due when it was checked",
  receipt_proof_failed: "its file no longer matched the receipt",
  receipt_recipient_changed: "the gift’s donor changed",
  corrected_receipt_file_unavailable: "its PDF was not ready",
  receipt_file_not_ready: "its PDF was not ready",
  sender_missing: "no email sender is connected",
  gift_refunded: "the gift was refunded",
  outcome_unknown: "the provider never confirmed the outcome",
};

function reasonText(reason: string | null) {
  return reason ? REASON_TEXT[reason] : undefined;
}

function fileFailureText(delivery: ReceiptDeliveryState) {
  return delivery.state === "failed" && delivery.reason
    ? FILE_FAILURE_TEXT[delivery.reason]
    : undefined;
}

export function isReceiptRecordMissing(delivery: ReceiptDeliveryState) {
  return (
    delivery.state === "unavailable" && delivery.reason !== "no_delivery_record"
  );
}

function receiptName(delivery: ReceiptDeliveryState) {
  const number =
    delivery.receiptNumber === null ? "" : ` #${delivery.receiptNumber}`;

  const version =
    delivery.factsVersion === null ? "" : ` version ${delivery.factsVersion}`;

  return `Receipt${number}${version}`;
}

export function receiptDeliveryMessage(delivery: ReceiptDeliveryState) {
  const name = receiptName(delivery);
  const reason = reasonText(delivery.reason);

  switch (delivery.state) {
    case "not_due": {
      return "No receipt is due: the gift has no current receipt (fully refunded, voided or not eligible). Nothing will be emailed.";
    }

    case "held": {
      return `${name} is owed and held. Automatic receipt email is not switched on yet, so nothing is emailed until it is or until you send it.`;
    }

    case "owed": {
      return `${name} has not been emailed, and nothing is queued to send it.`;
    }

    case "queued": {
      return `${name} is queued. The receipt mailer emails it on its next run once its PDF is ready.`;
    }

    case "sending": {
      return `${name} is being sent now.`;
    }

    case "sent": {
      return `${name} was accepted by the email provider.`;
    }

    case "failed": {
      const fileFailure = fileFailureText(delivery);

      if (fileFailure) {
        return delivery.previouslyAccepted
          ? `${name} was accepted by the email provider. Another copy can’t be emailed because ${fileFailure}.`
          : `${name} can’t be emailed because ${fileFailure}. The donor has not been sent this version.`;
      }

      if (delivery.previouslyAccepted) {
        let cause = "";

        if (delivery.reason === "receipt_preparation_failed") {
          cause = " before sending";
        } else if (reason) {
          cause = ` because ${reason}`;
        }

        return `${name} was accepted by the email provider. The request for another copy failed${cause}.`;
      }

      return `The email of ${name.toLowerCase()} failed${reason ? ` because ${reason}` : ""}. Fix the cause, then send it again.`;
    }

    case "unknown": {
      if (delivery.reason === "previous_receipt_unresolved") {
        return `${name} is waiting for delivery review of an earlier version. Review the provider’s evidence before sending the current receipt.`;
      }

      if (delivery.previouslyAccepted) {
        return `The provider accepted ${name.toLowerCase()}. Delivery of the latest copy is unknown. Review the provider’s evidence before requesting another copy.`;
      }

      return `Delivery of ${name.toLowerCase()} is unknown. Review the provider’s evidence before sending it again.`;
    }

    case "withheld": {
      if (delivery.canRetrySuppressed) {
        return `${name} was withheld because email was blocked. The block has been cleared.`;
      }

      return `${name} was not sent${reason ? ` because ${reason}` : ""}.`;
    }

    case "unavailable": {
      return isReceiptRecordMissing(delivery)
        ? "This gift has no receipt record, so the state of its receipt can’t be shown."
        : `${name} has no delivery record, so whether it was emailed can’t be shown.`;
    }

    default: {
      throw new TypeError("Unknown receipt delivery state.");
    }
  }
}

export interface ReceiptDeliveryActionCopy {
  label: string;
  description: string;
  blocked: boolean;
  sendsCopy?: true;
}

export function receiptDeliveryAction(
  delivery: ReceiptDeliveryState,
): ReceiptDeliveryActionCopy {
  const version =
    delivery.factsVersion === null
      ? "the current receipt"
      : `version ${delivery.factsVersion} of the receipt`;

  const fileFailure = fileFailureText(delivery);

  if (fileFailure) {
    return {
      label: delivery.previouslyAccepted ? "Resend receipt" : "Send receipt",
      description: `Sending is unavailable: ${version} can’t be emailed because ${fileFailure}. It is emailed without another request once its PDF is made.`,
      blocked: true,
    };
  }

  const actionState =
    delivery.state === "failed" && delivery.previouslyAccepted
      ? "sent"
      : delivery.state;

  switch (actionState) {
    case "not_due": {
      return {
        label: "Send receipt",
        description: "No receipt is due for this gift, so none can be sent.",
        blocked: true,
      };
    }

    case "queued":
    case "sending": {
      return {
        label: "Send receipt",
        description: `Sending is unavailable: ${version} is already queued or sending and is emailed without another request.`,
        blocked: true,
      };
    }

    case "unknown": {
      return {
        label: "Resend receipt",
        description:
          "Delivery unknown. Resend is unavailable until the mail provider confirms the outcome.",
        blocked: true,
      };
    }

    case "sent": {
      return {
        label: "Resend receipt",
        description: `Emails another copy of ${version} to the donor’s current email address.`,
        sendsCopy: true,
        blocked: false,
      };
    }

    case "unavailable": {
      return isReceiptRecordMissing(delivery)
        ? {
            label: "Send receipt",
            description:
              "This gift has no receipt record, so no receipt can be sent.",
            blocked: true,
          }
        : {
            label:
              delivery.factsVersion === null
                ? "Send receipt"
                : `Send receipt v${delivery.factsVersion}`,
            description: `The donor may already have ${version}: it has no delivery record. Sending emails it to the donor now.`,
            blocked: false,
          };
    }

    case "held":
    case "owed":
    case "failed":
    case "withheld": {
      if (
        delivery.state === "withheld" &&
        delivery.reason &&
        NO_RECEIPT_REASON_TEXT[delivery.reason]
      ) {
        return {
          label: "Send receipt",
          description: `No receipt was made for this gift because ${NO_RECEIPT_REASON_TEXT[delivery.reason]}.`,
          blocked: true,
        };
      }

      if (
        delivery.state === "withheld" &&
        delivery.reason === "contact_blocked" &&
        !delivery.canRetrySuppressed
      ) {
        return {
          label: "Send receipt",
          description:
            "Review the donor’s contact preferences and email address before sending.",
          blocked: true,
        };
      }

      return {
        label:
          delivery.factsVersion === null
            ? "Send receipt"
            : `Send receipt v${delivery.factsVersion}`,
        description: `Asks the mail service to email ${version} to the donor now. If its PDF cannot be attached or the donor’s email is blocked, nothing is sent and the reason shows here.`,
        blocked: false,
      };
    }

    default: {
      throw new TypeError("Unknown receipt delivery state.");
    }
  }
}

const POLL_DELAYS_MS = [5000, 10_000, 20_000, 30_000, 60_000] as const;

export function receiptDeliveryPollDelay(
  state: ReceiptDeliveryStateName | null | undefined,
  pollsSoFar: number,
): number | false {
  if (state !== "queued" && state !== "sending") {
    return false;
  }

  return POLL_DELAYS_MS[pollsSoFar] ?? false;
}
