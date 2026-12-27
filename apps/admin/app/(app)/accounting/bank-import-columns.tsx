"use client";

import type {
  BankFileColumns,
  BankFileLayout,
} from "@asym/api/admin/accounting/bank-answer";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";

import { useId } from "react";

import { RadioQuestion } from "./books-form";
import {
  AMOUNT_KINDS,
  COLUMN_OUT,
  DATE_ORDERS,
  DECIMAL_MARKS,
  DIRECTION_WORDS,
  HEADER_FIELD,
  LAYOUT_FIELD,
  LETTERS,
  NO_COLUMN,
  SEPARATORS,
  SIGNED_OUT,
  STATUS_KINDS,
  STATUS_WORDS,
  columnChoices,
  columnName,
  wordId,
  wordsIn,
} from "./bank-reading-words";
import { ChoiceField } from "./choice-field";

import type { ColumnField, ReadingDraft } from "./bank-reading-words";
import type { Choice } from "./choice-field";

type ProblemOf = (id: string) => string | undefined;

const HEADER_ROWS = 10;

export function LayoutFields({
  id,
  layout,
  file,
  askLetters,
  onChange,
}: {
  id: string;
  layout: Partial<BankFileLayout>;
  file: BankFileColumns | null;
  askLetters: boolean;
  onChange: (layout: Partial<BankFileLayout>) => void;
}) {
  const now = file?.layout ?? layout;

  const separator = SEPARATORS.find((one) => one.value === now.separator);

  const rows: Choice[] = file
    ? file.firstRows.map(({ row, cells }) => ({
        value: String(row),
        label: `Row ${row}: ${cells.filter(Boolean).slice(0, 3).join(" · ")}`,
      }))
    : Array.from({ length: HEADER_ROWS }, (_, index) => ({
        value: String(index + 1),
        label: `Row ${index + 1}`,
      }));

  return (
    <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
      <ChoiceField
        id={`${id}-${LAYOUT_FIELD}`}
        label="What stands between the columns?"
        placeholder="Choose an answer"
        choices={SEPARATORS}
        value={separator?.value ?? ""}
        onChange={(value) => {
          const chosen = ([",", ";", "\t"] as const).find(
            (one) => one === value,
          );

          onChange({ ...now, separator: chosen });
        }}
      />
      <ChoiceField
        id={`${id}-${HEADER_FIELD}`}
        label="Which row holds the column names?"
        choices={[{ value: "0", label: "None of them" }, ...rows]}
        value={String(now.headerRow ?? 1)}
        onChange={(value) => onChange({ ...now, headerRow: Number(value) })}
      />
      {askLetters || now.encoding ? (
        <ChoiceField
          id={`${id}-letters`}
          label="How are its letters stored?"
          choices={LETTERS}
          value={now.encoding ?? "utf-8"}
          onChange={(value) => {
            const { encoding: _, ...rest } = now;

            onChange(
              value === "windows-1252" ? { ...rest, encoding: value } : rest,
            );
          }}
        />
      ) : null}
    </div>
  );
}

