import {
  isLinkedReceiptReplay,
  readGiftReceiptAttempt,
} from "./receipt-attempt";
import { receiptWithheld } from "./receipt-withheld";
import type { ReceiptWithheld } from "./receipt-withheld";
import { loadStagedGiftById } from "./staged-gifts";
import {
  UNPOSTED_LINE_BASED_RECEIPT_REASON,
  receiptDeliveryIsResolved,
} from "../admin/contribution-operations/catalog";
import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
} from "../admin/contribution-shared/effective-values";
import type { ContributionAdjustmentRecord } from "../admin/contribution-shared/effective-values";
import { isBareMailbox } from "../email/address";
import {
  defaultMailDependencies,
  deliverMail,
  mailClient,
} from "../email/gateway";
import type {
  MailDependencies,
  MailOutcome,
  MailSubmission,
  PostedReceiptFacts,
} from "../email/gateway";
import { formatMoney } from "../money";
import {
  correctedReceiptFileUnavailable,
  needsCorrectedReceiptFile,
  pinnedReceiptPayload,
  receiptMailPayload,
} from "../receipt-files/mail-attachment";
import type { ReceiptTargetPins } from "../receipt-files/mail-attachment";
import { ApiHttpError } from "../shared/http-errors";
import { asString, isRecord } from "../shared/json-coerce";
import { linkedLoginsByParty } from "../shared/queries";

import type { EmailConsentBlockReason } from "../email/consent";
import type { getAdminClient } from "@asym/database/supabase/admin";

type SupabaseAdminClient = NonNullable<
  ReturnType<typeof getAdminClient>["client"]
>;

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

