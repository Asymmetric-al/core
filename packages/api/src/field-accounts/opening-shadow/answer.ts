import { z } from "zod";

const countSchema = z.int().nonnegative();

const minorSchema = z
  .string()
  .regex(/^-?\d+$/u)
  .refine((minor) => Number.isSafeInteger(Number(minor)));

const timeSchema = z.iso.datetime({ offset: true });

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/u);

const causeSchema = z.string().regex(/^[a-z_]+$/u);

const comparedOpeningSchema = z.strictObject({
  version: z.int().positive(),
  throughDate: z.iso.date(),
  timeZone: z.string(),
});

const openingSchema = comparedOpeningSchema.extend({
  manifestId: z.guid(),
  preparedAt: timeSchema,
});

const accountSchema = z.strictObject({
  id: z.guid(),
  name: z.string(),
  openingMinor: minorSchema,
  countedMinor: minorSchema,
  givingMinor: minorSchema,
  notPlacedMinor: minorSchema,
});

const leftOutSchema = z.strictObject({
  reason: z.enum([
    "worker_not_linked",
    "no_account_in_currency",
    "link_stopped",
    "not_linked",
    "fee_cover",
    "test_payment",
  ]),
  lines: countSchema,
  amountMinor: minorSchema,
  fundCount: countSchema,
  workerFundCount: countSchema,
  funds: z.array(
    z.strictObject({
      id: z.guid(),
      name: z.string(),
      lines: countSchema,
      amountMinor: minorSchema,
    }),
  ),
});

const failedGiftSchema = z.strictObject({
  giftId: z.guid(),
  contributionId: z.guid().nullable(),
  code: z.string().regex(/^(?:[a-z_]+|[0-9A-Z]{5})$/u),
  giftDate: z.iso.date(),
  amountMinor: minorSchema,
});

const resultSchema = z.strictObject({
  outcome: z.enum(["matches", "differs"]),
  resultSha256: digestSchema,
  comparedAt: timeSchema,
  causes: z.array(causeSchema),
  coverage: z.strictObject({
    linesBefore: countSchema,
    linesSince: countSchema,
  }),
  gifts: z.strictObject({
    compared: countSchema,
    failed: countSchema,
    since: countSchema,
  }),
  control: z.strictObject({
    giftsMinor: minorSchema,
    countedMinor: minorSchema,
    leftOutMinor: minorSchema,
    failedMinor: minorSchema,
  }),
  failed: z.array(failedGiftSchema),
  accountCount: countSchema,
  accountsDiffering: countSchema,
  accounts: z.array(accountSchema),
  hasMoreAccounts: z.boolean(),
  leftOut: z.array(leftOutSchema),
  late: z.strictObject({ gifts: countSchema, amountMinor: minorSchema }),
  pins: z.strictObject({
    links: countSchema,
    environment: z.string().nullable(),
    rulesSha256: digestSchema,
  }),
});

const shadowSchema = z.strictObject({
  id: z.guid(),
  version: z.int().positive(),
  startedAt: timeSchema,
  opening: comparedOpeningSchema,
  giftsExpected: countSchema,
  giftsDone: countSchema,
  changes: z.array(causeSchema),
  result: resultSchema.nullable(),
});

export const openingShadowSchema = z.strictObject({
  outcome: z.literal("found"),
  opening: openingSchema.nullable(),
  shadow: shadowSchema.nullable(),
});

export type OpeningShadowAnswer = z.infer<typeof openingShadowSchema>;

export const openingShadowStartedSchema = z.strictObject({
  outcome: z.enum(["applied", "exact_replay"]),
  shadowId: z.guid(),
  version: z.int().positive(),
  superseded: z.boolean(),
});

export const causesSchema = z.array(causeSchema).min(1);

export const openingShadowProgressSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("working"),
    giftsDone: countSchema,
    giftsExpected: countSchema,
  }),
  z.strictObject({ outcome: z.literal("finished") }),
  z.strictObject({ outcome: z.literal("out_of_date"), causes: causesSchema }),
]);

export type OpeningShadowProgress = z.infer<typeof openingShadowProgressSchema>;