export function FirstRows({ file }: { file: BankFileColumns }) {
  const columns = file.columns.map(({ column }) => column);

  const captionId = useId();

  return (
    <ScrollArea
      className="[&_[data-slot=table-container]]:overflow-visible"
      scrollbars="horizontal"
      viewportProps={{ role: "region", "aria-labelledby": captionId }}
    >
      <Table>
        <TableCaption id={captionId} className="sr-only">
          The first rows of the file, as they are
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Row</TableHead>
            {columns.map((column) => (
              <TableHead key={column}>{columnName(file, column)}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {file.firstRows.map(({ row, cells }) => (
            <TableRow key={row}>
              <TableHead scope="row">{row}</TableHead>
              {columns.map((column) => (
                <TableCell key={column}>
                  <div className="max-w-60 truncate">{cells[column - 1]}</div>
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ScrollArea>
  );
}

function WordFields({
  id,
  field,
  file,
  draft,
  choices,
  problemOf,
  onChange,
}: {
  id: string;
  field: "wordsColumn" | "statusColumn";
  file: BankFileColumns;
  draft: ReadingDraft;
  choices: readonly Choice[];
  problemOf: ProblemOf;
  onChange: (change: Partial<ReadingDraft>) => void;
}) {
  const words = wordsIn(file, draft[field]);
  const target = field === "wordsColumn" ? "directionWords" : "statusWords";

  return words ? (
    <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
      {words.map((word, index) => (
        <ChoiceField
          key={word}
          id={`${id}-${wordId(field, index)}`}
          label={
            word === ""
              ? "Blank: what does an empty cell mean?"
              : `What does “${word}” mean?`
          }
          placeholder="Choose an answer"
          choices={choices}
          value={draft[target][word] ?? ""}
          onChange={(value) =>
            onChange({ [target]: { ...draft[target], [word]: value } })
          }
          problem={problemOf(`${id}-${wordId(field, index)}`)}
        />
      ))}
    </div>
  ) : null;
}

export function ColumnFields({
  id,
  file,
  draft,
  problemOf,
  onChange,
}: {
  id: string;
  file: BankFileColumns;
  draft: ReadingDraft;
  problemOf: ProblemOf;
  onChange: (change: Partial<ReadingDraft>) => void;
}) {
  const columns = columnChoices(file);

  const optional: Choice[] = [
    { value: NO_COLUMN, label: "Not in this file" },
    ...columns,
  ];

  const column = (
    field: ColumnField,
    label: string,
    { required = true } = {},
  ) => (
    <ChoiceField
      id={`${id}-${field}`}
      label={label}
      placeholder="Choose a column"
      choices={required ? columns : optional}
      value={draft[field] || (required ? "" : NO_COLUMN)}
      onChange={(value) => onChange({ [field]: value })}
      problem={problemOf(`${id}-${field}`)}
    />
  );

  const answer = (
    field: "amountKind" | "moneyOut" | "statusKind",
    question: string,
    options: readonly { value: string; title: string }[],
    description?: string,
  ) => (
    <RadioQuestion
      id={`${id}-${field}`}
      question={question}
      description={description}
      options={options}
      value={draft[field] || undefined}
      onChange={(value) => onChange({ [field]: value })}
      problem={problemOf(`${id}-${field}`)}
    />
  );

  const { amountKind, statusKind } = draft;

  return (
    <>
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
        {column("dateColumn", "Date")}
        <ChoiceField
          id={`${id}-dateOrder`}
          label="How are its dates written?"
          placeholder="Choose an answer"
          choices={DATE_ORDERS}
          value={draft.dateOrder}
          onChange={(value) =>
            onChange({
              dateOrder:
                (["mdy", "dmy", "ymd"] as const).find((one) => one === value) ??
                "",
            })
          }
          problem={problemOf(`${id}-dateOrder`)}
        />
        {column("descriptionColumn", "Description", { required: false })}
        {column("referenceColumn", "The bank’s own reference", {
          required: false,
        })}
      </div>
      {answer("amountKind", "How does the file show amounts?", AMOUNT_KINDS)}
      {amountKind === "" ? null : (
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
          {amountKind === "two_columns" ? (
            <>
              {column("moneyInColumn", "Money in")}
              {column("moneyOutColumn", "Money out")}
            </>
          ) : (
            column("amountColumn", "Amount")
          )}
          {amountKind === "words"
            ? column("wordsColumn", "Which column says in or out?")
            : null}
        </div>
      )}
      {amountKind === "words" ? (
        <WordFields
          id={id}
          field="wordsColumn"
          file={file}
          draft={draft}
          choices={DIRECTION_WORDS}
          problemOf={problemOf}
          onChange={onChange}
        />
      ) : null}
      {amountKind === "signed"
        ? answer("moneyOut", "How does it show money out?", SIGNED_OUT)
        : null}
      {amountKind === "two_columns"
        ? answer(
            "moneyOut",
            "How are amounts written in the money out column?",
            COLUMN_OUT,
          )
        : null}
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
        <ChoiceField
          id={`${id}-decimalMark`}
          label="What marks the decimals?"
          placeholder="Choose an answer"
          choices={DECIMAL_MARKS}
          value={draft.decimalMark}
          onChange={(value) =>
            onChange({
              decimalMark:
                ([".", ","] as const).find((one) => one === value) ?? "",
            })
          }
          problem={problemOf(`${id}-decimalMark`)}
        />
      </div>
      {answer(
        "statusKind",
        "Does the file mark pending rows?",
        STATUS_KINDS,
        "A pending row is shown, but it can’t confirm a match.",
      )}
      {statusKind === "words" ? (
        <>
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
            {column("statusColumn", "Which column says it?")}
          </div>
          <WordFields
            id={id}
            field="statusColumn"
            file={file}
            draft={draft}
            choices={STATUS_WORDS}
            problemOf={problemOf}
            onChange={onChange}
          />
        </>
      ) : null}
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
        {column("accountColumn", "Account number", { required: false })}
        {column("currencyColumn", "Currency", { required: false })}
      </div>
    </>
  );
}
