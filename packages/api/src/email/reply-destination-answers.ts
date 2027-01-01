import { z } from "zod";

export const replyMailStates = [
  "starting",
  "sending",
  "sent",
  "returned",
  "not_sent",
  "unknown",
] as const;

export type ReplyMailState = (typeof replyMailStates)[number];

export const mailboxCheckStates = [
  "not_written",
  "open",
  "expired",
  "replaced",
  "tries_used",
] as const;

export const replyMailboxesSchema = z.object({
  enabled: z.boolean(),
  mailboxes: z.array(
    z.object({
      id: z.guid(),
      label: z.string().nullable(),
      mailbox: z.string(),
      provedAt: z.string(),
    }),
  ),
  check: z
    .object({
      id: z.guid(),
      label: z.string().nullable(),
      mailbox: z.string(),
      state: z.enum(mailboxCheckStates),
      expiresAt: z.string().nullable(),
      againAt: z.string(),
      mail: z.enum(replyMailStates),
      reason: z.string().nullable(),
    })
    .nullable(),
});

export type ReplyMailboxes = z.infer<typeof replyMailboxesSchema>;

export const checkStartedSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("started"), checkId: z.guid() }),
  z.object({
    outcome: z.literal("refused"),
    reason: z.enum(["invalid", "received_here", "sender_not_ready"]),
    message: z.string(),
  }),
  z.object({ outcome: z.literal("wait"), until: z.string().nullable() }),
]);

export type CheckStarted = z.infer<typeof checkStartedSchema>;

export const mailboxConfirmedSchema = z.object({
  outcome: z.enum(["confirmed", "wrong", "ended", "other_person"]),
});

export type MailboxConfirmed = z.infer<typeof mailboxConfirmedSchema>;

export const routeCheckStates = [
  "not_written",
  "open",
  "expired",
  "replaced",
  "accepted",
] as const;

export const routeConditions = [
  "setup_changed",
  "connection_changed",
  "receiving_not_ready",
  "expired",
  "new_message_missing",
  "reply_missing",
  "monitor_missing",
] as const;

const unmetSchema = z.array(
  z.object({ code: z.enum(routeConditions), message: z.string() }),
);

const arrivalSchema = z.object({
  arrivedAt: z.string().nullable(),
  problem: z.string().nullable(),
});

export const replyRouteSchema = z.object({
  id: z.guid(),
  generation: z.int(),
  state: z.enum(routeCheckStates),
  reference: z.string(),
  publicAddress: z.string(),
  mailbox: z.string(),
  mailboxLabel: z.string().nullable(),
  expiresAt: z.string(),
  againAt: z.string(),
  mail: z.enum(replyMailStates),
  reason: z.string().nullable(),
  newMessage: arrivalSchema,
  reply: arrivalSchema,
  otherSenderAt: z.string().nullable(),
  unmet: unmetSchema,
  acceptedAt: z.string().nullable(),
  monitoredBy: z.guid().nullable(),
});

export type ReplyRoute = z.infer<typeof replyRouteSchema>;

export const replyDestinationsSchema = replyMailboxesSchema.extend({
  route: replyRouteSchema.nullable(),
});

export type ReplyDestinations = z.infer<typeof replyDestinationsSchema>;

export const routeStartedSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("started"), checkId: z.guid() }),
  z.object({
    outcome: z.literal("refused"),
    reason: z.enum([
      "setup_changed",
      "setup_not_ready",
      "receiving_not_ready",
      "mailbox_not_proved",
      "same_mailbox",
      "still_sending",
      "sender_not_ready",
    ]),
    message: z.string(),
  }),
  z.object({ outcome: z.literal("wait"), until: z.string().nullable() }),
]);

export type RouteStarted = z.infer<typeof routeStartedSchema>;

export const routeAcceptedSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("accepted") }),
  z.object({ outcome: z.literal("unmet"), unmet: unmetSchema }),
  z.object({ outcome: z.literal("ended") }),
]);

export type RouteAccepted = z.infer<typeof routeAcceptedSchema>;
