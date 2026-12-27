"use client";

import {
  BANK_FILE_PROBLEMS,
  BANK_REFUSED,
  rowHereTwiceWords,
} from "@asym/api/admin/accounting/bank-answer";
import type {
  BankAccount,
  BankCheckAnswer,
  BankColumnsAnswer,
  BankFileColumns,
  BankFileLayout,
  BankFileProblem,
  BankStatement,
} from "@asym/api/admin/accounting/bank-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useMutation } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { isNotAllowed } from "./accounting-api";
import {
  checkStatement,
  isFileMissing,
  readStatementColumns,
  uploadStatement,
} from "./bank-api";
import type { StatementAsked } from "./bank-api";
import { useProblems } from "./bank-forms";
import { ColumnFields, FirstRows, LayoutFields } from "./bank-import-columns";
import { StatementLook } from "./bank-import-look";
import {
  EMPTY_DRAFT,
  draftProblems,
  readingOf,
  rowProblemsShown,
} from "./bank-reading-words";
import type { ReadingDraft } from "./bank-reading-words";
import { FILES_NOT_SCANNED, accountName, counted } from "./bank-words";
import { ProblemSummary, focusSoon } from "./books-form";
import type { ShownProblem } from "./books-form";
import { NOT_ALLOWED } from "./books-words";
import { ChoiceField } from "./choice-field";
import { Day, useDayName } from "./moment";
import type { useBankChange } from "./use-bank";

type Look = Extract<BankCheckAnswer, { state: "ready" }>;

interface Looked {
  key: string;
  asked: StatementAsked;
  answer: Look;
}

interface Uploaded {
  file: File;
  fileId: string;
}

const focusOnShow = (heading: HTMLHeadingElement | null) => heading?.focus();

function StepProblem({ title, error }: { title: string; error: Error }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        {isNotAllowed(error) ? NOT_ALLOWED : error.message}
      </AlertDescription>
    </Alert>
  );
}

function FileField({
  id,
  chosen,
  problem,
  onChoose,
}: {
  id: string;
  chosen: File | null;
  problem: string | undefined;
  onChoose: (file: File | null) => void;
}) {
  return (
    <Field data-invalid={problem !== undefined}>
      <FieldLabel htmlFor={id}>File from your bank</FieldLabel>
      <Input
        id={id}
        type="file"
        accept=".csv,text/csv"
        aria-invalid={problem !== undefined}
        aria-describedby={[
          `${id}-description`,
          ...(chosen ? [`${id}-chosen`] : []),
          ...(problem ? [`${id}-problem`] : []),
        ].join(" ")}
        onClick={(event) => {
          event.currentTarget.value = "";
        }}
        onChange={(event) => onChoose(event.target.files?.[0] ?? null)}
      />
      <FieldDescription id={`${id}-description`}>
        A CSV export of your statement. Asym keeps the file; only people who may
        import statements can open it. {FILES_NOT_SCANNED}
      </FieldDescription>
      {chosen ? (
        <p id={`${id}-chosen`} className="text-sm wrap-anywhere">
          Chosen: {chosen.name}
        </p>
      ) : null}
      {problem ? (
        <FieldError id={`${id}-problem`} role={undefined}>
          {problem}
        </FieldError>
      ) : null}
    </Field>
  );
}

const isSameFile = (one: File | null, other: File | null) =>
  one?.name === other?.name &&
  one?.size === other?.size &&
  one?.lastModified === other?.lastModified;

function useStatementFile(legalEntityId: string) {
  const uploaded = useRef<Uploaded | null>(null);
  const [fileId, setFileId] = useState<string | null>(null);
  const [columns, setColumns] = useState<BankFileColumns | null>(null);
  const [unread, setUnread] = useState<BankFileProblem | null>(null);
  const [layout, setLayout] = useState<Partial<BankFileLayout>>({});
  const turn = useRef(0);

  const forget = () => {
    uploaded.current = null;
    turn.current += 1;
    setFileId(null);
    setColumns(null);
    setUnread(null);
  };

  const show = (answer: BankColumnsAnswer) => {
    if (answer.state === "read") {
      setColumns(answer.file);
      setLayout(answer.file.layout);
      setUnread(null);
    } else {
      setColumns(null);
      setUnread(answer.problem);
    }
  };

  const read = useMutation({
    mutationFn: async (asked: {
      file: File;
      layout: Partial<BankFileLayout>;
      turn: number;
    }) => {
      if (uploaded.current?.file !== asked.file) {
        uploaded.current = {
          file: asked.file,
          fileId: await uploadStatement(asked.file),
        };
      }

      const { fileId: id } = uploaded.current;

      return {
        id,
        answer: await readStatementColumns({
          legalEntityId,
          fileId: id,
          layout: asked.layout,
        }),
      };
    },
    onSuccess: ({ id, answer }, asked) => {
      if (asked.turn === turn.current) {
        setFileId(id);
        show(answer);
      }
    },
    onError: (error, asked) => {
      if (asked.turn === turn.current && isFileMissing(error)) {
        forget();
      }
    },
  });

  return {
    fileId,
    columns,
    unread,
    layout,
    pending: read.isPending,
    error: read.error,
    forget: (kept: Partial<BankFileLayout> = {}) => {
      forget();
      setLayout(kept);
      read.reset();
    },
    read: (file: File, asked: Partial<BankFileLayout>) => {
      turn.current += 1;
      setLayout(asked);
      read.mutate({ file, layout: asked, turn: turn.current });
    },
  };
}

