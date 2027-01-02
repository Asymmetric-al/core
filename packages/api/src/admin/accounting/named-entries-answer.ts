import { z } from "zod";

import { BLOCKED, policyBlockSchema } from "./answer";
import {
  ENTRY_CENTS_LIMIT,
  donorRestrictionSchema,
  entryPreviewSchema,
  foundRefusalSchema,
} from "./entries-answer";
import { activityRegionSchema, expenseFunctionSchema } from "./expense-answers";
import { namedFactSchema } from "./named-facts";
import { restrictionKeySchema, termsKeySchema } from "./terms-answer";

import type { PolicyBlock } from "./answer";
import type { JsonObject } from "@asym/database/types";

export const NAMED_PART_LIMIT = 100;

export const HISTORY_GIFT_LIMIT = 200;

const id = z.guid().toLowerCase();

const amountCents = z.number().int().positive().max(ENTRY_CENTS_LIMIT);

const termsAnswerSchema = z.enum([
  "with_donor_restrictions",
  "without_donor_restrictions",
]);

export type TermsAnswer = z.infer<typeof termsAnswerSchema>;

const words = {
  entryDate: z.iso.date(),
  entryKind: z.enum(["ordinary", "adjusting"]),
  reason: z.string(),
  reference: z.string().nullable(),
  fileId: id.nullable(),
};

interface Terms {
  donorRestriction: TermsAnswer | null;
  restrictionKey: string | null;
}

const keyFits = ({ donorRestriction, restrictionKey }: Terms) =>
  restrictionKey === null || donorRestriction === "with_donor_restrictions";

const expenseAnswers = {
  expenseFunction: expenseFunctionSchema.nullable(),
  activityRegion: activityRegionSchema.nullable(),
};

const askedPartSchema = z
  .strictObject({
    giftLineId: id.nullable(),
    openingLine: z.number().int().positive().max(999_999_999).nullable(),
    amountCents,
    donorRestriction: termsAnswerSchema.nullable(),
    restrictionKey: restrictionKeySchema.nullable(),
  })
  .refine(
    ({ giftLineId, openingLine }) =>
      (giftLineId === null) !== (openingLine === null),
  )
  .refine(keyFits);

export type AskedPart = z.infer<typeof askedPartSchema>;

const isNamedOnce = (names: readonly (string | number | null)[]) =>
  new Set(names).size === names.length;

const parts = z
  .array(askedPartSchema)
  .min(1)
  .max(NAMED_PART_LIMIT)
  .refine((asked) =>
    isNamedOnce(
      asked.map(({ giftLineId, openingLine }) => giftLineId ?? openingLine),
    ),
  );

export const askedNamedEntrySchema = z.discriminatedUnion("act", [
  z.strictObject({
    ...words,
    act: z.literal("condition_met"),
    parts: parts.refine((asked) =>
      asked.every(
        ({ openingLine, donorRestriction }) =>
          openingLine !== null || donorRestriction === null,
      ),
    ),
  }),
  z.strictObject({
    ...words,
    act: z.literal("agent_money_passed_on"),
    accountId: id,
    parts: parts.refine((asked) =>
      asked.every(({ donorRestriction }) => donorRestriction === null),
    ),
  }),
  z
    .strictObject({
      ...words,
      act: z.literal("gift_in_kind"),
      amountCents,
      fundId: id,
      accountId: id,
      ...expenseAnswers,
      donorRestriction: termsAnswerSchema,
      restrictionKey: restrictionKeySchema.nullable(),
      given: z.string().nullable(),
      valued: z.string().nullable(),
    })
    .refine(keyFits),
  z.strictObject({
    ...words,
    act: z.literal("gift_from_history"),
    giftIds: z.array(id).min(1).max(HISTORY_GIFT_LIMIT).refine(isNamedOnce),
    accountId: id,
    fee: z
      .strictObject({
        amountCents,
        fundId: id,
        accountId: id,
        ...expenseAnswers,
      })
      .nullable(),
    ...expenseAnswers,
  }),
]);

export type AskedNamedEntry = z.infer<typeof askedNamedEntrySchema>;

const termsArgument = ({
  donorRestriction,
  restrictionKey,
}: Terms): JsonObject => ({
  donor_restriction: donorRestriction,
  restriction_key: restrictionKey,
});

const partArgument = (part: AskedPart): JsonObject => ({
  gift_line_id: part.giftLineId,
  opening_line: part.openingLine,
  amount: part.amountCents,
  ...termsArgument(part),
});

