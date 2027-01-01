import { z } from "zod";

export const RECEIVING_EVENTS = [
  "email.received",
  "email.sent",
  "email.delivery_delayed",
  "email.delivered",
  "email.failed",
  "email.bounced",
  "email.suppressed",
  "email.complained",
] as const;

export const RECEIVING_CHANGES = [
  "pause",
  "resume",
  "stop_secrets",
  "cancel_key",
  "move_domain",
  "remove",
] as const;

export const receivingKeySchema = z
  .string("Enter the receiving key.")
  .trim()
  .regex(
    /^re_[\w-]{5,250}$/,
    "Enter the whole key. Resend API keys start with re_.",
  );

export const receivingDomainStateSchema = z.enum([
  "ready",
  "not_moved",
  "pending",
  "failed",
  "unqualified",
  "unknown",
]);

export const receivingDomainAnswerSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("checked"),
    domain: z.object({
      name: z.string(),
      state: receivingDomainStateSchema,
      checkedAt: z.string(),
    }),
  }),
  z.object({
    outcome: z.enum([
      "missing",
      "not_receiving",
      "in_use",
      "unavailable",
      "wait",
      "no_key",
      "key_unproved",
      "other_environment",
      "changed",
      "off",
    ]),
  }),
]);

export const receivingStatusSchema = z.object({
  isOn: z.boolean(),
  isConnected: z.boolean(),
  isOtherEnvironment: z.boolean(),
  revision: z.int(),
  state: z.enum(["ready", "paused", "unproved"]),
  reason: z
    .enum([
      "disconnected",
      "no_key",
      "paused",
      "key_unproved",
      "account_changed",
      "source_unqualified",
      "events_missing",
      "no_signed_address",
    ])
    .nullable(),
  pausedReason: z.enum(["administrator", "compromised"]).nullable(),
  keyHint: z.string().nullable(),
  waitingKeyHint: z.string().nullable(),
  hasRecentMessage: z.boolean(),
  account: z
    .object({
      outcome: z.enum([
        "same",
        "same_key",
        "other_account",
        "account_in_use",
        "key_sends_only",
        "key_refused",
        "no_recent_message",
        "too_early",
        "unavailable",
      ]),
      checkedAt: z.string(),
    })
    .nullable(),
  signedAddress: z.string().nullable(),
  address: z
    .object({
      outcome: z.enum([
        "ready",
        "missing",
        "several",
        "disabled",
        "events_missing",
        "secret_stopped",
      ]),
      checkedAt: z.string(),
      missingEvents: z.array(z.string()),
    })
    .nullable(),
  domains: z
    .object({
      checkedAt: z.string(),
      isComplete: z.boolean(),
      items: z.array(
        z.object({
          name: z.string(),
          state: receivingDomainStateSchema,
          checkedAt: z.string(),
          isOnSharedPath: z.boolean(),
          records: z.array(
            z.object({
              type: z.string(),
              name: z.string(),
              value: z.string(),
              priority: z.int().nullable(),
              status: z.string(),
            }),
          ),
        }),
      ),
    })
    .nullable(),
  movedDomains: z.array(z.string()),
  lookupSince: z.string().nullable(),
  heldMessages: z.int(),
  waitingMessages: z.int(),
  lastMessageAt: z.string().nullable(),
  lastRefusedAt: z.string().nullable(),
});

export const receivingImpactSchema = receivingStatusSchema.pick({
  revision: true,
  movedDomains: true,
  waitingMessages: true,
  lookupSince: true,
});

export type ReceivingImpact = z.infer<typeof receivingImpactSchema>;

export const disconnectDecisionSchema = z.union([
  receivingImpactSchema,
  z.strictObject({ unreviewed: z.literal(true) }),
]);

export type DisconnectDecision = z.infer<typeof disconnectDecisionSchema>;

export const NO_RECEIVING: ReceivingImpact = {
  revision: 0,
  movedDomains: [],
  waitingMessages: 0,
  lookupSince: null,
};

export function sameReceivingImpact(
  left: ReceivingImpact,
  right: ReceivingImpact,
): boolean {
  return (
    left.revision === right.revision &&
    left.waitingMessages === right.waitingMessages &&
    left.lookupSince === right.lookupSince &&
    left.movedDomains.length === right.movedDomains.length &&
    left.movedDomains.every((name, index) => right.movedDomains[index] === name)
  );
}

export const receivingKeyAnswerSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("saved"), revision: z.int().positive() }),
  z.object({
    outcome: z.enum([
      "same_key",
      "key_stopped",
      "not_connected",
      "other_environment",
      "changed",
      "off",
    ]),
  }),
]);

export const receivingCheckAnswerSchema = z.object({
  outcome: z.enum([
    "checked",
    "wait",
    "no_key",
    "other_environment",
    "changed",
    "off",
  ]),
});

export const receivingChangeAnswerSchema = z.object({
  outcome: z.enum([
    "done",
    "not_needed",
    "not_ready",
    "other_environment",
    "changed",
    "off",
  ]),
});

export type ReceivingDomainAnswer = z.infer<typeof receivingDomainAnswerSchema>;

export type ReceivingStatus = z.infer<typeof receivingStatusSchema>;

export type ReceivingKeyAnswer = z.infer<typeof receivingKeyAnswerSchema>;

export type ReceivingCheckAnswer = z.infer<typeof receivingCheckAnswerSchema>;

export type ReceivingChange = (typeof RECEIVING_CHANGES)[number];

export type ReceivingChangeAnswer = z.infer<typeof receivingChangeAnswerSchema>;
