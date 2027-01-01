"use client";

import { minorUnitsToDecimal } from "@asym/api/money";
import { REIMBURSEMENT_TEXT_LIMIT } from "@asym/api/field-accounts/reimbursements/answer";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId, useState } from "react";
import { z } from "zod";

import { RefusedWriteError } from "@/features/mission-control/route-answer";

import { useDayName } from "../../_lib/moment";
import { runDetached } from "../../_lib/route-guards";
import { OtherExpenses } from "./other-expenses";
import { RecordForm, useChecked } from "./record-form";
import {
  dayProblem,
  minorOf,
  money,
  oneLine,
  stillOwed,
} from "./reimbursement-words";
import { useAmountsPaidWith } from "./reimbursements-api";

import type { AmountQuestion } from "./amount-item";
import type { PaymentChange, useSaving } from "./reimbursements-api";
import type {
  PaymentSaved,
  Reimbursement,
} from "@asym/api/field-accounts/reimbursements/answer";

type PaymentQuestion = Exclude<AmountQuestion, { kind: "correction" }>;

type PaymentSaving = ReturnType<typeof useSaving<PaymentChange, PaymentSaved>>;

type Line = {
  amountId: string;
  merchant: string;
  incurredOn: string;
  left: number;
  example: number;
};

const moreThanOwed = z.object({
  code: z.literal("more_than_owed"),
  overpaidMinor: z.int().positive(),
});

const lineOf = (amount: Reimbursement): Line => ({
  amountId: amount.amountId,
  merchant: amount.merchant,
  incurredOn: amount.incurredOn,
  left: stillOwed(amount),
  example: stillOwed(amount) || amount.owedMinor,
});

const askedLines = (question: PaymentQuestion): Line[] =>
  question.kind === "payment"
    ? [lineOf(question.amount)]
    : (question.record.kept ?? [])
        .filter(({ keptMinor }) => keptMinor > 0)
        .map(({ keptMinor, ...bought }) => ({
          ...bought,
          left: keptMinor,
          example: keptMinor,
        }));

const WORDS = {
  payment: {
    title: "Record a payment to",
    description:
      "Use what your bank or payment company shows. This records a payment that was already made. Asym moves no money.",
    left: "is still owed.",
    day: "Day of the payment",
    submit: "Record payment confirmation",
  },
  another: {
    title: "Record another payment to",
    description:
      "Use what your bank or payment company shows. What was owed is already paid, so this counts as paid beyond it until it comes back. Asym moves no money.",
    left: "is still owed.",
    day: "Day of the payment",
    submit: "Record another payment",
  },
  return: {
    title: "Record money that came back from",
    description:
      "Use this when money of this payment came back to your organization. What came back is then owed again, unless it was paid twice.",
    left: "of this payment is left.",
    day: "Day the money came back",
    submit: "Record returned payment",
  },
};

