import { z } from "zod";

export const HOLD_REFERENCE_LIMIT = 120;

export const PERIOD_REASON_LIMIT = 300;

const word = z.string().regex(/^[a-z][a-z_]*$/u);

const time = z.iso.datetime({ offset: true });

const count = z.int().nonnegative();

const version = z.int().positive();

const digest = z.string().regex(/^[0-9a-f]{64}$/u);

export const recordFamilySchema = z.enum([
  "support",
  "expenses",
  "files",
  "handoffs",
  "decisions",
  "working",
]);

export type RecordFamily = z.infer<typeof recordFamilySchema>;

export const heldFamilySchema = recordFamilySchema.exclude([
  "files",
  "working",
]);

export type HeldFamily = z.infer<typeof heldFamilySchema>;

export const recordStateSchema = z.enum([
  "not_started",
  "kept",
  "period_over",
  "needs_review",
]);

export type RecordState = z.infer<typeof recordStateSchema>;

export const recordCauseSchema = z.enum([
  "no_reviewed_schedule",
  "relationship_not_known",
  "choice_not_supported",
  "start_changed",
  "past_limit",
  "held_past_limit",
]);

export type RecordCause = z.infer<typeof recordCauseSchema>;

export const ruleCauseSchema = z.enum([
  "no_reviewed_schedule",
  "choice_not_supported",
  "schedule_review_due",
]);

export type RuleCause = z.infer<typeof ruleCauseSchema>;

export const recordCoverageSchema = z.enum([
  "included_exact",
  "restricted_separate_package_required",
  "not_applicable",
]);

export type RecordCoverage = z.infer<typeof recordCoverageSchema>;

export const withheldCauseSchema = z.enum([
  "protected_person",
  "protection_level_not_reviewed",
]);

export type WithheldCause = z.infer<typeof withheldCauseSchema>;

export const periodUnitSchema = z.enum(["day", "month", "year"]);

export type PeriodUnit = z.infer<typeof periodUnitSchema>;

export const holdBasisSchema = z.enum(["litigation", "regulator", "audit"]);

export type HoldBasis = z.infer<typeof holdBasisSchema>;

export const holdReleaseReasonSchema = z.enum([
  "matter_ended",
  "placed_by_mistake",
  "replaced",
]);

export type HoldReleaseReason = z.infer<typeof holdReleaseReasonSchema>;

const scheduleSchema = z.strictObject({
  schedule: z.string(),
  version,
  inEffect: z.boolean(),
  effectiveFrom: time,
  relationship: word.nullable(),
  unit: periodUnitSchema,
  keepAtLeast: version,
  keepAtMost: version.nullable(),
  lengths: z.array(version).min(1),
  keptBecause: z.string(),
  useLimits: z.string(),
  copies: z.string(),
  sources: z.array(z.string()).min(1),
  reviewedBy: z.string(),
  reviewedOn: z.iso.date(),
  reviewDueOn: z.iso.date(),
  movesEarlierResults: z.boolean(),
});

export type RecordSchedule = z.infer<typeof scheduleSchema>;

const choiceSchema = z.strictObject({
  schedule: z.string(),
  version,
  length: version,
  unit: periodUnitSchema,
  reason: z.string(),
  effectiveAt: time,
  chosenBy: z.string(),
});

export type RecordChoice = z.infer<typeof choiceSchema>;

const hiddenKindSchema = z.strictObject({
  purpose: word,
  family: recordFamilySchema,
  readable: z.literal(false),
});

const readableKindSchema = z.strictObject({
  purpose: word,
  family: recordFamilySchema,
  readable: z.literal(true),
  startsFrom: word,
  refersTo: z.array(word),
  schedules: z.array(scheduleSchema),
  choices: z.array(choiceSchema),
  total: count,
  held: count,
  fixed: count,
  due: count,
  states: z.partialRecord(recordStateSchema, count),
  causes: z.partialRecord(recordCauseSchema, count),
  coverage: z.partialRecord(recordCoverageSchema, count),
  withheld: z.partialRecord(withheldCauseSchema, count),
  ruleCauses: z.array(ruleCauseSchema),
  next: z.strictObject({ records: count, moves: count, sha256: digest }),
});

export type RecordKind = z.infer<typeof readableKindSchema>;

const holdSchema = z.strictObject({
  id: z.guid(),
  family: heldFamilySchema.nullable(),
  supportAssignmentId: z.guid().nullable(),
  label: z.string().nullable(),
  basis: holdBasisSchema,
  reference: z.string(),
  placedAt: time,
  placedBy: z.string(),
  reviewOn: z.iso.date(),
  reviewDue: z.boolean(),
});

export type RecordHold = z.infer<typeof holdSchema>;

const entitySchema = z.strictObject({
  id: z.guid(),
  name: z.string(),
  jurisdiction: z.string().regex(/^[A-Z]{2}$/u),
  kinds: z
    .array(
      z.discriminatedUnion("readable", [readableKindSchema, hiddenKindSchema]),
    )
    .min(1),
  holds: z.array(holdSchema),
});

export type RecordEntity = z.infer<typeof entitySchema>;

export const fieldRecordsSchema = z.strictObject({
  outcome: z.literal("found"),
  observedAt: time,
  legalEntities: z.array(entitySchema).min(1),
});

export type FieldRecords = z.infer<typeof fieldRecordsSchema>;

const recordSchema = z.strictObject({
  key: z.string().min(1),
  recordedAt: time,
  startedAt: time.nullable(),
  keepUntil: time.nullable(),
  keepNoLongerThan: time.nullable(),
  fixed: z.boolean(),
  held: z.boolean(),
  state: recordStateSchema,
  cause: recordCauseSchema.nullable(),
  coverage: recordCoverageSchema,
  withheld: withheldCauseSchema.nullable(),
  supportAssignments: count,
  labels: z.array(z.string()),
  number: version.nullable(),
  currency: z.string().nullable(),
  rule: word.nullable(),
});

export type FieldRecord = z.infer<typeof recordSchema>;

export const fieldRecordListSchema = z.strictObject({
  outcome: z.literal("found"),
  records: z.array(recordSchema),
  hasMore: z.boolean(),
});

export type FieldRecordList = z.infer<typeof fieldRecordListSchema>;

const written = z.enum(["applied", "exact_replay"]);

export const periodSavedSchema = z.strictObject({
  outcome: written,
  version,
  superseded: z.boolean(),
});

export const holdPlacedSchema = z.strictObject({
  outcome: written,
  holdId: z.guid(),
  released: z.boolean(),
});

export const holdReleasedSchema = z.strictObject({ outcome: written });

export const resultsRecordedSchema = z.strictObject({
  outcome: written,
  recorded: version,
  remaining: count,
});
