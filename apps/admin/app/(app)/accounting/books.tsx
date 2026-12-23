"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { AlertCircle, BookOpen, CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  BOOKS_QUERY_KEY,
  changeBooks,
  loadBooks,
} from "./accounting-api";
import { BooksForm } from "./books-form";
import {
  EarlierRecords,
  Limits,
  OpenPreparation,
  PastPreparations,
} from "./books-preparation";
import { stateWords } from "./books-words";
import { Day, Moment } from "./moment";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { BOOKS_REFUSED } from "@asym/api/admin/accounting/answer";
import type { BooksChange } from "./accounting-api";
import type {
  AccountingBooks,
  AccountingBooksAnswer,
} from "@asym/api/admin/accounting/answer";

export const useBooks = (started: boolean) =>
  useQuery({
    queryKey: BOOKS_QUERY_KEY,
    queryFn: ({ signal }) => loadBooks(signal),
    enabled: started,
    retry: false,
  });

const TITLES: Record<BooksChange["action"], { refused: string; lost: string }> =
  {
    prepare: {
      refused: "The preparation wasn’t saved",
      lost: "We don’t know if the preparation was saved",
    },
    abandon: {
      refused: "The preparation wasn’t abandoned",
      lost: "We don’t know if the preparation was abandoned",
    },
    approve: {
      refused: "The books didn’t start",
      lost: "We don’t know if the books started",
    },
  };

function hasMovedOn({ action, body }: BooksChange, books: AccountingBooks) {
  const [latest] = books.preparations;

  if (action === "prepare") {
    return (latest?.preparation ?? 0) > body.expectedPreparation;
  }

  return books.preparations.some(
    ({ preparation, decision }) =>
      preparation === body.preparation && decision !== null,
  );
}

function useChangeBooks(
  heading: RefObject<HTMLHeadingElement | null>,
  onDone: () => void,
) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", content: "" });

  const finish = () => {
    onDone();
    heading.current?.focus();
  };

  return useMutation({
    mutationFn: (change: BooksChange) => {
      const content = JSON.stringify(change);

      if (attempt.current.content !== content) {
        attempt.current = { id: crypto.randomUUID(), content };
      }

      return changeBooks(change, attempt.current.id);
    },
    onSuccess: async () => {
      attempt.current = { id: "", content: "" };
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      finish();
    },
    onError: async (error, change) => {
      if (!isUnknownOutcome(error)) {
        attempt.current = { id: "", content: "" };
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

      const latest =
        queryClient.getQueryData<AccountingBooksAnswer>(BOOKS_QUERY_KEY);

      if (latest?.state === "found" && hasMovedOn(change, latest.books)) {
        finish();
      }
    },
  });
}

function ChangeProblem({
  error,
  change,
  books,
}: {
  error: Error;
  change: BooksChange;
  books: AccountingBooks;
}) {
  const lost = isUnknownOutcome(error);

  if (lost && hasMovedOn(change, books)) {
    return null;
  }

  const { refused, lost: unknown } = TITLES[change.action];

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle className="line-clamp-none">
        {lost ? unknown : refused}
      </AlertTitle>
      <AlertDescription>{error.message}</AlertDescription>
    </Alert>
  );
}

