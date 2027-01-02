"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { downloadCSV } from "@asym/ui/components/shadcn/data-table";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ReactNode, RefObject } from "react";

import {
  BOOKS_OVERTAKEN,
  BOOKS_REFUSED,
} from "@asym/api/admin/accounting/answer";
import { OPENING_LINE_LIMIT } from "@asym/api/admin/accounting/opening-package";

import { runDetached } from "../_lib/route-guards";
import { counted } from "./bank-words";
import { BooksForm, focusField } from "./books-form";
import {
  Answered,
  Decisions,
  Limits,
  PreparedChart,
  WaitingFor,
  changedAnswers,
} from "./books-preparation";
import { Day } from "./moment";
import { OldBooks, Statement } from "./opening-answers";
import {
  OPENING_QUERY_KEY,
  loadOpening,
  loadOpeningReview,
  saveOpening,
} from "./opening-api";
import { Between, useBetween } from "./opening-between";
import { openingFileOf } from "./opening-file";
import { OpeningFiles } from "./opening-files";
import { OpeningImport } from "./opening-import";
import { OpeningLineForm } from "./opening-line-form";
import { Facts, OpeningLines, lineId } from "./opening-lines";
import { GiftsBefore, OpenDisputes, OpeningLook } from "./opening-look";
import { HeldByTheProvider } from "./opening-processor";
import {
  alreadyAdded,
  lineNow,
  linesOf,
  packageOf,
  sameAnswers,
  sameKind,
  sameLines,
  samePackage,
} from "./opening-merge";
import { SavedVersions, StillMissing } from "./opening-missing";
import { accountTitle, balanceWords, fundNames } from "./opening-words";
import { useChange } from "./use-change";
import { ChartStatus, useChart } from "./use-chart";

import type {
  OpeningReview,
  OpeningReviewLine,
} from "@asym/api/admin/accounting/opening-answer";
import type {
  OpeningLine,
  OpeningPackage,
} from "@asym/api/admin/accounting/opening-package";
import type { OpeningChange, OpeningShown } from "./opening-api";
import type { ChangeRules } from "./use-change";

const RULES: ChangeRules<OpeningChange, OpeningShown> = {
  send: saveOpening,
  latest: (queryClient) =>
    queryClient.getQueryData<OpeningShown | null>(OPENING_QUERY_KEY) ?? null,
  fateOf: ({ change }, { review, preparation }) => {
    const later = review.preparation - change.expectedPreparation;

    if (later <= 0) {
      return "unknown";
    }

    if (later > 1) {
      return "later";
    }

    return review.attested === change.attested &&
      samePackage(packageOf(review), change.answers.openingPackage) &&
      sameAnswers(preparation.answers, change.answers)
      ? "stored"
      : "overtaken";
  },
  titlesOf: ({ attested }) =>
    attested
      ? {
          refused: "Your statement wasn’t saved",
          lost: "Statement not confirmed",
          saved: "Your statement was saved",
        }
      : {
          refused: "Your change wasn’t saved",
          lost: "Your change isn’t confirmed",
          saved: "Your change was saved",
        },
  overtaken: BOOKS_OVERTAKEN,
  editable:
    "That was your earlier version. What you changed since then isn’t saved yet. If you were adding a line, change the one that is in the list now, or you’ll have two.",
  staysOpen: true,
};

type Part = "answers" | "old_books" | "lines" | "statement";

type Editing = { opened: OpeningShown } & (
  | { kind: "answers" | "import" | "add" }
  | { kind: "line" | "remove"; line: number }
);

type Starting =
  | { kind: "answers" | "import" | "add" }
  | { kind: "line" | "remove"; line: number };

const partOf = ({ kind }: Editing): Part =>
  kind === "answers" ? "answers" : "lines";

function LineNow({
  line,
  review,
  title = "It",
}: {
  line: OpeningReviewLine;
  review: OpeningReview;
  title?: string;
}) {
  return (
    <div className="flex flex-col wrap-anywhere">
      <p>
        {title} now says: {accountTitle(line)},{" "}
        {line.fundId === null ? "no fund yet" : fundNames(review)(line.fundId)},{" "}
        {line.balance === null ? "no amount yet" : balanceWords(line.balance)}.
      </p>
      <Facts line={line} files={review.files} />
    </div>
  );
}

function LineGone({
  opened,
  review,
  line,
  adds,
}: {
  opened: OpeningReview;
  review: OpeningReview;
  line: number;
  adds: boolean;
}) {
  const others = sameKind(opened, review, line);

  const whatStands =
    others.length > 0
      ? "These lines now stand for the same account and fund."
      : "No line stands for the same account and fund now.";

  const beside = others.length > 0 ? " beside them" : "";

  return (
    <>
      <p>This line isn’t here any more, or it says something else now.</p>
      <p>
        {adds
          ? `${whatStands} If you save yours, it is added as a new line${beside}.`
          : whatStands}
      </p>
      {others.map((other) => (
        <LineNow
          key={other.line}
          line={other}
          review={review}
          title={`Line ${other.line}`}
        />
      ))}
    </>
  );
}

