import { z } from "zod";

import { checkKind, checkMoney } from "./journal-checks";
import { isPayout, releasedEffectsSchema } from "./journal-input";
import { LARGEST_TOTAL } from "./journal-limits";
import { compareText } from "./journal-order";
import { checkPayout, checkSteps, readPayout } from "./journal-payout-steps";
import { bankMovement } from "./journal-payouts";
import { linesByFund, netOf } from "./journal-shares";
import { collectWaits } from "./journal-waits";

import type { JournalProvider } from "./journal-entry";
import type {
  INSIDE_STRIPE_BALANCE,
  JournalSourceLine,
  PayoutEffect,
  ReleasedEffects,
} from "./journal-input";
import type { JournalWait, ReportWait } from "./journal-waits";

export type StripeBalance =
  | {
      readonly outcome: "counted";
      readonly atStripe: number;
      readonly onItsWay: number;
      readonly inDisputes: number;
      readonly total: number;
      readonly assumedNotOnStatement: readonly string[];
      readonly beforeTheStart: readonly string[];
    }
  | { readonly outcome: "waits"; readonly waits: readonly JournalWait[] };

const amount = z.number().int().min(-LARGEST_TOTAL).max(LARGEST_TOTAL);

const askedSchema = z.object({
  provider: z.enum(["quickbooks", "xero"]),
  currency: z.string(),
  lastDay: z.iso.date(),
  start: z.object({
    day: z.iso.date(),
    atStripe: amount,
    onItsWay: amount,
    inDisputes: amount,
  }),
});

export type StripeBalanceQuestion = z.infer<typeof askedSchema>;

const groupsBy = <Value>(
  values: readonly Value[],
  keyOf: (value: Value) => string,
) => {
  const groups = new Map<string, Value[]>();

  for (const value of values) {
    const key = keyOf(value);

    groups.set(key, [...(groups.get(key) ?? []), value]);
  }

  return groups;
};

interface PayoutPart {
  readonly payoutId: string;
  readonly place: number;
  readonly release: ReleasedEffects;
}

const payoutParts = (releases: readonly ReleasedEffects[]): PayoutPart[] =>
  releases.flatMap((release, place) =>
    [
      ...groupsBy(
        release.effects.filter((effect) => isPayout(effect)),
        ({ payoutId }) => payoutId,
      ),
    ].map(([payoutId, effects]) => ({
      payoutId,
      place,
      release: { ...release, effects },
    })),
  );

const stepsOf = (parts: readonly PayoutPart[]): PayoutEffect[] =>
  parts.flatMap(({ release }) =>
    release.effects.filter((effect) => isPayout(effect)),
  );

const checkReleases = (
  releases: readonly ReleasedEffects[],
  parts: readonly PayoutPart[],
  currency: string,
  report: ReportWait,
) => {
  checkMoney(
    releases.flatMap(({ effects }) => effects),
    currency,
    report,
  );

  for (const release of releases) {
    checkKind(release.effects, report);

    for (const effect of release.effects) {
      if (isPayout(effect)) {
        bankMovement(effect, report);
      } else {
        linesByFund(effect, report);
      }
    }
  }

  for (const [, same] of groupsBy(parts, ({ payoutId }) => payoutId)) {
    const steps = stepsOf(same);

    checkSteps(steps, report);

    for (const { release } of same) {
      checkPayout(release, steps, report);
    }
  }
};

const countPayout = (
  parts: readonly PayoutPart[],
  provider: JournalProvider,
  lastDay: string,
  report: ReportWait,
) => {
  const steps = stepsOf(parts);

  const payout = readPayout(
    provider,
    parts.map(({ release }) => release),
  );

  const isAssumed = payout.standing === "not_answered";

  const inTime = steps.filter(
    ({ accountingDate }) => accountingDate <= lastDay,
  );

  const isStillOut =
    payout.standing !== "as_booked" &&
    inTime.some(({ event }) => event === "payout_arrived") &&
    inTime.every(({ event }) => event !== "payout_returned");

  if (isAssumed && isStillOut && payout.isContradicted) {
    report(payout.question, { factId: payout.factId });
  }

  return {
    isAssumed: isAssumed && isStillOut,
    lines: (isStillOut
      ? inTime.filter(({ event }) => event === "payout_left")
      : inTime
    ).flatMap(({ lines }) => lines),
  };
};

export const stripeBalanceOn = (
  releases: readonly ReleasedEffects[],
  asked: StripeBalanceQuestion,
): StripeBalance => {
  const { currency, lastDay, provider, start } = askedSchema.parse(asked);
  const known = z.array(releasedEffectsSchema).parse(releases);
  const { list, report } = collectWaits(provider);
  const parts = payoutParts(known);

  checkReleases(known, parts, currency, report);

  if (lastDay < start.day) {
    report("before_the_start");
  }

  const payouts = [
    ...groupsBy(parts, ({ payoutId, place }) =>
      JSON.stringify(provider === "xero" ? [payoutId] : [payoutId, place]),
    ).values(),
  ].map((same) => ({
    payoutIds: same.map(({ payoutId }) => payoutId),
    ...countPayout(same, provider, lastDay, report),
  }));

  const lines: JournalSourceLine[] = [
    ...known
      .flatMap(({ effects }) => effects)
      .filter((effect) => !isPayout(effect) && effect.accountingDate <= lastDay)
      .flatMap((effect) => effect.lines),
    ...payouts.flatMap((payout) => payout.lines),
  ];

  const waits = list();

  if (waits.length > 0) {
    return { outcome: "waits", waits };
  }

  const heldIn = (role: (typeof INSIDE_STRIPE_BALANCE)[number]) =>
    netOf(lines.filter(({ accountRole }) => accountRole === role));

  const atStripe = start.atStripe + heldIn("processor_clearing");
  const onItsWay = start.onItsWay + heldIn("payout_in_transit");

  const inDisputes = start.inDisputes + heldIn("processor_dispute_receivable");

  return {
    outcome: "counted",
    atStripe,
    onItsWay,
    inDisputes,
    total: atStripe + onItsWay + inDisputes,
    assumedNotOnStatement: [
      ...new Set(
        payouts.flatMap(({ isAssumed, payoutIds }) =>
          isAssumed ? payoutIds : [],
        ),
      ),
    ].sort(compareText),
    beforeTheStart: known
      .flatMap(({ effects }) => effects)
      .flatMap(({ accountingDate, factId }) =>
        accountingDate <= start.day ? [factId] : [],
      )
      .sort(compareText),
  };
};
