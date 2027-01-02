"use client";

import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import {
  ACTIVITY_REGIONS,
  EXPENSE_FUNCTIONS,
} from "@asym/api/admin/accounting/expense-answers";

import { ChoiceField } from "./choice-field";
import { PURPOSE_HELP, PURPOSE_WORDS, REGION_WORDS } from "./entries-words";

export const PURPOSES = EXPENSE_FUNCTIONS.map((value) => ({
  value,
  label: PURPOSE_WORDS[value].question,
}));

export const PLACES = ACTIVITY_REGIONS.map((value) => ({
  value,
  label: REGION_WORDS[value].title,
  note: REGION_WORDS[value].note,
}));

export interface ExpenseDraft {
  expenseFunction: string;
  activityRegion: string;
}

export const NO_EXPENSE: ExpenseDraft = {
  expenseFunction: "",
  activityRegion: "",
};

export const askedExpense = (draft: ExpenseDraft) => ({
  expenseFunction:
    EXPENSE_FUNCTIONS.find((one) => one === draft.expenseFunction) ?? null,
  activityRegion:
    ACTIVITY_REGIONS.find((one) => one === draft.activityRegion) ?? null,
});

const expenseIds = (id: string) => ({
  purpose: `${id}-purpose`,
  place: `${id}-place`,
});

export const expenseProblems = (id: string, draft: ExpenseDraft) => [
  {
    id: expenseIds(id).purpose,
    message: draft.expenseFunction
      ? undefined
      : ENTRY_REFUSED.expense_function_needed,
  },
  {
    id: expenseIds(id).place,
    message: draft.activityRegion
      ? undefined
      : ENTRY_REFUSED.activity_region_needed,
  },
];

export function ExpenseFields({
  id,
  draft,
  placeHelp,
  problemOf,
  onChange,
}: {
  id: string;
  draft: ExpenseDraft;
  placeHelp: string;
  problemOf: (id: string) => string | undefined;
  onChange: (draft: ExpenseDraft) => void;
}) {
  const ids = expenseIds(id);
  const { expenseFunction, activityRegion } = draft;

  return (
    <>
      <ChoiceField
        id={ids.purpose}
        label="What was it for?"
        placeholder="Choose an answer"
        choices={PURPOSES}
        value={expenseFunction}
        onChange={(next) => onChange({ activityRegion, expenseFunction: next })}
        problem={problemOf(ids.purpose)}
        required
        description={PURPOSE_HELP}
      />
      <ChoiceField
        id={ids.place}
        label="Where was the activity?"
        placeholder="Choose a place"
        choices={PLACES}
        value={activityRegion}
        onChange={(next) => onChange({ expenseFunction, activityRegion: next })}
        problem={problemOf(ids.place)}
        required
        description={placeHelp}
      />
    </>
  );
}
