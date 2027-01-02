"use client";

import { useId } from "react";

import {
  COST_RULE_TITLE,
  FORMER_FEE_RULE,
  addedFeesFund,
  costRuleInWords,
} from "./cost-rule-words";
import { NOT_COVERED, rulesInWords } from "./gift-rules-words";

import {
  NATIVE_CHOICES,
  NATIVE_WORDS,
  nativeAnswer,
  undecided,
} from "./native-words";
import { LOAN_RULE_ID } from "./section-ids";

import type { CostFund, PolicyRules } from "@asym/api/admin/accounting/answer";
import type { NativeChoices } from "@asym/api/admin/accounting/native-choices";

export function NativeAnswers({
  choices,
  costFunds,
  current = false,
}: {
  choices: NativeChoices;
  costFunds: readonly CostFund[];
  current?: boolean;
}) {
  const { processor_fee_fund: former, processor_costs: costs } = choices;

  const fees = [
    ...(former
      ? [
          {
            title: FORMER_FEE_RULE.title,
            answer: FORMER_FEE_RULE.answers[former],
          },
        ]
      : []),
    ...(costs || former !== "fund_of_the_gift"
      ? [{ title: COST_RULE_TITLE, answer: costRuleInWords(costs, costFunds) }]
      : []),
  ];

  return (
    <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
      {fees.map(({ title, answer }) => (
        <div key={title} className="flex flex-col gap-0.5">
          <dt className="font-medium">{title}</dt>
          <dd className="text-muted-foreground wrap-anywhere">{answer}</dd>
        </div>
      ))}
      {NATIVE_CHOICES.map((choice) => (
        <div
          key={choice}
          id={
            current && choice === "loans_between_funds"
              ? LOAN_RULE_ID
              : undefined
          }
          className="flex flex-col gap-0.5"
        >
          <dt className="font-medium">{NATIVE_WORDS[choice].title}</dt>
          <dd className="text-muted-foreground">
            {nativeAnswer(choices, choice)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function RuleList({
  rules,
  costFunds,
  title,
  current = false,
}: {
  rules: Pick<PolicyRules, "choices" | "rulesVersion">;
  costFunds: readonly CostFund[];
  title: string;
  current?: boolean;
}) {
  const headingId = useId();
  const { nativeBooks } = rules.choices;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <dl className="flex flex-col gap-3 text-sm">
        {rulesInWords(rules, addedFeesFund(costFunds)).map(
          ({ title: term, description }) => (
            <div key={term} className="flex flex-col gap-0.5">
              <dt className="font-medium">{term}</dt>
              <dd className="text-muted-foreground">{description}</dd>
            </div>
          ),
        )}
      </dl>
      {nativeBooks ? (
        <>
          <h4 className="text-sm font-medium">For books kept in Asym</h4>
          <NativeAnswers
            choices={nativeBooks}
            costFunds={costFunds}
            current={current}
          />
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
