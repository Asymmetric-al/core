import { activityJournals, activityKindOf } from "./journal-activity";
import { openBooks } from "./journal-books";
import { monthOf } from "./journal-draft";
import { isPayout } from "./journal-input";
import { LARGEST_TOTAL } from "./journal-limits";
import { compareText, compareTexts } from "./journal-order";
import { bankMovement, payoutJournal } from "./journal-payouts";
import { referenceFits, referenceOf } from "./journal-reference";
import { linesByFund } from "./journal-shares";
import { collectWaits } from "./journal-waits";

import type { SharedEffect } from "./journal-activity";
import type { ProviderRules, WrittenJournal } from "./journal-draft";
import type {
  CompiledJournal,
  ExpectedBankLine,
  JournalKind,
  JournalLine,
  JournalOutcome,
  SourceWithoutJournal,
} from "./journal-entry";
import type {
  JournalEffect,
  JournalMapping,
  JournalRelease,
} from "./journal-input";
import type { BankMove } from "./journal-payouts";
import type { ReportWait } from "./journal-waits";

const HALF_A_CHARACTER = /[\uD800-\uDBFF]$/u;

const kindOf = (effect: JournalEffect): JournalKind =>
  isPayout(effect) ? "payouts" : activityKindOf(effect);

const checkEffects = (
  { effects, legalEntityId, sequence }: JournalRelease,
  currency: string,
  report: ReportWait,
) => {
  const seen = new Set<string>();
  let total = 0n;

  for (const effect of effects) {
    const { factId } = effect;

    if (seen.has(factId)) {
      report("effect_repeated", { factId });
    }

    seen.add(factId);

    if (effect.currency.toUpperCase() !== currency.toUpperCase()) {
      report("foreign_currency", { factId });
    }

    if (effect.amountScale !== 2) {
      report("amount_scale_not_supported", { factId });
    }

    for (const { side, amount } of effect.lines) {
      total += side === "debit" ? BigInt(amount) : 0n;
    }
  }

  const payouts = effects.filter((one) => isPayout(one));

  if (new Set(effects.map((one) => kindOf(one))).size > 1) {
    report("several_kinds");
  } else if (new Set(payouts.map(({ payoutId }) => payoutId)).size > 1) {
    report("several_payouts");
  } else if (
    payouts.length === 0 &&
    new Set(effects.map((one) => monthOf(one.accountingDate))).size > 1
  ) {
    report("several_months");
  }

  if (total > BigInt(LARGEST_TOTAL)) {
    report("amount_too_large");
  }

  if (!referenceFits(legalEntityId, sequence)) {
    report("release_number_too_long");
  }
};

const finished = (
  written: WrittenJournal,
  { legalEntityId, link, sequence }: JournalRelease,
  currency: string,
  rules: ProviderRules,
): CompiledJournal => {
  const { date, kind, month, number, part, parts, sources, title } = written;

  const reference = referenceOf({
    legalEntityId,
    sequence,
    month,
    kind,
    number,
  });

  const lines = written.lines.map((line) => ({
    ...line,
    description: line.description
      .slice(0, rules.descriptionLength)
      .replace(HALF_A_CHARACTER, ""),
  }));

  const { body, lookup } = rules.write({
    reference,
    title,
    date,
    sequence,
    link,
    lines,
  });

  return {
    provider: rules.provider,
    kind,
    month,
    part,
    parts,
    reference,
    lookup,
    date,
    currency: currency.toUpperCase(),
    currencyStated: rules.currencyStated,
    lines: lines.map(
      ({
        account,
        cents,
        description,
        dimensions,
        fundId,
        role,
        side,
      }): JournalLine => ({
        side,
        role,
        fundId,
        accountId: account.id.toLowerCase(),
        dimensions: dimensions
          .map((dimension) => rules.dimensionKey(dimension))
          .sort(compareText),
        cents,
        description,
      }),
    ),
    sources,
    linesAddedByProvider: rules.linesAddedByProvider,
    body: body.json,
  };
};

export const compileJournals = (
  release: JournalRelease,
  mapping: JournalMapping,
  rules: ProviderRules,
): JournalOutcome => {
  const { list, report } = collectWaits();

  rules.checkSetup(report);
  checkEffects(release, mapping.currency, report);

  const books = openBooks(mapping, rules, report);

  const shared = release.effects.flatMap((effect): SharedEffect[] =>
    isPayout(effect) ? [] : [{ effect, lines: linesByFund(effect, report) }],
  );

  const moves = release.effects
    .flatMap((effect): BankMove[] =>
      isPayout(effect) ? [{ effect, cents: bankMovement(effect, report) }] : [],
    )
    .sort((left, right) =>
      compareTexts(
        [left.effect.accountingDate, left.effect.factId],
        [right.effect.accountingDate, right.effect.factId],
      ),
    );

  const { bankFor } = rules;
  const moved = moves.filter(({ cents }) => cents !== 0);
  const cameBack = moved.reduce((sum, { cents }) => sum + cents, 0) === 0;
  const atBank = cameBack ? [] : moved;

  const written = [
    ...activityJournals(shared, books, rules),
    ...(bankFor === null
      ? []
      : atBank.flatMap((move) => payoutJournal(move, books, bankFor, report))),
  ];

  if (atBank.length > 1) {
    report("several_payouts");
  }

  const waits = list();

  if (waits.length > 0) {
    return { outcome: "waits", waits };
  }

  const bankLines: ExpectedBankLine[] =
    bankFor === null
      ? atBank.map(({ effect, cents }) => ({
          factId: effect.factId,
          payoutId: effect.payoutId,
          destinationId: effect.destinationId,
          date: effect.accountingDate,
          cents,
        }))
      : [];

  const withoutJournal: SourceWithoutJournal[] = [
    ...shared
      .filter(({ lines }) => lines.length === 0)
      .map(({ effect }) => ({
        factId: effect.factId,
        because: "only_inside_stripe_balance" as const,
      })),
    ...moves
      .filter(({ cents }) => cents === 0)
      .map(({ effect }) => ({
        factId: effect.factId,
        because: "only_inside_stripe_balance" as const,
      })),
    ...(cameBack ? moved : []).map(({ effect }) => ({
      factId: effect.factId,
      because: "payout_came_back" as const,
    })),
    ...bankLines.map(({ factId }) => ({
      factId,
      because: "bank_line_is_the_entry" as const,
    })),
  ];

  return {
    outcome: "compiled",
    journals: written.map((one) =>
      finished(one, release, mapping.currency, rules),
    ),
    bankLines,
    withoutJournal: withoutJournal.sort((left, right) =>
      compareText(left.factId, right.factId),
    ),
  };
};
