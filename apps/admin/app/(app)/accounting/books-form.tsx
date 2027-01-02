"use client";

import {
  BOOKS_REFUSED,
  booksAnswersSchema,
} from "@asym/api/admin/accounting/answer";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { AlertCircle } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ReactNode, Ref, SubmitEvent } from "react";

import {
  QUESTIONS,
  QUESTION_ORDER,
  openingDates,
  optionOf,
  stopOf as stopFor,
} from "./books-words";
import {
  ChartFields,
  chartOfDraft,
  chartProblems,
  completeChart,
  draftOf,
} from "./chart-fields";
import { LockedFields } from "./locked-fields";
import { Day } from "./moment";

import type { BooksChange } from "./accounting-api";
import type { Answers, Question } from "./books-words";
import type {
  AccountingBooks,
  BooksPreparation,
} from "@asym/api/admin/accounting/answer";
import type { AccountKind } from "@asym/api/admin/accounting/chart-answer";
import type { OpeningPackage } from "@asym/api/admin/accounting/opening-package";

type FieldName = Question | "firstMonth" | "openingDate" | "attested";

interface Problem {
  field: FieldName;
  message: string;
}

export interface ShownProblem {
  id: string;
  message: string;
}

const CHOOSE = "Choose an answer.";

const NO_BALANCES: OpeningPackage = { oldBooksAfterOpening: null, lines: [] };

const FIELD_NAMES: Record<FieldName, string> = {
  outsideBooks: QUESTIONS.outsideBooks.term,
  basis: QUESTIONS.basis.term,
  currency: QUESTIONS.currency.term,
  foreignItems: QUESTIONS.foreignItems.term,
  fieldOffices: QUESTIONS.fieldOffices.term,
  firstMonth: "Fiscal year",
  openingDate: "Opening date",
  attested: "Your statement",
};

export const focusSoon = (
  target: { current: HTMLElement | null },
  { onlyIfLost = false } = {},
) =>
  requestAnimationFrame(() => {
    if (!onlyIfLost || document.activeElement === document.body) {
      target.current?.focus();
    }
  });

export const focusField = (id: string) =>
  requestAnimationFrame(() =>
    document.querySelector<HTMLElement>(`[id="${id}"]`)?.focus(),
  );

export function FieldLink({ id, message }: ShownProblem) {
  return (
    <a
      href={`#${id}`}
      className="inline-block py-0.5 align-top underline underline-offset-4"
      onClick={(event) => {
        event.preventDefault();
        document.querySelector<HTMLElement>(`[id="${id}"]`)?.focus();
      }}
    >
      {message}
    </a>
  );
}

export function ProblemLinks({
  problems,
}: {
  problems: readonly ShownProblem[];
}) {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5">
      {problems.map(({ id, message }) => (
        <li key={`${id}-${message}`}>
          <FieldLink id={id} message={message} />
        </li>
      ))}
    </ul>
  );
}

export function ProblemSummary({
  ref,
  title,
  problems,
}: {
  ref: Ref<HTMLDivElement>;
  title: string;
  problems: readonly ShownProblem[];
}) {
  return (
    <Alert ref={ref} tabIndex={-1} variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <ProblemLinks problems={problems} />
      </AlertDescription>
    </Alert>
  );
}

export function TickBox({
  id,
  checked,
  disabled = false,
  onChange,
  problem,
  children,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  problem: string | undefined;
  children: ReactNode;
}) {
  return (
    <Field
      orientation="horizontal"
      data-disabled={disabled}
      data-invalid={problem !== undefined}
    >
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-invalid={problem !== undefined}
        aria-describedby={problem ? `${id}-problem` : undefined}
        expandTouchTarget
      />
      <FieldContent>
        <FieldLabel htmlFor={id}>{children}</FieldLabel>
        {problem ? (
          <FieldError id={`${id}-problem`} role={undefined}>
            {problem}
          </FieldError>
        ) : null}
      </FieldContent>
    </Field>
  );
}

export function SeparateEvent({
  id,
  checked,
  disabled = false,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <TickBox
      id={id}
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      problem={undefined}
    >
      This is a separate event
    </TickBox>
  );
}