function clashOf(
  editing: Editing | null,
  { review, preparation }: OpeningShown,
) {
  if (editing === null) {
    return null;
  }

  const { opened } = editing;

  if (editing.kind === "line" || editing.kind === "remove") {
    const { place, instead } = lineNow(opened.review, review, editing.line);
    const line = instead === null ? undefined : review.lines[instead - 1];

    if (place !== null) {
      return null;
    }

    return line ? (
      <LineNow line={line} review={review} />
    ) : (
      <LineGone
        opened={opened.review}
        review={review}
        line={editing.line}
        adds={editing.kind === "line"}
      />
    );
  }

  if (editing.kind === "answers") {
    const changed = changedAnswers(opened.preparation, preparation);

    return changed.length > 0 ? (
      <>
        <p>These answers changed. They now say:</p>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {changed.map(([term, words]) => (
            <li key={term}>
              {term}: {words}
            </li>
          ))}
        </ul>
      </>
    ) : null;
  }

  return null;
}

const downloadLines = (review: OpeningReview) =>
  downloadCSV(
    openingFileOf(linesOf(review), {
      funds: review.fundChoices,
      files: review.files,
    }),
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

const LONG_BUTTONS =
  "flex flex-wrap gap-2 *:h-auto *:min-h-9 *:max-w-full *:whitespace-normal";

type OpeningProps = Omit<
  ComponentProps<typeof Decisions>,
  "canApprove" | "children"
> & { children?: ReactNode };

function OpeningContent({
  shown,
  canManage,
  decisions,
  children,
}: {
  shown: OpeningShown;
  canManage: boolean;
  decisions: OpeningProps | null;
  children?: ReactNode;
}) {
  const { books, preparation, review } = shown;
  const deciding = decisions?.deciding ?? null;
  const { answers } = preparation;
  const id = useId();
  const reading = useChart();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [savedAt, setSavedAt] = useState<Part>("lines");
  const [oldBooksSaved, setOldBooksSaved] = useState(0);
  const [focusOn, setFocusOn] = useState("");
  const linesId = `${id}-lines`;
  const place = useMemo(() => headingAt(focusOn, linesId), [focusOn, linesId]);
  const between = useBetween(`${id}-between`, review);

  const queryClient = useQueryClient();
  const [closed, setClosed] = useState(0);
  const landed = useRef(0);

  const land = useEffectEvent((save: number, seen: OpeningShown) => {
    if (save === landed.current || seen !== RULES.latest(queryClient)) {
      return;
    }

    const { activeElement, body } = document;
    landed.current = save;

    if (activeElement === body || activeElement?.id === linesId) {
      place.current?.focus();
    }
  });

  useEffect(() => {
    land(closed, shown);
  }, [closed, shown]);

  const close = () => {
    if (editing !== null && partOf(editing) === savedAt) {
      setEditing(null);
      between.forget();
    }

    if (savedAt === "old_books") {
      setOldBooksSaved((count) => count + 1);
    }

    setClosed((count) => count + 1);
  };

  const { sending, problem, saved, reset } = useChange(
    RULES,
    shown,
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
  const lines = linesOf(review);
  const kinds = reading.chart?.kinds ?? null;
  const full = lines.length >= OPENING_LINE_LIMIT;
  const mayEdit = canManage && decisions !== null && deciding === null;

  const edit = (next: Starting) => {
    reset();
    between.forget();
    setEditing({ ...next, opened: shown });
  };

  const leave = () => {
    reset();
    between.forget();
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

  const saveLines = (next: readonly OpeningLine[], focus = linesId) =>
    sendPackage("lines", focus, { lines: [...next] });

  const problemAt = (part: Part) => (savedAt === part ? problem : null);
  const clash = clashOf(editing, shown);

  const notice = (action?: ReactNode, agreeing?: string) =>
    editing === null ? null : (
      <Between
        id={`${id}-between`}
        review={review}
        opened={editing.opened.review.preparation}
        says={clash ?? between.asked}
        pending={sending.pending}
        onAgree={between.agree}
        hint="To leave it like that, cancel."
        agreeing={agreeing}
      >
        {action}
      </Between>
    );

  const adding = (more: readonly OpeningLine[]) => {
    const twice =
      editing === null ? 0 : alreadyAdded(editing.opened.review, review, more);

    return twice > 0 ? (
      <p>
        {counted(
          twice,
          "line that says the same is",
          "lines that say the same are",
        )}{" "}
        here already. Save yours only if both belong here.
      </p>
    ) : null;
  };

  const importing = (next: readonly OpeningLine[], way: "replace" | "add") => {
    const changed =
      editing !== null && !sameLines(editing.opened.review, review) ? (
        <p>
          The lines changed. There are {counted(lines.length, "line")} now, and
          yours would take their place.
        </p>
      ) : null;

    if (!between.holds(way === "add" ? adding(next) : changed)) {
      saveLines(way === "add" ? [...lines, ...next] : next);
    }
  };

  const lineEditor = () => {
    if (
      !mayEdit ||
      editing === null ||
      !("line" in editing) ||
      kinds === null
    ) {
      return null;
    }

    const before = linesOf(editing.opened.review)[editing.line - 1] ?? null;

    const { place: now, instead } = lineNow(
      editing.opened.review,
      review,
      editing.line,
    );

    const target = now ?? instead;

    const remove = () => {
      if (!sending.pending && !between.holds(clash)) {
        saveLines(lines.filter((_line, index) => index + 1 !== target));
      }
    };

    const editor =
      editing.kind === "remove" ? (
        <div className="flex flex-col gap-2">
          <p>Remove line {target ?? editing.line} from the opening?</p>
          {problemAt("lines")}
          {notice(
            target === null ? (
              <p>There is nothing left to remove here.</p>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={sending.pending}
                focusableWhenDisabled
                onClick={() => {
                  between.agree();
                  remove();
                }}
              >
                Remove it anyway
              </Button>
            ),
          )}
          <div className="flex flex-wrap gap-2">
            {target === null ? null : (
              <Button
                variant="destructive"
                size="sm"
                autoFocus
                disabled={sending.pending}
                focusableWhenDisabled
                onClick={remove}
              >
                {sending.pending ? "Removing…" : "Remove line"}
              </Button>
            )}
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
      ) : (
        <OpeningLineForm
          title={
            target === null ? "Your changed line" : `Change line ${target}`
          }
          line={before}
          review={review}
          chart={answers.chart}
          kinds={kinds}
          pending={sending.pending}
          onSave={(next) => {
            if (!between.holds(clash)) {
              saveLines(
                target === null
                  ? [...lines, next]
                  : lines.map((one, index) =>
                      index + 1 === target ? next : one,
                    ),
                lineId(id, target ?? lines.length + 1),
              );
            }
          }}
          onCancel={leave}
        >
          {problemAt("lines")}
          {notice(null, target === null ? "Add mine as a new line" : undefined)}
        </OpeningLineForm>
      );

    return { line: now, fundId: before?.fundId ?? null, editor };
  };

  if (mayEdit && editing?.kind === "answers" && kinds !== null) {
    return (
      <section
        aria-labelledby={`${id}-answers`}
        className="flex flex-col gap-6"
        onChangeCapture={noteTyping}
      >
        <h3
          id={`${id}-answers`}
          tabIndex={-1}
          className="text-sm font-medium outline-none"
        >
          Change your answers
        </h3>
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
            if (next.action !== "prepare" || between.holds(clash)) {
              return;
            }

            send("answers", `${id}-prepared`, {
              answers: {
                ...next.body.answers,
                openingPackage: packageOf(review),
              },
              attestationSha256: next.body.attestationSha256,
            });
          }}
          onCancel={leave}
        >
          {problemAt("answers")}
          {notice()}
        </BooksForm>
      </section>
    );
  }

  const waits = preparation.waitingFor.filter(
    (reason) =>
      reason !== "package_unfinished" && reason !== "attestation_missing",
  );

  return (
    <div className="flex flex-col gap-8" onChangeCapture={noteTyping}>
      {deciding === null ? children : null}
      {saved}
      {decisions ? (
        <>
          <StillMissing
            id={id}
            review={review}
            waits={waits}
            canManage={canManage}
          />
          <WaitingFor reasons={waits} />
        </>
      ) : null}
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
              focusField(`${id}-answers`);
            }}
          >
            Change these answers
          </Button>
        ) : null}
      </div>
      {review.outsideBooks === "exist" ? (
        <OldBooks
          key={oldBooksSaved}
          id={id}
          review={review}
          canManage={mayEdit}
          pending={sending.pending}
          waits={editing !== null}
          onSave={(oldBooksAfterOpening) =>
            sendPackage("old_books", `${id}-old-books`, {
              oldBooksAfterOpening,
            })
          }
        >
          {problemAt("old_books")}
        </OldBooks>
      ) : null}
      <OpeningFiles review={review} canManage={canManage} canAdd={mayEdit} />
      <section
        aria-labelledby={linesId}
        className="flex flex-col gap-4 text-sm"
      >
        <div className="flex flex-col gap-1">
          <h3 id={linesId} tabIndex={-1} className="font-medium outline-none">
            Balances on <Day on={answers.openingDate} />
          </h3>
          {decisions ? (
            <p className="text-muted-foreground">
              Debits and credits must be equal within each fund. Income and
              expenses start at zero. Asym never adds a line to make them equal.
            </p>
          ) : null}
        </div>
        {editing === null ? problemAt("lines") : null}
        {lines.length === 0 ? <p>No balances yet.</p> : null}
        <OpeningLines
          id={id}
          review={review}
          edited={lineEditor()}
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
            fundId={editing.opened.review.lines.at(-1)?.fundId ?? undefined}
            review={review}
            chart={answers.chart}
            kinds={kinds}
            pending={sending.pending}
            onSave={(next) => {
              if (!between.holds(adding([next]))) {
                saveLines([...lines, next], lineId(id, lines.length + 1));
              }
            }}
            onCancel={leave}
          >
            {problemAt("lines")}
            {notice()}
          </OpeningLineForm>
        ) : null}
        {mayEdit && editing?.kind === "import" ? (
          <OpeningImport
            review={review}
            pending={sending.pending}
            onSave={importing}
            onCancel={leave}
          >
            {problemAt("lines")}
            {notice()}
          </OpeningImport>
        ) : null}
        {mayEdit && editing === null && kinds !== null ? (
          <div className={LONG_BUTTONS}>
            {full ? (
              <p>{BOOKS_REFUSED.package_too_long}</p>
            ) : (
              <Button
                variant="outline"
                onClick={() => {
                  setFocusOn(linesId);
                  edit({ kind: "add" });
                }}
              >
                Add a line
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                setFocusOn(linesId);
                edit({ kind: "import" });
              }}
            >
              Bring lines from a spreadsheet
            </Button>
          </div>
        ) : null}
        {mayEdit ? (
          <div className={LONG_BUTTONS}>
            <Button variant="ghost" onClick={() => downloadLines(review)}>
              {lines.length > 0
                ? "Download these lines as a spreadsheet"
                : "Download an empty spreadsheet"}
            </Button>
          </div>
        ) : null}
      </section>
      <OpeningLook review={review} nameOf={nameOf} />
      <OpenDisputes id={id} review={review} nameOf={nameOf} />
      <HeldByTheProvider review={review} chart={answers.chart} />
      <GiftsBefore review={review} nameOf={nameOf} />
      <PreparedChart entries={answers.chart} reading={reading} />
      {decisions ? <Limits /> : null}
      {mayEdit &&
      editing === null &&
      review.findings.length === 0 &&
      !review.attested ? (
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
      {editing === null && decisions ? (
        <Decisions
          {...decisions}
          preparation={preparation}
          canApprove={
            reading.chart !== null &&
            decisions.preparation.preparation === review.preparation
          }
        >
          {children}
        </Decisions>
      ) : null}
    </div>
  );
}

