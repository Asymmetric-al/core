"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { downloadCSV } from "@asym/ui/components/shadcn/data-table";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CircleCheck } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ReactNode, RefObject, SubmitEvent } from "react";

import {
  BOOKS_OVERTAKEN,
  BOOKS_REFUSED,
  booksAnswersSchema,
} from "@asym/api/admin/accounting/answer";
import { OPENING_LINE_LIMIT } from "@asym/api/admin/accounting/opening-package";

import { runDetached } from "../_lib/route-guards";
import { BOOKS_QUERY_KEY } from "./accounting-api";
import { counted } from "./bank-words";
import { BooksForm, ProblemLinks, RadioQuestion, TickBox } from "./books-form";
import {
  Answered,
  Decisions,
  Limits,
  PreparedChart,
  WaitingFor,
} from "./books-preparation";
import { Day, Moment } from "./moment";
import { OPENING_QUERY_KEY, loadOpening, saveOpening } from "./opening-api";
import { openingFileOf } from "./opening-file";
import { OpeningFiles } from "./opening-files";
import { OpeningImport } from "./opening-import";
import { OpeningLineForm } from "./opening-line-form";
import { OpeningLines, lineId } from "./opening-lines";
import { GiftsBefore, OpeningLook } from "./opening-look";
import { findingWords, fundNames, plainLine } from "./opening-words";
import { useChange } from "./use-change";
import { ChartStatus, useChart } from "./use-chart";

import type {
  AccountingBooksAnswer,
  BooksAnswers,
  BooksPreparation,
} from "@asym/api/admin/accounting/answer";
import type {
  OpeningReview,
  OpeningReviewLine,
} from "@asym/api/admin/accounting/opening-answer";
import type {
  OpeningLine,
  OpeningPackage,
} from "@asym/api/admin/accounting/opening-package";
import type { OpeningChange } from "./opening-api";
import type { ChangeRules } from "./use-change";

const LINKS_SHOWN = 8;

const packageOf = (review: OpeningReview): OpeningPackage => ({
  oldBooksAfterOpening: review.oldBooksAfterOpening,
  lines: review.lines.map((line) => plainLine(line)),
});

const LINE_ORDER = [
  "account",
  "fundId",
  "balance",
  "closingBalance",
  "source",
  "reason",
  "purpose",
  "endsOn",
  "perpetual",
  "giftId",
  "giftReference",
  "fileId",
] as const satisfies readonly (keyof OpeningLine)[];

const contentOf = ({ oldBooksAfterOpening, lines }: OpeningPackage) =>
  JSON.stringify([
    oldBooksAfterOpening,
    lines.map((line) => LINE_ORDER.map((name) => line[name])),
  ]);

interface Shown {
  review: OpeningReview;
  answers: BooksPreparation["answers"] | null;
}

const answersOf = (answers: BooksAnswers | null) => {
  const { openingPackage: _package, ...others } =
    booksAnswersSchema.safeParse(answers).data ?? {};

  return JSON.stringify(others);
};

const RULES: ChangeRules<OpeningChange, Shown> = {
  send: saveOpening,
  latest: (queryClient) => {
    const review = queryClient.getQueryData<OpeningReview | null>(
      OPENING_QUERY_KEY,
    );

    const books =
      queryClient.getQueryData<AccountingBooksAnswer>(BOOKS_QUERY_KEY);

    return review
      ? {
          review,
          answers:
            (books?.state === "found" &&
              books.books.preparations.find(
                ({ preparation }) => preparation === review.preparation,
              )?.answers) ||
            null,
        }
      : null;
  },
  fateOf: ({ change }, { review, answers }) => {
    if (review.preparation <= change.expectedPreparation) {
      return "unknown";
    }

    return review.preparation === change.expectedPreparation + 1 &&
      review.attested === change.attested &&
      contentOf(packageOf(review)) ===
        contentOf(change.answers.openingPackage) &&
      answersOf(answers) === answersOf(change.answers)
      ? "stored"
      : "overtaken";
  },
  titlesOf: ({ attested }) =>
    attested
      ? {
          refused: "Your statement wasn’t saved",
          lost: "Your statement isn’t confirmed",
          saved: "Your statement was saved",
        }
      : {
          refused: "Your change wasn’t saved",
          lost: "Your change isn’t confirmed",
          saved: "Your change was saved",
        },
  overtaken: BOOKS_OVERTAKEN,
};

