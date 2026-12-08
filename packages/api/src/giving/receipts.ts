import {
  isLinkedReceiptReplay,
  readGiftReceiptAttempt,
  readPostedCorrectionAttempt,
} from "./receipt-attempt";
import { loadStagedGiftById } from "./staged-gifts";
import {
  UNPOSTED_LINE_BASED_RECEIPT_REASON,
  receiptDeliveryIsResolved,
} from "../admin/contribution-operations/catalog";
import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
  type ContributionAdjustmentRecord,
} from "../admin/contribution-shared/effective-values";
import {
  defaultMailDependencies,
  deliverMail,
  mailClient,
  type MailDependencies,
  type MailOutcome,
  type MailSubmission,
} from "../email/gateway";
import { projectLegacyReceiptMail } from "../receipt-files/legacy-mail";
import {
  correctedReceiptFileUnavailable,
  needsCorrectedReceiptFile,
  receiptMailPayload,
} from "../receipt-files/mail-attachment";
import { ApiHttpError } from "../shared/http-errors";
import { asString, isRecord } from "../shared/json-coerce";

import type { ReceiptSnapshotContentV1 } from "../admin/contribution-operations/receipt-delivery";
import type { EmailConsentBlockReason } from "../email/consent";
import type { getAdminClient } from "@asym/database/supabase/admin";

type SupabaseAdminClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

type JsonRecord = Record<string, unknown>;

interface DonorReceiptIdentity {
  email: string;
  name: string;
}

export interface DonationReceiptEmail {
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
}

function formatMoney(cents: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    currency: currency.toUpperCase(),
    style: "currency",
  }).format(cents / 100);
}

function formatReceiptDate(value: Date) {
  return value.toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatSnapshotGiftDate(giftDate: string): string {
  const parsed = new Date(giftDate);
  if (Number.isNaN(parsed.getTime())) {
    return giftDate;
  }

  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(parsed);
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function loadDonorReceiptIdentity(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  donorId: string | null;
}): Promise<DonorReceiptIdentity> {
  if (!input.donorId) {
    throw new ApiHttpError(409, "Cannot send a receipt without a donor.");
  }

  const donorResult = await input.supabaseAdmin
    .from("donors")
    .select("id, profile_id, name, email")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.donorId)
    .single();

  if (donorResult.error || !isRecord(donorResult.data)) {
    throw new ApiHttpError(404, "Receipt donor not found.");
  }

  const donor = donorResult.data;
  let email = asString(donor.email);
  let name = asString(donor.name);

  const profileId = asString(donor.profile_id);
  if (profileId && (!email || !name)) {
    const profileResult = await input.supabaseAdmin
      .from("profiles")
      .select("email, display_name, first_name, last_name")
      .eq("id", profileId)
      .maybeSingle();
    if (profileResult.error) {
      throw new Error(profileResult.error.message);
    }
    const profile: JsonRecord = isRecord(profileResult.data)
      ? profileResult.data
      : {};
    email ??= asString(profile.email);
    name ??=
      asString(profile.display_name) ??
      [asString(profile.first_name), asString(profile.last_name)]
        .filter(Boolean)
        .join(" ")
        .trim();
  }

  if (!email) {
    throw new ApiHttpError(409, "Cannot send a receipt without donor email.");
  }

  return {
    email,
    name: name || "Donor",
  };
}

function ordinaryReceiptKey(
  tenantId: string,
  donationId: string,
  stagedGiftId: string,
) {
  return `donation-receipt/${tenantId}/${donationId}/${stagedGiftId}`;
}

export function buildDonationReceiptEmail(input: {
  tenantId: string;
  donationId: string;
  stagedGiftId: string;
  donorName: string;
  amount: number;
  currency: string;
  receiptDate: Date;
}): DonationReceiptEmail {
  const formattedAmount = formatMoney(input.amount, input.currency);
  const receiptDate = formatReceiptDate(input.receiptDate);
  const safeName = escapeHtml(input.donorName);

  return {
    html: [
      `<p>Hello ${safeName},</p>`,
      `<p>Thank you for your gift of <strong>${formattedAmount}</strong> on ${receiptDate}.</p>`,
      `<p>Donation ID: <code>${escapeHtml(input.donationId)}</code></p>`,
    ].join("\n"),
    idempotencyKey: ordinaryReceiptKey(
      input.tenantId,
      input.donationId,
      input.stagedGiftId,
    ),
    subject: `Your donation receipt for ${formattedAmount}`,
    text: [
      `Hello ${input.donorName},`,
      `Thank you for your gift of ${formattedAmount} on ${receiptDate}.`,
      `Donation ID: ${input.donationId}`,
    ].join("\n\n"),
  };
}