function OpeningAnswer({
  answer: { isError, refetch },
  meanwhile,
  children,
}: {
  answer: Pick<UseQueryResult, "isError" | "refetch">;
  meanwhile?: ReactNode;
  children: ReactNode;
}) {
  const waiting = children === null;

  return (
    <div className="flex flex-col gap-6">
      {isError ? (
        <Alert variant={waiting ? "destructive" : "warning"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {waiting
              ? "The balances couldn’t load"
              : "These may be out of date"}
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
      {waiting ? meanwhile : children}
      {waiting && !isError ? (
        <div role="status" aria-label="Loading the opening balances">
          <Skeleton className="h-40 rounded-lg" />
        </div>
      ) : null}
    </div>
  );
}

export function Opening({ children, ...decisions }: OpeningProps) {
  const answer = useQuery({
    queryKey: OPENING_QUERY_KEY,
    queryFn: ({ client, signal }) => loadOpening(client, signal),
    retry: false,
  });

  return (
    <OpeningAnswer answer={answer} meanwhile={children}>
      {answer.data ? (
        <OpeningContent
          shown={answer.data}
          canManage={decisions.canManage}
          decisions={decisions}
        >
          {children}
        </OpeningContent>
      ) : null}
    </OpeningAnswer>
  );
}

export function OpenedWith({
  books,
  preparation,
  canManage,
}: Pick<OpeningProps, "books" | "preparation" | "canManage">) {
  const answer = useQuery({
    queryKey: [
      ...OPENING_QUERY_KEY,
      books.legalEntityId,
      preparation.preparation,
    ],
    queryFn: ({ signal }) =>
      loadOpeningReview(books.legalEntityId, preparation.preparation, signal),
    retry: false,
  });

  return (
    <OpeningAnswer answer={answer}>
      {answer.data ? (
        <OpeningContent
          shown={{ books, preparation, review: answer.data }}
          canManage={canManage}
          decisions={null}
        />
      ) : null}
    </OpeningAnswer>
  );
}
