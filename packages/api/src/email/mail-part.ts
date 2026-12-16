import { z } from "zod";

import {
  abandonMail,
  deferMailTarget,
  deliverMail,
  mailClient,
  withholdMail,
  withoutAddress,
} from "./gateway";
import type {
  MailClient,
  MailDependencies,
  MailOutcome,
  ReceiptTargetFailure,
} from "./gateway";
import { readReceiptAttempt } from "../giving/receipt-attempt";
import {
  prepareReceiptTarget,
  prepareStagedGiftReceipt,
  rebuildStagedGiftReceipt,
} from "../giving/receipts";
import type { ReceiptTargetPins } from "../receipt-files/mail-attachment";
import { ApiHttpError } from "../shared/http-errors";
import { isRecord } from "../shared/json-coerce";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

import type { Json, ReceiptReissueDue } from "@asym/database/types";

const nonBlankStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0);

const sweptRecordSchema = z.object({
  id: nonBlankStringSchema,
  tenant_id: nonBlankStringSchema,
  purpose: nonBlankStringSchema,
  source_kind: nonBlankStringSchema,
  source_id: nonBlankStringSchema,
  recipient_kind: nonBlankStringSchema,
  recipient_id: nonBlankStringSchema,
  submission_key: nonBlankStringSchema,
});

const reissueDueSchema: z.ZodType<ReceiptReissueDue> = z.object({
  tenant_id: z.string(),
  staged_gift_id: z.string(),
  facts_id: z.string(),
});

const targetDueSchema = z.object({
  tenant_id: nonBlankStringSchema,
  staged_gift_id: nonBlankStringSchema,
  donor_id: nonBlankStringSchema,
  facts_id: nonBlankStringSchema,
  facts_version: z.number().int().positive(),
  file_id: nonBlankStringSchema,
  template_version: z.number().int().positive(),
  sha256: nonBlankStringSchema,
});

const storedPinsSchema = z.object({
  receipt_target: nonBlankStringSchema,
  receipt_facts_id: nonBlankStringSchema,
  receipt_facts_version: z.coerce.number().int().positive(),
  receipt_file_id: nonBlankStringSchema,
  receipt_template_version: z.coerce.number().int().positive(),
  receipt_sha256: nonBlankStringSchema,
});

const sweepResponseSchema = z.object({
  expired: z.number().catch(0),
  rows: z.array(z.json()).catch([]),
  reissues: z.array(z.json()).catch([]),
  targets: z.array(z.json()).catch([]),
});

const TARGET_KEY_PREFIX = "receipt-reissue/";

export const MAIL_PART_LIMIT = 25;

export interface MailPartResult {
  expired: number;
  listed: number;
  called: number;
  sent: number;
  abandoned: number;
  withheld: number;
  skipped: number;
  deferred: number;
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

async function storedTargetPins(
  supabaseAdmin: AdminSupabaseClient,
  row: SweptRecord,
): Promise<ReceiptTargetPins | null> {
  if (!row.submissionKey.startsWith(TARGET_KEY_PREFIX)) {
    return null;
  }

  const log = await readReceiptAttempt(
    supabaseAdmin,
    row.tenantId,
    row.sourceId,
    row.submissionKey,
  );

  const metadata = isRecord(log?.metadata) ? log.metadata : null;

  if (!metadata || !("receipt_target" in metadata)) {
    return null;
  }

  const parsed = storedPinsSchema.safeParse(metadata);

  if (
    !parsed.success ||
    parsed.data.receipt_target !== parsed.data.receipt_facts_id ||
    row.submissionKey !== `${TARGET_KEY_PREFIX}${parsed.data.receipt_target}`
  ) {
    throw new Error("The swept receipt target carries no usable pins.");
  }

  return {
    factsId: parsed.data.receipt_facts_id,
    factsVersion: parsed.data.receipt_facts_version,
    fileId: parsed.data.receipt_file_id,
    templateVersion: parsed.data.receipt_template_version,
    sha256: parsed.data.receipt_sha256,
  };
}

function targetFailure(error: unknown): ReceiptTargetFailure {
  return error instanceof ApiHttpError &&
    error.code === "receipt_file_not_ready"
    ? "receipt_file_not_ready"
    : "receipt_preparation_failed";
}

const noLongerDue = (error: unknown) =>
  isRecord(error) && error.code === "40001";

function countDelivery(result: MailPartResult, outcome: MailOutcome) {
  if (outcome.called) {
    result.called += 1;
  }

  if (outcome.called && outcome.status === "sent") {
    result.sent += 1;
  }
}

function sweptRecord(value: Json): SweptRecord | null {
  const parsed = sweptRecordSchema.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  return {
    id: parsed.data.id,
    tenantId: parsed.data.tenant_id,
    purpose: parsed.data.purpose,
    sourceKind: parsed.data.source_kind,
    sourceId: parsed.data.source_id,
    recipientKind: parsed.data.recipient_kind,
    recipientId: parsed.data.recipient_id,
    submissionKey: parsed.data.submission_key,
  };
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
    deferred: 0,
    failures: 0,
  };

