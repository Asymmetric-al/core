import { z } from "zod";

/**
 * Workflow event names use product-domain object/action language, never app
 * route locations. See the archived design at
 * openspec/changes/archive/2026-07-02-add-inngest-durable-workflow-executor/design.md.
 */
export const WORKFLOW_SMOKE_EVENT = "workflows/smoke.requested";

export const WORKFLOW_CHUNK_EVENT = "workflows/chunk.requested";

export const MEMBER_INVITATION_EVENT = "membership/invitation.requested";

export const CONTRIBUTION_RECEIPT_RESEND_EVENT =
  "contributions/receipt-resend.requested";

export const IMPORT_RUN_EVENT = "imports/run.requested";
export const DUPLICATE_SCAN_EVENT = "crm/duplicate-scan.requested";

export const SUPPORT_MAIL_EVENT = "support/mail-release.requested";

export const EMAIL_INBOUND_PROCESS_EVENT =
  "email/inbound-email.process.requested";

/**
 * Context keys that look like sensitive or broad product content. The
 * envelope rejects these so secrets, payment internals, bank details, email
 * bodies, rendered documents, attachments, and raw provider payloads can
 * never ride along in a workflow event. The list is deliberately overbroad:
 * workflow context is for identifiers and safe routing metadata only.
 */
const SENSITIVE_CONTEXT_KEY_PATTERN =
  /body|html|secret|token|password|credential|signature|attachment|payload|raw|bank|iban|routing.?number|account.?number|card|ssn|document/i;

const CONTEXT_KEY_WORD_PATTERN =
  /[A-Z]+(?=[vV][0-9])|[A-Z]?[a-z]+?(?=v[0-9])|[A-Z]+s(?![a-z])|[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g;

const SIGNING_WORDS = new Set(["signed", "sas"]);
const LOCATOR_WORD_PATTERN = /^(?:url|uri|link|href)s?$/;
const SIGNED_LOCATOR_WORD_PATTERN = /^(?:signed|sas)(?:url|uri|link|href)s?$/;
const SIGNING_VERB_WORDS = new Set(["sign", "signed", "signing"]);

function contextKeyWords(key: string): string[] {
  return (key.match(CONTEXT_KEY_WORD_PATTERN) ?? []).map((word) =>
    word.toLowerCase(),
  );
}

function namesSignedUrl(key: string): boolean {
  const words = contextKeyWords(key);

  const presigned = words.some(
    (word, index) =>
      word.startsWith("presign") ||
      (word === "pre" && SIGNING_VERB_WORDS.has(words[index + 1] ?? "")),
  );

  return (
    presigned ||
    words.some((word) => SIGNED_LOCATOR_WORD_PATTERN.test(word)) ||
    (words.some((word) => SIGNING_WORDS.has(word)) &&
      words.some((word) => LOCATOR_WORD_PATTERN.test(word)))
  );
}

const MAX_CONTEXT_KEYS = 16;
const MAX_CONTEXT_VALUE_LENGTH = 256;

const safeContextSchema = z
  .record(
    z.string().min(1).max(64),
    z.union([
      z.string().max(MAX_CONTEXT_VALUE_LENGTH),
      z.number(),
      z.boolean(),
      z.null(),
    ]),
  )
  .superRefine((context, ctx) => {
    const keys = Object.keys(context);

    if (keys.length > MAX_CONTEXT_KEYS) {
      ctx.addIssue({
        code: "custom",
        message: `context allows at most ${MAX_CONTEXT_KEYS} keys`,
        path: [],
      });
    }

    for (const key of keys) {
      if (SENSITIVE_CONTEXT_KEY_PATTERN.test(key) || namesSignedUrl(key)) {
        ctx.addIssue({
          code: "custom",
          message: `context key "${key}" looks like sensitive content and is not allowed in workflow events`,
          path: [key],
        });
      }
    }
  });

/**
 * The standard tenant-scoped workflow event envelope (schema version 1).
 *
 * Workflow events carry identifiers and safe routing metadata only. The
 * schema is strict: unknown fields are rejected so secrets, full records,
 * payment internals, email bodies, attachments, rendered documents, and broad
 * CRM payloads can never ride along in a workflow event.
 */
export const workflowEventEnvelopeSchema = z
  .object({
    tenantId: z.guid(),
    workflowName: z.string().min(1),
    schemaVersion: z.literal(1),
    subject: z
      .object({
        type: z.string().min(1).max(64),
        id: z.string().min(1).max(128),
      })
      .strict(),
    dispatchRequestId: z.guid().optional(),
    context: safeContextSchema.optional(),
  })
  .strict();

export const memberInvitationEvent = z
  .object({
    tenantId: z.guid(),
    workflowName: z.literal(MEMBER_INVITATION_EVENT),
    schemaVersion: z.literal(1),
    subject: z
      .object({ type: z.literal("membership_invitation"), id: z.guid() })
      .strict(),
    dispatchRequestId: z.guid(),
    context: z.object({}).strict().optional(),
  })
  .strict();

export const receiptResendEvent = z
  .object({
    tenantId: z.guid(),
    workflowName: z.literal(CONTRIBUTION_RECEIPT_RESEND_EVENT),
    schemaVersion: z.literal(1),
    subject: z
      .object({ type: z.literal("staged_gift"), id: z.guid() })
      .strict(),
    dispatchRequestId: z.guid(),
    context: z
      .object({
        donationId: z.guid(),
        resendOf: z.guid().nullable(),
        requestedBy: z.string().max(128).nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();

const chunkNumber = z.int().min(1).max(999_999_999);

export const workflowChunkEvent = z
  .object({
    tenantId: z.guid(),
    workflowName: z.literal(WORKFLOW_CHUNK_EVENT),
    schemaVersion: z.literal(1),
    subject: workflowEventEnvelopeSchema.shape.subject.refine(
      ({ type, id }) => !`${type}${id}`.includes("/"),
      "a chunk subject holds no slash",
    ),
    dispatchRequestId: z.guid(),
    context: z
      .object({
        planRevision: chunkNumber,
        chunk: chunkNumber,
        actorId: z.guid().optional(),
        fence: z.int().min(1).optional(),
      })
      .strict(),
  })
  .strict();

export type WorkflowEventEnvelope = z.infer<typeof workflowEventEnvelopeSchema>;
