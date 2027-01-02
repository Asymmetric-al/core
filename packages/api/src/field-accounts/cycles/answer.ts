import { z } from "zod";

import { currencyCode, exponent } from "../expenses/claim-answer";

export const supportCadenceSchema = z.enum(["monthly", "biweekly"]);

export type SupportCadence = z.infer<typeof supportCadenceSchema>;

const cycleBlockSchema = z.enum([
  "not_started",
  "collecting",
  "waiting_for_evidence",
  "needs_finance_review",
  "blocked_by_integrity",
]);

export type SupportCycleBlock = z.infer<typeof cycleBlockSchema>;

export const supportCycleStateSchema = z.enum([
  ...cycleBlockSchema.options,
  "ready_for_close",
]);

export type SupportCycleState = z.infer<typeof supportCycleStateSchema>;

const holdCodeSchema = z.enum([
  "opening_missing",
  "opening_boundary",
  "opening_incomplete",
  "opening_negative",
  "opening_differs",
  "opening_overlaps",
  "opening_history",
  "opening_changed",
  "earlier_close_differs",
  "occurrence_kind_unknown",
  "occurrence_unbalanced",
  "balance_differs",
  "policy_missing",
  "gift_missing",
  "gift_on_wrong_account",
  "gift_error",
  "gift_before_start",
  "gift_waiting",
]);

const heldGiftSchema = z.object({
  giftId: z.guid(),
  contributionId: z.guid().nullable(),
  givenOn: z.iso.date(),
});

export type HeldGift = z.infer<typeof heldGiftSchema>;

const holdSchema = z.object({
  code: holdCodeSchema,
  state: cycleBlockSchema,
  count: z.int().positive(),
  accounts: z.array(z.string()).optional(),
  gifts: z.array(heldGiftSchema).max(5),
});

export type SupportCycleHold = z.infer<typeof holdSchema>;

const advisorySchema = z.object({
  code: z.enum([
    "gift_without_account",
    "missionary_without_account",
    "settlement_not_seen",
    "provider_day_differs",
  ]),
  count: z.int().positive(),
});

export type SupportCycleAdvisory = z.infer<typeof advisorySchema>;

export const itemKindSchema = z.enum([
  "gift",
  "gift_reversal",
  "gift_reinstated",
  "gift_correction",
  "gift_moved",
  "unknown",
]);

export type SupportItemKind = z.infer<typeof itemKindSchema>;

const minor = z.string().regex(/^(?:0|-?[1-9]\d*)$/u);

const count = z.int().nonnegative();

const digest = z.string().regex(/^[0-9a-f]{64}$/u);

const sideSchema = z.object({
  opening: minor,
  increase: minor,
  decrease: minor,
  closing: minor,
});

const besideSchema = z.object({ count, amountMinor: minor });

const reviewSchema = z.object({
  number: z.int().positive(),
  cadence: supportCadenceSchema,
  zone: z.string(),
  startsOn: z.iso.date(),
  through: z.iso.date(),
  accounts: count,
  items: count,
  lateItems: count,
  accountSide: sideSchema,
  controlSide: sideSchema,
  kinds: z.array(
    z.object({
      kind: itemKindSchema,
      items: z.int().positive(),
      increase: minor,
      decrease: minor,
    }),
  ),
  settlement: z.object({
    available: count,
    pending: count,
    notSeen: count,
    notRead: count,
    noSource: count,
    notMoney: count,
  }),
  assessment: z
    .object({
      startsOn: z.iso.date(),
      through: z.iso.date(),
      accounts: count,
      policyVersion: z.int().positive(),
      method: z.literal("no_assessment"),
    })
    .nullable(),
  openReimbursements: besideSchema,
  overpaidReimbursements: besideSchema,
  unlinked: z.object({ funds: besideSchema, missionaries: besideSchema }),
  advisories: z.array(advisorySchema),
  audit: z.object({
    openingBasis: z.enum(["no_prior_position", "reconciled_position"]),
    openingManifestId: z.guid(),
    openingManifestSha256: digest,
    previousCursor: count,
    previousSha256: digest.nullable(),
    linesSha256: digest.nullable(),
    itemsSha256: digest.nullable(),
  }),
});

export type SupportCycleReview = z.infer<typeof reviewSchema>;

const openCycleSchema = z.object({
  state: supportCycleStateSchema,
  holds: z.array(holdSchema),
  endsAt: z.string().nullable(),
  checkedAt: z.string(),
  laterItems: count,
  review: reviewSchema.nullable(),
  reviewedSha256: digest.nullable(),
});

export type OpenSupportCycle = z.infer<typeof openCycleSchema>;

const closedCycleSchema = z.object({
  review: reviewSchema,
  laterItems: count,
  checks: z.array(z.string()).min(1),
  capturedCursor: count,
  reviewedSha256: digest,
  contentSha256: digest,
  closedAt: z.string(),
  closedBy: z.string().nullable(),
});

export type ClosedSupportCycle = z.infer<typeof closedCycleSchema>;

const scopeSchema = z.object({
  legalEntityId: z.string(),
  legalEntityName: z.string(),
  currency: currencyCode,
  exponent,
});

export type SupportCycleScope = z.infer<typeof scopeSchema>;

export const supportCyclesAnswerSchema = z.object({
  scopes: z.array(scopeSchema),
  scope: scopeSchema.nullable(),
  cadence: z.object({
    version: count,
    cadence: supportCadenceSchema,
    canChoose: z.boolean(),
  }),
  cycle: openCycleSchema.nullable(),
  closed: z.array(closedCycleSchema),
  hasMore: z.boolean(),
});

export type SupportCyclesAnswer = z.infer<typeof supportCyclesAnswerSchema>;

export const supportStatementsAnswerSchema = z.object({
  close: closedCycleSchema,
  statements: z.array(
    z.object({
      fieldAccountId: z.string(),
      label: z.string(),
      opening: minor,
      increase: minor,
      decrease: minor,
      closing: minor,
      items: count,
      lateItems: count,
      lateMinor: minor,
      balanceNow: minor.nullable(),
      pendingNow: count.nullable(),
    }),
  ),
  hasMore: z.boolean(),
});

export type SupportStatementsAnswer = z.infer<
  typeof supportStatementsAnswerSchema
>;

export const supportCycleClosedSchema = z.object({
  outcome: z.enum(["applied", "exact_replay", "already_closed"]),
  number: z.int().positive(),
  through: z.iso.date(),
});

export type SupportCycleClosed = z.infer<typeof supportCycleClosedSchema>;

export const supportCycleHeldSchema = z.object({
  outcome: z.literal("blocked"),
  state: cycleBlockSchema,
  unproved: z.string().optional(),
});

export const supportCadenceChosenSchema = z.object({
  outcome: z.enum(["applied", "exact_replay"]),
  version: z.int().positive(),
});
