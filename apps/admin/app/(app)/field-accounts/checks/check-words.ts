import type {
  IntegrityCase,
  IntegrityCause,
  IntegrityScope,
} from "@asym/api/field-accounts/checks/answer";

type DayName = (on: string) => string;

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

const unsolved = (count: number) =>
  counted(count, "problem isn’t solved yet.", "problems aren’t solved yet.");

export const scopeName = ({
  legalEntityName,
  currency,
}: Pick<IntegrityScope, "legalEntityName" | "currency">) =>
  `${legalEntityName}, ${currency.toUpperCase()}`;

const STANDING: Record<Exclude<IntegrityScope["state"], "checked">, string> = {
  waiting: "Not checked yet. The first check starts by itself.",
  failed:
    "The last check couldn’t finish, so there may be more to find. Asym tries again by itself. If this stays, contact support.",
  late: "The last check was more than a day ago, so there may be more to find. Contact support.",
};

export function resultOf({ state, open, more }: IntegrityScope) {
  const words = state === "checked" ? [] : [STANDING[state]];

  if (open > 0) {
    words.push(unsolved(open));
  }

  if (more > 0) {
    words.push(
      `${counted(more, "more was found. It comes", "more were found. They come")} into the list when others are solved.`,
    );
  }

  return words.join(" ") || "No problem was found.";
}

const NONE_OPEN = "No problem is open.";

const areCurrent = (scopes: readonly IntegrityScope[]) =>
  scopes.every(({ state }) => state === "checked");

export const emptyList = (scopes: readonly IntegrityScope[]) =>
  areCurrent(scopes)
    ? NONE_OPEN
    : "No problem is in this list, but not every check is up to date. See Last checks.";

export function summaryOf(scopes: readonly IntegrityScope[]) {
  let open = 0;

  for (const scope of scopes) {
    open += scope.open;
  }

  if (open > 0) {
    return unsolved(open);
  }

  return areCurrent(scopes) ? NONE_OPEN : "Not every check is up to date.";
}

const NO_CLOSE = "No support cycle can close until this is solved.";

const LATER_CLOSES =
  "Its support cycle and later ones can’t close until this is solved.";

const GIFTS_GO_ON = "Gifts go on as before.";

type ProblemWords = {
  title: (problem: IntegrityCase, dayName: DayName) => string;
  happened: string;
  holds: string;
  matters: string;
};

const always = (words: string) => () => words;

const MISSING_GIFT = {
  title: ({ gift }: IntegrityCase, dayName: DayName) =>
    gift
      ? `Gift of ${dayName(gift.givenOn)}, not counted in full`
      : "Gift that isn’t counted in full",
  holds: `${LATER_CLOSES} No other gift or account waits for it.`,
};

const WORDS: Record<
  IntegrityCause | "gift_failed" | "gift_early" | "gift_added",
  ProblemWords
> = {
  gift_not_counted: {
    ...MISSING_GIFT,
    happened:
      "This gift, or a later change to it such as a refund, isn’t in the accounts.",
    matters:
      "The balance is wrong until this is added. People who can see it on their own page don’t see that something is missing.",
  },
  gift_failed: {
    ...MISSING_GIFT,
    happened:
      "Asym tried to add this gift, or a later change to it such as a refund, and that failed.",
    matters:
      "The balance is wrong until this is added. People who can see it on their own page see that a gift is still being added.",
  },
  gift_early: {
    ...MISSING_GIFT,
    happened:
      "This gift, or a later change to it such as a refund, isn’t in the accounts. The gift is from before Field Accounts started.",
    matters:
      "It belongs to the starting position. Until that is right, the balance may be wrong.",
  },
  gift_added: {
    ...MISSING_GIFT,
    happened:
      "This gift, or a later change to it such as a refund, wasn’t in the accounts.",
    holds: "",
    matters: "The balance was wrong until this was added.",
  },
  occurrence_differs: {
    title: ({ gift }, dayName) =>
      `Difference between an item and ${gift ? `the gift of ${dayName(gift.givenOn)}` : "its gift"}`,
    happened: "An item in the accounts doesn’t match the records of its gift.",
    holds: GIFTS_GO_ON,
    matters: "The balance may be wrong, because this item counts in it.",
  },
  close_differs: {
    title: ({ cycle }) =>
      cycle
        ? `Difference in support cycle ${cycle.number}`
        : "Difference in a closed support cycle",
    happened: "A closed support cycle doesn’t match its items any more.",
    holds: GIFTS_GO_ON,
    matters: "Every later cycle begins with what this one ended with.",
  },
  opening_differs: {
    title: always("Problem with the starting position"),
    happened:
      "The starting position of these accounts is missing, or something in it isn’t right.",
    holds: `${NO_CLOSE} ${GIFTS_GO_ON}`,
    matters:
      "Every balance builds on it. A missing gift can’t be added until this is solved, because it might be in the starting position already.",
  },
  balance_differs: {
    title: always("Difference between the support balances and their items"),
    happened: "At least one support balance differs from the items behind it.",
    holds: `${NO_CLOSE} ${GIFTS_GO_ON}`,
    matters:
      "The figures of a cycle and the balances of today have to come from the same items.",
  },
  occurrence_kind_unknown: {
    title: always("Items of an unknown kind"),
    happened: "These accounts have items that Asym can’t check yet.",
    holds: `${NO_CLOSE} ${GIFTS_GO_ON}`,
    matters: "A cycle locks only what was checked in full.",
  },
  policy_missing: {
    title: always("Missing policy for the monthly assessment"),
    happened: "Asym found no policy for the monthly assessment.",
    holds: `${NO_CLOSE} ${GIFTS_GO_ON}`,
    matters: "A missing policy isn’t the same as no assessment.",
  },
  entries_changed: {
    title: always("Items changed after a check"),
    happened: "Items that were checked before are different now.",
    holds: GIFTS_GO_ON,
    matters:
      "An item never changes once it’s in the accounts. A correction is always a new item.",
  },
  figures_differ: {
    title: always("Difference in Asym’s own notes"),
    happened:
      "The notes that Asym keeps from its last check didn’t match the accounts.",
    holds: "",
    matters: "Asym uses these notes to find changes sooner.",
  },
  unknown: {
    title: always("Problem of another kind"),
    happened: "Asym found a problem that this page can’t describe yet.",
    holds: GIFTS_GO_ON,
    matters: "A support balance may be wrong.",
  },
};