export function RadioQuestion({
  id,
  question,
  description,
  options,
  value,
  onChange,
  problem,
  required = false,
}: {
  id: string;
  question: string;
  description?: string;
  options: readonly { value: string; title: ReactNode }[];
  value: string | undefined;
  onChange: (value: string) => void;
  problem: string | undefined;
  required?: boolean;
}) {
  const describedBy = [
    description ? `${id}-description` : null,
    problem ? `${id}-problem` : null,
  ]
    .filter((part) => part !== null)
    .join(" ");

  return (
    <FieldSet data-invalid={problem !== undefined}>
      <FieldLegend id={`${id}-legend`} variant="label">
        {question}
      </FieldLegend>
      {description ? (
        <FieldDescription id={`${id}-description`}>
          {description}
        </FieldDescription>
      ) : null}
      <RadioGroup
        required={required}
        aria-labelledby={`${id}-legend`}
        aria-describedby={describedBy || undefined}
        aria-invalid={problem !== undefined}
        value={value ?? null}
        onValueChange={(given) => {
          const option = options.find(({ value: known }) => known === given);

          if (option) {
            onChange(option.value);
          }
        }}
      >
        {options.map((option, index) => {
          const optionId = index === 0 ? id : `${id}-${option.value}`;

          return (
            <Field key={option.value} orientation="horizontal">
              <RadioGroupItem id={optionId} value={option.value} />
              <FieldLabel htmlFor={optionId}>{option.title}</FieldLabel>
            </Field>
          );
        })}
      </RadioGroup>
      {problem ? (
        <FieldError id={`${id}-problem`} role={undefined}>
          {problem}
        </FieldError>
      ) : null}
    </FieldSet>
  );
}

