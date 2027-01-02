"use client";

import type { CostFund } from "@asym/api/admin/accounting/answer";
import { costRuleSchema } from "@asym/api/admin/accounting/native-choices";
import type { CostRule } from "@asym/api/admin/accounting/native-choices";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";

import { ChoiceField } from "./choice-field";
import {
  ADDED_FEES_PAY,
  BOOKS_WAIT_FOR_FUND,
  COST_PURPOSES,
  COST_QUESTION,
  COST_REGIONS,
  LATER_FUND,
  NO_FUND_FITS,
  bookedAs,
  costQuestionHelp,
} from "./cost-rule-words";

const PRESET = {
  expense_function: "fundraising",
  activity_region: "united_states",
} as const;

export interface CostRuleDraft {
  rule: CostRule;
  required: boolean;
}

export const costRuleDraftOf = (
  rule: CostRule | undefined,
  required: boolean,
): CostRuleDraft => ({
  rule: rule ?? { ...PRESET, fund_id: LATER_FUND.value },
  required,
});

const isLater = ({ rule }: CostRuleDraft) => rule.fund_id === LATER_FUND.value;

export const costRuleOf = (draft: CostRuleDraft) =>
  isLater(draft) ? undefined : draft.rule;

export const costRuleMissing = (draft: CostRuleDraft) =>
  draft.required && isLater(draft);

const fundId = (id: string) => `${id}-costs-fund`;

export const costRuleProblems = (id: string, draft: CostRuleDraft) =>
  costRuleMissing(draft)
    ? [
        {
          id: fundId(id),
          title: "Processing fees",
          message: "Choose a fund.",
        },
      ]
    : [];

function BookedAs({
  id,
  rule,
  onChange,
}: {
  id: string;
  rule: CostRule;
  onChange: (rule: CostRule) => void;
}) {
  const [changing, setChanging] = useState(false);

  if (!changing) {
    return (
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {bookedAs(rule)}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Change how the fees are booked"
          onClick={() => setChanging(true)}
        >
          Change
        </Button>
      </p>
    );
  }

  return (
    <>
      <ChoiceField
        id={`${id}-costs-purpose`}
        label="What are the fees for?"
        autoFocus
        choices={COST_PURPOSES}
        value={rule.expense_function}
        onChange={(value) => {
          const purpose =
            costRuleSchema.shape.expense_function.safeParse(value);

          if (purpose.success) {
            onChange({ ...rule, expense_function: purpose.data });
          }
        }}
      />
      <ChoiceField
        id={`${id}-costs-region`}
        label="Where does the activity take place?"
        choices={COST_REGIONS}
        value={rule.activity_region}
        onChange={(value) => {
          const region = costRuleSchema.shape.activity_region.safeParse(value);

          if (region.success) {
            onChange({ ...rule, activity_region: region.data });
          }
        }}
      />
    </>
  );
}

export function CostRuleFields({
  id,
  draft,
  funds,
  onChange,
  messageOf,
}: {
  id: string;
  draft: CostRuleDraft;
  funds: readonly CostFund[];
  onChange: (draft: CostRuleDraft) => void;
  messageOf: (id: string) => string | undefined;
}) {
  const { rule, required } = draft;
  const usable = funds.filter((fund) => fund.usable);
  const chosen = usable.find((fund) => fund.fundId === rule.fund_id);
  const later = isLater(draft);

  const note = usable.length > 0 ? BOOKS_WAIT_FOR_FUND : NO_FUND_FITS;

  return (
    <div className="flex flex-col gap-3 sm:max-w-xl">
      <ChoiceField
        id={fundId(id)}
        label={COST_QUESTION}
        placeholder="Choose a fund"
        choices={[
          ...(required ? [] : [LATER_FUND]),
          ...usable.map(({ fundId: value, name }) => ({ value, label: name })),
        ]}
        value={required && later ? "" : rule.fund_id}
        onChange={(fund_id) =>
          onChange({ ...draft, rule: { ...rule, fund_id } })
        }
        problem={messageOf(fundId(id))}
        description={costQuestionHelp(funds)}
      />
      {chosen?.holdsAddedFees ? (
        <p className="text-sm">{ADDED_FEES_PAY}</p>
      ) : null}
      {later ? (
        <p className="text-sm text-muted-foreground">{note}</p>
      ) : (
        <BookedAs
          id={id}
          rule={rule}
          onChange={(next) => onChange({ ...draft, rule: next })}
        />
      )}
    </div>
  );
}