const isEarly = (codes: readonly string[]) =>
  codes.includes("gift_before_start");

export function wordsOf({ cause, codes, state }: IntegrityCase) {
  if (cause !== "gift_not_counted") {
    return WORDS[cause];
  }

  if (state === "repaired") {
    return WORDS.gift_added;
  }

  if (isEarly(codes)) {
    return WORDS.gift_early;
  }

  return codes.includes("gift_error") ? WORDS.gift_failed : WORDS[cause];
}

export const affectsOnlyNotes = ({ cause }: IntegrityCase) =>
  cause === "figures_differ";

const OWNERS = {
  asym: "Asym does this by itself",
  finance: "Your finance team",
  support: "Asym support",
};

type Care = { next: string; owner: string };

const ASK_SUPPORT = "Contact support and give them the reference below.";

const ADDED_BEFORE =
  "Asym added this before, but a later check found something missing again.";

const giftCare = (
  { repairable, automatic, codes }: IntegrityCase,
  mayAdd: boolean,
): Care => {
  if (isEarly(codes)) {
    return {
      next: "Nothing. Asym puts it on the list of earlier gifts by itself.",
      owner: OWNERS.asym,
    };
  }

  if (!repairable) {
    return {
      next: `${ASK_SUPPORT} The starting position has a problem, and this gift might be in it already.`,
      owner: OWNERS.support,
    };
  }

  if (automatic) {
    const byItself = "Asym adds what’s missing by itself at its next check.";

    return {
      next: mayAdd
        ? `${byItself} You can also add it now.`
        : `Nothing. ${byItself}`,
      owner: OWNERS.asym,
    };
  }

  if (codes.includes("gift_error")) {
    return {
      next: mayAdd
        ? "Check what the gift is for. If it looks right, add what’s missing. Contact support if that fails again."
        : "Check what the gift is for. If it looks right, contact support.",
      owner: OWNERS.finance,
    };
  }

  return mayAdd
    ? {
        next: `${ADDED_BEFORE} Add what’s missing, and contact support if it comes back.`,
        owner: OWNERS.finance,
      }
    : { next: `${ADDED_BEFORE} ${ASK_SUPPORT}`, owner: OWNERS.support };
};

export function careOf(problem: IntegrityCase, mayAdd: boolean): Care {
  if (affectsOnlyNotes(problem)) {
    return {
      next: "Nothing. Asym writes its notes again.",
      owner: OWNERS.asym,
    };
  }

  if (problem.state === "repaired") {
    return {
      next: "Nothing. What was missing has been added, and the next check confirms it.",
      owner: OWNERS.asym,
    };
  }

  if (problem.cause === "gift_not_counted") {
    return giftCare(problem, mayAdd);
  }

  const isHeld = wordsOf(problem).holds.startsWith(NO_CLOSE);

  return {
    next: `${ASK_SUPPORT} There’s nothing for your team to repair.${
      isHeld ? "" : " Close no support cycle before you hear from them."
    }`,
    owner: OWNERS.support,
  };
}

const HANDED_OVER = new Map([
  [
    "gift_waiting",
    "It isn’t in the accounts yet. It waits with other new gifts now, and Asym adds it by itself.",
  ],
  [
    "gift_before_start",
    "Asym put this gift on the list for review. For a practice start, review Earlier gifts in Set up Field Accounts. If you can’t find it there, contact support.",
  ],
]);

const SOLVED_BY = {
  asym: "Asym added what was missing, and a later check confirmed it.",
  staff: "Your team added what was missing, and a later check confirmed it.",
};

export function endingOf(problem: IntegrityCase) {
  const { codes, repairedBy } = problem;
  const handedOver = codes.map((code) => HANDED_OVER.get(code)).find(Boolean);

  if (handedOver) {
    return handedOver;
  }

  if (!repairedBy) {
    return "A later check found nothing wrong any more.";
  }

  return affectsOnlyNotes(problem)
    ? "Asym wrote its notes again, and a later check confirmed them."
    : SOLVED_BY[repairedBy];
}
