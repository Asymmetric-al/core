import {
  abandonMail,
  deliverMail,
  mailClient,
  withholdMail,
  withoutAddress,
} from "./gateway";
import type { MailClient, MailDependencies } from "./gateway";
import {
  prepareStagedGiftReceipt,
  rebuildStagedGiftReceipt,
} from "../giving/receipts";
import { asString, isRecord } from "../shared/json-coerce";

import type { ReceiptReissueDue } from "@asym/database/types";

function isReissueDue(value: unknown): value is ReceiptReissueDue {
  return (
    isRecord(value) &&
    typeof value.tenant_id === "string" &&
    typeof value.staged_gift_id === "string" &&
    typeof value.facts_id === "string"
  );
}

export const MAIL_PART_LIMIT = 25;

export interface MailPartResult {
  expired: number;
  listed: number;
  called: number;
  sent: number;
  abandoned: number;
  withheld: number;
  skipped: number;
  failures: number;
  error?: string;
}

interface SweptRecord {
  id: string;
  tenantId: string;
  purpose: string;
  sourceKind: string;
  sourceId: string;
  recipientKind: string;
  recipientId: string;
  submissionKey: string;
}

function sweptRecord(value: unknown): SweptRecord | null {
  if (!isRecord(value)) {
    return null;
  }

  const record = {
    id: asString(value.id),
    tenantId: asString(value.tenant_id),
    purpose: asString(value.purpose),
    sourceKind: asString(value.source_kind),
    sourceId: asString(value.source_id),
    recipientKind: asString(value.recipient_kind),
    recipientId: asString(value.recipient_id),
    submissionKey: asString(value.submission_key),
  };

  return Object.values(record).every((field) => field !== null)
    ? (record as SweptRecord)
    : null;
}

export async function runMailPart(input: {
  supabaseAdmin: MailClient;
  deps: MailDependencies;
  limit?: number;
}): Promise<MailPartResult> {
  const client =
    "from" in input.supabaseAdmin
      ? mailClient(input.supabaseAdmin)
      : input.supabaseAdmin;

  const result: MailPartResult = {
    expired: 0,
    listed: 0,
    called: 0,
    sent: 0,
    abandoned: 0,
    withheld: 0,
    skipped: 0,
    failures: 0,
  };

  const { data, error } = await client.rpc("mail_delivery_sweep", {
    p_limit: input.limit ?? MAIL_PART_LIMIT,
    p_purpose: "receipt",
    p_source_kind: "staged_gift",
  });

  if (error || !isRecord(data)) {
    return {
      ...result,
      error: `mail_delivery_sweep: ${error?.message ?? "no answer"}`,
    };
  }

  result.expired = typeof data.expired === "number" ? data.expired : 0;
  const rows = Array.isArray(data.rows) ? data.rows : [];
  result.listed = rows.length;

  for (const value of rows) {
    const row = sweptRecord(value);

    if (!row || row.purpose !== "receipt" || row.sourceKind !== "staged_gift") {
      result.skipped += 1;
      continue;
    }

    try {
      const { withheld, submission: rebuilt } = await rebuildStagedGiftReceipt({
        supabaseAdmin: input.supabaseAdmin as never,
        tenantId: row.tenantId,
        stagedGiftId: row.sourceId,
      });

      if (withheld !== null) {
        const ended = await withholdMail(client, {
          tenantId: row.tenantId,
          id: row.id,
          sourceId: row.sourceId,
          code: withheld,
        });

        if (ended.withheld) {
          result.withheld += 1;
        }

        continue;
      }

      if (
        rebuilt.recipient.kind !== row.recipientKind ||
        rebuilt.recipient.id !== row.recipientId
      ) {
        await abandonMail(client, {
          tenantId: row.tenantId,
          id: row.id,
          sourceId: row.sourceId,
        });
        result.abandoned += 1;
        continue;
      }

      const outcome = await deliverMail(
        client,
        {
          ...rebuilt,
          submissionKey: row.submissionKey,
          followUp: false,
          takeUp: true,
          resendOf: null,
        },
        input.deps,
      );

      if (outcome.called) {
        result.called += 1;
      }

      if (outcome.status === "sent") {
        result.sent += 1;
      }

      if (
        (outcome.errorCode === "receipt_superseded" ||
          outcome.errorCode === "gift_refunded") &&
        !outcome.called
      ) {
        result.withheld += 1;
      } else if (outcome.status === "unknown" && !outcome.called) {
        result.abandoned += 1;
      }
    } catch (error_) {
      result.failures += 1;
      console.warn(
        "The mail schedule left a delivery record for its next run",
        {
          recordId: row.id,
          tenantId: row.tenantId,
          error: withoutAddress(
            error_ instanceof Error ? error_.message : String(error_),
          ),
        },
      );
    }
  }

  for (const task of Array.isArray(data.reissues) ? data.reissues : []) {
    if (!isReissueDue(task)) {
      continue;
    }

    try {
      const submission = await prepareStagedGiftReceipt({
        supabaseAdmin: input.supabaseAdmin as never,
        tenantId: task.tenant_id,
        stagedGiftId: task.staged_gift_id,
      });

      const outcome = await deliverMail(
        client,
        {
          ...submission,
          submissionKey: `receipt-reissue/${task.facts_id}`,
          followUp: false,
          metadata: {
            ...submission.metadata,
            restriction_reissue: task.facts_id,
          },
        },
        input.deps,
      );

      result.listed++;

      if (outcome.called) {
        result.called++;
      }

      if (outcome.called && outcome.status === "sent") {
        result.sent++;
      }
    } catch (error) {
      result.failures++;
      console.warn("Receipt reissue could not be opened", {
        factsId: task.facts_id,
        error: withoutAddress(
          error instanceof Error ? error.message : String(error),
        ),
      });
    }
  }

  return result;
}
