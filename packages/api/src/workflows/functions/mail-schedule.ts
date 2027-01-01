import type { JsonObject } from "@asym/database/types";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import {
  expireSupportMail,
  releaseDueSupportMail,
} from "../../admin/support-hub/address-mail";
import { retryFrozenMail } from "../../email/frozen-mail-schedule";
import { defaultMailDependencies } from "../../email/gateway";
import type { MailDependencies } from "../../email/gateway";
import {
  deliverReceiptRequest,
  receiptRequestWork,
  runMailPart,
} from "../../email/mail-part";
import { sendStagedGiftReceipt } from "../../giving/receipts";
import { ApiHttpError } from "../../shared/http-errors";
import { asString, isRecord } from "../../shared/json-coerce";
import { requireWorkflowAdminClient } from "../admin-client";
import {
  CONTRIBUTION_RECEIPT_RESEND_EVENT,
  receiptResendEvent,
  SUPPORT_MAIL_EVENT,
} from "../events";
import { inngest } from "../inngest/client";
import { receiptResendPickupArgs } from "../receipt-resend-pickup";

type MailScheduleClient = ReturnType<typeof requireWorkflowAdminClient>;

function mailScheduleClient(): MailScheduleClient {
  return requireWorkflowAdminClient("mail_schedule");
}

const releaseSupportMail = async () => ({
  supportMail: await releaseDueSupportMail(mailScheduleClient()),
});

const mailScheduleErrorSchema = z.object({ error: z.string() });

function valueOf<T>(part: PromiseSettledResult<T>): T {
  if (part.status === "rejected") {
    throw part.reason;
  }

  return part.value;
}

export async function runMailParts<Receipts extends object, Replies>(parts: {
  receipts: () => Promise<Receipts>;
  supportReplies: () => Promise<Replies>;
}) {
  let receipts: Receipts;
  let supportReplies: Replies;

  try {
    receipts = await parts.receipts();
  } finally {
    supportReplies = await parts.supportReplies();
  }

  return { ...receipts, supportReplies };
}

async function runWithAdminClient() {
  const client = mailScheduleClient();

  const [released, emptied] = await Promise.allSettled([
    releaseDueSupportMail(client),
    expireSupportMail(client),
  ]);

  const mail = await runMailParts({
    receipts: () =>
      runMailPart({
        supabaseAdmin: client,
        deps: defaultMailDependencies(client),
      }),
    supportReplies: () => retryFrozenMail(client, "support_reply"),
  });

  return {
    ...mail,
    replyMailboxChecks: await retryFrozenMail(client, "reply_mailbox_check"),
    replyRouteChecks: await retryFrozenMail(client, "reply_route_check"),
    supportMail: valueOf(released),
    supportMailEmptied: valueOf(emptied),
  };
}

type MailScheduleResult =
  | Awaited<ReturnType<typeof runWithAdminClient>>
  | Awaited<ReturnType<typeof releaseSupportMail>>
  | JsonObject;

export async function mailScheduleHandler(
  run: () => Promise<MailScheduleResult> = runWithAdminClient,
): Promise<MailScheduleResult> {
  const result = await run();
  const parsedError = mailScheduleErrorSchema.safeParse(result);

  if (parsedError.success) {
    throw new Error(parsedError.data.error);
  }

  return result;
}

export const mailSchedule = inngest.createFunction(
  {
    id: "mail-schedule",
    triggers: [{ cron: "*/30 * * * *" }, { event: SUPPORT_MAIL_EVENT }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async ({ event }) =>
    await mailScheduleHandler(
      event.name === SUPPORT_MAIL_EVENT
        ? releaseSupportMail
        : runWithAdminClient,
    ),
);

function resendRef(
  envelope: z.ZodSafeParseResult<z.infer<typeof receiptResendEvent>>,
  eventId: string | undefined,
) {
  if (
    !envelope.success ||
    eventId !==
      `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${envelope.data.dispatchRequestId}`
  ) {
    throw new NonRetriableError("Invalid receipt resend event");
  }

  return {
    id: envelope.data.dispatchRequestId,
    eventId,
    tenantId: envelope.data.tenantId,
    stagedGiftId: envelope.data.subject.id,
  };
}

export async function processReceiptResend(
  data: JsonObject,
  eventId: string | undefined,
  deps: { client?: MailScheduleClient; mail?: MailDependencies } = {},
) {
  const ref = resendRef(receiptResendEvent.safeParse(data), eventId);
  const client = deps.client ?? mailScheduleClient();

  const ledger = await client
    .from("workflow_dispatch_requests")
    .select("id, status, context")
    .eq("id", ref.id)
    .eq("tenant_id", ref.tenantId)
    .eq("product_area", "contributions")
    .eq("workflow_name", CONTRIBUTION_RECEIPT_RESEND_EVENT)
    .eq("subject_type", "staged_gift")
    .eq("subject_id", ref.stagedGiftId)
    .maybeSingle();

  if (ledger.error) {
    throw new Error("receipt_resend_ledger_unreadable");
  }

  if (!ledger.data || ledger.data.status === "dead_letter") {
    return "inactive";
  }

  const marked = await client.rpc(
    "record_workflow_dispatch_outcome",
    receiptResendPickupArgs({
      dispatchRequestId: ref.id,
      eventId: ref.eventId,
    }),
  );

  if (marked.error) {
    throw new Error("receipt_resend_pickup_unrecorded");
  }

  const context = isRecord(ledger.data.context) ? ledger.data.context : {};

  if ("factsId" in context) {
    const outcome = await deliverReceiptRequest(
      client,
      ref,
      deps.mail ?? defaultMailDependencies(client),
    );

    return outcome.status;
  }

  const resendOf = asString(context.resendOf);
  const donationId = asString(context.donationId);

  if (!donationId) {
    return "inactive";
  }

  try {
    const input: Parameters<typeof sendStagedGiftReceipt>[0] = {
      supabaseAdmin: client,
      tenantId: ref.tenantId,
      stagedGiftId: ref.stagedGiftId,
      dispatchDonationId: donationId,
    };

    if (resendOf) {
      input.resendOf = resendOf;
    }

    if (deps.mail) {
      input.mail = deps.mail;
    }

    const receipt = await sendStagedGiftReceipt(input);

    return receipt.status;
  } catch (error) {
    if (error instanceof ApiHttpError && error.status < 500) {
      console.warn("[workflows] receipt_resend_refused", {
        status: error.status,
      });

      await receiptRequestWork(client, ref, "receipt_preparation_failed");

      return "refused";
    }

    throw error;
  }
}

export const receiptResendDispatch = inngest.createFunction(
  {
    id: "receipt-resend-dispatch",
    triggers: [{ event: CONTRIBUTION_RECEIPT_RESEND_EVENT }],
    retries: 4,
    onFailure: async ({ event }) => {
      const original = event.data.event;

      if (original.name === CONTRIBUTION_RECEIPT_RESEND_EVENT) {
        const ref = resendRef(
          receiptResendEvent.safeParse(original.data),
          original.id,
        );

        await receiptRequestWork(
          mailScheduleClient(),
          ref,
          "receipt_preparation_failed",
        );
      }
    },
    concurrency: [{ key: "event.data.dispatchRequestId", limit: 1 }],
  },
  async ({ event }) => await processReceiptResend(event.data, event.id),
);