function StepButtons({
  pending,
  children,
  onCancel,
}: {
  pending: boolean;
  children: ReactNode;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2 *:h-auto *:min-h-9 *:max-w-full *:whitespace-normal">
      {children}
      <Button
        type="button"
        variant="ghost"
        disabled={pending}
        onClick={onCancel}
      >
        Cancel
      </Button>
    </div>
  );
}

function ColumnsStep({
  id,
  file,
  pending,
  rowProblems,
  problem,
  layoutFields,
  onDraft,
  draft,
  onLook,
  buttons,
}: {
  id: string;
  file: BankFileColumns;
  pending: boolean;
  rowProblems: ReactNode;
  problem: ReactNode;
  layoutFields: ReactNode;
  draft: ReadingDraft;
  onDraft: (change: Partial<ReadingDraft>) => void;
  onLook: () => void;
  buttons: ReactNode;
}) {
  const problems = useProblems(
    draftProblems(file, draft).map(({ field, message }) => ({
      id: `${id}-${field}`,
      message,
    })),
  );

  const missing = problems.list("Some answers are missing");

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!pending && problems.check()) {
      onLook();
    }
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-columns`}
      className="flex flex-col gap-4"
    >
      {missing ?? rowProblems}
      {layoutFields}
      <p role="status" className="text-sm text-muted-foreground">
        {pending ? "Reading…" : `${counted(file.rowCount)} read.`}
      </p>
      <FirstRows file={file} />
      <ColumnFields
        id={id}
        file={file}
        draft={draft}
        problemOf={problems.problemOf}
        onChange={onDraft}
      />
      {missing ? null : problem}
      {buttons}
    </form>
  );
}

export function StatementImport({
  legalEntityId,
  accounts,
  replaces,
  change,
  onCancel,
}: {
  legalEntityId: string;
  accounts: readonly BankAccount[];
  replaces: BankStatement | null;
  change: ReturnType<typeof useBankChange>;
  onCancel: () => void;
}) {
  const id = useId();
  const dayName = useDayName();
  const [only, ...others] = accounts;
  const rowSummary = useRef<HTMLDivElement>(null);
  const lookButton = useRef<HTMLButtonElement>(null);

  const [accountId, setAccountId] = useState(
    replaces?.bankAccountId ??
      (others.length === 0 ? only?.bankAccountId : undefined) ??
      "",
  );

  const [chosen, setChosen] = useState<File | null>(null);
  const [step, setStep] = useState<"file" | "columns">("file");
  const [draft, setDraft] = useState<ReadingDraft>(EMPTY_DRAFT);
  const [looked, setLooked] = useState<Looked | null>(null);
  const [wrongRows, setWrongRows] = useState<readonly ShownProblem[]>([]);
  const [gone, setGone] = useState(false);
  const [contradicted, setContradicted] = useState(false);
  const [returned, setReturned] = useState(0);
  const source = useStatementFile(legalEntityId);
  const account = accounts.find((one) => one.bankAccountId === accountId);

  const problems = useProblems([
    {
      id: `${id}-account`,
      message: account ? undefined : "Choose a bank account.",
    },
    {
      id: `${id}-file`,
      message: chosen ? undefined : "Choose the file from your bank.",
    },
  ]);

  useEffect(() => {
    if (returned > 0) {
      document.querySelector<HTMLElement>(`[id="${id}-file"]`)?.focus();
    }
  }, [id, returned]);

  useEffect(() => {
    if (wrongRows.length > 0) {
      rowSummary.current?.focus();
    }
  }, [wrongRows]);

  const lookTurn = useRef(0);

  const look = useMutation({
    mutationFn: ({ asked }: { asked: StatementAsked; turn: number }) =>
      checkStatement(asked),
    onSuccess: (answer, { asked, turn }) => {
      if (turn !== lookTurn.current) {
        return;
      }

      setLooked(null);

      if (answer.state === "ready") {
        setLooked({ key: crypto.randomUUID(), asked, answer });
      } else if (answer.state === "problems" && source.columns) {
        setWrongRows(
          rowProblemsShown(id, source.columns, asked.reading, answer.problems),
        );
      }
    },
    onError: (error, { turn }) => {
      if (turn === lookTurn.current && isFileMissing(error)) {
        source.forget(source.layout);
        setGone(true);
        toFile();
      }
    },
  });

  const dropLook = () => {
    lookTurn.current += 1;
    look.reset();
    setWrongRows([]);
    setContradicted(false);
  };

  const lookAt = (asked: StatementAsked) => {
    dropLook();
    change.reset();
    look.mutate({ asked, turn: lookTurn.current });
  };

  const toFile = () => {
    dropLook();
    setLooked(null);
    setStep("file");
    setReturned((times) => times + 1);
  };

  const read = (layout: Partial<BankFileLayout>) => {
    if (!chosen) {
      return;
    }

    if (layout.separator !== source.layout.separator) {
      setDraft(EMPTY_DRAFT);
    }

    dropLook();
    source.read(chosen, layout);
  };

  const askedNow = (): StatementAsked | null => {
    const reading = source.columns && readingOf(source.columns, draft);

    return reading && source.fileId && account
      ? {
          legalEntityId,
          bankAccountId: account.bankAccountId,
          fileId: source.fileId,
          reading,
          replacesStatementId: replaces?.statementId ?? null,
        }
      : null;
  };

  const lookNow = () => {
    const asked = askedNow();

    if (asked) {
      lookAt(asked);
    } else {
      dropLook();
      setContradicted(true);
    }
  };

  const submitFile = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (source.pending || !problems.check()) {
      return;
    }

    setGone(false);
    setStep("columns");

    if (source.fileId === null || source.columns === null) {
      read(source.layout);
    }
  };

  const { sending } = change;
  const missing = problems.list("Some answers are missing");
  const busy = source.pending || look.isPending || sending.pending;

  const lookProblem = () => {
    if (contradicted) {
      return (
        <StepProblem
          title="The file wasn’t checked"
          error={
            new Error(
              "Two of your answers contradict each other. Check that each word has one meaning and that no column is chosen twice.",
            )
          }
        />
      );
    }

    if (look.error && !isFileMissing(look.error)) {
      return <StepProblem title="The file wasn’t checked" error={look.error} />;
    }

    if (look.data?.state === "already_imported") {
      return (
        <StepProblem
          title="Already imported"
          error={
            new Error(
              "This file is in your list of statements. Choose another file, or replace that statement.",
            )
          }
        />
      );
    }

    if (look.data?.state === "row_here_twice") {
      return (
        <StepProblem
          title="One row is here twice"
          error={new Error(rowHereTwiceWords(look.data, dayName))}
        />
      );
    }

    return look.data?.state === "unreadable" ? (
      <StepProblem
        title="This file can’t be read"
        error={new Error(BANK_FILE_PROBLEMS[look.data.problem])}
      />
    ) : null;
  };

  const layoutFields = (
    <LayoutFields
      id={id}
      layout={source.layout}
      file={source.columns}
      askLetters={source.unread === "encoding_unknown"}
      onChange={read}
    />
  );

  const otherFile = (
    <Button type="button" variant="outline" disabled={busy} onClick={toFile}>
      Choose another file
    </Button>
  );

  const columnsStep = () => {
    if (source.error) {
      return (
        <div className="flex flex-col gap-4">
          <StepProblem title="The file wasn’t read" error={source.error} />
          <StepButtons pending={busy} onCancel={onCancel}>
            <Button
              type="button"
              disabled={busy}
              focusableWhenDisabled
              onClick={() => read(source.layout)}
            >
              Try again
            </Button>
            {otherFile}
          </StepButtons>
        </div>
      );
    }

    if (source.unread) {
      return (
        <div className="flex flex-col gap-4">
          <StepProblem
            title="This file can’t be read yet"
            error={new Error(BANK_FILE_PROBLEMS[source.unread])}
          />
          {layoutFields}
          <StepButtons pending={busy} onCancel={onCancel}>
            {otherFile}
          </StepButtons>
        </div>
      );
    }

    return source.columns ? (
      <ColumnsStep
        id={id}
        file={source.columns}
        pending={busy}
        draft={draft}
        onDraft={(next) => {
          setDraft((now) => ({ ...now, ...next }));
          dropLook();
        }}
        rowProblems={
          wrongRows.length > 0 ? (
            <ProblemSummary
              ref={rowSummary}
              title="These rows can’t be read"
              problems={wrongRows}
            />
          ) : null
        }
        problem={looked ? null : lookProblem()}
        layoutFields={layoutFields}
        onLook={lookNow}
        buttons={
          <StepButtons pending={busy} onCancel={onCancel}>
            <Button
              ref={lookButton}
              type="submit"
              disabled={busy}
              focusableWhenDisabled
            >
              {look.isPending ? "Checking…" : "Look at what was read"}
            </Button>
            {otherFile}
          </StepButtons>
        }
      />
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        Reading the file…
      </p>
    );
  };

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={`${id}-title`} className="text-sm font-medium">
          {replaces ? "Replace a statement" : "Import a statement"}
        </h3>
        <p className="text-sm text-muted-foreground">
          {replaces ? (
            <>
              The new file takes the place of the statement of{" "}
              <Day on={replaces.firstDate} /> to <Day on={replaces.lastDate} />.
              Its rows stay visible as earlier rows.
            </>
          ) : (
            "Every row is imported, or none is."
          )}
        </p>
      </div>
      <div hidden={step !== "file"}>
        <form
          noValidate
          onSubmit={submitFile}
          aria-labelledby={`${id}-title`}
          className="flex flex-col gap-4"
        >
          {missing}
          {gone && !missing ? (
            <StepProblem
              title="Choose the file again"
              error={new Error(BANK_REFUSED.file_missing)}
            />
          ) : null}
          {replaces && account ? (
            <p className="text-sm wrap-anywhere">
              Bank account: {accountName(account)}
            </p>
          ) : (
            <ChoiceField
              id={`${id}-account`}
              label="Bank account"
              placeholder="Choose a bank account"
              choices={accounts.map((one) => ({
                value: one.bankAccountId,
                label: accountName(one),
              }))}
              value={accountId}
              onChange={(chosenId) => {
                setAccountId(chosenId);
                dropLook();
              }}
              problem={problems.problemOf(`${id}-account`)}
              autoFocus
            />
          )}
          <FileField
            id={`${id}-file`}
            chosen={chosen}
            problem={problems.problemOf(`${id}-file`)}
            onChoose={(file) => {
              source.forget(
                gone && isSameFile(file, chosen) ? source.layout : {},
              );
              setChosen(file);
              setGone(false);
              dropLook();
            }}
          />
          <StepButtons pending={busy} onCancel={onCancel}>
            <Button type="submit" disabled={busy} focusableWhenDisabled>
              Read the file
            </Button>
          </StepButtons>
        </form>
      </div>
      {step === "columns" ? (
        <div hidden={looked !== null}>
          <div className="flex flex-col gap-4">
            <h4
              id={`${id}-columns`}
              ref={focusOnShow}
              tabIndex={-1}
              className="text-sm font-medium outline-none"
            >
              Say what the columns hold
            </h4>
            {columnsStep()}
          </div>
        </div>
      ) : null}
      {looked && account ? (
        <StatementLook
          key={looked.key}
          account={account}
          replacing={replaces !== null}
          readBack={looked.answer.readBack}
          comparison={looked.answer.comparison}
          pending={busy}
          onImport={(acceptsChanges) =>
            sending.send({
              kind: "import",
              body: {
                ...looked.asked,
                comparisonSha256: looked.answer.comparison.comparisonSha256,
                acceptsChanges,
              },
            })
          }
          problem={
            <>
              {change.problem}
              {lookProblem()}
            </>
          }
          renderButtons={(submitLabel) => (
            <StepButtons pending={busy} onCancel={onCancel}>
              {change.lastTryRefused || look.isPending || look.isError ? (
                <Button
                  type="button"
                  disabled={busy}
                  focusableWhenDisabled
                  autoFocus
                  onClick={() => lookAt(looked.asked)}
                >
                  {look.isPending ? "Checking…" : "Check again"}
                </Button>
              ) : (
                <Button type="submit" disabled={busy} focusableWhenDisabled>
                  {sending.pending ? "Importing…" : submitLabel}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setLooked(null);
                  change.reset();
                  focusSoon(lookButton);
                }}
              >
                Change it
              </Button>
            </StepButtons>
          )}
        />
      ) : null}
    </section>
  );
}
