import { activityJournals } from "./journal-activity";
import { openBooks } from "./journal-books";
import { checkMoney, checkRelease, neverReachedBank } from "./journal-checks";
import { isPayout } from "./journal-input";
import { compareText, compareTexts } from "./journal-order";
import { bankMovement, payoutJournal } from "./journal-payouts";
import { referenceOf } from "./journal-reference";
import { linesByFund } from "./journal-shares";
import { collectWaits } from "./journal-waits";

import type { SharedEffect } from "./journal-activity";
import type { ProviderRules, WrittenJournal } from "./journal-draft";
import type {
  CompiledJournal,
  ExpectedBankLine,
  JournalLine,
  JournalOutcome,
  SourceWithoutJournal,
} from "./journal-entry";
import type { JournalMapping, JournalRelease } from "./journal-input";
import type { BankMove } from "./journal-payouts";

const HALF_A_CHARACTER = /[\uD800-\uDBFF]$/u;

const finished = (
  written: WrittenJournal,
  { legalEntityId, link, sequence }: JournalRelease,
  currency: string,
  rules: ProviderRules,
): CompiledJournal => {
  const { date, kind, month, number, part, parts, sources, title, trueDays } =
    written;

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
    trueDays,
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
  checkMoney(release.effects, mapping.currency, report);
  checkRelease(release, report);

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
        [left.effect.accountingDate, left.effect.event],
        [right.effect.accountingDate, right.effect.event],
      ),
    );

  const { bankFor } = rules;
  const moved = moves.filter(({ cents }) => cents !== 0);
  const cameBack = neverReachedBank(release, report);
  const atBank = cameBack ? [] : moved;

  const written = [
    ...activityJournals(shared, books, rules),
    ...(bankFor === null
      ? []
      : atBank.flatMap((move, index) =>
          payoutJournal(move, index + 1, books, bankFor, report),
        )),
  ];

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