export function PaymentForm({
  question,
  saving,
  onSaved,
}: {
  question: PaymentQuestion;
  saving: PaymentSaving;
  onSaved: (words: string) => void;
}) {
  const overId = useId();
  const dayName = useDayName();
  const { kind, amount } = question;
  const { currency, payee } = amount;

  const words =
    WORDS[kind === "payment" && stillOwed(amount) === 0 ? "another" : kind];

  const [askedFor] = useState(() => askedLines(question));
  const others = useAmountsPaidWith(amount.amountId, kind === "payment");
  const otherLines = others.data?.amounts.map(lineOf) ?? [];
  const lines = [...askedFor, ...otherLines];

  const [texts, setTexts] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      askedFor.map(({ amountId, left }) => [
        amountId,
        left > 0 ? minorUnitsToDecimal(left, currency) : "",
      ]),
    ),
  );

  const [happenedOn, setHappenedOn] = useState("");
  const [reference, setReference] = useState("");

  const [over, setOver] = useState<{
    content: string;
    minor: number;
    accepted: boolean;
  } | null>(null);

  const written = lines.flatMap((line) => {
    const text = (texts[line.amountId] ?? "").trim();

    return text === "" ? [] : [{ line, minor: minorOf(text, currency) }];
  });

  const amounts = written.flatMap(({ line, minor }) =>
    minor === null ? [] : [{ amountId: line.amountId, amountMinor: minor }],
  );

  const content = JSON.stringify(amounts);
  const extra = over?.content === content ? over : null;
  const total = amounts.reduce((sum, { amountMinor }) => sum + amountMinor, 0);

  const wrongDay =
    happenedOn === ""
      ? "Choose the day."
      : dayProblem(
          happenedOn,
          kind === "payment" ? written.map(({ line }) => line.incurredOn) : [],
          dayName,
        );

  const form = useChecked([
    ...written.flatMap(({ line, minor }) =>
      minor === null
        ? [
            {
              field: line.amountId,
              text: `Write the amount for ${line.merchant} as a number, such as ${minorUnitsToDecimal(line.example, currency)}.`,
            },
          ]
        : [],
    ),
    ...(written.length === 0 && lines[0]
      ? [{ field: lines[0].amountId, text: "Write at least one amount." }]
      : []),
    ...(wrongDay === null ? [] : [{ field: "day", text: wrongDay }]),
    ...(oneLine(reference) === ""
      ? [{ field: "reference", text: "Write the reference." }]
      : []),
    ...(extra && !extra.accepted
      ? [
          {
            field: "over",
            text: "Change the amounts, or confirm that more was paid than was owed.",
          },
        ]
      : []),
  ]);

  const save = () => {
    if (!form.check()) {
      return;
    }

    const facts = { amounts, happenedOn, reference: oneLine(reference) };

    const change: PaymentChange =
      question.kind === "payment"
        ? { kind: "payment", overpaidMinor: extra?.minor ?? 0, ...facts }
        : { kind: "return", recordId: question.record.recordId, ...facts };

    saving.send(change, {
      onSaved: () =>
        onSaved(
          kind === "payment"
            ? `Recorded: ${money(total, currency)} was paid to ${payee}.`
            : `Recorded: ${money(total, currency)} came back from the payment to ${payee}.`,
        ),
      onRefused: (failure) => {
        const refusal = moreThanOwed.safeParse(
          failure instanceof RefusedWriteError ? failure.payload : null,
        );

        setOver(
          refusal.success
            ? { content, minor: refusal.data.overpaidMinor, accepted: false }
            : null,
        );
      },
    });
  };

  const loadAgain = async () => {
    const { isSuccess } = await others.refetch();

    if (isSuccess && askedFor[0]) {
      form.focusField(askedFor[0].amountId);
    }
  };

  const fieldFor = (line: Line) => (
    <LabeledField
      key={line.amountId}
      label={`Amount for ${line.merchant}, ${dayName(line.incurredOn)} (${currency.toUpperCase()})`}
      description={
        line.left > 0
          ? `${money(line.left, currency)} ${words.left}`
          : "Nothing more is owed for it."
      }
      error={form.problemOf(line.amountId)}
    >
      <Input
        ref={form.fieldRef(line.amountId)}
        inputMode="decimal"
        autoComplete="off"
        value={texts[line.amountId] ?? ""}
        onChange={({ target }) =>
          setTexts((before) => ({ ...before, [line.amountId]: target.value }))
        }
      />
    </LabeledField>
  );

  return (
    <RecordForm
      title={`${words.title} ${payee}`}
      description={words.description}
      problems={form.shown}
      summary={form.summary}
      onChoose={form.focusField}
      failure={saving.error}
      isPending={saving.isPending}
      submitLabel={words.submit}
      onSubmit={save}
    >
      {askedFor.map(fieldFor)}
      <LabeledField label={words.day} error={form.problemOf("day")}>
        <Input
          ref={form.fieldRef("day")}
          type="date"
          value={happenedOn}
          onChange={({ target }) => setHappenedOn(target.value)}
        />
      </LabeledField>
      <LabeledField
        label="Reference"
        description="The number your bank or payment company gave it. It keeps one payment from being recorded twice."
        error={form.problemOf("reference")}
      >
        <Input
          ref={form.fieldRef("reference")}
          value={reference}
          maxLength={REIMBURSEMENT_TEXT_LIMIT}
          onChange={({ target }) => setReference(target.value)}
        />
      </LabeledField>
      {kind === "payment" ? (
        <OtherExpenses query={others} onAgain={() => runDetached(loadAgain())}>
          {otherLines.map(fieldFor)}
        </OtherExpenses>
      ) : null}
      {extra ? (
        <Field
          orientation="horizontal"
          data-invalid={form.problemOf("over") !== undefined}
        >
          <Checkbox
            ref={form.fieldRef("over")}
            id={overId}
            checked={extra.accepted}
            onCheckedChange={(accepted) => setOver({ ...extra, accepted })}
            aria-invalid={form.problemOf("over") !== undefined}
            aria-describedby={`${overId}-description`}
            expandTouchTarget
          />
          <FieldContent className="min-w-0">
            <FieldLabel htmlFor={overId}>
              {money(extra.minor, currency)} was paid beyond what is owed
            </FieldLabel>
            <FieldDescription id={`${overId}-description`}>
              It is recorded as an overpayment and stays under Needs attention
              until it comes back.
            </FieldDescription>
            {form.problemOf("over") ? (
              <FieldError>{form.problemOf("over")}</FieldError>
            ) : null}
          </FieldContent>
        </Field>
      ) : null}
    </RecordForm>
  );
}