function Started({ books }: { books: AccountingBooks }) {
  const approved = books.preparations.find(
    ({ decision }) => decision?.outcome === "approved",
  );

  return (
    <div className="flex flex-col gap-4 text-sm">
      {approved?.decision ? (
        <div className="flex flex-col gap-0.5">
          <p className="wrap-anywhere">
            Opened at zero on <Day on={approved.answers.openingDate} />,
            approved <Moment at={approved.decision.decidedAt} />
            {approved.decision.decidedByName
              ? ` by ${approved.decision.decidedByName}`
              : null}
          </p>
          <p className="text-muted-foreground wrap-anywhere">
            Why: {approved.decision.reason}
          </p>
        </div>
      ) : null}
      {books.earlierActivity.includes("gifts") ? (
        <Alert role="note">
          <AlertCircle aria-hidden="true" />
          <AlertTitle className="line-clamp-none">
            Asym holds gifts for this legal entity
          </AlertTitle>
          <AlertDescription>
            The books opened at zero, so the opening includes none of them.
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

function NothingChosen({
  books,
  canManage,
  onPrepare,
}: {
  books: AccountingBooks;
  canManage: boolean;
  onPrepare: () => void;
}) {
  if (books.refusal) {
    return (
      <div className="flex flex-col gap-6">
        <Alert role="note">
          <AlertCircle aria-hidden="true" />
          <AlertTitle className="line-clamp-none">
            Asym can’t start books for this legal entity yet
          </AlertTitle>
          <AlertDescription>{BOOKS_REFUSED[books.refusal]}</AlertDescription>
        </Alert>
        <EarlierRecords found={books.earlierActivity} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        If this legal entity never kept books, you can prepare them in Asym.
        {books.canStart
          ? null
          : " Asym can prepare them now, but it can’t start them yet."}
      </p>
      {canManage ? (
        <Button variant="outline" className="self-start" onClick={onPrepare}>
          Prepare books in Asym
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can prepare
          them.
        </p>
      )}
    </div>
  );
}

function BooksContent({
  books,
  canManage,
  heading,
}: {
  books: AccountingBooks;
  canManage: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const [preparing, setPreparing] = useState(false);
  const change = useChangeBooks(heading, () => setPreparing(false));
  const [latest] = books.preparations;
  const open = latest && latest.decision === null ? latest : null;

  const leave = () => {
    change.reset();
    heading.current?.focus();
  };

  const problem =
    change.error && change.variables ? (
      <ChangeProblem
        error={change.error}
        change={change.variables}
        books={books}
      />
    ) : null;

  const past = (
    <PastPreparations
      preparations={books.preparations.filter(
        ({ decision }) => decision?.outcome === "abandoned",
      )}
    />
  );

  if (books.state === "native") {
    return (
      <>
        {problem}
        <Started books={books} />
        {past}
      </>
    );
  }

  if (open) {
    return (
      <>
        <OpenPreparation
          key={open.preparation}
          books={books}
          preparation={open}
          canManage={canManage}
          pending={change.isPending}
          onChange={(next) => change.mutate(next)}
          onLeave={leave}
        >
          {problem}
        </OpenPreparation>
        {past}
      </>
    );
  }

  if (books.state === "external") {
    return problem;
  }

  return (
    <>
      {preparing && canManage && !books.refusal ? (
        <>
          <Limits />
          <BooksForm
            books={books}
            pending={change.isPending}
            onPrepare={(next) => change.mutate(next)}
            onCancel={() => {
              setPreparing(false);
              leave();
            }}
          >
            {problem}
          </BooksForm>
        </>
      ) : (
        <>
          {problem}
          <NothingChosen
            books={books}
            canManage={canManage}
            onPrepare={() => {
              change.reset();
              setPreparing(true);
              heading.current?.focus();
            }}
          />
        </>
      )}
      {past}
    </>
  );
}

const DESCRIPTIONS: Record<AccountingBooks["state"], string> = {
  not_managed:
    "Asym doesn’t keep the books of this legal entity. That’s fine: you can keep them where you do today for as long as you like.",
  external: "The accounting software named here keeps these books.",
  native: "Asym keeps the books of this legal entity.",
};

export function Books({
  answer,
  canManage,
}: {
  answer: UseQueryResult<AccountingBooksAnswer>;
  canManage: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { data } = answer;

  if (data && data.state !== "found") {
    return null;
  }

  const native = data?.books.state === "native";

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={answer.isPending}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            Where your books are kept
          </h2>
          {data ? (
            <Badge variant={native ? "success" : "outline"}>
              {native ? (
                <CircleCheck aria-hidden="true" />
              ) : (
                <BookOpen aria-hidden="true" />
              )}
              {stateWords(data.books)}
            </Badge>
          ) : null}
        </div>
        {data ? (
          <p className="text-sm text-muted-foreground">
            {DESCRIPTIONS[data.books.state]}
          </p>
        ) : null}
      </div>
      {answer.isError ? (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle className="line-clamp-none">
            {data
              ? "This may be out of date"
              : "Where your books are kept couldn’t load"}
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runDetached(answer.refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {data ? (
        <div className="flex flex-col gap-6">
          <BooksContent
            books={data.books}
            canManage={canManage}
            heading={heading}
          />
        </div>
      ) : null}
      {answer.isPending ? <Skeleton className="h-40 rounded-lg" /> : null}
    </section>
  );
}
