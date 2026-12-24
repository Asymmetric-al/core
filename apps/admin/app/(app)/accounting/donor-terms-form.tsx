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
  QUESTIONS,
  QUESTION_WORDS,
  reasonProblem,
  sameAnswers,
} from "./donor-terms-words";
import type { Draft, Question } from "./donor-terms-words";
import { TextField } from "./text-field";

const optionsOf = (question: Question) =>
  Object.entries(ANSWER_WORDS[question]).map(([value, title]) => ({
    value,
    title,
  }));

const focusFirst = (title: HTMLElement | null) => title?.focus();

function WhatItDoes({ draft }: { draft: Draft }) {
  const held = draft.heldAs === "agent";
  const conditional = draft.supportCondition === "conditional" && !held;

  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium">What your decision does</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          It sets how gifts under exactly these terms go into your books: the
          ones that are waiting, and new ones. Some of these gifts may still
          wait for another reason.
        </li>
        <li>
          It doesn’t change a gift, a receipt or a balance, and it adds nothing
          to your books now.
        </li>
        <li>
          You can decide again later. Gifts you already released stay as they
          are.
        </li>
        {conditional ? (
          <li>
            Your books show these gifts as money you owe, not as income, until
            the condition is met. Asym can’t record yet that it was met.
          </li>
        ) : null}
        {held ? (
          <li>
            Your books show this money as money you owe to someone else, never
            as income.
          </li>
        ) : null}
      </ul>
    </div>
  );
}

export function DonorTermsForm({
  set,
  pending,
  onDecide,
  onCancel,
  children,
}: {
  set: DonorTermsSet;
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
  const choices = termsChoicesSchema.safeParse(draft);
  const [inForce] = set.decisions;

  const now = [
    ...QUESTIONS.map((question) => ({
      id: `${id}-${question}`,
      message: draft[question] ? undefined : QUESTION_WORDS[question].missing,
    })),
    { id: `${id}-reason`, message: reasonProblem(reason.trim()) },
    ...(sameAnswers(inForce, draft)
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
        className="text-sm font-medium outline-none"
      >
        How should your books treat these gifts?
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
          description={QUESTION_WORDS[question].help}
          options={optionsOf(question)}
          value={draft[question]}
          onChange={(value) => {
            const answer = termsChoicesSchema.shape[question].safeParse(value);

            if (answer.success) {
              setDraft((current) => ({ ...current, [question]: answer.data }));
            }
          }}
          problem={messageOf(question)}
        />
      ))}
      <TextField
        id={`${id}-reason`}
        label="Why did you decide this?"
        description="Your team and your accountant will see this. Don’t name a donor or a missionary here."
        value={reason}
        onChange={setReason}
        problem={messageOf("reason")}
      />
      <WhatItDoes draft={draft} />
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
