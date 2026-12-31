"use client";

import {
  TERMS_REFUSED,
  termsChoicesSchema,
} from "@asym/api/admin/accounting/terms-answer";
import type {
  DonorTermsSet,
  TermsChoices,
} from "@asym/api/admin/accounting/terms-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { ProblemSummary, RadioQuestion, focusSoon } from "./books-form";
import {
  ANSWER_WORDS,
  END_WORDS,
  QUESTIONS,
  QUESTION_WORDS,
  askedInWords,
  asksHowItEnds,
  asksLastDay,
  coverageInWords,
  endOf,
  helpInWords,
  reasonProblem,
  sameAnswers,
  shownInWords,
} from "./donor-terms-words";
import type { Draft, EndAnswer, Question } from "./donor-terms-words";
import { TextField } from "./text-field";

const optionsOf = (question: Question) =>
  Object.entries(ANSWER_WORDS[question]).map(([value, title]) => ({
    value,
    title,
  }));

const END_ANSWERS = [
  "purpose",
  "date",
  "purpose_and_date",
  "placed_in_service",
  "never",
  "undecided",
] as const satisfies readonly EndAnswer[];

const END_OPTIONS = END_ANSWERS.map((value) => ({
  value,
  title: END_WORDS[value],
}));

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const focusFirst = (title: HTMLElement | null) => title?.focus();

function WhatItDoes({
  set,
  fund,
  draft,
}: {
  set: DonorTermsSet;
  fund: string;
  draft: Draft;
}) {
  const shown = shownInWords(draft);

  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium">What your decision does</p>
      <ul className="flex list-disc flex-col gap-1 pl-5 wrap-anywhere">
        {coverageInWords(set, fund).map((words) => (
          <li key={words}>{words}</li>
        ))}
        <li>
          It doesn’t change a gift, a receipt or a balance, and it adds nothing
          to your books now.
        </li>
        <li>
          You can decide again later. Gifts you already released stay as they
          are.
        </li>
        {shown ? <li>{shown}</li> : null}
      </ul>
    </div>
  );
}

export function DonorTermsForm({
  set,
  fund,
  pending,
  onDecide,
  onCancel,
  children,
}: {
  set: DonorTermsSet;
  fund: string;
  pending: boolean;
  onDecide: (choices: TermsChoices, reason: string) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const answers = { ...draft, ...endOf(draft) };
  const choices = termsChoicesSchema.safeParse(answers);
  const [inForce] = set.decisions;

  const now = [
    ...QUESTIONS.map((question) => ({
      id: `${id}-${question}`,
      message: draft[question] ? undefined : QUESTION_WORDS[question].missing,
    })),
    {
      id: `${id}-end`,
      message:
        asksHowItEnds(draft) && draft.end === undefined
          ? "Say how the restriction ends."
          : undefined,
    },
    {
      id: `${id}-lastDay`,
      message:
        asksLastDay(draft) && !DAY.test(draft.lastDay ?? "")
          ? "Enter the last day of the restriction."
          : undefined,
    },
    { id: `${id}-reason`, message: reasonProblem(reason.trim()) },
    ...(sameAnswers(inForce, answers)
      ? [
          {
            id: `${id}-donorRestriction`,
            message: TERMS_REFUSED.nothing_changed,
          },
        ]
      : []),
  ];

  const problems = now.flatMap(({ id: field, message }) =>
    checked && message !== undefined ? [{ id: field, message }] : [],
  );

  const messageOf = (field: string) =>
    problems.find((problem) => problem.id === `${id}-${field}`)?.message;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    if (!choices.success || now.some(({ message }) => message !== undefined)) {
      setChecked(true);
      focusSoon(summary);

      return;
    }

    onDecide(choices.data, reason.trim());
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-6 border-t pt-4"
    >
      <h5
        id={`${id}-title`}
        ref={focusFirst}
        tabIndex={-1}
        className="text-sm font-medium outline-none wrap-anywhere"
      >
        {askedInWords(set, fund)}
      </h5>
      {problems.length > 0 ? (
        <ProblemSummary
          ref={summary}
          title="Your decision isn’t saved yet"
          problems={problems}
        />
      ) : null}
      {children}
      {QUESTIONS.map((question) => (
        <RadioQuestion
          key={question}
          id={`${id}-${question}`}
          question={QUESTION_WORDS[question].question}
          description={helpInWords(question, set)}
          options={optionsOf(question)}
          value={draft[question]}
          onChange={(value) => {
            const answer = termsChoicesSchema.shape[question].safeParse(value);

            if (answer.success) {
              setDraft((current) => ({ ...current, [question]: answer.data }));
            }
          }}
          problem={messageOf(question)}
          required
        />
      ))}
      {asksHowItEnds(draft) ? (
        <RadioQuestion
          id={`${id}-end`}
          question="How does the restriction end?"
          description="Your books hold this money under the restriction until then. If you don’t know yet, the gifts still go into your books, but you can’t release them."
          options={END_OPTIONS}
          value={draft.end}
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              end: END_ANSWERS.find((one) => one === value),
            }))
          }
          problem={messageOf("end")}
          required
        />
      ) : null}
      {asksLastDay(draft) ? (
        <div className="sm:max-w-56">
          <TextField
            id={`${id}-lastDay`}
            label="Last day of the restriction"
            description="You can release the money from the day after."
            value={draft.lastDay ?? ""}
            onChange={(lastDay) =>
              setDraft((current) => ({ ...current, lastDay }))
            }
            problem={messageOf("lastDay")}
            type="date"
            required
          />
        </div>
      ) : null}
      <TextField
        id={`${id}-reason`}
        label="Why did you decide this?"
        description="Your team and your accountant will see this. Don’t name a donor or a missionary here."
        value={reason}
        onChange={setReason}
        problem={messageOf("reason")}
        required
      />
      <WhatItDoes set={set} fund={fund} draft={draft} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} focusableWhenDisabled>
          {pending ? "Saving…" : "Save decision"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
