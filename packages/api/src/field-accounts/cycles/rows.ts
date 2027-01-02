import { z } from "zod";

import { minorUnitExponent } from "../../money";
import { staleRow } from "../expenses/claim-rows";
import { missingRow } from "../support-assignment-rows";
import {
  itemKindSchema,
  supportCadenceChosenSchema,
  supportCycleClosedSchema,
  supportCycleHeldSchema,
  supportCyclesAnswerSchema,
  supportStatementsAnswerSchema,
} from "./answer";

const sideRow = z.object({
  opening: z.string(),
  increase: z.string(),
  decrease: z.string(),
  closing: z.string(),
});

const reimbursementsRow = z
  .object({ count: z.number(), amount_minor: z.string() })
  .transform((row) => ({ count: row.count, amountMinor: row.amount_minor }));

const reviewRow = z
  .object({
    number: z.number(),
    cadence: z.string(),
    zone: z.string(),
    starts_on: z.string(),
    through: z.string(),
    accounts: z.number(),
    items: z.number(),
    late_items: z.number(),
    account_side: sideRow,
    control_side: sideRow,
    families: z.array(
      z.object({
        kind: itemKindSchema.catch("unknown"),
        items: z.number(),
        increase: z.string(),
        decrease: z.string(),
      }),
    ),
    settlement: z.object({
      available: z.number().default(0),
      pending: z.number().default(0),
      not_seen: z.number().default(0),
      not_read: z.number().default(0),
      no_source: z.number().default(0),
      not_money: z.number().default(0),
    }),
    assessment: z
      .object({
        covers_from: z.string(),
        through: z.string(),
        accounts: z.number(),
        policy_version: z.number(),
        method: z.string(),
      })
      .nullable(),
    open_reimbursements: reimbursementsRow,
    overpaid_reimbursements: reimbursementsRow,
    unlinked: z.object({
      fund_gifts: z.number(),
      fund_minor: z.string(),
      missionary_gifts: z.number(),
      missionary_minor: z.string(),
    }),
    advisories: z.array(z.object({ code: z.string(), count: z.number() })),
    opening: z.object({
      basis: z.string(),
      manifest_id: z.string(),
      manifest_sha256: z.string(),
    }),
    previous_cursor: z.number(),
    previous_sha256: z.string().nullable(),
    lines_sha256: z.string().nullable(),
    items_sha256: z.string().nullable(),
  })
  .transform((row) => ({
    number: row.number,
    cadence: row.cadence,
    zone: row.zone,
    startsOn: row.starts_on,
    through: row.through,
    accounts: row.accounts,
    items: row.items,
    lateItems: row.late_items,
    accountSide: row.account_side,
    controlSide: row.control_side,
    kinds: row.families,
    settlement: {
      available: row.settlement.available,
      pending: row.settlement.pending,
      notSeen: row.settlement.not_seen,
      notRead: row.settlement.not_read,
      noSource: row.settlement.no_source,
      notMoney: row.settlement.not_money,
    },
    assessment: row.assessment && {
      startsOn: row.assessment.covers_from,
      through: row.assessment.through,
      accounts: row.assessment.accounts,
      policyVersion: row.assessment.policy_version,
      method: row.assessment.method,
    },
    openReimbursements: row.open_reimbursements,
    overpaidReimbursements: row.overpaid_reimbursements,
    unlinked: {
      funds: {
        count: row.unlinked.fund_gifts,
        amountMinor: row.unlinked.fund_minor,
      },
      missionaries: {
        count: row.unlinked.missionary_gifts,
        amountMinor: row.unlinked.missionary_minor,
      },
    },
    advisories: row.advisories,
    audit: {
      openingBasis: row.opening.basis,
      openingManifestId: row.opening.manifest_id,
      openingManifestSha256: row.opening.manifest_sha256,
      previousCursor: row.previous_cursor,
      previousSha256: row.previous_sha256,
      linesSha256: row.lines_sha256,
      itemsSha256: row.items_sha256,
    },
  }));

