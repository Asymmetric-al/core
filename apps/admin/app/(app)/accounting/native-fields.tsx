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
  NATIVE_CHOICES,
  NATIVE_WORDS,
  amountWords,
  namedAnswer,
  namedAnswers,
} from "./native-words";
import { TextField } from "./text-field";

const AMOUNT = "amount";

interface DraftAnswer {
  answer: string;
  amount: string;
}

export type NativeDraft = ReadonlyMap<NativeChoice, DraftAnswer>;

export const nativeDraftOf = (choices: NativeChoices): NativeDraft =>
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

const valueOf = (choice: NativeChoice, { answer, amount }: DraftAnswer) =>
  answer === AMOUNT ? (amountWords(choice)?.read(amount) ?? null) : answer;

export const nativeChoicesOf = (draft: NativeDraft): NativeChoices | null =>
  nativeChoicesSchema.safeParse(
    Object.fromEntries(
      [...draft].map(([choice, given]) => [choice, valueOf(choice, given)]),
    ),
  ).data ?? null;

export const amountId = (id: string, choice: NativeChoice) =>
  `${id}-${choice}-value`;

export const nativeProblems = (id: string, draft: NativeDraft) =>
  [...draft].flatMap(([choice, given]) => {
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
  });

export function NativeFields({
  id,
  draft,
  onChange,
  messageOf,
}: {
  id: string;
  draft: NativeDraft;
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
      {[...draft].map(([choice, given]) => {
        const { question, description } = NATIVE_WORDS[choice];
        const words = amountWords(choice);
        const field = amountId(id, choice);

        const options = [
          ...namedAnswers(choice),
          ...(words ? [{ value: AMOUNT, title: words.option }] : []),
        ];

        const change = (next: Partial<DraftAnswer>) =>
          onChange(new Map(draft).set(choice, { ...given, ...next }));

        return (
          <div key={choice} className="flex flex-col gap-3">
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
