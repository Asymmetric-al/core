import { rpcArgs } from "@asym/database/types";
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
import { isRecord, isText } from "../shared/json-coerce";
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
  resend_of: z.guid().nullish(),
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
  expired_receipt_requests: z.number().int().nonnegative().default(0),
  rows: z.array(z.json()).catch([]),
  reissues: z.array(z.json()).catch([]),
  targets: z.array(z.json()).catch([]),
  receipt_requests: z
    .array(
      z.object({
        tenant_id: z.guid(),
        staged_gift_id: z.guid(),
        dispatch_id: z.guid(),
      }),
    )
    .default([]),
});

type Sweep = z.infer<typeof sweepResponseSchema>;

const TARGET_KEY_PREFIX = "receipt-reissue/";
const SERIALIZATION_FAILURE = "40001";

export const MAIL_PART_LIMIT = 100;
export const MAIL_PART_REQUEST_LIMIT = 25;
export const MAIL_PART_BUDGET_MS = 120_000;
export const MAIL_PART_FAILURE_STOP = 25;
export const MAIL_PART_SENDER_STOP = 5;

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
  left: number;
  error?: string;
}

type MailStep = "sent" | "refused" | "failed" | "other";

interface MailRun {
  supabaseAdmin: MailClient;
  client: MailClient;
  deps: MailDependencies;
  result: MailPartResult;
}

interface DueMail {
  key: string;
  tenantId: string | undefined;
  send: () => Promise<MailStep>;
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
  resendOf: string | null;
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
    if (row.submissionKey.includes("/resend/")) {
      throw new Error("The reviewed copy has no receipt binding.");
    }

    return null;
  }

  const parsed = storedPinsSchema.safeParse(metadata);
  const suffix = row.resendOf ? `/resend/${row.resendOf}` : "";

  if (
    !parsed.success ||
    log?.id !== row.id ||
    (log.resend_of ?? null) !== row.resendOf ||
    parsed.data.receipt_target !== parsed.data.receipt_facts_id ||
    row.submissionKey !==
      `${TARGET_KEY_PREFIX}${parsed.data.receipt_target}${suffix}`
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

function stepOf({
  called,
  status,
}: {
  called: boolean;
  status: string;
}): MailStep {
  if (!called) {
    return "other";
  }

  return status === "sent" ? "sent" : "refused";
}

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
    resendOf: parsed.data.resend_of ?? null,
  };
}

interface ReceiptRequestRef {
  id: string;
  tenantId: string;
  stagedGiftId: string;
}

const requestTargetSchema = targetDueSchema.extend({
  resend_of: z.guid().nullable(),
  reconciled: z.boolean(),
});

export function receiptRequestArgs(
  ref: ReceiptRequestRef,
  failure: ReceiptTargetFailure | null,
) {
  return rpcArgs("mail_delivery_receipt_request_anchored", {
    p_expected_tenant_id: ref.tenantId,
    p_source_id: ref.stagedGiftId,
    p_dispatch_id: ref.id,
    p_failure_code: failure,
  });
}

export async function receiptRequestWork(
  client: AdminSupabaseClient,
  ref: ReceiptRequestRef,
  failure: ReceiptTargetFailure | null,
) {
  const { data, error } = await client.rpc(
    "mail_delivery_receipt_request_anchored",
    receiptRequestArgs(ref, failure),
  );

  if (error || !isRecord(data) || !isText(data.outcome)) {
    throw new Error("receipt_request_unavailable");
  }

  return { ...data, outcome: data.outcome };
}

export async function deliverReceiptRequest(
  client: AdminSupabaseClient,
  ref: ReceiptRequestRef,
  deps: MailDependencies,
) {
  const work = await receiptRequestWork(client, ref, null);

  if (work.outcome !== "ready") {
    return { status: work.outcome, called: false } as const;
  }

  const target = requestTargetSchema.parse(work);

  if (
    target.tenant_id !== ref.tenantId ||
    target.staged_gift_id !== ref.stagedGiftId
  ) {
    throw new Error("receipt_request_scope_changed");
  }

  const submission = await prepareReceiptTarget({
    supabaseAdmin: client,
    tenantId: ref.tenantId,
    stagedGiftId: ref.stagedGiftId,
    pins: {
      factsId: target.facts_id,
      factsVersion: target.facts_version,
      fileId: target.file_id,
      templateVersion: target.template_version,
      sha256: target.sha256,
    },
  });

  if (submission.recipient.id !== target.donor_id) {
    await receiptRequestWork(client, ref, "recipient_changed");

    return { status: "refused", called: false } as const;
  }

  try {
    const outcome = await deliverMail(
      mailClient(client),
      {
        ...submission,
        resendOf: target.resend_of,
        reconciled: target.reconciled,
        metadata: { ...submission.metadata, receipt_dispatch_id: ref.id },
      },
      deps,
    );

    if (
      !outcome.recordId &&
      (outcome.errorCode === "sender_missing" ||
        outcome.errorCode === "recipient_invalid")
    ) {
      await receiptRequestWork(client, ref, outcome.errorCode);
    }

    return outcome;
  } catch (error) {
    if (isRecord(error) && error.code === SERIALIZATION_FAILURE) {
      if (target.resend_of) {
        await receiptRequestWork(client, ref, null);
      }

      return { status: "superseded", called: false } as const;
    }

    throw error;
  }
}

