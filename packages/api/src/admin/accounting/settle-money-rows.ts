import { z } from "zod";

import { decisionRow } from "./evidence-review-rows";
import { bookedEntryRow, evidenceLineRow, heldRow } from "./releases-rows";
import { moneyPreviewSchema, moneyToSettleSchema } from "./settle-money-answer";

const moneyOfFundRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    amount: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    amount: row.amount,
  }));

const toDecideRow = z
  .object({
    money_id: z.string(),
    kind: z.string(),
    amount: z.number(),
    class: z.string().nullable(),
    category: z.string().nullable(),
    contribution_id: z.string().nullable(),
    happened_on: z.string(),
    recorded_on: z.string(),
    roles: z.array(z.string()),
    funds: z.array(moneyOfFundRow).nullable(),
    fund_is_fixed: z.boolean(),
    confirm: z.boolean(),
    reason: z.string().nullable(),
    by_hand: bookedEntryRow,
    belongs_to: z
      .object({
        entry_id: z.string(),
        entry_date: z.string(),
        amount: z.number(),
      })
      .transform((row) => ({
        entryId: row.entry_id,
        entryDate: row.entry_date,
        amount: row.amount,
      }))
      .nullable(),
  })
  .transform((row) => ({
    moneyId: row.money_id,
    kind: row.kind,
    amount: row.amount,
    class: row.class,
    category: row.category,
    contributionId: row.contribution_id,
    happenedOn: row.happened_on,
    recordedOn: row.recorded_on,
    roles: row.roles,
    funds: row.funds,
    fundIsFixed: row.fund_is_fixed,
    confirm: row.confirm,
    reason: row.reason,
    inTheWay: row.by_hand,
    belongsTo: row.belongs_to,
  }));

const openDisputeRow = z
  .object({
    gift_dispute_id: z.string(),
    contribution_id: z.string().nullable(),
    opened_on: z.string(),
    funds: z.array(moneyOfFundRow),
    above_the_gift: z.number(),
  })
  .transform((row) => ({
    giftDisputeId: row.gift_dispute_id,
    contributionId: row.contribution_id,
    openedOn: row.opened_on,
    funds: row.funds,
    aboveTheGift: row.above_the_gift,
  }));

const settledRow = z
  .object({
    money_id: z.string(),
    event: z.string(),
    kind: z.string(),
    amount: z.number(),
    class: z.string().nullable(),
    contribution_id: z.string().nullable(),
    happened_on: z.string(),
    entry_id: z.string(),
    entry_date: z.string(),
    reason: z.string(),
    account: z
      .object({ role: z.string(), number: z.string(), name: z.string() })
      .transform(({ role: accountRole, ...account }) => ({
        accountRole,
        ...account,
      }))
      .nullable(),
    state: z.string(),
  })
  .transform((row) => ({
    moneyId: row.money_id,
    event: row.event,
    kind: row.kind,
    amount: row.amount,
    class: row.class,
    contributionId: row.contribution_id,
    happenedOn: row.happened_on,
    entryId: row.entry_id,
    entryDate: row.entry_date,
    reason: row.reason,
    account: row.account,
    state: row.state,
  }));

export const moneyToSettleRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    can_settle: z.boolean(),
    decide: z.object({
      count: z.number(),
      waiting: z.number(),
      rows: z.array(toDecideRow),
    }),
    open: z.object({ count: z.number(), rows: z.array(openDisputeRow) }),
    settled: z
      .object({
        count: z.number(),
        to_take_back: z.number(),
        rows: z.array(settledRow),
      })
      .transform(({ to_take_back: toTakeBack, ...list }) => ({
        ...list,
        toTakeBack,
      })),
    held_back: z.array(z.object({ class: z.string(), amount: z.number() })),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    canSettle: row.can_settle,
    decide: row.decide,
    open: row.open,
    settled: row.settled,
    heldBack: row.held_back,
  }))
  .pipe(moneyToSettleSchema);

export const moneyPreviewRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    refusals: z.array(
      z
        .object({
          reason: z.string(),
          fund_id: z.string().nullish(),
          until: z.string().nullish(),
          entry_id: z.string().nullish(),
          entry_date: z.string().nullish(),
        })
        .transform((row) => ({
          reason: row.reason,
          fundId: row.fund_id ?? null,
          until: row.until ?? null,
          inTheWay: bookedEntryRow.parse(row),
        })),
    ),
    blocks: z.array(heldRow),
    money: z
      .object({
        money_id: z.string(),
        event: z.string(),
        kind: z.string(),
        amount: z.number(),
        class: z.string().nullable(),
        happened_on: z.string(),
        accounting_date: z.string().nullable(),
        payout_counted: z.boolean(),
      })
      .transform((row) => ({
        moneyId: row.money_id,
        event: row.event,
        kind: row.kind,
        amount: row.amount,
        class: row.class,
        happenedOn: row.happened_on,
        accountingDate: row.accounting_date,
        payoutCounted: row.payout_counted,
      })),
    recorded: z.array(evidenceLineRow),
    decision: decisionRow,
    review_sha256: z.string().nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    refusals: row.refusals,
    blocks: row.blocks,
    money: row.money,
    recorded: row.recorded,
    decision: row.decision,
    previewSha256: row.review_sha256,
  }))
  .pipe(moneyPreviewSchema);

export const moneyNotPostedRow = z.union([
  z.object({
    outcome: z.literal("invalid"),
    reason: z.enum(["reason_missing", "reason_too_long"]),
  }),
  z
    .object({ outcome: z.literal("refused") })
    .transform(() => ({ reason: "money_refused" as const })),
]);