type Part = "answers" | "old_books" | "lines" | "statement";

type Editing =
  | { kind: "answers" | "import" | "add" }
  | { kind: "line" | "remove"; line: number };

function StillMissing({ id, review }: { id: string; review: OpeningReview }) {
  const nameOf = fundNames(review);
  const { findings } = review;

  if (findings.length === 0) {
    return (
      <Alert role="note">
        <CircleCheck aria-hidden="true" />
        <AlertTitle>These opening balances are complete</AlertTitle>
        <AlertDescription>
          {review.attested
            ? "Someone who may approve them can look them over and start the books."
            : "Look them over, then state below that they are all the balances."}
        </AlertDescription>
      </Alert>
    );
  }

  const placeOf = ({ line, fundId, reason }: (typeof findings)[number]) => {
    if (line !== null) {
      return lineId(id, line);
    }

    if (fundId !== null) {
      return `${id}-fund-${fundId}`;
    }

    return reason.startsWith("old_books") ? `${id}-old-books` : `${id}-lines`;
  };

  const shown = findings.slice(0, LINKS_SHOWN);
  const others = findings.length - shown.length;

  return (
    <Alert role="note" variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {counted(findings.length, "thing is", "things are")} still missing
      </AlertTitle>
      <AlertDescription>
        <ProblemLinks
          problems={shown.map((finding) => ({
            id: placeOf(finding),
            message:
              finding.line === null
                ? findingWords(finding, nameOf)
                : `Line ${finding.line}: ${findingWords(finding, nameOf)}`,
          }))}
        />
        {others > 0 ? (
          <p>
            And {counted(others, "other thing")}. Each one stands at its line
            below.
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function SavedVersions({ review }: { review: OpeningReview }) {
  const [latest, ...earlier] = review.versions;

  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      {latest ? (
        <p className="wrap-anywhere">
          Version {latest.version}, saved <Moment at={latest.savedAt} />
          {latest.savedByName ? ` by ${latest.savedByName}` : null}. A colleague
          can go on from here.
        </p>
      ) : null}
      {earlier.length > 0 ? (
        <details>
          <summary className="cursor-pointer py-1">Earlier versions</summary>
          <ol className="flex flex-col gap-0.5 pl-4">
            {earlier.map(({ preparation, version, savedAt, savedByName }) => (
              <li key={preparation} className="wrap-anywhere">
                Version {version}, <Moment at={savedAt} />
                {savedByName ? ` by ${savedByName}` : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}

const OLD_BOOKS_ANSWERS = [
  { value: "none", title: "No, they are closed at that date" },
  { value: "exist", title: "Yes, they do" },
];

function OldBooks({
  id,
  review,
  canManage,
  pending,
  onSave,
  children,
}: {
  id: string;
  review: OpeningReview;
  canManage: boolean;
  pending: boolean;
  onSave: (answer: "none" | "exist") => void;
  children: ReactNode;
}) {
  const [answer, setAnswer] = useState<string | undefined>(
    review.oldBooksAfterOpening ?? undefined,
  );

  const [checked, setChecked] = useState(false);

  const finding = review.findings.find(({ reason }) =>
    reason.startsWith("old_books"),
  );

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    if (answer === "none" || answer === "exist") {
      onSave(answer);
    } else {
      setChecked(true);
    }
  };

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
        <p className="text-destructive">{findingWords(finding, String)}</p>
      ) : null}
      {canManage ? (
        <form noValidate onSubmit={submit} className="flex flex-col gap-3">
          <RadioQuestion
            id={`${id}-old-books-answer`}
            question="Do the old books hold anything dated on or after the opening?"
            description="Look for entries, deposits and payments in them from that day on."
            options={OLD_BOOKS_ANSWERS}
            value={answer}
            onChange={setAnswer}
            problem={
              checked && answer === undefined ? "Choose an answer." : undefined
            }
          />
          {children}
          {answer !== undefined && answer === review.oldBooksAfterOpening ? (
            <p className="text-muted-foreground">
              This is what your team said.
            </p>
          ) : (
            <Button
              type="submit"
              variant="outline"
              className="self-start"
              disabled={pending}
              focusableWhenDisabled
            >
              {pending ? "Saving…" : "Save answer"}
            </Button>
          )}
        </form>
      ) : (
        <p>
          {OLD_BOOKS_ANSWERS.find(
            ({ value }) => value === review.oldBooksAfterOpening,
          )?.title ?? "Nobody has said yet whether they are closed."}
        </p>
      )}
    </section>
  );
}

function Statement({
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
  const [checked, setChecked] = useState(false);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    if (ticked) {
      onSave();
    } else {
      setChecked(true);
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
        <TickBox
          id={`${id}-attested`}
          checked={ticked}
          onChange={setTicked}
          problem={
            checked && !ticked ? BOOKS_REFUSED.attestation_missing : undefined
          }
        >
          {statement.text}
        </TickBox>
        {children}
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

const downloadLines = (review: OpeningReview) =>
  downloadCSV(
    openingFileOf(
      review.lines.map((line) => plainLine(line)),
      { funds: review.fundChoices, files: review.files },
    ),
    "opening-balances",
  );

const headingAt = (
  wanted: string,
  otherwise: string,
): RefObject<HTMLHeadingElement | null> => ({
  get current() {
    const target =
      document.querySelector(`[id="${wanted}"]`) ??
      document.querySelector(`[id="${otherwise}"]`);

    return target instanceof HTMLHeadingElement ? target : null;
  },
});

type OpeningProps = Omit<
  ComponentProps<typeof Decisions>,
  "canApprove" | "children"
> & { children?: ReactNode };

function OpeningContent({
  review,
  children,
  ...props
}: OpeningProps & { review: OpeningReview }) {
  const { books, preparation, canManage, deciding } = props;
  const { answers } = preparation;
  const id = useId();
  const reading = useChart();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [savedAt, setSavedAt] = useState<Part>("lines");
  const [focusOn, setFocusOn] = useState("");
  const linesId = `${id}-lines`;
  const place = useMemo(() => headingAt(focusOn, linesId), [focusOn, linesId]);

  const close = () => {
    setEditing(null);

    requestAnimationFrame(() => {
      const { activeElement, body } = document;

      if (activeElement === body || activeElement?.id === linesId) {
        place.current?.focus();
      }
    });
  };

  const { sending, problem, saved, reset } = useChange(
    RULES,
    { review, answers },
    place,
    close,
  );

  const typedSince = useRef(false);

  const settle = useEffectEvent(() => sending.onStored(!typedSince.current));

  useEffect(() => {
    if (sending.stored !== null) {
      settle();
    }
  }, [sending.stored]);

  const noteTyping = () => {
    typedSince.current = true;
  };

  const nameOf = fundNames(review);
  const lines = review.lines.map((line) => plainLine(line));
  const kinds = reading.chart?.kinds ?? null;
  const full = lines.length >= OPENING_LINE_LIMIT;

  const mayEdit =
    canManage &&
    deciding === null &&
    preparation.preparation === review.preparation;

  const edit = (next: Editing) => {
    reset();
    setEditing(next);
  };

  const leave = () => {
    reset();
    setEditing(null);
    requestAnimationFrame(() => place.current?.focus());
  };

  const send = (part: Part, focus: string, change: Partial<OpeningChange>) => {
    setFocusOn(focus);
    setSavedAt(part);
    typedSince.current = false;

    sending.send({
      legalEntityId: review.legalEntityId,
      answers: { ...answers, openingPackage: packageOf(review) },
      expectedPreparation: review.preparation,
      attested: false,
      attestationSha256: books.packageAttestations[review.outsideBooks].sha256,
      ...change,
    });
  };

  const sendPackage = (
    part: Part,
    focus: string,
    next: Partial<OpeningPackage>,
  ) =>
    send(part, focus, {
      answers: {
        ...answers,
        openingPackage: { ...packageOf(review), ...next },
      },
    });

  const saveLines = (next: readonly OpeningLine[], focus = `${id}-lines`) =>
    sendPackage("lines", focus, { lines: [...next] });

  const problemAt = (part: Part) => (savedAt === part ? problem : null);

  const editorOf = ({ line }: OpeningReviewLine) => {
    if (!mayEdit || editing === null || !("line" in editing)) {
      return null;
    }

    if (editing.line !== line || kinds === null) {
      return null;
    }

    if (editing.kind === "remove") {
      return (
        <div className="flex flex-col gap-2">
          <p>Remove line {line} from the opening?</p>
          {problemAt("lines")}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="destructive"
              size="sm"
              autoFocus
              disabled={sending.pending}
              focusableWhenDisabled
              onClick={() => {
                if (!sending.pending) {
                  saveLines(lines.filter((_line, index) => index + 1 !== line));
                }
              }}
            >
              {sending.pending ? "Removing…" : "Remove line"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={sending.pending}
              onClick={leave}
            >
              Keep it
            </Button>
          </div>
        </div>
      );
    }

    return (
      <OpeningLineForm
        title={`Change line ${line}`}
        line={lines[line - 1] ?? null}
        review={review}
        chart={answers.chart}
        kinds={kinds}
        pending={sending.pending}
        onSave={(next) =>
          saveLines(
            lines.map((now, index) => (index + 1 === line ? next : now)),
            lineId(id, line),
          )
        }
        onCancel={leave}
      >
        {problemAt("lines")}
      </OpeningLineForm>
    );
  };

  if (mayEdit && editing?.kind === "answers" && kinds !== null) {
    return (
      <div onChangeCapture={noteTyping}>
        <BooksForm
          books={books}
          kinds={kinds}
          withBalances
          prepared={{
            preparation: review.preparation,
            answers,
            openingPackage: packageOf(review),
          }}
          pending={sending.pending}
          onPrepare={(next) => {
            if (next.action === "prepare") {
              send("answers", `${id}-prepared`, {
                ...next.body,
                answers: {
                  ...next.body.answers,
                  openingPackage: packageOf(review),
                },
              });
            }
          }}
          onCancel={leave}
        >
          {problemAt("answers")}
        </BooksForm>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8" onChangeCapture={noteTyping}>
      {deciding === null ? children : null}
      {saved}
      <StillMissing id={id} review={review} />
      <WaitingFor
        reasons={preparation.waitingFor.filter(
          (reason) =>
            reason !== "package_unfinished" && reason !== "attestation_missing",
        )}
      />
      <SavedVersions review={review} />
      <ChartStatus {...reading} />
      <div className="flex flex-col gap-3">
        <Answered headingId={`${id}-prepared`} preparation={preparation} />
        {editing === null ? problemAt("answers") : null}
        {mayEdit && kinds !== null ? (
          <Button
            variant="outline"
            className="self-start"
            onClick={() => {
              setFocusOn(`${id}-prepared`);
              edit({ kind: "answers" });
            }}
          >
            Change these answers
          </Button>
        ) : null}
      </div>
      {review.outsideBooks === "exist" ? (
        <OldBooks
          key={review.oldBooksAfterOpening}
          id={id}
          review={review}
          canManage={mayEdit}
          pending={sending.pending}
          onSave={(oldBooksAfterOpening) =>
            sendPackage("old_books", `${id}-old-books`, {
              oldBooksAfterOpening,
            })
          }
        >
          {problemAt("old_books")}
        </OldBooks>
      ) : null}
      <OpeningFiles review={review} canManage={mayEdit} />
      <section
        aria-labelledby={`${id}-lines`}
        className="flex flex-col gap-4 text-sm"
      >
        <div className="flex flex-col gap-1">
          <h3
            id={`${id}-lines`}
            tabIndex={-1}
            className="font-medium outline-none"
          >
            Balances on <Day on={answers.openingDate} />
          </h3>
          <p className="text-muted-foreground">
            Debits and credits must be equal within each fund. Income and
            expenses start at zero. Asym never adds a line to make them equal.
          </p>
        </div>
        {editing === null ? problemAt("lines") : null}
        {lines.length === 0 ? <p>No balances yet.</p> : null}
        <OpeningLines
          id={id}
          review={review}
          editorOf={editorOf}
          onEdit={
            mayEdit && editing === null && kinds !== null
              ? (line) => {
                  setFocusOn(lineId(id, line));
                  edit({ kind: "line", line });
                }
              : null
          }
          onRemove={(line) => {
            setFocusOn(lineId(id, line));
            edit({ kind: "remove", line });
          }}
        />
        {mayEdit && editing?.kind === "add" && kinds !== null ? (
          <OpeningLineForm
            title="Add a line"
            line={null}
            fundId={lines.at(-1)?.fundId ?? undefined}
            review={review}
            chart={answers.chart}
            kinds={kinds}
            pending={sending.pending}
            onSave={(next) =>
              saveLines([...lines, next], lineId(id, lines.length + 1))
            }
            onCancel={leave}
          >
            {problemAt("lines")}
          </OpeningLineForm>
        ) : null}
        {mayEdit && editing?.kind === "import" ? (
          <OpeningImport
            review={review}
            pending={sending.pending}
            onSave={(next) => saveLines(next)}
            onCancel={leave}
          >
            {problemAt("lines")}
          </OpeningImport>
        ) : null}
        {mayEdit && editing === null && kinds !== null ? (
          <div className="flex flex-wrap gap-2">
            {full ? (
              <p>{BOOKS_REFUSED.package_too_long}</p>
            ) : (
              <Button
                variant="outline"
                onClick={() => {
                  setFocusOn(`${id}-lines`);
                  edit({ kind: "add" });
                }}
              >
                Add a line
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                setFocusOn(`${id}-lines`);
                edit({ kind: "import" });
              }}
            >
              Bring lines from a spreadsheet
            </Button>
          </div>
        ) : null}
        {mayEdit ? (
          <Button
            variant="ghost"
            className="self-start"
            onClick={() => downloadLines(review)}
          >
            {lines.length > 0
              ? "Download these lines as a spreadsheet"
              : "Download an empty spreadsheet"}
          </Button>
        ) : null}
      </section>
      <OpeningLook review={review} nameOf={nameOf} />
      <GiftsBefore review={review} nameOf={nameOf} />
      <PreparedChart entries={answers.chart} reading={reading} />
      <Limits />
      {mayEdit && review.findings.length === 0 && !review.attested ? (
        <Statement
          key={review.contentSha256}
          id={id}
          statement={books.packageAttestations[review.outsideBooks]}
          pending={sending.pending}
          onSave={() => send("statement", `${id}-prepared`, { attested: true })}
        >
          {problemAt("statement")}
        </Statement>
      ) : null}
      {editing === null ? (
        <Decisions
          {...props}
          canApprove={
            reading.chart !== null &&
            preparation.preparation === review.preparation
          }
        >
          {children}
        </Decisions>
      ) : null}
    </div>
  );
}

export function Opening(props: OpeningProps) {
  const { data, isError, refetch } = useQuery({
    queryKey: OPENING_QUERY_KEY,
    queryFn: ({ signal }) => loadOpening(signal),
    retry: false,
  });

  return (
    <div className="flex flex-col gap-6">
      {isError ? (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {data
              ? "These balances may be out of date"
              : "The opening balances couldn’t load"}
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runDetached(refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {data ? <OpeningContent {...props} review={data} /> : null}
      {data || isError ? null : (
        <div role="status" aria-label="Loading the opening balances">
          <Skeleton className="h-40 rounded-lg" />
        </div>
      )}
    </div>
  );
}