function formatReceiptDate(value: Date) {
  return value.toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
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
    .select("id, party_id, name, email")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.donorId)
    .single();

  if (donorResult.error || !isRecord(donorResult.data)) {
    throw new ApiHttpError(404, "Receipt donor not found.");
  }

  const donor = donorResult.data;
  const donorEmail = asString(donor.email);
  let email = donorEmail && isBareMailbox(donorEmail) ? donorEmail : null;
  let name = asString(donor.name);

  const partyId = asString(donor.party_id);

  const profileId = partyId
    ? ((
        await linkedLoginsByParty(input.supabaseAdmin, input.tenantId, [
          partyId,
        ])
      ).get(partyId) ?? null)
    : null;

  if (profileId && (!email || !name)) {
    const profileResult = await input.supabaseAdmin
      .from("profiles")
      .select("email, display_name, first_name, last_name")
      .eq("id", profileId)
      .maybeSingle();

    if (profileResult.error) {
      throw new Error(profileResult.error.message);
    }

    const profile = profileResult.data;

    if (profile) {
      email ??= asString(profile.email);
      name ??=
        asString(profile.display_name) ??
        [asString(profile.first_name), asString(profile.last_name)]
          .filter(Boolean)
          .join(" ")
          .trim();
    }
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
  const formattedAmount = formatMoney(input.amount, input.currency, "en-US");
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

function consentSkipMessage(reason: EmailConsentBlockReason | null): string {
  if (reason === null) {
    return "The consent check refused this email.";
  }

  switch (reason) {
    case "do_not_contact": {
      return "Recipient has opted out of all outbound contact (do_not_contact).";
    }

    case "do_not_email": {
      return "Recipient has opted out of email (do_not_email).";
    }

    case "suppressed": {
      return "Recipient address is on the email suppression list.";
    }

    default: {
      return "The consent check refused this email.";
    }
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
    case "sent": {
      return {
        sendLogId,
        status: outcome.called || answer === "row" ? "sent" : "already_sent",
      };
    }

    case "bounced":
    case "complained": {
      return { sendLogId, status: "bounced" };
    }

    case "failed":
    case "suppressed":
    case "unknown": {
      return { sendLogId, status: outcome.status };
    }

    case "not_sent": {
      if (outcome.errorCode === "sender_missing") {
        throw new ApiHttpError(
          409,
          SENDER_MISSING_REASON,
          undefined,
          "receipt_sender_missing",
        );
      }

      return { sendLogId, status: "not_sent" };
    }

    case "pending":
    case "submitting": {
      return { sendLogId, status: "in_progress" };
    }

    default: {
      return outcome.status satisfies never;
    }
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
  if (!input.stagedGiftId) {
    return null;
  }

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
  const tail = (/\.(\d+)/.exec(timestamp)?.[1] ?? "")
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

  if (error) {
    throw new Error(error.message);
  }

  const corrections = (Array.isArray(data) ? data : [])
    .filter(isRecord)
    .map(mapContributionAdjustmentRow);

  if (corrections.length === 0) {
    return gift;
  }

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

function formatPostedGiftDate(value: string) {
  const iso = value.includes("T") ? value : `${value}T00:00:00.000Z`;

  return new Date(iso).toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

const RECEIPT_REPLACES_PRIOR =
  "This receipt replaces any earlier receipt for this gift.";

function buildPostedReceiptEmail(input: {
  tenantId: string;
  donationId: string;
  stagedGiftId: string;
  facts: PostedReceiptFacts;
}): DonationReceiptEmail {
  const formattedAmount = formatMoney(
    input.facts.amountCents,
    input.facts.currency,
    "en-US",
  );

  const giftDate = formatPostedGiftDate(input.facts.giftDate);
  const safeName = escapeHtml(input.facts.donorName);

  const versionSuffix =
    input.facts.factsVersion > 1 ? ` (v${input.facts.factsVersion})` : "";

  const receiptRef = `Receipt #${input.facts.receiptNumber}${versionSuffix}`;
  const replaces = input.facts.replacesPrior ? [RECEIPT_REPLACES_PRIOR] : [];

  return {
    html: [
      `<p>Hello ${safeName},</p>`,
      `<p>Thank you for your gift of <strong>${formattedAmount}</strong> on ${giftDate}.</p>`,
      `<p>${escapeHtml(receiptRef)} · Donation ID: <code>${escapeHtml(input.donationId)}</code></p>`,
      ...replaces.map((line) => `<p>${line}</p>`),
    ].join("\n"),
    idempotencyKey: ordinaryReceiptKey(
      input.tenantId,
      input.donationId,
      input.stagedGiftId,
    ),
    subject: `Your donation receipt for ${formattedAmount}`,
    text: [
      `Hello ${input.facts.donorName},`,
      `Thank you for your gift of ${formattedAmount} on ${giftDate}.`,
      `${receiptRef} · Donation ID: ${input.donationId}`,
      ...replaces,
    ].join("\n\n"),
  };
}

function receiptSubmission(
  gift: ReceiptGift,
  { donor, recipient }: Awaited<ReturnType<typeof receiptRecipient>>,
): MailSubmission {
  const frozenPreCutoverReceipt = (
    requestedAt: Date,
    timestamp = requestedAt.toISOString(),
    amount?: number,
  ) =>
    contentOf(
      buildDonationReceiptEmail({
        tenantId: gift.tenantId,
        donationId: gift.donationId,
        stagedGiftId: gift.id,
        donorName: donor.name,
        amount: amount ?? correctedAt(gift, timestamp).amountCents,
        currency: gift.currency,
        receiptDate: requestedAt,
      }),
    );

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
    content: (requestedAt, timestamp, facts) =>
      facts
        ? contentOf(
            buildPostedReceiptEmail({
              tenantId: gift.tenantId,
              donationId: gift.donationId,
              stagedGiftId: gift.id,
              facts,
            }),
          )
        : frozenPreCutoverReceipt(requestedAt, timestamp),
    preCutoverContent: (requestedAt, timestamp, amount) =>
      frozenPreCutoverReceipt(requestedAt, timestamp, amount),
  };
}

function isTimestampString(value: string | null | undefined): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

async function receiptClock(client: SupabaseAdminClient): Promise<string> {
  const clock = await mailClient(client).rpc("mail_receipt_clock", {});

  if (clock.error) {
    throw new Error(clock.error.message);
  }

  if (!isTimestampString(clock.data)) {
    throw new Error("Receipt request time is unavailable.");
  }

  return clock.data;
}

function assertReviewedReceiptEligible(gift: ReceiptGift) {
  if (needsCorrectedReceiptFile(gift.corrections)) {
    throw correctedReceiptFileUnavailable();
  }

  if (receiptWithheld(gift)) {
    throw new ApiHttpError(
      409,
      "This gift is no longer eligible for this receipt.",
    );
  }
}

async function prepareReceipt(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  reviewedUnknown?: boolean;
}): Promise<{ gift: ReceiptGift; submission: MailSubmission }> {
  const requestedAt = await receiptClock(input.supabaseAdmin);
  const gift = await loadReceiptGift(input, requestedAt);

  if (
    gift.intakeFormat === "line_based" &&
    receiptWithheld(gift) === "gift_not_posted"
  ) {
    throw new ApiHttpError(409, UNPOSTED_LINE_BASED_RECEIPT_REASON);
  }

  if (input.reviewedUnknown) {
    assertReviewedReceiptEligible(gift);
  }

  const submission = receiptSubmission(
    gift,
    await receiptRecipient(input.supabaseAdmin, gift),
  );

  return {
    gift,
    submission: {
      ...submission,
      receiptPayload: (request) =>
        receiptMailPayload(input.supabaseAdmin, gift, request),
      requestedAt,
    },
  };
}

export async function prepareStagedGiftReceipt(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  reviewedUnknown?: boolean;
}): Promise<MailSubmission> {
  return (await prepareReceipt(input)).submission;
}

export async function prepareReceiptTarget(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  pins: ReceiptTargetPins;
}): Promise<MailSubmission> {
  const { gift, submission } = await prepareReceipt(input);

  return {
    ...submission,
    submissionKey: `receipt-reissue/${input.pins.factsId}`,
    followUp: false,
    metadata: {
      ...submission.metadata,
      receipt_target: input.pins.factsId,
      receipt_facts_id: input.pins.factsId,
      receipt_facts_version: String(input.pins.factsVersion),
      receipt_file_id: input.pins.fileId,
      receipt_template_version: String(input.pins.templateVersion),
      receipt_sha256: input.pins.sha256,
    },
    receiptPayload: () =>
      pinnedReceiptPayload(input.supabaseAdmin, gift, input.pins),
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
    case "unknown": {
      return status;
    }

    case "bounced":
    case "complained": {
      return "bounced";
    }

    default: {
      return "in_progress";
    }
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

  if (!parent || !input.donorId || parent.recipient_id !== input.donorId) {
    throw new ApiHttpError(404, "Receipt delivery not found.");
  }

  if (!latest || (latest.id !== parent.id && latest.resend_of !== parent.id)) {
    throw new ApiHttpError(
      409,
      "Reload and review the current receipt delivery before sending another copy.",
    );
  }

  if (input.authorization) {
    if (
      parent.purpose !== input.expectedSource.purpose ||
      parent.source_id !== input.expectedSource.id ||
      !input.expectedSource.id
    ) {
      throw new ApiHttpError(
        409,
        "The reviewed delivery does not belong to the current receipt.",
      );
    }

    if (latest.resend_of === parent.id) {
      if (
        !isLinkedReceiptReplay(
          latest,
          parent.id,
          input.authorization.requestKey,
        )
      ) {
        throw new ApiHttpError(
          409,
          "A linked resend already exists. Reload the gift to review its delivery.",
        );
      }

      input.authorization.onReplay();

      return {
        parent,
        latest,
        reconciled: false,
        inProgress: false,
        replay: existingReceiptStatus(latest.status),
      };
    }

    if (parent.status !== "unknown") {
      throw new ApiHttpError(
        409,
        "This delivery is no longer unknown. Reload the gift.",
      );
    }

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

    if (result.error) {
      throw new Error("Could not check receipt reconciliation.");
    }

    reconciled = Object.is(result.data, true);
  }

  if (!reconciled && !receiptDeliveryIsResolved(parent.status)) {
    throw new ApiHttpError(
      409,
      "Delivery is unresolved. Review the provider outcome before sending another receipt.",
    );
  }

  const inProgress =
    latest.resend_of === parent.id &&
    (latest.status === "pending" || latest.status === "submitting");

  if (
    !inProgress &&
    !receiptDeliveryIsResolved(latest.status) &&
    !(reconciled && latest.id === parent.id)
  ) {
    throw new ApiHttpError(
      409,
      "Delivery is unresolved. Review the provider outcome before sending another receipt.",
    );
  }

  return { parent, latest, reconciled, inProgress, replay: null };
}

export async function sendStagedGiftReceipt(input: {
  supabaseAdmin: SupabaseAdminClient;
  tenantId: string;
  stagedGiftId: string;
  dispatchDonationId?: string;
  resendOf?: string;
  authorization?: LinkedReceiptAuthorization;
  mail?: MailDependencies;
}): Promise<ReceiptSendResult> {
  const deps = input.mail ?? defaultMailDependencies(input.supabaseAdmin);

  const { gift, submission } = await prepareReceipt({
    ...input,
    reviewedUnknown: !!input.authorization,
  });

  if (input.dispatchDonationId) {
    if (input.dispatchDonationId !== gift.donationId) {
      throw new ApiHttpError(
        409,
        "The receipt request does not match this gift.",
      );
    }

    if (gift.intakeFormat === "line_based") {
      const posted = await input.supabaseAdmin
        .from("posted_gifts")
        .select("id")
        .eq("tenant_id", input.tenantId)
        .eq("donation_id", input.dispatchDonationId)
        .eq("staged_gift_id", input.stagedGiftId)
        .maybeSingle();

      if (posted.error) {
        throw new Error("Could not check the receipt request's gift.");
      }

      if (!posted.data) {
        throw new ApiHttpError(409, "The posted receipt is unavailable.");
      }

      const head = await input.supabaseAdmin
        .from("gift_receipt_facts")
        .select("facts_version,fact_reason")
        .eq("tenant_id", input.tenantId)
        .eq("posted_gift_id", posted.data.id)
        .order("facts_version", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (head.error) {
        throw new Error("Could not check the receipt request's version.");
      }

      if (head.data?.facts_version !== 1 || head.data.fact_reason === "void") {
        throw new ApiHttpError(
          409,
          "The receipt has changed since the request.",
        );
      }
    }
  }

  if (input.resendOf) {
    const { parent, latest, reconciled, inProgress, replay } =
      await reviewReceiptResend({
        ...input,
        resendOf: input.resendOf,
        donorId: submission.recipient.id,
        expectedSource: { purpose: "receipt", id: input.stagedGiftId },
      });

    if (replay) {
      return { sendLogId: latest.id, status: replay };
    }

    if (inProgress) {
      return { sendLogId: latest.id, status: "in_progress" };
    }

    if (reconciled && !input.authorization) {
      assertReviewedReceiptEligible(gift);
    }

    if (parent.purpose === "updated_receipt") {
      throw correctedReceiptFileUnavailable();
    }

    if (latest.resend_of === parent.id) {
      submission.submissionKey = latest.idempotency_key;
    } else {
      submission.resendOf = parent.id;
      submission.reconciled = reconciled;

      if (input.authorization) {
        submission.metadata = {
          ...submission.metadata,
          receipt_resend_request_key: input.authorization.requestKey,
        };
      }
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

  if (withheld !== null) {
    return { withheld, submission: null };
  }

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
