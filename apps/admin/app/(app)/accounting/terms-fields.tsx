"use client";

import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type { TermsAnswer } from "@asym/api/admin/accounting/named-entries-answer";
import { FieldError } from "@asym/ui/components/shadcn/field";

import { AskTermsNotice, giftsWords } from "./ask-terms";
import { ChoiceField } from "./choice-field";
import { RESTRICTION_WORDS } from "./entries-words";
import { CouldNotLoad, RestrictionField } from "./restriction-field";
import { LoadingChoice } from "./use-entries";
import { useTermsShown } from "./use-restrictions";

import type { AskTerms } from "./ask-terms";

const RESTRICTED = "with_donor_restrictions";

const NO_WORDS_SAVED = "no_words_saved";

const ANSWERS: readonly TermsAnswer[] = [
  "with_donor_restrictions",
  "without_donor_restrictions",
];

const CHOICES = ANSWERS.map((value) => ({
  value,
  label: RESTRICTION_WORDS[value] ?? "",
}));

export interface TermsDraft {
  donorRestriction: TermsAnswer | null;
  restrictionKey: string;
}

export const NO_TERMS: TermsDraft = {
  donorRestriction: null,
  restrictionKey: "",
};

const termsIds = (id: string) => ({
  answer: `${id}-restriction`,
  which: `${id}-which-restriction`,
});

const isRestricted = ({ donorRestriction }: TermsDraft) =>
  donorRestriction === RESTRICTED;

export const termsProblems = (
  id: string,
  draft: TermsDraft,
  fundId: string,
) => [
  {
    id: termsIds(id).answer,
    message:
      draft.donorRestriction === null
        ? "Say whether donors restricted it."
        : undefined,
  },
  {
    id: termsIds(id).which,
    message:
      fundId && isRestricted(draft) && !draft.restrictionKey
        ? ENTRY_REFUSED.restriction_not_named
        : undefined,
  },
];

export const askedTerms = (draft: TermsDraft) => ({
  donorRestriction: draft.donorRestriction ?? "without_donor_restrictions",
  restrictionKey: isRestricted(draft) ? draft.restrictionKey || null : null,
});

function FirstRestriction({
  id,
  terms: { fundId, fundName },
  onAsk,
  onRestricted,
  problem,
}: {
  id: string;
  terms: { fundId: string; fundName: string | null };
  onAsk: AskTerms;
  onRestricted: () => void;
  problem: string | undefined;
}) {
  const { terms, failed, retry } = useTermsShown();

  if (failed) {
    return (
      <CouldNotLoad
        id={id}
        title="The donor terms of this fund couldn’t load."
        onRetry={retry}
      />
    );
  }

  if (terms === null) {
    return (
      <div id={id} tabIndex={-1} className="outline-none">
        <LoadingChoice title="Loading the donor terms of this fund" />
      </div>
    );
  }

  const asked = { fundId, fundName, termsKey: NO_WORDS_SAVED };

  const isDecided = terms.sets.some(
    (set) =>
      set.fundId === fundId &&
      set.termsKey === NO_WORDS_SAVED &&
      set.decisions.length > 0,
  );

  return isDecided ? (
    <p id={id} tabIndex={-1} className="text-sm outline-none">
      This fund has no donor restriction to choose. Your team decided that{" "}
      {giftsWords(asked)} without saved words aren’t restricted. If that’s
      wrong, change it under “Donor terms”.
    </p>
  ) : (
    <AskTermsNotice
      id={id}
      terms={asked}
      onAsk={onAsk}
      onDecided={({ donorRestriction }) => {
        if (donorRestriction === RESTRICTED) {
          onRestricted();
        }
      }}
    >
      <p>
        This fund has no donor restriction yet. Decide how your books treat{" "}
        {giftsWords(asked)}. If they’re restricted, that restriction is chosen
        here.
      </p>
      {problem ? <FieldError role={undefined}>{problem}</FieldError> : null}
    </AskTermsNotice>
  );
}

export function TermsFields({
  id,
  legalEntityId,
  fundId,
  fundName,
  draft,
  problemOf,
  onAsk,
  onChange,
}: {
  id: string;
  legalEntityId: string;
  fundId: string;
  fundName: string | null;
  draft: TermsDraft;
  problemOf: (id: string) => string | undefined;
  onAsk: AskTerms;
  onChange: (draft: TermsDraft) => void;
}) {
  const ids = termsIds(id);
  const { terms } = useTermsShown();

  const choose = (restrictionKey: string) =>
    onChange({ ...draft, restrictionKey });

  const decided = (terms?.sets ?? []).flatMap((set) =>
    set.fundId === fundId && set.decisions[0]?.donorRestriction === RESTRICTED
      ? [set.termsKey]
      : [],
  );

  return (
    <>
      <ChoiceField
        id={ids.answer}
        label="Did donors restrict it?"
        placeholder="Choose an answer"
        choices={CHOICES}
        value={draft.donorRestriction ?? ""}
        onChange={(next) =>
          onChange({
            donorRestriction: ANSWERS.find((one) => one === next) ?? null,
            restrictionKey: "",
          })
        }
        problem={problemOf(ids.answer)}
      />
      {fundId && isRestricted(draft) ? (
        <RestrictionField
          id={ids.which}
          legalEntityId={legalEntityId}
          fundId={fundId}
          value={draft.restrictionKey}
          takesOut={false}
          decided={decided}
          none={
            <FirstRestriction
              id={ids.which}
              terms={{ fundId, fundName }}
              onAsk={onAsk}
              onRestricted={() => choose(NO_WORDS_SAVED)}
              problem={problemOf(ids.which)}
            />
          }
          onChange={choose}
          problem={problemOf(ids.which)}
        />
      ) : null}
    </>
  );
}
