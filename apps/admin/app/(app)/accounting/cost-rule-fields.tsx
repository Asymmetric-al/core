"use client";

import type { CostFund } from "@asym/api/admin/accounting/answer";
import { costRuleSchema } from "@asym/api/admin/accounting/native-choices";
import type { CostRule } from "@asym/api/admin/accounting/native-choices";

import { ChoiceField } from "./choice-field";
import {
  COST_PURPOSES,
  COST_REGIONS,
  COST_RULE_TITLE,
  LATER_FUND,
} from "./cost-rule-words";

export interface CostRuleDraft {
  fundId: string;
  purpose: string;
  region: string;
}

export const costRuleDraftOf = (rule: CostRule | undefined): CostRuleDraft => ({
  fundId: rule?.fund_id ?? LATER_FUND.value,
  purpose: rule?.expense_function ?? "",
  region: rule?.activity_region ?? "",
});

const isLater = ({ fundId }: CostRuleDraft) => fundId === LATER_FUND.value;

export const costRuleOf = (draft: CostRuleDraft) =>
  isLater(draft)
    ? undefined
    : (costRuleSchema.safeParse({
        fund_id: draft.fundId,
        expense_function: draft.purpose,
        activity_region: draft.region,
      }).data ?? null);

const idsOf = (id: string) => ({
  fund: `${id}-costs-fund`,
  purpose: `${id}-costs-purpose`,
  region: `${id}-costs-region`,
});

export function costRuleProblems(id: string, draft: CostRuleDraft) {
  const ids = idsOf(id);

  const missing = [
    {
      id: ids.purpose,
      given: draft.purpose,
      message: "Choose what the fees are for.",
    },
    {
      id: ids.region,
      given: draft.region,
      message: "Choose where the activity takes place.",
    },
  ];

  return isLater(draft)
    ? []
    : missing.flatMap(({ given, ...problem }) =>
        given ? [] : [{ ...problem, title: COST_RULE_TITLE }],
      );
}

export function CostRuleFields({
  id,
  draft,
  funds,
  undecided,
  onChange,
  messageOf,
}: {
  id: string;
  draft: CostRuleDraft;
  funds: readonly CostFund[];
  undecided: boolean;
  onChange: (draft: CostRuleDraft) => void;
  messageOf: (id: string) => string | undefined;
}) {
  const ids = idsOf(id);
  const usable = funds.filter((fund) => fund.usable);

  const until = undecided
    ? "Until you decide, your organization pays the fees from the fund you name here. "
    : "";

  return (
    <div className="flex flex-col gap-4 pl-7 sm:max-w-md">
      <ChoiceField
        id={ids.fund}
        label={COST_RULE_TITLE}
        choices={[
          LATER_FUND,
          ...usable.map(({ fundId, name }) => ({ value: fundId, label: name })),
        ]}
        value={draft.fundId}
        onChange={(fundId) => onChange({ ...draft, fundId })}
        description={
          usable.length > 0
            ? `${until}Without a fund the fees wait, and nothing else does. You can choose any open fund without a donor purpose.`
            : "You have no fund that can pay these fees. It has to be open, without a donor purpose, and not a missionary’s."
        }
      />
      {isLater(draft) ? null : (
        <>
          <ChoiceField
            id={ids.purpose}
            label="What are the fees for?"
            placeholder="Choose one"
            required
            choices={COST_PURPOSES}
            value={draft.purpose}
            onChange={(purpose) => onChange({ ...draft, purpose })}
            problem={messageOf(ids.purpose)}
          />
          <ChoiceField
            id={ids.region}
            label="Where does the activity take place?"
            placeholder="Choose one"
            required
            choices={COST_REGIONS}
            value={draft.region}
            onChange={(region) => onChange({ ...draft, region })}
            problem={messageOf(ids.region)}
          />
        </>
      )}
    </div>
  );
}