async function finishRecord(
  { supabaseAdmin, client, deps, result }: MailRun,
  row: SweptRecord | null,
): Promise<MailStep> {
  result.listed += 1;

  if (!row || row.purpose !== "receipt" || row.sourceKind !== "staged_gift") {
    result.skipped += 1;

    return "other";
  }

  try {
    if (!("from" in supabaseAdmin)) {
      throw new Error(
        "An admin database client is required to rebuild staged gift receipts.",
      );
    }

    const pins = await storedTargetPins(supabaseAdmin, row);

    if (pins) {
      const taken = await prepareReceiptTarget({
        supabaseAdmin,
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

        return "other";
      }

      const outcome = await deliverMail(
        client,
        { ...taken, submissionKey: row.submissionKey, takeUp: true },
        deps,
      );

      countDelivery(result, outcome);

      return stepOf(outcome);
    }

    const { withheld, submission: rebuilt } = await rebuildStagedGiftReceipt({
      supabaseAdmin,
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

      return "other";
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

      return "other";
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
      deps,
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

    return stepOf(outcome);
  } catch (error_) {
    result.failures += 1;
    console.warn("The mail schedule left a delivery record for its next run", {
      recordId: row.id,
      tenantId: row.tenantId,
      error: withoutAddress(
        error_ instanceof Error ? error_.message : String(error_),
      ),
    });

    return "failed";
  }
}

async function sendReissue(
  { supabaseAdmin, client, deps, result }: MailRun,
  task: ReceiptReissueDue | undefined,
): Promise<MailStep> {
  if (!task) {
    return "other";
  }

  try {
    if (!("from" in supabaseAdmin)) {
      throw new Error(
        "An admin database client is required to prepare staged gift receipts.",
      );
    }

    const submission = await prepareStagedGiftReceipt({
      supabaseAdmin,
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
      deps,
    );

    result.listed++;

    if (outcome.called) {
      result.called++;
    }

    if (outcome.called && outcome.status === "sent") {
      result.sent++;
    }

    return stepOf(outcome);
  } catch (error_) {
    if (isRecord(error_) && error_.code === SERIALIZATION_FAILURE) {
      result.skipped += 1;

      return "other";
    }

    result.failures++;
    console.warn("Receipt reissue could not be opened", {
      factsId: task.facts_id,
      error: withoutAddress(
        error_ instanceof Error ? error_.message : String(error_),
      ),
    });

    return "failed";
  }
}

async function sendRequested(
  { supabaseAdmin, deps, result }: MailRun,
  request: Sweep["receipt_requests"][number],
): Promise<MailStep> {
  result.listed += 1;

  try {
    if (!("from" in supabaseAdmin)) {
      throw new Error(
        "An admin database client is required to prepare receipt mail.",
      );
    }

    const outcome = await deliverReceiptRequest(
      supabaseAdmin,
      {
        tenantId: request.tenant_id,
        stagedGiftId: request.staged_gift_id,
        id: request.dispatch_id,
      },
      deps,
    );

    if (outcome.called) {
      countDelivery(result, outcome);
    } else {
      result.skipped += 1;
    }

    return stepOf(outcome);
  } catch {
    result.failures += 1;

    return "failed";
  }
}

async function sendTarget(
  { supabaseAdmin, client, deps, result }: MailRun,
  target: z.infer<typeof targetDueSchema> | undefined,
): Promise<MailStep> {
  if (!target) {
    result.skipped += 1;

    return "other";
  }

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
    if (!("from" in supabaseAdmin)) {
      throw new Error(
        "An admin database client is required to prepare receipt mail.",
      );
    }

    let outcome: MailOutcome;

    try {
      const submission = await prepareReceiptTarget({
        supabaseAdmin,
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

        return "other";
      }

      outcome = await deliverMail(client, submission, deps);
    } catch (error_) {
      if (isRecord(error_) && error_.code === SERIALIZATION_FAILURE) {
        result.skipped += 1;

        return "other";
      }

      if (
        error_ instanceof ApiHttpError &&
        error_.code === "receipt_file_not_ready"
      ) {
        await defer("receipt_file_not_ready");

        return "other";
      }

      await defer("receipt_preparation_failed");
      result.failures += 1;

      return "failed";
    }

    if (!outcome.recordId && outcome.errorCode === "sender_missing") {
      await defer("sender_missing");
    } else if (!outcome.recordId && outcome.errorCode === "recipient_invalid") {
      await defer("recipient_invalid");
    }

    countDelivery(result, outcome);

    return stepOf(outcome);
  } catch (error_) {
    result.failures += 1;
    console.warn("A queued receipt mail was left for its next run", {
      factsId: target.facts_id,
      tenantId: target.tenant_id,
      error: withoutAddress(
        error_ instanceof Error ? error_.message : String(error_),
      ),
    });

    return "failed";
  }
}

function byTurns(lists: DueMail[][]) {
  const longest = Math.max(...lists.map((list) => list.length));

  return Array.from({ length: longest }, (_, turn) =>
    lists.flatMap((list) => list.slice(turn, turn + 1)),
  ).flat();
}

function dueMail(run: MailRun, sweep: Sweep): DueMail[] {
  return byTurns([
    sweep.receipt_requests.map((request) => ({
      key: `request/${request.dispatch_id}`,
      tenantId: request.tenant_id,
      send: () => sendRequested(run, request),
    })),
    sweep.rows.map((value) => {
      const row = sweptRecord(value);

      return {
        key: `record/${row?.id ?? JSON.stringify(value)}`,
        tenantId: row?.tenantId,
        send: () => finishRecord(run, row),
      };
    }),
    sweep.reissues.map((value) => {
      const { data } = reissueDueSchema.safeParse(value);

      return {
        key: `reissue/${data?.facts_id ?? JSON.stringify(value)}`,
        tenantId: data?.tenant_id,
        send: () => sendReissue(run, data),
      };
    }),
    sweep.targets.map((value) => {
      const { data } = targetDueSchema.safeParse(value);

      return {
        key: `target/${data?.facts_id ?? JSON.stringify(value)}`,
        tenantId: data?.tenant_id,
        send: () => sendTarget(run, data),
      };
    }),
  ]);
}

export async function runMailPart(input: {
  supabaseAdmin: MailClient;
  deps: MailDependencies;
  limit?: number;
  budgetMs?: number;
  now?: () => number;
}): Promise<MailPartResult> {
  const now = input.now ?? Date.now;
  const deadline = now() + (input.budgetMs ?? MAIL_PART_BUDGET_MS);
  const limit = input.limit ?? MAIL_PART_LIMIT;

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
    left: 0,
  };

  const run = { ...input, client, result };
  const listed = new Set<string>();
  const tried = new Set<string>();
  const refusedInARow = new Map<string | undefined, number>();
  let failuresInARow = 0;
  let more = true;

  const goesOn = () =>
    failuresInARow < MAIL_PART_FAILURE_STOP && now() < deadline;

  const count = ({ tenantId }: DueMail, step: MailStep) => {
    if (step === "sent") {
      failuresInARow = 0;
      refusedInARow.delete(tenantId);
    } else if (step !== "other") {
      failuresInARow += 1;
    }

    if (step === "refused") {
      refusedInARow.set(tenantId, (refusedInARow.get(tenantId) ?? 0) + 1);
    }
  };

  while (more && goesOn()) {
    const { data, error } = await client.rpc("mail_delivery_sweep", {
      p_limit: limit,
      p_purpose: "receipt",
      p_source_kind: "staged_gift",
    });

    const sweep = sweepResponseSchema.safeParse(data);

    if (error || !sweep.success) {
      const before =
        tried.size > 0
          ? ` after ${tried.size} tried, ${result.sent} sent, ${result.left} left on earlier pages (current page unknown)`
          : "";

      return {
        ...result,
        error: `mail_delivery_sweep${before}: ${error?.message ?? "no answer"}`,
      };
    }

    result.expired += sweep.data.expired;
    const triedBefore = tried.size;

    const mails = dueMail(run, sweep.data).filter(({ key }) => !tried.has(key));

    for (const mail of mails) {
      listed.add(mail.key);

      const waits =
        !goesOn() ||
        (refusedInARow.get(mail.tenantId) ?? 0) >= MAIL_PART_SENDER_STOP;

      if (!waits) {
        tried.add(mail.key);
        count(mail, await mail.send());
      }
    }

    const { rows, reissues, receipt_requests, targets } = sweep.data;
    const ended = sweep.data.expired_receipt_requests;

    const full =
      receipt_requests.length + ended >=
        Math.min(limit, MAIL_PART_REQUEST_LIMIT) ||
      [rows, reissues, targets].some((list) => list.length >= limit);

    result.left = listed.size - tried.size;
    more = full && (tried.size > triedBefore || ended > 0);
  }

  return result;
}
