"use client";

import { useId } from "react";

import { COST_RULE_TITLE, costRuleInWords } from "./cost-rule-words";
import { NOT_COVERED, rulesInWords } from "./gift-rules-words";

import {
  NATIVE_CHOICES,
  NATIVE_WORDS,
  nativeAnswer,
  undecided,
} from "./native-words";

import type { CostFund, PolicyRules } from "@asym/api/admin/accounting/answer";
import type { NativeChoices } from "@asym/api/admin/accounting/native-choices";

export function NativeAnswers({
  choices,
  costFunds,
}: {
  choices: NativeChoices;
  costFunds: readonly CostFund[];
}) {
  return (
    <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
      {NATIVE_CHOICES.map((choice) => (
        <div key={choice} className="flex flex-col gap-0.5">
          <dt className="font-medium">{NATIVE_WORDS[choice].title}</dt>
          <dd className="text-muted-foreground">
            {nativeAnswer(choices, choice)}
          </dd>
        </div>
      ))}
      {choices.processor_costs ||
      choices.processor_fee_fund !== "fund_of_the_gift" ? (
        <div className="flex flex-col gap-0.5">
          <dt className="font-medium">{COST_RULE_TITLE}</dt>
          <dd className="text-muted-foreground">
            {costRuleInWords(choices.processor_costs, costFunds)}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

export function RuleList({
  rules,
  costFunds,
  title,
}: {
  rules: Pick<PolicyRules, "choices" | "rulesVersion">;
  costFunds: readonly CostFund[];
  title: string;
}) {
  const headingId = useId();
  const { nativeBooks } = rules.choices;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <dl className="flex flex-col gap-3 text-sm">
        {rulesInWords(rules).map(({ title: term, description }) => (
          <div key={term} className="flex flex-col gap-0.5">
            <dt className="font-medium">{term}</dt>
            <dd className="text-muted-foreground">{description}</dd>
          </div>
        ))}
      </dl>
      {nativeBooks ? (
        <>
          <h4 className="text-sm font-medium">For books kept in Asym</h4>
          <NativeAnswers choices={nativeBooks} costFunds={costFunds} />
          {undecided(nativeBooks).length > 0 ? (
            <p className="text-sm text-muted-foreground">
              Whatever needs an answer you haven’t decided yet waits.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function datesInWords(notCovered: PolicyRules["notCovered"], inAsym: boolean) {
  if (!inAsym) {
    return "The date for refunds and disputes isn’t decided yet, and Asym won’t record a lost dispute until it also has a rule for open ones.";
  }

  const where =
    "The dates for refunds, disputes, corrected gifts and late gifts follow the rules you confirm under “When something changes later”.";

  return notCovered.includes("open_dispute")
    ? `${where} Asym records refunds under “Refunds and disputes”. Disputes wait there until you confirm the newest rules. It doesn’t record corrected gifts and late gifts in your books yet.`
    : `${where} Asym records refunds and disputes under “Refunds and disputes”. It doesn’t record corrected gifts and late gifts in your books yet.`;
}

export function NotCovered({
  rules,
  inAsym,
}: {
  rules: Pick<PolicyRules, "notCovered">;
  inAsym: boolean;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        Not covered yet
      </h3>
      <p className="text-sm text-muted-foreground">
        Asym has no rule for these yet, so keep recording them the way you do
        today. {datesInWords(rules.notCovered, inAsym)}
      </p>
      <ul className="list-disc gap-x-8 pl-5 text-sm sm:columns-2">
        {rules.notCovered.map((name) => (
          <li key={name}>{NOT_COVERED[name]}</li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">
        Asym never adds imported gifts, the ones marked “Recorded outside Asym”,
        to your books by itself.
      </p>
    </section>
  );
}
