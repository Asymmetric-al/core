"use client";

import { nativeChoicesSchema } from "@asym/api/admin/accounting/native-choices";
import type {
  NativeChoice,
  NativeChoices,
} from "@asym/api/admin/accounting/native-choices";
import { useId } from "react";

import { plainAmount } from "./amounts";
import { RadioQuestion } from "./books-form";
import {
  CostRuleFields,
  costRuleDraftOf,
  costRuleMissing,
  costRuleOf,
  costRuleProblems,
} from "./cost-rule-fields";
import {
  NATIVE_CHOICES,
  NATIVE_WORDS,
  amountWords,
  namedAnswer,
  namedAnswers,
} from "./native-words";
import { LOAN_RULE_ID } from "./section-ids";
import { TextField } from "./text-field";

import type { CostRuleDraft } from "./cost-rule-fields";
import type { CostFund } from "@asym/api/admin/accounting/answer";

const AMOUNT = "amount";

interface DraftAnswer {
  answer: string;
  amount: string;
}

type Answers = ReadonlyMap<NativeChoice, DraftAnswer>;

export interface NativeDraft {
  answers: Answers;
  costs: CostRuleDraft;
}

const answersOf = (choices: NativeChoices): Answers =>
  new Map(
    NATIVE_CHOICES.map((choice) => {
      const given = choices[choice];
      const named = namedAnswer(choice, given);

      return [
        choice,
        named
          ? { answer: named.value, amount: "" }
          : { answer: AMOUNT, amount: plainAmount(Number(given)) },
      ];
    }),
  );

export const nativeDraftOf = (
  choices: NativeChoices,
  inForce: NativeChoices | undefined,
): NativeDraft => ({
  answers: answersOf(choices),
  costs: costRuleDraftOf(
    choices.processor_costs,
    inForce?.processor_costs !== undefined,
  ),
});

const valueOf = (choice: NativeChoice, { answer, amount }: DraftAnswer) =>
  answer === AMOUNT ? (amountWords(choice)?.read(amount) ?? null) : answer;

export function nativeChoicesOf({
  answers,
  costs,
}: NativeDraft): NativeChoices | null {
  if (costRuleMissing(costs)) {
    return null;
  }

  const given = [...answers].map(([choice, answer]) => [
    choice,
    valueOf(choice, answer),
  ]);

  const rule = costRuleOf(costs);

  return (
    nativeChoicesSchema.safeParse(
      Object.fromEntries(
        rule === undefined ? given : [...given, ["processor_costs", rule]],
      ),
    ).data ?? null
  );
}

export const amountId = (id: string, choice: NativeChoice) =>
  `${id}-${choice}-value`;

export const nativeProblems = (id: string, { answers, costs }: NativeDraft) => [
  ...costRuleProblems(id, costs),
  ...[...answers].flatMap(([choice, given]) => {
    const words = amountWords(choice);

    return words && valueOf(choice, given) === null
      ? [
          {
            id: amountId(id, choice),
            title: NATIVE_WORDS[choice].title,
            message: words.problem,
          },
        ]
      : [];
  }),
];

export function NativeFields({
  id,
  draft,
  costFunds,
  onChange,
  messageOf,
}: {
  id: string;
  draft: NativeDraft;
  costFunds: readonly CostFund[];
  onChange: (draft: NativeDraft) => void;
  messageOf: (id: string) => string | undefined;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-medium">
          For books kept in Asym
        </h3>
        <p className="text-sm text-muted-foreground">
          Answer these with your accountant. You can leave an answer for later:
          only what needs it waits.
        </p>
      </div>
      <CostRuleFields
        id={id}
        draft={draft.costs}
        funds={costFunds}
        onChange={(costs) => onChange({ ...draft, costs })}
        messageOf={messageOf}
      />
      {[...draft.answers].map(([choice, given]) => {
        const { question, description } = NATIVE_WORDS[choice];
        const words = amountWords(choice);
        const field = amountId(id, choice);

        const options = [
          ...namedAnswers(choice),
          ...(words ? [{ value: AMOUNT, title: words.option }] : []),
        ];

        const change = (next: Partial<DraftAnswer>) =>
          onChange({
            ...draft,
            answers: new Map(draft.answers).set(choice, { ...given, ...next }),
          });

        return (
          <div
            key={choice}
            id={choice === "loans_between_funds" ? LOAN_RULE_ID : undefined}
            className="flex flex-col gap-3"
          >
            <RadioQuestion
              id={`${id}-${choice}`}
              question={question}
              description={description}
              options={options}
              value={given.answer}
              onChange={(answer) => change({ answer })}
              problem={undefined}
            />
            {words && given.answer === AMOUNT ? (
              <div className="pl-7 sm:w-64">
                <TextField
                  id={field}
                  label={words.label}
                  value={given.amount}
                  onChange={(amount) => change({ amount })}
                  problem={messageOf(field)}
                  inputMode="decimal"
                />
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
