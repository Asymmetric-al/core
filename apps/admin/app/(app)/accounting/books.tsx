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
import type { ComponentProps, RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  BOOKS_QUERY_KEY,
  changeBooks,
  isNotAllowed,
  loadBooks,
} from "./accounting-api";
import { BooksForm } from "./books-form";
import {
  EarlierRecords,
  Limits,
  OpenPreparation,
  PastPreparations,
} from "./books-preparation";
import { NOT_ALLOWED, stateWords } from "./books-words";
import { Day, Moment } from "./moment";
import { ChartStatus, useChart } from "./use-chart";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import {
  BOOKS_OVERTAKEN,
  BOOKS_REFUSED,
  booksAnswersSchema,
} from "@asym/api/admin/accounting/answer";
import type { BooksChange } from "./accounting-api";
import type { Deciding } from "./books-preparation";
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

const TITLES: Record<
  BooksChange["action"],
  { refused: string; lost: string; saved: string }
> = {
  prepare: {
    refused: "Your preparation wasn’t saved",
    lost: "We don’t know if the preparation was saved",
    saved: "Your preparation was saved",
  },
  abandon: {
    refused: "Your request to abandon the preparation wasn’t used",
    lost: "We don’t know if the preparation was abandoned",
    saved: "The preparation was abandoned",
  },
  approve: {
    refused: "Your approval wasn’t used",
    lost: "We don’t know if the books started",
    saved: "The books started, and Asym keeps them now",
  },
};

type Fate = "stored" | "overtaken" | "unknown";

function fateOf({ action, body }: BooksChange, books: AccountingBooks): Fate {
  if (action === "prepare") {
    const next = books.preparations.find(
      ({ preparation }) => preparation === body.expectedPreparation + 1,
    );

    if (!next) {
      return "unknown";
    }

    return JSON.stringify(booksAnswersSchema.parse(next.answers)) ===
      JSON.stringify(booksAnswersSchema.parse(body.answers))
      ? "stored"
      : "overtaken";
  }

  const decision = books.preparations.find(
    ({ preparation }) => preparation === body.preparation,
  )?.decision;

  if (!decision) {
    return "unknown";
  }

  return decision.outcome === DECIDED[action] && decision.reason === body.reason
    ? "stored"
    : "overtaken";
}

const DECIDED = { approve: "approved", abandon: "abandoned" } as const;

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

      if (
        latest?.state === "found" &&
        fateOf(change, latest.books) !== "unknown"
      ) {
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
  const fate = fateOf(change, books);

  if (lost && fate === "stored") {
    return null;
  }

  const { refused, lost: unknown } = TITLES[change.action];
  const said = isNotAllowed(error) ? NOT_ALLOWED : error.message;

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle className="line-clamp-none">
        {lost && fate === "unknown" ? unknown : refused}
      </AlertTitle>
      <AlertDescription>
        {fate === "unknown" ? said : BOOKS_OVERTAKEN}
      </AlertDescription>
    </Alert>
  );
}

function SavedUnseen({ change }: { change: BooksChange }) {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle className="line-clamp-none">
        {TITLES[change.action].saved}
      </AlertTitle>
      <AlertDescription>
        This page couldn’t load the change, so what you see below is older.
      </AlertDescription>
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
            Asym holds gifts dated before the opening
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
    return canManage ? (
      <div className="flex flex-col gap-6">
        <p className="text-sm">{BOOKS_REFUSED[books.refusal]}</p>
        <EarlierRecords found={books.earlierActivity} />
      </div>
    ) : null;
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

function PrepareBooks(props: Omit<ComponentProps<typeof BooksForm>, "kinds">) {
  const reading = useChart();

  return (
    <>
      <ChartStatus {...reading} />
      {reading.chart ? (
        <BooksForm {...props} kinds={reading.chart.kinds} />
      ) : (
        <Button
          variant="outline"
          className="self-start"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
      )}
    </>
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

  const [deciding, setDeciding] = useState<{
    preparation: number;
    how: Deciding;
  } | null>(null);

  const close = () => {
    setPreparing(false);
    setDeciding(null);
  };

  const change = useChangeBooks(heading, close);
  const [latest] = books.preparations;
  const open = latest && latest.decision === null ? latest : null;

  const leave = () => {
    close();
    change.reset();
    heading.current?.focus();
  };

  const problem =
    change.status === "error" ? (
      <ChangeProblem
        error={change.error}
        change={change.variables}
        books={books}
      />
    ) : null;

  const savedUnseen =
    change.status === "success" &&
    fateOf(change.variables, books) === "unknown" ? (
      <SavedUnseen change={change.variables} />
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
          deciding={
            deciding?.preparation === open.preparation ? deciding.how : null
          }
          onDeciding={(how) => {
            change.reset();
            setDeciding({ preparation: open.preparation, how });
          }}
          onChange={(next) => change.mutate(next)}
          onLeave={leave}
        >
          {savedUnseen}
          {problem}
        </OpenPreparation>
        {past}
      </>
    );
  }

  if (books.state === "external") {
    return (
      <>
        {problem}
        {past}
      </>
    );
  }

  return (
    <>
      {preparing && canManage && !books.refusal ? (
        <>
          <Limits />
          <PrepareBooks
            books={books}
            pending={change.isPending}
            onPrepare={(next) => change.mutate(next)}
            onCancel={leave}
          >
            {problem}
          </PrepareBooks>
        </>
      ) : (
        <>
          {savedUnseen}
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