function MonthField({
  id,
  value,
  onChange,
  problem,
}: {
  id: string;
  value: number | null;
  onChange: (month: number) => void;
  problem: string | undefined;
}) {
  const { dateTimeFormat } = useLocaleFormat();
  const format = dateTimeFormat({ month: "long", timeZone: "UTC" });

  const months = Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1),
    label: format.format(new Date(Date.UTC(2026, index, 1))),
  }));

  return (
    <Field data-invalid={problem !== undefined}>
      <FieldLabel htmlFor={id}>
        In which month does its fiscal year start?
      </FieldLabel>
      <div className="sm:max-w-56">
        <Select
          value={value === null ? null : String(value)}
          items={months}
          onValueChange={(next) => {
            if (next) {
              onChange(Number(next));
            }
          }}
        >
          <SelectTrigger
            id={id}
            className="w-full"
            aria-invalid={problem !== undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
          >
            <SelectValue placeholder="Choose a month" />
          </SelectTrigger>
          <SelectContent>
            {months.map((month) => (
              <SelectItem key={month.value} value={month.value}>
                {month.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {problem ? (
        <FieldError id={`${id}-problem`} role={undefined}>
          {problem}
        </FieldError>
      ) : null}
    </Field>
  );
}

function problemsOf(
  answers: Answers,
  firstMonth: number | null,
  openingDate: string | undefined,
  attested: boolean,
  withBalances: boolean,
) {
  const problems: Problem[] = [];

  for (const question of QUESTION_ORDER) {
    const stops = stopFor(question, answers[question], withBalances);

    if (!optionOf(question, answers[question])) {
      problems.push({ field: question, message: CHOOSE });
    } else if (stops) {
      problems.push({ field: question, message: BOOKS_REFUSED[stops] });
    }
  }

  if (firstMonth === null) {
    problems.push({ field: "firstMonth", message: "Choose a month." });
  } else if (!openingDate) {
    problems.push({ field: "openingDate", message: CHOOSE });
  }

  if (!attested && !withBalances) {
    problems.push({
      field: "attested",
      message: BOOKS_REFUSED.attestation_missing,
    });
  }

  return problems;
}

export interface PreparedPackage {
  preparation: number;
  answers: BooksPreparation["answers"];
  openingPackage: OpeningPackage;
}

export function BooksForm({
  books,
  kinds,
  withBalances = false,
  prepared = null,
  pending,
  onPrepare,
  onCancel,
  children,
}: {
  books: AccountingBooks;
  kinds: readonly AccountKind[];
  withBalances?: boolean;
  prepared?: PreparedPackage | null;
  pending: boolean;
  onPrepare: (change: BooksChange) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);

  const [answers, setAnswers] = useState<Answers>(
    prepared?.answers ??
      (books.state === "external" ? { outsideBooks: "exist" } : {}),
  );

  const [firstMonth, setFirstMonth] = useState<number | null>(
    prepared?.answers.fiscalYearFirstMonth ?? null,
  );

  const [chosenDate, setChosenDate] = useState(prepared?.answers.openingDate);
  const [ticked, setTicked] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [editingChart, setEditingChart] = useState(false);

  const [expectedPreparation] = useState(
    prepared?.preparation ?? books.preparations[0]?.preparation ?? 0,
  );

  const [draft, setDraft] = useState(() =>
    draftOf(completeChart(books.preparations[0]?.answers.chart ?? [], kinds)),
  );

  const attested = ticked === books.attestation.sha256;

  const offeredDates =
    firstMonth === null
      ? []
      : [
          ...new Set([
            ...(prepared && prepared.answers.fiscalYearFirstMonth === firstMonth
              ? [prepared.answers.openingDate]
              : []),
            ...openingDates(books.today, firstMonth),
          ]),
        ];

  const openingDate = offeredDates.find((date) => date === chosenDate);

  const now = problemsOf(
    answers,
    firstMonth,
    openingDate,
    attested,
    withBalances,
  );

  const problems = checked ? now : [];
  const wrongAccounts = chartProblems(id, draft);

  const messageOf = (field: FieldName) =>
    problems.find((problem) => problem.field === field)?.message;

  const stopOf = (question: Question) => {
    const stops = stopFor(question, answers[question], withBalances);

    return stops ? BOOKS_REFUSED[stops] : messageOf(question);
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (pending) {
      return;
    }

    const given = booksAnswersSchema.safeParse({
      ...Object.fromEntries(
        QUESTION_ORDER.map((question) => [question, answers[question]]),
      ),
      fiscalYearFirstMonth: firstMonth,
      openingDate,
      chart: chartOfDraft(draft),
      openingPackage: withBalances
        ? (prepared?.openingPackage ?? NO_BALANCES)
        : undefined,
    });

    const statement = withBalances
      ? books.packageAttestations[
          answers.outsideBooks === "exist" ? "exist" : "none"
        ].sha256
      : ticked;

    if (wrongAccounts.length > 0) {
      setEditingChart(true);
    }

    if (
      now.length + wrongAccounts.length > 0 ||
      !given.success ||
      statement === null
    ) {
      setChecked(true);
      focusSoon(summary);

      return;
    }

    onPrepare({
      action: "prepare",
      body: {
        legalEntityId: books.legalEntityId,
        answers: given.data,
        expectedPreparation,
        attested: !withBalances,
        attestationSha256: statement,
      },
    });
  };

  const submitLabel = withBalances ? "Save answers" : "Save preparation";

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-6">
      {checked && now.length + wrongAccounts.length > 0 ? (
        <ProblemSummary
          ref={summary}
          title="Can’t prepare these books yet"
          problems={[
            ...problems.map(({ field, message }) => ({
              id: `${id}-${field}`,
              message: `${FIELD_NAMES[field]}: ${message}`,
            })),
            ...wrongAccounts.map(({ id: field, name, message }) => ({
              id: field,
              message: `${name.trim() || "An account"}: ${message}`,
            })),
          ]}
        />
      ) : null}
      <LockedFields locked={pending}>
        {QUESTION_ORDER.map((question) => (
          <RadioQuestion
            key={question}
            id={`${id}-${question}`}
            question={QUESTIONS[question].question}
            description={QUESTIONS[question].description}
            options={QUESTIONS[question].options}
            value={answers[question]}
            onChange={(value) => {
              setAnswers((current) => ({ ...current, [question]: value }));
              setTicked(null);
            }}
            problem={stopOf(question)}
          />
        ))}
        <MonthField
          id={`${id}-firstMonth`}
          value={firstMonth}
          onChange={(month) => {
            setFirstMonth(month);
            setChosenDate(undefined);
            setTicked(null);
          }}
          problem={messageOf("firstMonth")}
        />
        {firstMonth === null ? null : (
          <RadioQuestion
            id={`${id}-openingDate`}
            question="On which day should the books open?"
            description="Books open on the first day of a fiscal year."
            options={offeredDates.map((date) => ({
              value: date,
              title: <Day on={date} />,
            }))}
            value={openingDate}
            onChange={(date) => {
              setChosenDate(date);
              setTicked(null);
            }}
            problem={messageOf("openingDate")}
          />
        )}
        <ChartFields
          id={id}
          kinds={kinds}
          draft={draft}
          editing={editingChart}
          onEdit={() => setEditingChart(true)}
          onChange={(next) => {
            setDraft(next);
            setTicked(null);
          }}
          messageOf={(field) =>
            checked
              ? wrongAccounts.find((problem) => problem.id === field)?.message
              : undefined
          }
        />
        {withBalances ? null : (
          <TickBox
            id={`${id}-attested`}
            checked={attested}
            onChange={(tick) =>
              setTicked(tick ? books.attestation.sha256 : null)
            }
            problem={messageOf("attested")}
          >
            {books.attestation.text}
          </TickBox>
        )}
      </LockedFields>
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} focusableWhenDisabled>
          {pending ? "Saving…" : submitLabel}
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
