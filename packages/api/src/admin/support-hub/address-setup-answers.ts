import { z } from "zod";

const person = z.object({ id: z.guid(), name: z.string().nullable() });
const time = z.iso.datetime({ offset: true });

export const supportAddressPath = z.enum(["existing", "new"]);
export const supportMailService = z.enum(["google", "microsoft", "other"]);

export type SupportAddressPath = z.output<typeof supportAddressPath>;

export type SupportMailService = z.output<typeof supportMailService>;

export const supportAddressSetupAnswer = z.object({
  id: z.guid(),
  revision: z.int().positive(),
  generation: z.int().positive(),
  stage: z.enum(["draft", "capturing", "active", "canceled"]),
  inboxId: z.string().nullable(),
  path: supportAddressPath.nullable(),
  publicAddress: z.string().nullable(),
  addresses: z.object({
    existing: z.string().nullable(),
    new: z.string().nullable(),
  }),
  mailService: supportMailService.nullable(),
  receivingAddress: z.string().nullable(),
  startedBy: person.nullable(),
  startedAt: time,
  changedBy: person.nullable(),
  changedAt: time,
  activatedBy: person.nullable(),
  activatedAt: time.nullable(),
});

export type SupportAddressSetup = z.output<typeof supportAddressSetupAnswer>;

export const supportAddressObstacles = [
  z.object({
    outcome: z.enum(["inbox_in_setup", "address_in_setup"]),
    setupId: z.guid(),
  }),
  z.object({
    outcome: z.enum(["address_in_use", "takes_from"]),
    inboxId: z.string(),
  }),
  z.object({
    outcome: z.literal("incomplete"),
    missing: z.array(z.enum(["inbox", "path", "address", "mailService"])),
  }),
  z.object({
    outcome: z.literal("connection_not_ready"),
    reason: z.string(),
  }),
  z.object({
    outcome: z.enum(["domain_unchecked", "domain_not_moved"]),
    domain: z.string(),
  }),
  z.object({
    outcome: z.literal("domain_not_ready"),
    domain: z.string().optional(),
  }),
  z.object({
    outcome: z.enum(["mailbox_unproved", "route_unproved"]),
    state: z.string(),
    reason: z.string().nullable(),
  }),
  z.object({
    outcome: z.enum([
      "too_many",
      "inbox_gone",
      "inbox_has_address",
      "address_forwards",
      "address_signs_in",
      "address_unavailable",
      "domain_unknown",
      "not_available",
      "not_registered",
      "inbox_not_covered",
      "sender_missing",
      "test_unused",
    ]),
  }),
] as const;

export const supportAddressObstacle = z.discriminatedUnion(
  "outcome",
  supportAddressObstacles,
);

export type SupportAddressObstacle = z.output<typeof supportAddressObstacle>;

export const supportAddressRefusalDetails = z.object({
  current: supportAddressSetupAnswer.optional(),
  unmet: z.array(supportAddressObstacle).optional(),
  inboxId: z.string().optional(),
  setupId: z.guid().optional(),
  missing: z.array(z.string()).optional(),
  domain: z.string().optional(),
  state: z.string().optional(),
  reason: z.string().nullable().optional(),
});

export type SupportAddressRefusalDetails = z.output<
  typeof supportAddressRefusalDetails
>;

const notAllowed = z.object({ allowed: z.literal(false) });

const openDesk = z.object({
  allowed: z.literal(true),
  inboxes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      address: z.string().nullable(),
      activeSetupId: z.guid().nullable(),
    }),
  ),
  setups: z.array(supportAddressSetupAnswer),
});

export const storedAddressDesk = z.discriminatedUnion("allowed", [
  notAllowed,
  openDesk,
]);

export const supportAddressDeskAnswer = z.discriminatedUnion("allowed", [
  notAllowed,
  openDesk.extend({ canStart: z.boolean() }),
]);

export type SupportAddressDesk = z.output<typeof supportAddressDeskAnswer>;

const proof = z.object({
  state: z.enum([
    "unavailable",
    "missing",
    "checking",
    "proved",
    "expired",
    "refused",
    "unknown",
  ]),
  reason: z.string().nullable(),
  newMessageAt: time.nullable(),
  replyAt: time.nullable(),
  provedAt: time.nullable(),
  expiresAt: time.nullable(),
});

const setupDetails = z.object({
  allowed: z.literal(true),
  setup: supportAddressSetupAnswer,
  forwards: z.boolean().nullable(),
  goesTo: z
    .object({ inboxId: z.string(), byDomainRule: z.boolean() })
    .nullable(),
  obstacle: supportAddressObstacle.nullable(),
  connection: z.object({
    state: z.enum(["unavailable", "missing", "unproved", "paused", "ready"]),
    reason: z.string().nullable(),
    domains: z.array(
      z.object({
        name: z.string(),
        state: z.enum([
          "ready",
          "not_moved",
          "pending",
          "failed",
          "unqualified",
          "unknown",
        ]),
        checkedAt: time.nullable(),
      }),
    ),
  }),
  mailbox: proof.nullable(),
  route: proof.nullable(),
  records: z.array(
    z.object({
      type: z.string(),
      name: z.string(),
      value: z.string(),
      priority: z.int().nullable(),
      status: z.string(),
      checkedAt: time.nullable(),
    }),
  ),
});

export const supportAddressDetailsAnswer = z.discriminatedUnion("allowed", [
  notAllowed,
  setupDetails,
]);

export type SupportAddressDetails = z.output<
  typeof supportAddressDetailsAnswer
>;

const setupReview = z.object({
  allowed: z.literal(true),
  setup: supportAddressSetupAnswer,
  unmet: z.array(supportAddressObstacle),
  sender: z.object({ email: z.string(), name: z.string() }).nullable(),
  cover: z.array(person),
  waiting: z.object({
    count: z.int().nonnegative(),
    oldestAt: time.nullable(),
    expiresAt: time.nullable(),
  }),
  olderMail: z.object({
    count: z.int().nonnegative(),
    onItsWay: z.int().nonnegative(),
    more: z.boolean(),
    oldestAt: time.nullable(),
    until: time,
  }),
});

export const supportAddressReviewAnswer = z.discriminatedUnion("allowed", [
  notAllowed,
  setupReview,
]);

export type SupportAddressReview = z.output<typeof supportAddressReviewAnswer>;

export const forwardingConfirmationAnswer = z.discriminatedUnion("allowed", [
  notAllowed,
  z.object({
    allowed: z.literal(true),
    confirmation: z
      .discriminatedUnion("state", [
        z.object({
          state: z.literal("code"),
          code: z.string().regex(/^\d{4,12}$/u),
          receivedAt: time,
        }),
        z.object({
          state: z.literal("other_mailbox"),
          mailbox: z.string(),
          receivedAt: time,
        }),
        z.object({
          state: z.enum(["unproved", "unreadable"]),
          receivedAt: time,
        }),
      ])
      .nullable(),
  }),
]);

export type ForwardingConfirmation = z.output<
  typeof forwardingConfirmationAnswer
>;
