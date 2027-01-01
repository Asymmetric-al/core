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
import { OpenedWith, Opening } from "./opening";
import { OPENING_QUERY_KEY } from "./opening-api";
import { ChartStatus, useChart } from "./use-chart";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import {
  BOOKS_OVERTAKEN,
  BOOKS_REFUSED,
  booksAnswersSchema,
} from "@asym/api/admin/accounting/answer";
import { CONNECTION_REFUSED } from "@asym/api/admin/accounting/connection-answer";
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
    lost: "Preparation not confirmed",
    saved: "Your preparation was saved",
  },
  abandon: {
    refused: "Your request wasn’t used",
    lost: "Your request isn’t confirmed",
    saved: "The preparation was abandoned",
  },
  approve: {
    refused: "Your approval wasn’t used",
    lost: "Your approval isn’t confirmed",
    saved: "Asym keeps these books now",
  },
};

type Fate = "stored" | "overtaken" | "unknown";

const isPassed = ({ preparations }: AccountingBooks, wanted: number) =>
  preparations.every(({ preparation }) => preparation !== wanted) &&
  preparations.some(({ preparation }) => preparation > wanted);

function fateOf({ action, body }: BooksChange, books: AccountingBooks): Fate {
  if (action === "prepare") {
    const next = books.preparations.find(
      ({ preparation }) => preparation === body.expectedPreparation + 1,
    );

    if (!next) {
      return isPassed(books, body.expectedPreparation + 1)
        ? "overtaken"
        : "unknown";
    }

    const { openingPackage, ...sent } = booksAnswersSchema.parse(body.answers);

    const path = openingPackage ? "opening_package" : "from_nothing";

    return next.path === path &&
      next.attested === body.attested &&
      JSON.stringify(booksAnswersSchema.parse(next.answers)) ===
        JSON.stringify(sent)
      ? "stored"
      : "overtaken";
  }

  const decision = books.preparations.find(
    ({ preparation }) => preparation === body.preparation,
  )?.decision;

  if (!decision) {
    return isPassed(books, body.preparation) ? "overtaken" : "unknown";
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

  const unseenPackage =
    change.action === "prepare" &&
    change.body.answers.openingPackage !== undefined;

  const unsure =
    lost && (fate === "unknown" || (fate === "stored" && unseenPackage));

  if (lost && fate === "stored" && !unsure) {
    return null;
  }

  const { refused, lost: unknown } = TITLES[change.action];
  const said = isNotAllowed(error) ? NOT_ALLOWED : error.message;

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{unsure ? unknown : refused}</AlertTitle>
      <AlertDescription>
        {unsure || fate === "unknown" ? said : BOOKS_OVERTAKEN}
      </AlertDescription>
    </Alert>
  );
}

function SavedUnseen({ change }: { change: BooksChange }) {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>{TITLES[change.action].saved}</AlertTitle>
      <AlertDescription>
        This page couldn’t load the change, so what you see below is older.
      </AlertDescription>
    </Alert>
  );
}

