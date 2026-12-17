import { rpcArgs } from "@asym/database/types";
import {
  defaultMailDependencies,
  deliverMail,
  mailClient,
} from "../../../../packages/api/src/email/gateway";
import type { MailDependencies } from "../../../../packages/api/src/email/gateway";
import {
  prepareStagedGiftReceipt,
  receiptAnswer,
} from "../../../../packages/api/src/giving/receipts";
import type { ReceiptSendResult } from "../../../../packages/api/src/giving/receipts";
import { formatMoney } from "../../../../packages/api/src/money";

export interface LegacyReceiptSnapshotFixtureContent {
  version: 1;
  donationId: string;
  donorName: string;
  giftDate: string;
  currencyCode: string;
  effective: {
    amountCents: number;
    fundId: string | null;
    missionaryId: string | null;
    paymentStatus: string;
  };
  designationLines: {
    id: string;
    amountCents: number;
    fundId: string | null;
    fundName: string | null;
    missionaryId: string | null;
    missionaryName: string | null;
    memo: string | null;
  }[];
  affectedFields: string[];
  adjustmentId: string | null;
  generatedAt: string;
}

export async function sendPriorBuildReceipt(
  input: Parameters<typeof prepareStagedGiftReceipt>[0] & {
    mail: MailDependencies;
  },
) {
  const request = await prepareStagedGiftReceipt(input);
  const { receiptPayload: _storedFile, ...priorRequest } = request;

  return receiptAnswer(
    await deliverMail(
      mailClient(input.supabaseAdmin),
      priorRequest,
      input.mail,
    ),
    "attempt",
  );
}

export async function sendLegacySnapshotReceiptFixture(input: {
  supabaseAdmin: Parameters<
    typeof prepareStagedGiftReceipt
  >[0]["supabaseAdmin"];
  tenantId: string;
  stagedGiftId: string;
  snapshotId: string;
  content: LegacyReceiptSnapshotFixtureContent;
  resendOf?: string;
  reconciled?: boolean;
  beforeSend?: () => Promise<boolean>;
  mail?: MailDependencies;
}): Promise<ReceiptSendResult> {
  const { data: giftRow } = await input.supabaseAdmin
    .from("staged_gifts")
    .select("status, receipt_status, donor_id")
    .eq("tenant_id", input.tenantId)
    .eq("id", input.stagedGiftId)
    .maybeSingle();

  if (
    giftRow &&
    giftRow.receipt_status !== "sent" &&
    giftRow.status === "refunded"
  ) {
    const client = mailClient(input.supabaseAdmin);

    const prior = await client.rpc("correction_receipt_latest_attempt", {
      p_tenant_id: input.tenantId,
      p_snapshot_id: input.snapshotId,
    });

    const attempt = Array.isArray(prior.data) ? prior.data[0] : undefined;

    if (attempt?.status === "submitting" || attempt?.status === "unknown") {
      return { sendLogId: null, status: "unknown" };
    }

    const accepted = await client.rpc(
      "receipt_donor_has_accepted",
      rpcArgs("receipt_donor_has_accepted", {
        p_tenant_id: input.tenantId,
        p_gift_id: input.stagedGiftId,
        p_donor_id: giftRow.donor_id,
      }),
    );

    if (accepted.data !== true) {
      return { sendLogId: null, status: "withheld" };
    }
  }

  const base = await prepareStagedGiftReceipt({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
    stagedGiftId: input.stagedGiftId,
  });

  const formattedAmount = formatMoney(
    input.content.effective.amountCents,
    input.content.currencyCode,
    "en-US",
  );

  const subject = `Updated donation receipt for ${formattedAmount}`;

  const notice =
    "This updated receipt replaces any earlier receipt for this gift.";

  const text = `${subject}\n${notice}\nAmount: ${formattedAmount}`;
  const html = `<p>${subject}</p><p>${notice}</p><p>${formattedAmount}</p>`;
  const deps = input.mail ?? defaultMailDependencies(input.supabaseAdmin);

  const outcome = await deliverMail(
    mailClient(input.supabaseAdmin),
    {
      tenantId: input.tenantId,
      purpose: "updated_receipt",
      requestedAt: base.requestedAt,
      source: { kind: "receipt_snapshot", id: input.snapshotId },
      stagedGiftId: input.stagedGiftId,
      recipient: base.recipient,
      submissionKey: `updated-donation-receipt:${input.tenantId}:${input.snapshotId}`,
      followUp: !input.resendOf,
      resendOf: input.resendOf,
      reconciled: input.reconciled,
      metadata: {
        donationId: input.content.donationId,
        source: "updated_donation_receipt",
        stagedGiftId: input.stagedGiftId,
        receiptSnapshotId: input.snapshotId,
        adjustmentId: input.content.adjustmentId ?? null,
      },
      beforeOpen: input.beforeSend,
      content: () => ({ subject, html, text }),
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
