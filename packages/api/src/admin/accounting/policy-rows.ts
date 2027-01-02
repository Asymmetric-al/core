import { z } from "zod";

import {
  POLICY_ANSWERS,
  POLICY_EVENTS,
  POLICY_NOT_COVERED,
  POLICY_RULES_VERSIONS,
  policyConfirmedSchema,
  policyEntrySchema,
  policyRefusalSchema,
  postingSetupSchema,
} from "./answer";
import { nativeChoicesSchema } from "./native-choices";
import { COST_EVENTS } from "./processor-costs";
import { PAYOUT_EVENTS } from "./processor-payouts";
import type { PolicyChoices } from "./answer";

const LEFT_OUT_TOGETHER = [
  {
    name: "open_dispute",
    events: new Set<string>([
      "dispute_opened",
      "dispute_won",
      "dispute_called_off",
    ]),
  },
  { name: "processor_fee", events: new Set<string>(COST_EVENTS) },
  { name: "payout", events: new Set<string>(PAYOUT_EVENTS) },
] as const;

const choicesRow = z.strictObject({
  refunds: z.enum(POLICY_ANSWERS),
  lost_disputes: z.enum(POLICY_ANSWERS),
  native_books: nativeChoicesSchema.optional(),
});

function choicesOf(row: z.infer<typeof choicesRow>): PolicyChoices {
  const { refunds, lost_disputes: lostDisputes, native_books } = row;
  const choices = { refunds, lostDisputes };

  return native_books ? { ...choices, nativeBooks: native_books } : choices;
}

const rulesRow = z
  .object({
    content: z
      .object({
        rules_version: z.literal(POLICY_RULES_VERSIONS),
        choices: choicesRow,
        events: z.partialRecord(z.enum(POLICY_EVENTS), policyEntrySchema),
        not_covered_yet: z.array(z.enum(POLICY_NOT_COVERED)),
        acceptance: z.string(),
      })
      .refine(({ events, not_covered_yet: notCovered }) => {
        const known = new Set<string>([...Object.keys(events), ...notCovered]);

        return POLICY_EVENTS.every(
          (event) =>
            known.has(event) ||
            LEFT_OUT_TOGETHER.some(
              ({ name, events: some }) =>
                some.has(event) && notCovered.includes(name),
            ),
        );
      }),
    content_sha256: z.string(),
  })
  .transform(({ content, content_sha256: contentSha256 }) => ({
    rulesVersion: content.rules_version,
    choices: choicesOf(content.choices),
    events: POLICY_EVENTS.flatMap((event) => {
      const entry = content.events[event];

      return entry ? [{ event, entry }] : [];
    }),
    notCovered: content.not_covered_yet,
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

const costFundRow = z
  .object({
    fund_id: z.string(),
    name: z.string(),
    usable: z.boolean(),
    holds_added_fees: z.boolean().default(false),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    name: row.name,
    usable: row.usable,
    holdsAddedFees: row.holds_added_fees,
  }));

export const postingSetupRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    version: z.number(),
    proposed: rulesRow,
    versions: z.array(z.intersection(rulesRow, versionRow)),
    cost_funds: z.array(costFundRow).optional(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    version: row.version,
    proposed: row.proposed,
    versions: row.versions,
    ...(row.cost_funds !== undefined && { costFunds: row.cost_funds }),
  }))
  .pipe(postingSetupSchema);

export const policyConfirmedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    version: z.number(),
    effective_from: z.string(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    version: row.version,
    effectiveFrom: row.effective_from,
  }))
  .pipe(policyConfirmedSchema);

export const policyStaleRow = z.object({
  outcome: z.literal("stale"),
  version: z.number(),
});

export const policyRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: policyRefusalSchema,
});

export const setupNotStartedRow = z.object({
  outcome: z.literal("setup_not_started"),
});

export const choicesArgument = ({
  refunds,
  lostDisputes,
  nativeBooks,
}: PolicyChoices) => {
  const asked = { refunds, lost_disputes: lostDisputes };

  return nativeBooks ? { ...asked, native_books: nativeBooks } : asked;
};
