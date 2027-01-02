import {
  TERMS_REASON_LIMIT,
  TERMS_REFUSED,
  endsOnADay,
} from "@asym/api/admin/accounting/terms-answer";
import type {
  DonorTerms,
  DonorTermsSet,
  TermsChoices,
  TermsDecision,
  TermsEnd,
  WaitingGifts,
} from "@asym/api/admin/accounting/terms-answer";
import { formatCents } from "@asym/missionary/components/money-units";

import type { DecideTerms } from "./donor-terms-api";
import { counted, waitingInWords } from "./fund-mapping-words";

export type Question = Exclude<keyof TermsChoices, "endsBy" | "endsOn">;

export type EndAnswer = TermsEnd | "undecided";

export type Draft = Partial<Pick<TermsChoices, Question>> & {
  end?: EndAnswer;
  lastDay?: string;
};

export const HIDDEN_REASON =
  "A reason is saved. It isn’t shown here, because it could name a missionary.";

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

export const END_WORDS: Record<EndAnswer, string> = {
  purpose: "When you spend it for what the donor asked",
  date: "When a certain day has passed",
  purpose_and_date:
    "When you spend it for what the donor asked and a certain day has passed",
  placed_in_service:
    "When the building or equipment it pays for is placed in service",
  never: "Never: you keep it for good, and may use only what it earns",
  undecided: "We don’t know yet",
};

export const asksHowItEnds = ({ donorRestriction }: Draft) =>
  donorRestriction === "with_donor_restrictions";

export const asksLastDay = (draft: Draft) =>
  asksHowItEnds(draft) &&
  draft.end !== undefined &&
  draft.end !== "undecided" &&
  endsOnADay(draft.end);

export const endOf = (draft: Draft) => ({
  endsBy:
    asksHowItEnds(draft) && draft.end !== undefined && draft.end !== "undecided"
      ? draft.end
      : null,
  endsOn: asksLastDay(draft) ? (draft.lastDay ?? null) : null,
});

export function answerInWords(
  choices: Pick<TermsChoices, Question>,
  question: Question,
) {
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
  { towardMissionaries }: Pick<DonorTermsSet, "towardMissionaries">,
  fund: string,
) => (towardMissionaries ? `${fund}: gifts toward missionaries` : fund);

export const scopeInWords = (
  { towardMissionaries }: DonorTermsSet,
  fund: string,
) =>
  towardMissionaries
    ? `${fund}: gifts toward missionaries`
    : `${fund}: gifts to the fund itself`;

type TermsScope = Pick<DonorTermsSet, "towardMissionaries" | "wordsState">;

export const askedInWords = (
  { towardMissionaries }: TermsScope,
  fund: string,
) =>
  towardMissionaries
    ? `How should your books treat gifts toward missionaries that go into ${fund}?`
    : `How should your books treat gifts to ${fund}?`;

export const withoutWords = ({ towardMissionaries, wordsState }: TermsScope) =>
  towardMissionaries && wordsState === "none_saved";

export const helpInWords = (question: Question, set: TermsScope) =>
  question === "donorRestriction" && withoutWords(set)
    ? "Asym has no record of any words shown to these donors, so go by what your organization told its donors. The money is restricted only if that limits what it’s for, or when you can use it. Choosing a missionary is a wish, and a wish isn’t a restriction."
    : QUESTION_WORDS[question].help;

export function coverageInWords(set: TermsScope, fund: string) {
  const other = "Some of these gifts may still wait for another reason.";

  if (withoutWords(set)) {
    return [
      `It covers gifts toward any missionary whose gifts go into ${fund}, for as long as no words are recorded with them: the ones that are waiting, and new ones. ${other}`,
      `It doesn’t cover gifts to ${fund} itself, or later gifts once words are recorded with them.`,
    ];
  }

  const gifts = set.towardMissionaries
    ? `gifts toward missionaries that go into ${fund}`
    : `gifts to ${fund}`;

  return [
    `It sets how ${gifts} under exactly these terms go into your books: the ones that are waiting, and new ones. ${other}`,
  ];
}

export interface FormWords {
  asked: string;
  help: (question: Question) => string;
  restriction: Record<TermsChoices["donorRestriction"], string>;
  covers: readonly string[];
  same: string;
}

export const termsFormWords = (set: TermsScope, fund: string): FormWords => ({
  asked: askedInWords(set, fund),
  help: (question) => helpInWords(question, set),
  restriction: ANSWER_WORDS.donorRestriction,
  covers: coverageInWords(set, fund),
  same: TERMS_REFUSED.nothing_changed,
});

export function shownInWords({
  donorRestriction,
  supportCondition,
  heldAs,
}: Draft) {
  if (heldAs === "agent") {
    return "Your books show this money as money you owe to someone else, never as income.";
  }

  if (supportCondition === "conditional") {
    return "Your books show these gifts as money you owe, not as income, until the condition is met. When it’s met, record that on the entry of the gift.";
  }

  switch (donorRestriction) {
    case "with_donor_restrictions": {
      return "Your books show these gifts as income that your organization may use only for what the donor gave it for, or only from the time the donor set. That’s called “with donor restrictions”.";
    }

    case "without_donor_restrictions": {
      return "Your books show these gifts as income that your organization may use as it decides. That’s called “without donor restrictions”.";
    }

    case undefined: {
      return null;
    }

    default: {
      return donorRestriction satisfies never;
    }
  }
}

export const versionOf = ({ decisions }: DonorTermsSet) =>
  decisions[0]?.version ?? 0;

export const canBeDecided = ({
  fundState,
  wordsState,
  wordsKeptBack,
}: DonorTermsSet) =>
  fundState !== "missionary" && (wordsState !== "removed" || wordsKeptBack);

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

export const openTerms = ({ sets }: DonorTerms) =>
  sets.filter(({ decisions }) => decisions.length === 0).length;

export const openInWords = (count: number) =>
  `${count.toLocaleString("en-US")} to decide`;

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
  decision: TermsDecision | undefined,
  {
    donorRestriction,
    supportCondition,
    heldAs,
    endsBy,
    endsOn,
  }: Partial<TermsChoices>,
) =>
  decision !== undefined &&
  decision.donorRestriction === donorRestriction &&
  decision.supportCondition === supportCondition &&
  decision.heldAs === heldAs &&
  (decision.endsBy ?? null) === endsBy &&
  (decision.endsOn ?? null) === endsOn;

export type Fate = "stored" | "matching" | "overtaken" | "unknown";

export function fateOf(command: DecideTerms, terms: DonorTerms): Fate {
  const set = terms.sets.find((one) => keyOf(one) === keyOf(command));

  const next: TermsDecision | undefined = set?.decisions.find(
    ({ version }) => version === command.expectedVersion + 1,
  );

  if (!next) {
    return "unknown";
  }

  if (!sameAnswers(next, command)) {
    return "overtaken";
  }

  if (next.reasonKeptBack) {
    return "matching";
  }

  return next.reason === command.reason ? "stored" : "overtaken";
}