function factArgument(asked: AskedNamedEntry): JsonObject {
  switch (asked.act) {
    case "condition_met": {
      return { parts: asked.parts.map(partArgument) };
    }

    case "agent_money_passed_on": {
      return {
        parts: asked.parts.map(partArgument),
        account_id: asked.accountId,
      };
    }

    case "gift_in_kind": {
      return {
        amount: asked.amountCents,
        fund_id: asked.fundId,
        account_id: asked.accountId,
        expense_function: asked.expenseFunction,
        activity_region: asked.activityRegion,
        given: asked.given,
        valued: asked.valued,
        ...termsArgument(asked),
      };
    }

    case "gift_from_history": {
      return {
        gift_ids: asked.giftIds,
        account_id: asked.accountId,
        fee: asked.fee && {
          amount: asked.fee.amountCents,
          fund_id: asked.fee.fundId,
          account_id: asked.fee.accountId,
          expense_function: asked.fee.expenseFunction,
          activity_region: asked.fee.activityRegion,
        },
        expense_function: asked.expenseFunction,
        activity_region: asked.activityRegion,
      };
    }

    default: {
      return asked satisfies never;
    }
  }
}

export const namedArgument = (asked: AskedNamedEntry): JsonObject => ({
  act: asked.act,
  entry_date: asked.entryDate,
  entry_kind: asked.entryKind,
  reason: asked.reason,
  reference: asked.reference,
  file_id: asked.fileId,
  ...factArgument(asked),
});

export const NAMED_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you record any gifts here.",
};

const cents = z.number().int().nonnegative();

const blockedSchema = z.object({
  state: z.literal("blocked"),
  reason: policyBlockSchema,
});

export const LIABILITIES = [
  "conditional_gift_liability",
  "agent_gift_liability",
] as const;

export const standingSchema = z.object({
  part: z.number().int().positive(),
  kind: z.enum(LIABILITIES),
  fundId: z.string(),
  fundName: z.string().nullable(),
  nowCents: cents,
  afterCents: cents,
});

export type Standing = z.infer<typeof standingSchema>;

const namedRefusalSchema = foundRefusalSchema.extend({
  part: z.number().int().positive().nullable(),
  giftId: z.string().nullable(),
});

export type NamedRefusal = z.infer<typeof namedRefusalSchema>;

export const namedPreviewSchema = entryPreviewSchema.extend({
  refusals: z.array(namedRefusalSchema),
  standing: z.array(standingSchema),
  named: namedFactSchema.nullable(),
});

export type NamedPreview = z.infer<typeof namedPreviewSchema>;

export const namedPreviewAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), preview: namedPreviewSchema }),
  blockedSchema,
]);

export type NamedPreviewAnswer = z.infer<typeof namedPreviewAnswerSchema>;

const giftPartSchema = z.object({
  act: z.enum(["condition_met", "agent_money_passed_on"]),
  giftLineId: z.string().nullable(),
  openingLine: z.number().int().positive().nullable(),
  reference: z.string().nullable(),
  giftDate: z.iso.date().nullable(),
  fundId: z.string(),
  fundName: z.string().nullable(),
  standsCents: cents,
  towardMissionary: z.boolean(),
  termsKnown: z.boolean(),
  donorRestriction: donorRestrictionSchema.nullable(),
  restrictionKey: restrictionKeySchema.nullable(),
});

export type GiftPart = z.infer<typeof giftPartSchema>;

export const HISTORY_STATES = [
  "gift_recorded_outside_asym",
  "history_entry_differs",
  "gift_in_other_currency",
  "gift_before_opening",
  "gift_void",
  "gift_already_booked",
  "gift_has_release",
] as const;

const historyGiftSchema = z.object({
  giftId: z.string(),
  date: z.iso.date(),
  amountCents: cents,
  state: z.enum(HISTORY_STATES),
  entryId: z.string().nullable(),
  inKind: z.boolean(),
  funds: z.array(
    z.object({
      fundId: z.string().nullable(),
      fundName: z.string().nullable(),
      amountCents: cents,
      towardMissionary: z.boolean(),
      termsKey: termsKeySchema,
      termsDecided: z.boolean(),
      ownMoney: z.boolean(),
    }),
  ),
});

export type HistoryGift = z.infer<typeof historyGiftSchema>;

export const namedChoicesSchema = z.object({
  legalEntityId: z.string(),
  parts: z.array(giftPartSchema),
  gifts: z.array(historyGiftSchema),
  feeFunds: z.array(z.object({ fundId: z.string(), name: z.string() })),
  feeFundId: z.string().nullable(),
  nextGiftId: z.string().nullable(),
});

export type NamedChoices = z.infer<typeof namedChoicesSchema>;

export const namedChoicesAnswerSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("found"), choices: namedChoicesSchema }),
  blockedSchema,
]);

export type NamedChoicesAnswer = z.infer<typeof namedChoicesAnswerSchema>;
