import { z } from "zod";

import {
  BEFORE_OPENING_ANSWERS,
  CORRECTIONS_CONTRACT_VERSION,
  CORRECTION_CAUSES,
  CORRECTION_EXAMPLES,
  CORRECTION_REASONS,
  CORRECTION_STATUSES,
  CORRECTION_TREATMENTS,
  HARD_CLOSED_ANSWERS,
  correctionSetupSchema,
} from "./corrections-answer";
import type { CorrectionChoices } from "./corrections-answer";

const CAUSE_NAMES = Object.keys(CORRECTION_CAUSES);

const treatmentRow = z.enum(CORRECTION_TREATMENTS);

const waysRow = z.strictObject({
  treatments: z.array(treatmentRow),
  recommended: treatmentRow.optional(),
});

const rulesRow = z
  .object({
    content: z.object({
      rules_version: z.literal(1),
      contract_version: z.literal(CORRECTIONS_CONTRACT_VERSION),
      books: z.literal("core_ledger"),
      choices: z.strictObject({
        hard_closed_month: z.enum(HARD_CLOSED_ANSWERS),
        before_opening: z.enum(BEFORE_OPENING_ANSWERS),
      }),
      causes: z
        .record(z.string(), z.enum(["policy", "provider", "accountant"]))
        .refine(
          (causes) =>
            Object.keys(causes).length === CAUSE_NAMES.length &&
            Object.entries(CORRECTION_CAUSES).every(
              ([cause, settledBy]) => causes[cause] === settledBy,
            ),
        ),
      also_for: z.tuple([z.literal("late_first_booking")]),
      months: z.strictObject({
        open: z.strictObject({
          treatments: z.tuple([z.literal("own_date")]),
          recommended: z.literal("own_date"),
        }),
        soft_closed: z.strictObject({
          treatments: z.tuple([z.literal("own_date")]),
          waits_for: z.literal("accounting.adjust_closed_periods"),
          needs_a_reason: z.tuple([
            z.literal("accounting_policy_or_mapping_correction"),
          ]),
        }),
        hard_closed: waysRow,
        before_opening: waysRow,
      }),
      no_treatment: z.literal("accountant_decides"),
      first_open_month: z.literal("first_after_the_last_closed_month"),
      date_in_first_open_month: z.literal("first_day"),
      into_a_later_fiscal_year: z.literal(
        "person_decides_each_time_with_a_reason",
      ),
      not_the_suggested_way: z.literal("person_gives_a_reason"),
      provider_posting_date: z.literal("none_these_books_have_no_provider"),
      acceptance: z.string(),
    }),
    content_sha256: z.string(),
  })
  .transform(({ content, content_sha256: contentSha256 }) => ({
    choices: {
      hardClosedMonth: content.choices.hard_closed_month,
      beforeOpening: content.choices.before_opening,
    },
    acceptance: content.acceptance,
    contentSha256,
  }));

const versionRow = z
  .object({
    version: z.number(),
    reason: z.string().nullable(),
    effective_from: z.string(),
    confirmed_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    version: row.version,
    reason: row.reason,
    effectiveFrom: row.effective_from,
    confirmedByName: row.confirmed_by_name,
  }));

const outcomeRow = z
  .object({
    status: z.enum(CORRECTION_STATUSES),
    because: z.enum(CORRECTION_REASONS),
    treatments: z.array(treatmentRow),
    recommended: treatmentRow.nullable(),
    first_open_month: z.string().nullable(),
    accounting_effective_date: z.string().nullable(),
  })
  .transform((row) => ({
    status: row.status,
    because: row.because,
    treatments: row.treatments,
    recommended: row.recommended,
    firstOpenMonth: row.first_open_month,
    accountingEffectiveDate: row.accounting_effective_date,
  }));

const exampleRow = z
  .object({
    example: z.enum(CORRECTION_EXAMPLES),
    happened_on: z.string(),
    active: outcomeRow.nullable(),
    proposed: outcomeRow.nullable(),
  })
  .transform((row) => ({
    example: row.example,
    happenedOn: row.happened_on,
    active: row.active,
    proposed: row.proposed,
  }));

export const correctionSetupRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    version: z.number(),
    proposed: rulesRow.nullable(),
    versions: z.array(z.intersection(rulesRow, versionRow)),
    preview: z.array(exampleRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    version: row.version,
    proposed: row.proposed,
    versions: row.versions,
    preview: row.preview,
  }))
  .pipe(correctionSetupSchema);

export const correctionChoicesArgument = ({
  hardClosedMonth,
  beforeOpening,
}: CorrectionChoices) => ({
  hard_closed_month: hardClosedMonth,
  before_opening: beforeOpening,
});