const closedRow = z
  .object({
    review: reviewRow,
    later_items: z.number(),
    checks: z.array(z.string()),
    captured_cursor: z.number(),
    reviewed_sha256: z.string(),
    content_sha256: z.string(),
    closed_at: z.string(),
    closed_by: z.string().nullable(),
  })
  .transform((row) => ({
    review: row.review,
    laterItems: row.later_items,
    checks: row.checks,
    capturedCursor: row.captured_cursor,
    reviewedSha256: row.reviewed_sha256,
    contentSha256: row.content_sha256,
    closedAt: row.closed_at,
    closedBy: row.closed_by,
  }));

const holdRow = z
  .object({
    code: z.string(),
    state: z.string(),
    count: z.number(),
    accounts: z.array(z.string()).optional(),
    gifts: z.array(
      z.object({
        gift_id: z.string(),
        contribution_id: z.string().nullable(),
        given_on: z.string(),
      }),
    ),
  })
  .transform((row) => ({
    code: row.code,
    state: row.state,
    count: row.count,
    ...(row.accounts && { accounts: row.accounts }),
    gifts: row.gifts.map((gift) => ({
      giftId: gift.gift_id,
      contributionId: gift.contribution_id,
      givenOn: gift.given_on,
    })),
  }));

export const supportCyclesRow = z
  .object({
    outcome: z.literal("found"),
    scopes: z.array(
      z.object({
        legal_entity_id: z.string(),
        legal_entity_name: z.string(),
        currency: z.string(),
      }),
    ),
    legal_entity_id: z.string().nullable(),
    currency: z.string().nullable(),
    cadence: z.object({
      version: z.number(),
      cadence: z.string(),
      can_choose: z.boolean(),
    }),
    cycle: z
      .object({
        state: z.string(),
        holds: z.array(holdRow),
        ends_at: z.string().nullable(),
        checked_at: z.string(),
        later_items: z.number(),
        review: reviewRow.nullable(),
        reviewed_sha256: z.string().nullable(),
      })
      .nullable(),
    closed: z.array(closedRow),
    has_more: z.boolean(),
  })
  .transform((row) => {
    const scopes = row.scopes.map((scope) => ({
      legalEntityId: scope.legal_entity_id,
      legalEntityName: scope.legal_entity_name,
      currency: scope.currency,
      exponent: minorUnitExponent(scope.currency),
    }));

    return {
      scopes,
      scope:
        scopes.find(
          ({ legalEntityId, currency }) =>
            legalEntityId === row.legal_entity_id && currency === row.currency,
        ) ?? null,
      cadence: {
        version: row.cadence.version,
        cadence: row.cadence.cadence,
        canChoose: row.cadence.can_choose,
      },
      cycle: row.cycle && {
        state: row.cycle.state,
        holds: row.cycle.holds,
        endsAt: row.cycle.ends_at,
        checkedAt: row.cycle.checked_at,
        laterItems: row.cycle.later_items,
        review: row.cycle.review,
        reviewedSha256: row.cycle.reviewed_sha256,
      },
      closed: row.closed,
      hasMore: row.has_more,
    };
  })
  .pipe(supportCyclesAnswerSchema);

export const supportStatementsRow = z
  .object({
    outcome: z.literal("found"),
    close: closedRow,
    lines: z.array(
      z.object({
        field_account_id: z.string(),
        label: z.string(),
        opening: z.string(),
        increase: z.string(),
        decrease: z.string(),
        closing: z.string(),
        items: z.number(),
        late_items: z.number(),
        late: z.string(),
        live: z.string().nullable(),
        live_pending: z.number().nullable(),
      }),
    ),
    has_more: z.boolean(),
  })
  .transform((row) => ({
    close: row.close,
    statements: row.lines.map((line) => ({
      fieldAccountId: line.field_account_id,
      label: line.label,
      opening: line.opening,
      increase: line.increase,
      decrease: line.decrease,
      closing: line.closing,
      items: line.items,
      lateItems: line.late_items,
      lateMinor: line.late,
      balanceNow: line.live,
      pendingNow: line.live_pending,
    })),
    hasMore: row.has_more,
  }))
  .pipe(supportStatementsAnswerSchema);

const reusedRow = z.object({ outcome: z.literal("semantic_conflict") });

export const supportCycleCloseRow = z.union([
  supportCycleClosedSchema,
  supportCycleHeldSchema,
  missingRow,
  staleRow,
  reusedRow,
]);

export const supportCadenceRow = z.union([
  supportCadenceChosenSchema,
  missingRow,
  staleRow,
  reusedRow,
]);