function Started({
  books,
  canManage,
}: {
  books: AccountingBooks;
  canManage: boolean;
}) {
  const [looking, setLooking] = useState(false);

  const approved = books.preparations.find(
    ({ decision }) => decision?.outcome === "approved",
  );

  const withBalances = approved?.path === "opening_package";

  return (
    <div className="flex flex-col gap-4 text-sm">
      {approved?.decision ? (
        <div className="flex flex-col gap-0.5">
          <p className="wrap-anywhere">
            {withBalances ? "Opened with your balances" : "Opened at zero"} on{" "}
            <Day on={approved.answers.openingDate} />, approved{" "}
            <Moment at={approved.decision.decidedAt} />
            {approved.decision.decidedByName
              ? ` by ${approved.decision.decidedByName}`
              : null}
          </p>
          <p className="text-muted-foreground wrap-anywhere">
            Why: {approved.decision.reason}
          </p>
          {withBalances ? (
            <Button
              variant="outline"
              size="sm"
              className="mt-2 self-start"
              aria-expanded={looking}
              onClick={() => setLooking(!looking)}
            >
              {looking ? "Close these balances" : "See these balances"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {approved && withBalances && looking ? (
        <OpenedWith
          books={books}
          preparation={approved}
          canManage={canManage}
        />
      ) : null}
      {books.earlierActivity.includes("gifts") ? (
        <Alert role="note">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Gifts from before the opening</AlertTitle>
          <AlertDescription>
            {withBalances
              ? "Asym holds gifts dated before the opening. The books hold them only as far as the opening balances include them."
              : "Asym holds gifts dated before the opening. The books opened at zero, so the opening includes none of them."}
          </AlertDescription>
        </Alert>
      ) : null}
      <p className="text-muted-foreground">
        {CONNECTION_REFUSED.native_books_current}
      </p>
    </div>
  );
}

const mayOpenWithBalances = ({ refusal, earlierActivity }: AccountingBooks) =>
  refusal === null ||
  refusal === "external_books_current" ||
  (refusal === "earlier_activity" && !earlierActivity.includes("books"));

function NothingChosen({
  books,
  canManage,
  onPrepare,
}: {
  books: AccountingBooks;
  canManage: boolean;
  onPrepare: (withBalances: boolean) => void;
}) {
  const withBalances =
    canManage && mayOpenWithBalances(books) ? (
      <div className="flex flex-col gap-3">
        <p className="text-sm">
          If it already has books elsewhere, or balances to begin with, you can
          prepare opening balances. You can stop and go on later, and a
          colleague can take over.
        </p>
        <Button
          variant="outline"
          className="self-start"
          onClick={() => onPrepare(true)}
        >
          Prepare opening balances
        </Button>
      </div>
    ) : null;

  if (books.refusal) {
    return canManage ? (
      <div className="flex flex-col gap-6">
        <p className="text-sm">{BOOKS_REFUSED[books.refusal]}</p>
        <EarlierRecords found={books.earlierActivity} />
        {withBalances}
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
        <Button
          variant="outline"
          className="self-start"
          onClick={() => onPrepare(false)}
        >
          Prepare books in Asym
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can prepare
          them.
        </p>
      )}
      {withBalances}
    </div>
  );
}

function MoveToAsym({
  books,
  canManage,
  changePlanned,
  onPrepare,
}: {
  books: AccountingBooks;
  canManage: boolean;
  changePlanned: boolean;
  onPrepare: () => void;
}) {
  if (!canManage) {
    return null;
  }

  if (changePlanned) {
    return <p className="text-sm">{BOOKS_REFUSED.books_change_scheduled}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        These books can move to Asym on the first day of a fiscal year. For
        that, prepare opening balances from the books you have now. Nothing
        moves until the opening is approved. You can stop and go on later, and a
        colleague can take over.
        {books.canStart
          ? null
          : " Asym can prepare them now, but it can’t start them yet."}
      </p>
      <Button variant="outline" className="self-start" onClick={onPrepare}>
        Prepare opening balances
      </Button>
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
  changePlanned,
  heading,
}: {
  books: AccountingBooks;
  canManage: boolean;
  changePlanned: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const [preparing, setPreparing] = useState<"at_zero" | "balances" | null>(
    null,
  );

  const [deciding, setDeciding] = useState<{
    preparation: number;
    how: Deciding;
  } | null>(null);

  const close = () => {
    setPreparing(null);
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
        <Started books={books} canManage={canManage} />
        {past}
      </>
    );
  }

  if (books.state === "external" && open?.path === "from_nothing") {
    return (
      <>
        {problem}
        <p className="text-sm">
          These books can’t start at zero in Asym. They need the closing
          balances from your current books.
        </p>
        {past}
      </>
    );
  }

  if (open) {
    const shared = {
      books,
      preparation: open,
      canManage,
      pending: change.isPending,
      deciding:
        deciding?.preparation === open.preparation ? deciding.how : null,
      onDeciding: (how: Deciding) => {
        change.reset();
        setDeciding({ preparation: open.preparation, how });
      },
      onChange: (next: BooksChange) => change.mutate(next),
      onLeave: leave,
    };

    const OpenOne = open.path === "opening_package" ? Opening : OpenPreparation;

    return (
      <>
        <OpenOne
          key={open.path === "opening_package" ? open.path : open.preparation}
          {...shared}
        >
          {savedUnseen}
          {problem}
        </OpenOne>
        {past}
      </>
    );
  }

  const formOpen =
    preparing === "balances"
      ? mayOpenWithBalances(books)
      : preparing !== null && !books.refusal;

  const prepare = (how: "at_zero" | "balances") => {
    change.reset();
    setPreparing(how);
    heading.current?.focus();
  };

  return (
    <>
      {canManage && formOpen ? (
        <>
          <Limits />
          <PrepareBooks
            books={books}
            withBalances={preparing === "balances"}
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
          {books.state === "external" ? (
            <MoveToAsym
              books={books}
              canManage={canManage}
              changePlanned={changePlanned}
              onPrepare={() => prepare("balances")}
            />
          ) : (
            <NothingChosen
              books={books}
              canManage={canManage}
              onPrepare={(withBalances) =>
                prepare(withBalances ? "balances" : "at_zero")
              }
            />
          )}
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
  changePlanned,
}: {
  answer: UseQueryResult<AccountingBooksAnswer>;
  canManage: boolean;
  changePlanned: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const queryClient = useQueryClient();
  const { data } = answer;

  if (data && data.state !== "found") {
    return null;
  }

  const native = data?.books.state === "native";

  const loadAgain = () =>
    Promise.all([
      answer.refetch(),
      queryClient.invalidateQueries({ queryKey: OPENING_QUERY_KEY }),
    ]);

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
          <AlertTitle>
            {data ? "This may be out of date" : "This section couldn’t load"}
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runDetached(loadAgain())}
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
            changePlanned={changePlanned}
            heading={heading}
          />
        </div>
      ) : null}
      {answer.isPending ? <Skeleton className="h-40 rounded-lg" /> : null}
    </section>
  );
}
