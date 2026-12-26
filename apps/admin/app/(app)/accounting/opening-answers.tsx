"use client";

import { BOOKS_REFUSED } from "@asym/api/admin/accounting/answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { useProblems } from "./bank-forms";
import { RadioQuestion, TickBox } from "./books-form";
import { LockedFields } from "./locked-fields";
import { Between, useBetween } from "./opening-between";
import { findingWords } from "./opening-words";

import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";

type OldBooksAnswer = "none" | "exist";

const OLD_BOOKS_ANSWERS = [
  { value: "none", title: "No, they are closed at that date" },
  { value: "exist", title: "Yes, they do" },
];

const oldBooksWords = (answer: OldBooksAnswer | null) =>
  OLD_BOOKS_ANSWERS.find(({ value }) => value === answer)?.title;

function OldBooksForm({
  id,
  review,
  pending,
  waits,
  onSave,
  children,
}: {
  id: string;
  review: OpeningReview;
  pending: boolean;
  waits: boolean;
  onSave: (answer: OldBooksAnswer) => void;
  children: ReactNode;
}) {
  const now = review.oldBooksAfterOpening;

  const [chosen, setChosen] = useState<{
    answer: OldBooksAnswer;
    before: OldBooksAnswer | null;
    preparation: number;
  } | null>(null);

  const between = useBetween(`${id}-old-books-between`, review);
  const answer = chosen?.answer ?? now;

  const changed = chosen && chosen.before !== now && chosen.answer !== now;

  const says = changed ? (
    <p>It now says: {oldBooksWords(now) ?? "no answer yet"}.</p>
  ) : null;

  const problems = useProblems([
    {
      id: `${id}-old-books-answer`,
      message: answer === null ? "Choose an answer." : undefined,
    },
  ]);

  const missing = problems.list("This can’t be saved yet");

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (
      !pending &&
      !waits &&
      problems.check() &&
      answer &&
      !between.holds(says)
    ) {
      onSave(answer);
    }
  };

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-3">
      {missing}
      <LockedFields locked={pending}>
        <RadioQuestion
          id={`${id}-old-books-answer`}
          question="Do the old books hold anything dated on or after the opening?"
          description="Look for entries, deposits and payments in them from that day on."
          options={OLD_BOOKS_ANSWERS}
          value={answer ?? undefined}
          onChange={(value) =>
            setChosen({
              answer: value === "exist" ? "exist" : "none",
              before: now,
              preparation: review.preparation,
            })
          }
          problem={problems.problemOf(`${id}-old-books-answer`)}
        />
      </LockedFields>
      {missing ? null : children}
      {changed ? (
        <Between
          id={`${id}-old-books-between`}
          review={review}
          opened={chosen.preparation}
          says={says}
          pending={pending || waits}
          onAgree={between.agree}
        />
      ) : null}
      {answer !== null && answer === now ? (
        <p className="text-muted-foreground">This is what your team said.</p>
      ) : (
        <>
          {waits ? (
            <p id={`${id}-old-books-waits`} className="text-muted-foreground">
              First save or cancel what you have open below.
            </p>
          ) : null}
          <Button
            type="submit"
            variant="outline"
            className="self-start"
            disabled={pending || waits}
            focusableWhenDisabled
            aria-describedby={waits ? `${id}-old-books-waits` : undefined}
          >
            {pending ? "Saving…" : "Save answer"}
          </Button>
        </>
      )}
    </form>
  );
}

export function OldBooks({
  canManage,
  ...props
}: Parameters<typeof OldBooksForm>[0] & { canManage: boolean }) {
  const { id, review } = props;

  const finding = review.findings.find(({ reason }) =>
    reason.startsWith("old_books"),
  );

  return (
    <section
      aria-labelledby={`${id}-old-books`}
      className="flex flex-col gap-3 text-sm"
    >
      <h3
        id={`${id}-old-books`}
        tabIndex={-1}
        className="font-medium outline-none"
      >
        Your old books
      </h3>
      {finding ? (
        <p className="border-l-2 border-destructive pl-3">
          {findingWords(finding, String)}
        </p>
      ) : null}
      {canManage ? (
        <OldBooksForm {...props} />
      ) : (
        <p>
          {oldBooksWords(review.oldBooksAfterOpening) ??
            "Nobody has said yet whether they are closed."}
        </p>
      )}
    </section>
  );
}

export function Statement({
  id,
  statement,
  pending,
  onSave,
  children,
}: {
  id: string;
  statement: { text: string; sha256: string };
  pending: boolean;
  onSave: () => void;
  children: ReactNode;
}) {
  const [ticked, setTicked] = useState(false);

  const problems = useProblems([
    {
      id: `${id}-attested`,
      message: ticked ? undefined : BOOKS_REFUSED.attestation_missing,
    },
  ]);

  const missing = problems.list("This can’t be saved yet");

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!pending && problems.check()) {
      onSave();
    }
  };

  return (
    <section
      aria-labelledby={`${id}-statement`}
      className="flex flex-col gap-3"
    >
      <h3
        id={`${id}-statement`}
        tabIndex={-1}
        className="text-sm font-medium outline-none"
      >
        Your statement
      </h3>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        {missing}
        <LockedFields locked={pending}>
          <TickBox
            id={`${id}-attested`}
            checked={ticked}
            onChange={setTicked}
            problem={problems.problemOf(`${id}-attested`)}
          >
            {statement.text}
          </TickBox>
        </LockedFields>
        {missing ? null : children}
        <Button
          type="submit"
          className="self-start"
          disabled={pending}
          focusableWhenDisabled
        >
          {pending ? "Saving…" : "Save statement"}
        </Button>
      </form>
    </section>
  );
}
