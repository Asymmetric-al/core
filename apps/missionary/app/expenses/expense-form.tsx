"use client";

import {
  BUSINESS_PURPOSE_LIMIT,
  MERCHANT_LIMIT,
} from "@asym/api/field-accounts/expenses/claim-answer";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { useId, useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { z } from "zod";

import { decimalOf, minorOf } from "./expense-money";
import { Landing } from "./landing";

import type { ExpenseContent } from "./expense-commands";
import type {
  ExpenseChoice,
  OwnExpense,
} from "@asym/api/field-accounts/expenses/claim-answer";

const oneLine = (missing: string, limit: number) =>
  z
    .string()
    .trim()
    .min(1, missing)
    .max(limit, `Use ${limit} characters or fewer.`)
    .regex(/^\P{Cc}*$/u, "Write this on one line.");

const amountHint = (exponent: number) =>
  `Enter an amount like ${decimalOf(13_742 * 10 ** Math.max(exponent - 2, 0), exponent)}, without a currency sign or commas.`;

function cardLimitOf(expense: OwnExpense | null) {
  const amountMinor = expense?.cardLimitMinor ?? null;

  return expense === null || amountMinor === null
    ? null
    : { amountMinor, currency: expense.currency, exponent: expense.exponent };
}

const formSchema = (
  choices: readonly ExpenseChoice[],
  dayOf: (day: string) => string,
  limit: ReturnType<typeof cardLimitOf>,
) =>
  z
    .object({
      supportAssignmentId: z.string().min(1, "Choose what this was for."),
      incurredOn: z.string(),
      merchant: oneLine("Enter who you paid.", MERCHANT_LIMIT),
      businessPurpose: oneLine(
        "Enter what it was for.",
        BUSINESS_PURPOSE_LIMIT,
      ),
      amount: z.string(),
      paidByClaimant: z
        .boolean()
        .refine(
          Boolean,
          "Tick this if you paid. Only what you paid yourself goes here.",
        ),
    })
    .check(({ value, issues }) => {
      const choice = choices.find(
        ({ supportAssignmentId }) =>
          supportAssignmentId === value.supportAssignmentId,
      );

      const problem = (path: string, message: string) =>
        issues.push({ code: "custom", input: value, path: [path], message });

      if (!z.iso.date().safeParse(value.incurredOn).success) {
        problem("incurredOn", "Enter the day you paid.");
      } else if (choice && value.incurredOn > choice.today) {
        problem(
          "incurredOn",
          `It’s still ${dayOf(choice.today)} for your organization, so a later day can’t be saved yet.`,
        );
      }

      if (!choice) {
        return;
      }

      const amountMinor = minorOf(value.amount, choice.currency);

      if (amountMinor === null) {
        problem("amount", amountHint(choice.exponent));
      } else if (
        limit?.currency === choice.currency &&
        amountMinor > limit.amountMinor
      ) {
        problem(
          "amount",
          `Your organization’s card paid part of this. Enter ${decimalOf(limit.amountMinor, limit.exponent)} or less.`,
        );
      }
    });

function amountNote(currency: string, limit: ReturnType<typeof cardLimitOf>) {
  return limit?.currency === currency
    ? "Enter only what you paid yourself. Your organization’s card paid the rest."
    : `You can only enter expenses in ${currency.toUpperCase()} for now.`;
}

const firstValues = (
  choices: readonly ExpenseChoice[],
  expense: OwnExpense | null,
) => ({
  supportAssignmentId:
    choices.find(
      ({ supportAssignmentId }) =>
        supportAssignmentId === expense?.supportAssignmentId,
    )?.supportAssignmentId ??
    (choices.length === 1 ? (choices[0]?.supportAssignmentId ?? "") : ""),
  incurredOn: expense?.incurredOn ?? "",
  merchant: expense?.merchant ?? "",
  businessPurpose: expense?.businessPurpose ?? "",
  amount: expense ? decimalOf(expense.amountMinor, expense.exponent) : "",
  paidByClaimant: expense !== null,
});

export function ExpenseForm({
  choices,
  expense,
  retryVersion,
  isPending,
  onSave,
  onLeave,
}: {
  choices: readonly ExpenseChoice[];
  expense: OwnExpense | null;
  retryVersion: number | undefined;
  isPending: boolean;
  onSave: (content: ExpenseContent) => void;
  onLeave: () => void;
}) {
  const id = useId();
  const element = useRef<HTMLFormElement>(null);
  const [defaultValues] = useState(() => firstValues(choices, expense));
  const { formatDate } = useLocaleFormat();
  const limit = cardLimitOf(expense);

  const hasSeveralEntities =
    new Set(choices.map(({ legalEntityId }) => legalEntityId)).size > 1;

  const form = useAsymForm({
    defaultValues,
    canSubmitWhenInvalid: true,
    validators: {
      onSubmit: formSchema(
        choices,
        (day) => formatDate(day, { dateStyle: "medium", timeZone: "UTC" }),
        limit,
      ),
    },
    onSubmitInvalid: () => {
      requestAnimationFrame(() =>
        element.current
          ?.querySelector<HTMLElement>('[aria-invalid="true"]')
          ?.focus(),
      );
    },
    onSubmit: ({ value }) => {
      const choice = choices.find(
        ({ supportAssignmentId }) =>
          supportAssignmentId === value.supportAssignmentId,
      );

      const amountMinor = choice
        ? minorOf(value.amount, choice.currency)
        : null;

      if (!choice || amountMinor === null) {
        return;
      }

      onSave({
        supportAssignmentId: choice.supportAssignmentId,
        incurredOn: value.incurredOn,
        merchant: value.merchant.trim(),
        businessPurpose: value.businessPurpose.trim(),
        currency: choice.currency,
        amountMinor,
        paidByClaimant: true,
      });
    },
  });

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!isPending) {
      form.handleSubmit().catch(() => undefined);
    }
  };

  return (
    <form
      ref={element}
      noValidate
      aria-labelledby={`${id}-title`}
      onSubmit={submit}
      className="flex max-w-xl flex-col gap-6"
    >
      <Landing id={`${id}-title`}>
        {expense ? "Change this expense" : "Add an expense"}
      </Landing>
      {choices.length > 1 ? (
        <form.AppField name="supportAssignmentId">
          {(field) => (
            <field.SelectField
              label="Your work"
              placeholder="Choose one"
              triggerClassName="w-full"
              options={choices.map((choice) => ({
                value: choice.supportAssignmentId,
                label: `${choice.label}${hasSeveralEntities ? ` · ${choice.legalEntityName}` : ""} (${choice.currency.toUpperCase()})`,
              }))}
            />
          )}
        </form.AppField>
      ) : null}
      <form.AppField name="incurredOn">
        {(field) => (
          <field.TextField
            type="date"
            label="Day you paid"
            inputClassName="w-full"
          />
        )}
      </form.AppField>
      <form.AppField name="merchant">
        {(field) => <field.TextField label="Who you paid" autoComplete="off" />}
      </form.AppField>
      <form.AppField name="businessPurpose">
        {(field) => (
          <field.TextField
            label="What it was for"
            autoComplete="off"
            description="For example: tools to repair the clinic roof."
          />
        )}
      </form.AppField>
      <form.Subscribe
        selector={({ values }) =>
          choices.find(
            ({ supportAssignmentId }) =>
              supportAssignmentId === values.supportAssignmentId,
          )?.currency
        }
      >
        {(currency) => (
          <form.AppField name="amount">
            {(field) => (
              <field.TextField
                label={
                  currency ? `Amount in ${currency.toUpperCase()}` : "Amount"
                }
                inputMode="decimal"
                autoComplete="off"
                description={currency ? amountNote(currency, limit) : undefined}
              />
            )}
          </form.AppField>
        )}
      </form.Subscribe>
      <form.AppField name="paidByClaimant">
        {(field) => {
          const problem = field.state.meta.errors[0]?.message;

          return (
            <Field
              orientation="horizontal"
              data-invalid={problem !== undefined}
            >
              <Checkbox
                id={`${id}-paid`}
                expandTouchTarget
                checked={field.state.value}
                aria-invalid={problem !== undefined}
                aria-describedby={problem ? `${id}-paid-problem` : undefined}
                onCheckedChange={(checked) => field.handleChange(checked)}
              />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-paid`}>
                  I paid this myself
                </FieldLabel>
                {problem ? (
                  <FieldError id={`${id}-paid-problem`}>{problem}</FieldError>
                ) : null}
              </FieldContent>
            </Field>
          );
        }}
      </form.AppField>
      <p className="text-sm text-muted-foreground">
        Receipts can’t be added yet. Keep yours.
      </p>
      <div className="flex flex-wrap gap-3">
        <Button
          key={retryVersion}
          type="submit"
          disabled={isPending}
          focusableWhenDisabled
        >
          {isPending ? "Saving…" : "Save and check"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={onLeave}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