export function buildUpdatedDonationReceiptEmail(input: {
  tenantId: string;
  snapshotId: string;
  content: ReceiptSnapshotContentV1;
}): DonationReceiptEmail {
  const formattedAmount = formatMoney(
    input.content.effective.amountCents,
    input.content.currencyCode,
  );
  const giftDate = formatSnapshotGiftDate(input.content.giftDate);
  const safeName = escapeHtml(input.content.donorName);
  const affectedFields =
    input.content.affectedFields.length > 0
      ? input.content.affectedFields.join(", ")
      : "gift details";
  const designationItems = input.content.designationLines
    .map((line) => {
      const lineAmount = formatMoney(
        line.amountCents,
        input.content.currencyCode,
      );
      const parts = [
        line.fundName,
        line.missionaryName ? `Missionary: ${line.missionaryName}` : null,
        line.memo ? `Memo: ${line.memo}` : null,
      ].filter((part): part is string => Boolean(part));
      return `<li>${escapeHtml(parts.join(" | "))}: <strong>${escapeHtml(
        lineAmount,
      )}</strong></li>`;
    })
    .join("\n");
  const textDesignationLines = input.content.designationLines
    .map((line) => {
      const lineAmount = formatMoney(
        line.amountCents,
        input.content.currencyCode,
      );
      const parts = [
        line.fundName,
        line.missionaryName ? `Missionary: ${line.missionaryName}` : null,
        line.memo ? `Memo: ${line.memo}` : null,
      ].filter((part): part is string => Boolean(part));
      return `- ${parts.join(" | ")}: ${lineAmount}`;
    })
    .join("\n");

  return {
    html: [
      `<p>Hello ${safeName},</p>`,
      `<p>We corrected ${escapeHtml(affectedFields)} for your gift. Your updated receipt amount is <strong>${formattedAmount}</strong>.</p>`,
      `<p>Gift date: ${escapeHtml(giftDate)}</p>`,
      designationItems ? `<ul>${designationItems}</ul>` : "",
      `<p>Donation ID: <code>${escapeHtml(input.content.donationId)}</code></p>`,
      `<p>This updated receipt replaces any earlier receipt for this gift.</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
    idempotencyKey: `contribution-receipt-snapshot/${input.tenantId}/${input.snapshotId}/email`,
    subject: `Updated donation receipt for ${formattedAmount}`,
    text: [
      `Hello ${input.content.donorName},`,
      `We corrected ${affectedFields} for your gift. Your updated receipt amount is ${formattedAmount}.`,
      `Gift date: ${giftDate}`,
      textDesignationLines,
      `Donation ID: ${input.content.donationId}`,
      "This updated receipt replaces any earlier receipt for this gift.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

function consentSkipMessage(reason: EmailConsentBlockReason | null): string {
  switch (reason) {
    case "do_not_contact":
      return "Recipient has opted out of all outbound contact (do_not_contact).";
    case "do_not_email":
      return "Recipient has opted out of email (do_not_email).";
    case "suppressed":
      return "Recipient address is on the email suppression list.";
    default:
      return "The consent check refused this email.";
  }
}

export type ReceiptSendStatus =
  | "sent"
  | "already_sent"
  | "failed"
  | "suppressed"
  | "bounced"
  | "superseded"
  | "in_progress"
  | "unknown"
  | "not_sent"
  | "withheld";

export interface ReceiptSendResult {
  sendLogId: string | null;
  status: ReceiptSendStatus;
}

const SENDER_MISSING_REASON =
  "Connect Resend with a verified sender before sending receipts.";

const RECEIPT_SUPERSEDED_REASON =
  "This gift was corrected before its first receipt went out, so that receipt is not sent: the corrected receipt replaces it.";

export function receiptAnswer(
  outcome: MailOutcome,
  answer: "attempt" | "row",
): ReceiptSendResult {
  const sendLogId = outcome.recordId || null;
  if (
    outcome.status === "not_sent" &&
    outcome.errorCode === "receipt_superseded" &&
    !outcome.called
  ) {
    throw new ApiHttpError(409, RECEIPT_SUPERSEDED_REASON);
  }
  switch (outcome.status) {
    case "sent":
      return {
        sendLogId,
        status: outcome.called || answer === "row" ? "sent" : "already_sent",
      };
    case "bounced":
    case "complained":
      return { sendLogId, status: "bounced" };
    case "failed":
    case "suppressed":
    case "unknown":
      return { sendLogId, status: outcome.status };
    case "not_sent":
      if (outcome.errorCode === "sender_missing") {
        throw new ApiHttpError(
          409,
          SENDER_MISSING_REASON,
          undefined,
          "receipt_sender_missing",
        );
      }
      return { sendLogId, status: "not_sent" };
    default:
      return { sendLogId, status: "in_progress" };
  }
}

const contentOf = (receipt: DonationReceiptEmail) => ({
  subject: receipt.subject,
  html: receipt.html,
  text: receipt.text,
});

export async function receiptRecipientDonorId(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string | null;
}): Promise<string | null> {
  if (!input.stagedGiftId) return null;
  const gift = await loadStagedGiftById({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    stagedGiftId: input.stagedGiftId,
  });
  return gift.donorId;
}

type ReceiptGift = Awaited<ReturnType<typeof loadStagedGiftById>> & {
  corrections?: ContributionAdjustmentRecord[];
  correctedPaymentStatus?: string | null;
};

export function receiptTimestampKey(timestamp: string) {
  const tail = (timestamp.match(/\.(\d+)/)?.[1] ?? "")
    .padEnd(6, "0")
    .slice(3, 6);
  return new Date(timestamp).toISOString().slice(0, -1) + tail;
}

function correctedAt(gift: ReceiptGift, at: string | null) {
  return deriveEffectiveContribution({
    original: {
      amountCents: gift.amount,
      fundId: gift.fundId,
      missionaryId: gift.missionaryId,
      paymentStatus: "",
    },
    adjustments: (gift.corrections ?? []).filter(
      (correction) =>
        at === null ||
        (Number.isFinite(Date.parse(correction.createdAt)) &&
          receiptTimestampKey(correction.createdAt) <= receiptTimestampKey(at)),
    ),
  }).effective;
}

async function loadReceiptGift(
  input: {
    supabaseAdmin: SupabaseAdminClient;
    tenantId: string;
    stagedGiftId: string;
  },
  cutoff: string | null = null,
): Promise<ReceiptGift> {
  const gift = await loadStagedGiftById(input);
  const { data, error } = await input.supabaseAdmin
    .from("contribution_adjustments")
    .select("id, status, effective_values, created_at")
    .eq("tenant_id", gift.tenantId)
    .eq("donation_id", gift.donationId)
    .eq("status", "applied")
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  const corrections = (Array.isArray(data) ? data : [])
    .filter(isRecord)
    .map(mapContributionAdjustmentRow);
  if (corrections.length === 0) return gift;
  const corrected = { ...gift, corrections };
  return {
    ...corrected,
    correctedPaymentStatus:
      correctedAt(corrected, cutoff).paymentStatus || null,
  };
}

async function receiptRecipient(
  supabaseAdmin: SupabaseAdminClient,
  gift: { tenantId: string; donorId: string | null },
) {
  const donor = await loadDonorReceiptIdentity({
    tenantId: gift.tenantId,
    supabaseAdmin,
    donorId: gift.donorId,
  });
  return {
    donor,
    recipient: {
      kind: "donor" as const,
      id: gift.donorId ?? "",
      email: donor.email,
      name: donor.name,
      donorId: gift.donorId,
    },
  };
}

function receiptSubmission(
  gift: ReceiptGift,
  { donor, recipient }: Awaited<ReturnType<typeof receiptRecipient>>,
): MailSubmission {
  const receiptAt = (
    requestedAt: Date,
    timestamp = requestedAt.toISOString(),
    amount?: number,
  ) =>
    buildDonationReceiptEmail({
      tenantId: gift.tenantId,
      donationId: gift.donationId,
      stagedGiftId: gift.id,
      donorName: donor.name,
      amount: amount ?? correctedAt(gift, timestamp).amountCents,
      currency: gift.currency,
      receiptDate: requestedAt,
    });
  return {
    tenantId: gift.tenantId,
    purpose: "receipt",
    source: { kind: "staged_gift", id: gift.id },
    stagedGiftId: gift.id,
    recipient,
    submissionKey: ordinaryReceiptKey(gift.tenantId, gift.donationId, gift.id),
    followUp: true,
    metadata: {
      donationId: gift.donationId,
      source: "donation_receipt",
      stagedGiftId: gift.id,
    },
    refusalMessage: (consent) => consentSkipMessage(consent.reason),
    content: (requestedAt, timestamp, amount) =>
      contentOf(receiptAt(requestedAt, timestamp, amount)),
  };
}

export type ReceiptWithheld = "gift_refunded" | "gift_not_posted";

export function receiptWithheld(gift: {
  intakeFormat?: string | null;
  status: string;
  correctedPaymentStatus?: string | null;
}): ReceiptWithheld | null {
  if (
    gift.status === "refunded" ||
    gift.correctedPaymentStatus === "refunded"
  ) {
    return "gift_refunded";
  }
  if (gift.intakeFormat === "line_based" && gift.status !== "posted") {
    return "gift_not_posted";
  }
  return null;
}

async function receiptClock(client: SupabaseAdminClient): Promise<string> {
  const clock = await mailClient(client).rpc("mail_receipt_clock", {});
  if (clock.error) throw new Error(clock.error.message);
  if (
    typeof clock.data !== "string" ||
    !Number.isFinite(Date.parse(clock.data))
  ) {
    throw new Error("Receipt request time is unavailable.");
  }
  return clock.data;
}

export async function prepareStagedGiftReceipt(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  reviewedUnknown?: boolean;
}): Promise<MailSubmission> {
  const requestedAt = await receiptClock(input.supabaseAdmin);
  const gift = await loadReceiptGift(input, requestedAt);
  if (
    gift.intakeFormat === "line_based" &&
    receiptWithheld(gift) === "gift_not_posted"
  ) {
    throw new ApiHttpError(409, UNPOSTED_LINE_BASED_RECEIPT_REASON);
  }
  if (input.reviewedUnknown && needsCorrectedReceiptFile(gift.corrections))
    throw correctedReceiptFileUnavailable();
  if (input.reviewedUnknown && receiptWithheld(gift))
    throw new ApiHttpError(
      409,
      "This gift is no longer eligible for this receipt.",
    );
  const submission = receiptSubmission(
    gift,
    await receiptRecipient(input.supabaseAdmin, gift),
  );
  return {
    ...submission,
    receiptPayload: (request) =>
      receiptMailPayload(input.supabaseAdmin, gift, request),
    requestedAt,
  };
}

export interface LinkedReceiptAuthorization {
  requestKey: string;
  authorize: (tenantId: string, parentId: string) => Promise<void>;
  onReplay: () => void;
}
function existingReceiptStatus(status: string): ReceiptSendStatus {
  switch (status) {
    case "sent":
    case "failed":
    case "not_sent":
    case "suppressed":
    case "unknown":
      return status;
    case "bounced":
    case "complained":
      return "bounced";
    default:
      return "in_progress";
  }
}
export async function reviewReceiptResend(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  donorId: string | null;
  resendOf: string;
  latest?: Awaited<ReturnType<typeof readGiftReceiptAttempt>>;
  authorization?: LinkedReceiptAuthorization;
  expectedSource: { purpose: "receipt" | "updated_receipt"; id: string | null };
}) {
  const latest =
    input.latest === undefined
      ? await readGiftReceiptAttempt(
          input.supabaseAdmin,
          input.tenantId,
          input.stagedGiftId,
        )
      : input.latest;
  const parent =
    latest?.id === input.resendOf
      ? latest
      : await readGiftReceiptAttempt(
          input.supabaseAdmin,
          input.tenantId,
          input.stagedGiftId,
          input.resendOf,
        );
  if (!parent || !input.donorId || parent.recipient_id !== input.donorId)
    throw new ApiHttpError(404, "Receipt delivery not found.");
  if (!latest || (latest.id !== parent.id && latest.resend_of !== parent.id))
    throw new ApiHttpError(
      409,
      "Reload and review the current receipt delivery before sending another copy.",
    );
  if (input.authorization) {
    if (
      parent.purpose !== input.expectedSource.purpose ||
      parent.source_id !== input.expectedSource.id ||
      !input.expectedSource.id
    )
      throw new ApiHttpError(
        409,
        "The reviewed delivery does not belong to the current receipt.",
      );
    if (latest.resend_of === parent.id) {
      if (
        !isLinkedReceiptReplay(
          latest,
          parent.id,
          input.authorization.requestKey,
        )
      )
        throw new ApiHttpError(
          409,
          "A linked resend already exists. Reload the gift to review its delivery.",
        );
      input.authorization.onReplay();
      return {
        parent,
        latest,
        reconciled: false,
        inProgress: false,
        replay: existingReceiptStatus(latest.status),
      };
    }
    if (parent.status !== "unknown")
      throw new ApiHttpError(
        409,
        "This delivery is no longer unknown. Reload the gift.",
      );
    await input.authorization.authorize(input.tenantId, parent.id);
  }
  let reconciled = false;
  if (parent.status === "unknown") {
    const result = await mailClient(input.supabaseAdmin).rpc(
      "receipt_resend_authorized",
      {
        p_tenant_id: input.tenantId,
        p_delivery_id: parent.id,
        p_gift_id: input.stagedGiftId,
      },
    );
    if (result.error)
      throw new Error("Could not check receipt reconciliation.");
    reconciled = result.data === true;
  }
  if (!latest || (!reconciled && !receiptDeliveryIsResolved(parent.status)))
    throw new ApiHttpError(
      409,
      "Delivery is unresolved. Review the provider outcome before sending another receipt.",
    );
  const inProgress =
    latest.resend_of === parent.id &&
    (latest.status === "pending" || latest.status === "submitting");
  if (
    !inProgress &&
    !receiptDeliveryIsResolved(latest.status) &&
    !(reconciled && latest.id === parent.id)
  )
    throw new ApiHttpError(
      409,
      "Delivery is unresolved. Review the provider outcome before sending another receipt.",
    );
  return { parent, latest, reconciled, inProgress, replay: null };
}

export async function sendStagedGiftReceipt(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  resendOf?: string;
  authorization?: LinkedReceiptAuthorization;
  mail?: MailDependencies;
}): Promise<ReceiptSendResult> {
  const deps = input.mail ?? defaultMailDependencies(input.supabaseAdmin);
  const submission = await prepareStagedGiftReceipt({
    ...input,
    reviewedUnknown: !!input.authorization,
  });
  if (input.resendOf) {
    const { parent, latest, reconciled, inProgress, replay } =
      await reviewReceiptResend({
        ...input,
        resendOf: input.resendOf,
        donorId: submission.recipient.id,
        expectedSource: { purpose: "receipt", id: input.stagedGiftId },
      });
    if (replay) return { sendLogId: latest.id, status: replay };
    if (inProgress) return { sendLogId: latest.id, status: "in_progress" };
    if (parent.purpose === "updated_receipt")
      throw correctedReceiptFileUnavailable();
    if (latest.resend_of === parent.id) {
      submission.submissionKey = latest.idempotency_key;
    } else {
      submission.resendOf = parent.id;
      submission.reconciled = reconciled;
      if (input.authorization)
        submission.metadata = {
          ...submission.metadata,
          receipt_resend_request_key: input.authorization.requestKey,
        };
    }
    submission.followUp = false;
  }
  const outcome = await deliverMail(
    mailClient(input.supabaseAdmin),
    submission,
    deps,
  );
  return receiptAnswer(outcome, "attempt");
}

export async function rebuildStagedGiftReceipt(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
}): Promise<
  | { withheld: ReceiptWithheld; submission: null }
  | { withheld: null; submission: MailSubmission }
> {
  const gift = await loadReceiptGift(input);
  const withheld = receiptWithheld(gift);
  if (withheld !== null) return { withheld, submission: null };
  return {
    withheld: null,
    submission: {
      ...receiptSubmission(
        gift,
        await receiptRecipient(input.supabaseAdmin, gift),
      ),
      receiptPayload: (request) =>
        receiptMailPayload(input.supabaseAdmin, gift, request),
    },
  };
}

export async function sendUpdatedReceiptSnapshotEmail(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  snapshotId: string;
  content: ReceiptSnapshotContentV1;
  resendOf?: string;
  existingSubmissionKey?: string;
  reconciled?: boolean;
  requestKey?: string;
  resumeReservation?: boolean;
  beforeSend?: () => Promise<boolean>;
  mail?: MailDependencies;
}): Promise<ReceiptSendResult> {
  const gift = await loadReceiptGift(input);
  if (gift.receiptStatus !== "sent" && receiptWithheld(gift) !== null) {
    const client = mailClient(input.supabaseAdmin);
    const prior = await client.rpc("correction_receipt_latest_attempt", {
      p_tenant_id: gift.tenantId,
      p_snapshot_id: input.snapshotId,
    });
    if (prior.error)
      throw new Error(
        "Could not establish the outcome of the earlier receipt.",
      );
    const attempt = Array.isArray(prior.data) ? prior.data[0] : null;
    if (attempt?.status === "submitting" || attempt?.status === "unknown")
      return { sendLogId: attempt.id ?? null, status: "unknown" };
    const accepted = await client.rpc("receipt_donor_has_accepted", {
      p_tenant_id: gift.tenantId,
      p_gift_id: gift.id,
      p_donor_id: gift.donorId,
    });
    if (accepted.error)
      throw new Error("Could not verify the original donor's receipt history.");
    if (accepted.data !== true || receiptWithheld(gift) !== "gift_refunded")
      return { sendLogId: null, status: "withheld" };
  }
  const { recipient } = await receiptRecipient(input.supabaseAdmin, gift);
  const deps = input.mail ?? defaultMailDependencies(input.supabaseAdmin);
  if ((await deps.readSender(gift.tenantId)) === null) {
    throw new ApiHttpError(
      409,
      SENDER_MISSING_REASON,
      undefined,
      "receipt_sender_missing",
    );
  }
  let historicalKey: string | undefined;
  const posted = gift.intakeFormat === "line_based";
  if (posted) {
    const prior = await readPostedCorrectionAttempt(
      input.supabaseAdmin,
      gift.tenantId,
      gift.id,
      input.snapshotId,
    );
    if (
      !prior ||
      input.resendOf ||
      ["not_sent", "suppressed", "failed"].includes(prior.status) ||
      (isRecord(prior.metadata) &&
        "receipt_attachment_version" in prior.metadata)
    )
      throw correctedReceiptFileUnavailable();
    historicalKey = prior.idempotency_key;
  }
  const safeContent = await projectLegacyReceiptMail(
    input.supabaseAdmin,
    gift.tenantId,
    input.content,
  );
  if (historicalKey && safeContent !== input.content)
    throw new ApiHttpError(
      409,
      "The correction was applied. Its earlier receipt may contain a withdrawn name. Review the delivery before reissuing it.",
      undefined,
      "receipt_awaiting_safe_reissue",
    );
  const receipt = buildUpdatedDonationReceiptEmail({
    tenantId: gift.tenantId,
    snapshotId: input.snapshotId,
    content: safeContent,
  });
  const outcome = await deliverMail(
    mailClient(input.supabaseAdmin),
    {
      tenantId: gift.tenantId,
      purpose: "updated_receipt",
      requestedAt: await receiptClock(input.supabaseAdmin),
      source: { kind: "receipt_snapshot", id: input.snapshotId },
      stagedGiftId: gift.id,
      recipient,
      submissionKey:
        historicalKey ?? input.existingSubmissionKey ?? receipt.idempotencyKey,
      receiptPayload: historicalKey
        ? () => Promise.resolve({ existingKey: historicalKey as string })
        : undefined,
      followUp:
        !input.resendOf &&
        !input.existingSubmissionKey &&
        !input.resumeReservation,
      resendOf: input.existingSubmissionKey ? undefined : input.resendOf,
      reconciled: !input.existingSubmissionKey && input.reconciled,
      metadata: {
        donationId: gift.donationId,
        source: "updated_donation_receipt",
        ...(input.requestKey
          ? { receipt_resend_request_key: input.requestKey }
          : {}),
        stagedGiftId: gift.id,
        receiptSnapshotId: input.snapshotId,
        adjustmentId: input.content.adjustmentId ?? null,
      },
      refusalMessage: (consent) => consentSkipMessage(consent.reason),
      beforeOpen: input.beforeSend,
      content: () => contentOf(receipt),
    },
    deps,
  );
  if (
    outcome.withdrawn ||
    (outcome.status === "not_sent" &&
      !outcome.called &&
      outcome.errorCode === "receipt_superseded")
  ) {
    return { sendLogId: outcome.recordId || null, status: "superseded" };
  }
  if (
    !outcome.called &&
    outcome.errorCode === "gift_refunded" &&
    outcome.status !== "unknown"
  ) {
    return { sendLogId: outcome.recordId || null, status: "withheld" };
  }
  return receiptAnswer(outcome, "row");
}
