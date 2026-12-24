import {
  TERMS_REASON_LIMIT,
  TERMS_REFUSED,
} from "@asym/api/admin/accounting/terms-answer";
import type {
  DonorTerms,
  DonorTermsSet,
  TermsChoices,
  TermsDecision,
  WaitingGifts,
} from "@asym/api/admin/accounting/terms-answer";
import { formatCents } from "@asym/missionary/components/money-units";

import type { DecideTerms } from "./donor-terms-api";
import { counted, waitingInWords } from "./fund-mapping-words";

export type Question = keyof TermsChoices;

export type Draft = Partial<TermsChoices>;

export const QUESTIONS = [
  "donorRestriction",
  "supportCondition",
  "heldAs",
] as const satisfies readonly Question[];

export const QUESTION_WORDS: Record<
  Question,
  { term: string; question: string; help: string; missing: string }
> = {
  donorRestriction: {
    term: "Donor restriction",
    question: "Did the donor restrict this money?",
    help: "It’s restricted only if what the donor accepted limits what the money is for, or when you can use it. A wish isn’t a restriction, and neither is a fund you set up yourself.",
    missing: "Say whether the donor restricted this money.",
  },
  supportCondition: {
    term: "Condition",
    question: "Was the gift made with a condition?",
    help: "It’s conditional if something had to happen first, and the donor gets the money back if it doesn’t.",
    missing: "Say whether the gift was made with a condition.",
  },
  heldAs: {
    term: "Whose money it is",
    question: "Whose money is it?",
    help: "It isn’t yours if you only pass it on to someone the donor chose.",
    missing: "Say whose money it is.",
  },
};

export const ANSWER_WORDS = {
  donorRestriction: {
    with_donor_restrictions: "Yes, with donor restrictions",
    without_donor_restrictions: "No, without donor restrictions",
  },
  supportCondition: {
    conditional: "Yes, it’s conditional",
    unconditional: "No, it’s unconditional",
  },
  heldAs: {
    own: "Your organization’s own",
    agent: "Someone else’s, and you hold it as an agent",
  },
} as const satisfies {
  [Name in Question]: Record<TermsChoices[Name], string>;
};

export function answerInWords(choices: TermsChoices, question: Question) {
  switch (question) {
    case "donorRestriction": {
      return ANSWER_WORDS.donorRestriction[choices.donorRestriction];
    }

    case "supportCondition": {
      return ANSWER_WORDS.supportCondition[choices.supportCondition];
    }

    case "heldAs": {
      return ANSWER_WORDS.heldAs[choices.heldAs];
    }

    default: {
      return question satisfies never;
    }
  }
}

export const keyOf = ({
  fundId,
  termsKey,
}: Pick<DonorTermsSet, "fundId" | "termsKey">) => `${fundId}/${termsKey}`;

export const nameInWords = (
  { towardMissionaries }: DonorTermsSet,
  fund: string,
) => (towardMissionaries ? `${fund}: gifts toward missionaries` : fund);

export const versionOf = ({ decisions }: DonorTermsSet) =>
  decisions[0]?.version ?? 0;

export const canBeDecided = ({ fundState, wordsState }: DonorTermsSet) =>
  fundState !== "missionary" && wordsState !== "removed";

const giftsIn = (waiting: readonly WaitingGifts[]) =>
  waiting.reduce((total, { gifts }) => total + gifts, 0);

const moneyIn = (waiting: readonly WaitingGifts[]) =>
  waiting
    .map(({ amount, currency }) => formatCents(amount, currency))
    .join(" and ");

export function giftsInWords(set: DonorTermsSet) {
  if (set.decisions.length === 0) {
    return waitingInWords(set);
  }

  const count = giftsIn(set.waiting);

  return count === 0
    ? "No gift is waiting to go into your books."
    : `${counted(count, "gift isn’t", "gifts aren’t")} in your books yet: ${moneyIn(set.waiting)}`;
}

export const otherGiftsInWords = (waiting: readonly WaitingGifts[]) =>
  `${counted(giftsIn(waiting), "gift", "gifts")} can’t be decided here: ${moneyIn(waiting)}`;

export function stateInWords({ sets }: DonorTerms) {
  const open = sets.filter(({ decisions }) => decisions.length === 0).length;

  return open > 0 ? `${open.toLocaleString("en-US")} to decide` : null;
}

export function reasonProblem(reason: string) {
  if (!reason) {
    return TERMS_REFUSED.reason_missing;
  }

  if (/\p{Cc}/u.test(reason)) {
    return TERMS_REFUSED.reason_not_plain;
  }

  return (reason.match(/./gsu) ?? []).length > TERMS_REASON_LIMIT
    ? TERMS_REFUSED.reason_too_long
    : undefined;
}

export const sameAnswers = (
  decision: TermsChoices | undefined,
  { donorRestriction, supportCondition, heldAs }: Draft,
) =>
  decision !== undefined &&
  decision.donorRestriction === donorRestriction &&
  decision.supportCondition === supportCondition &&
  decision.heldAs === heldAs;

export type Fate = "stored" | "overtaken" | "unknown";

export function fateOf(command: DecideTerms, terms: DonorTerms): Fate {
  const set = terms.sets.find((one) => keyOf(one) === keyOf(command));

  const next: TermsDecision | undefined = set?.decisions.find(
    ({ version }) => version === command.expectedVersion + 1,
  );

  if (!next) {
    return "unknown";
  }

  return sameAnswers(next, command) && next.reason === command.reason
    ? "stored"
    : "overtaken";
}