  const { data, error } = await client.rpc("mail_delivery_sweep", {
    p_limit: input.limit ?? MAIL_PART_LIMIT,
    p_purpose: "receipt",
    p_source_kind: "staged_gift",
  });

  const parsedSweep = sweepResponseSchema.safeParse(data);

  if (error || !parsedSweep.success) {
    return {
      ...result,
      error: `mail_delivery_sweep: ${error?.message ?? "no answer"}`,
    };
  }

  result.expired = parsedSweep.data.expired;
  const rows = parsedSweep.data.rows;
  result.listed = rows.length;

  for (const value of rows) {
    const row = sweptRecord(value);

    if (!row || row.purpose !== "receipt" || row.sourceKind !== "staged_gift") {
      result.skipped += 1;
      continue;
    }

    try {
      if (!("from" in input.supabaseAdmin)) {
        throw new Error(
          "An admin database client is required to rebuild staged gift receipts.",
        );
      }

      const pins = await storedTargetPins(input.supabaseAdmin, row);

      if (pins) {
        const taken = await prepareReceiptTarget({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: row.tenantId,
          stagedGiftId: row.sourceId,
          pins,
        });

        if (
          taken.recipient.kind !== row.recipientKind ||
          taken.recipient.id !== row.recipientId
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
          { ...taken, takeUp: true },
          input.deps,
        );

        countDelivery(result, outcome);
        continue;
      }

      const { withheld, submission: rebuilt } = await rebuildStagedGiftReceipt({
        supabaseAdmin: input.supabaseAdmin,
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

  for (const rawTask of parsedSweep.data.reissues) {
    const parsedTask = reissueDueSchema.safeParse(rawTask);

    if (!parsedTask.success) {
      continue;
    }

    const task = parsedTask.data;

    try {
      if (!("from" in input.supabaseAdmin)) {
        throw new Error(
          "An admin database client is required to prepare staged gift receipts.",
        );
      }

      const submission = await prepareStagedGiftReceipt({
        supabaseAdmin: input.supabaseAdmin,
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
    } catch (error_) {
      result.failures++;
      console.warn("Receipt reissue could not be opened", {
        factsId: task.facts_id,
        error: withoutAddress(
          error_ instanceof Error ? error_.message : String(error_),
        ),
      });
    }
  }

  for (const rawTarget of parsedSweep.data.targets) {
    const parsedTarget = targetDueSchema.safeParse(rawTarget);

    if (!parsedTarget.success) {
      result.skipped += 1;
      continue;
    }

    const target = parsedTarget.data;
    result.listed += 1;

    const defer = async (reason: ReceiptTargetFailure) => {
      const answer = await deferMailTarget(client, {
        tenantId: target.tenant_id,
        stagedGiftId: target.staged_gift_id,
        factsId: target.facts_id,
        reason,
      });

      if (answer.deferred) {
        result.deferred += 1;
      }
    };

    try {
      if (!("from" in input.supabaseAdmin)) {
        throw new Error(
          "An admin database client is required to prepare receipt mail.",
        );
      }

      let outcome: MailOutcome;

      try {
        const submission = await prepareReceiptTarget({
          supabaseAdmin: input.supabaseAdmin,
          tenantId: target.tenant_id,
          stagedGiftId: target.staged_gift_id,
          pins: {
            factsId: target.facts_id,
            factsVersion: target.facts_version,
            fileId: target.file_id,
            templateVersion: target.template_version,
            sha256: target.sha256,
          },
        });

        if (submission.recipient.id !== target.donor_id) {
          await defer("recipient_changed");
          continue;
        }

        outcome = await deliverMail(client, submission, input.deps);
      } catch (error_) {
        if (noLongerDue(error_)) {
          result.skipped += 1;
          continue;
        }

        await defer(targetFailure(error_));
        continue;
      }

      if (!outcome.recordId && outcome.errorCode === "sender_missing") {
        await defer("sender_missing");
      } else if (
        !outcome.recordId &&
        outcome.errorCode === "recipient_invalid"
      ) {
        await defer("recipient_invalid");
      }

      countDelivery(result, outcome);
    } catch (error_) {
      result.failures += 1;
      console.warn("A queued receipt mail was left for its next run", {
        factsId: target.facts_id,
        tenantId: target.tenant_id,
        error: withoutAddress(
          error_ instanceof Error ? error_.message : String(error_),
        ),
      });
    }
  }

  return result;
}
