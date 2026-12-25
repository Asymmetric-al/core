"use client";

import {
  formatMoney,
  minorUnitExponent,
  parseMoneyToMinorUnits,
} from "@asym/api/money";
import {
  DEDUCTIBILITY_TEXT_MAX,
  GOODS_SERVICES_FMV_MAX,
} from "@asym/api/receipts/deductibility";
import type { DeductibilityAnswer } from "@asym/api/receipts/deductibility";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";

import { useSingleFlight } from "../../app/(app)/contributions/single-flight";

type Policy = DeductibilityAnswer["deductibility_policy"];

export const ON_NEW_RECEIPTS =
  "New receipts use these answers for the tax-deductible amount and say what the donor received. A receipt already issued doesn’t change.";

type Choice = Policy | "none" | "";

const CHOICES = {
  fully_deductible: {
    label: "Nothing in return",
    hint: "The whole gift counts as deductible.",
  },
  has_goods_services: {
    label: "Goods or services",
    hint: "The gift counts, less the fair market value of what was received.",
  },
  non_deductible: {
    label: "Not deductible",
    hint: "None of the gift counts as deductible.",
  },
  in_kind: {
    label: "The gift is an item, not money",
    hint: "The item is described and no amount is stated. The receipt does not say whether the donor received something in return.",
  },
} satisfies Record<Policy, { label: string; hint: string }>;

export const DEDUCTIBILITY_CHOICES = [
  "fully_deductible",
  "has_goods_services",
  "non_deductible",
  "in_kind",
] as const satisfies readonly Policy[];

export const DEDUCTIBILITY_DEFAULT_CHOICES = [
  "fully_deductible",
  "non_deductible",
] as const satisfies readonly Policy[];

export function deductibilityText(
  answer: {
    deductibility_policy: Policy;
    goods_services_fmv?: number | null;
    quid_pro_quo?: string | null;
    in_kind_description?: string | null;
  },
  currency: string,
): string {
  if (answer.deductibility_policy === "has_goods_services") {
    if (answer.goods_services_fmv === 0) {
      return `${answer.quid_pro_quo ?? ""}. Its value is counted on another line of this gift.`;
    }

    return `${answer.quid_pro_quo ?? ""}, worth ${formatMoney(answer.goods_services_fmv ?? 0, currency, "en-US")}`;
  }

  return answer.deductibility_policy === "in_kind"
    ? `An item, not money: ${answer.in_kind_description ?? ""}`
    : CHOICES[answer.deductibility_policy].label;
}

interface Draft {
  choice: Choice;
  description: string;
  value: string;
  reason: string;
}

interface Problems {
  choice?: string;
  description?: string;
  value?: string;
  reason?: string;
}

interface ReadDraft {
  problems: Problems;
  answer: DeductibilityAnswer | null;
}

function draftOf(answer: DeductibilityAnswer | null, currency: string): Draft {
  const draft: Draft = {
    choice: answer?.deductibility_policy ?? "",
    description: "",
    value: "",
    reason: "",
  };

  if (answer?.deductibility_policy === "has_goods_services") {
    const exponent = minorUnitExponent(currency);
    draft.description = answer.quid_pro_quo;
    draft.value = (answer.goods_services_fmv / 10 ** exponent).toFixed(
      exponent,
    );
  } else if (answer?.deductibility_policy === "in_kind") {
    draft.description = answer.in_kind_description;
  }

  return draft;
}

function minorUnits(value: string, currency: string): number | null {
  try {
    const units = parseMoneyToMinorUnits(value, currency);

    return units > 0 && units <= GOODS_SERVICES_FMV_MAX ? units : null;
  } catch {
    return null;
  }
}

function readDraft(draft: Draft, currency: string): ReadDraft {
  const problems: Problems = {};
  const description = draft.description.trim();
  const reason = draft.reason.trim();
  let answer: DeductibilityAnswer | null = null;

  if (reason.length < 3) {
    problems.reason = "Give a reason of at least 3 characters.";
  }

  if (draft.choice === "") {
    problems.choice = "Choose an answer.";
  } else if (draft.choice === "has_goods_services") {
    const value = minorUnits(draft.value, currency);

    if (!description) {
      problems.description = "Describe what was received.";
    }

    if (value === null) {
      problems.value = `Enter a value above zero, up to ${formatMoney(GOODS_SERVICES_FMV_MAX, currency, "en-US")}.`;
    } else {
      answer = {
        deductibility_policy: draft.choice,
        goods_services_fmv: value,
        quid_pro_quo: description,
      };
    }
  } else if (draft.choice === "in_kind") {
    if (!description) {
      problems.description = "Describe the item.";
    }

    answer = {
      deductibility_policy: draft.choice,
      in_kind_description: description,
    };
  } else if (draft.choice !== "none") {
    answer = { deductibility_policy: draft.choice };
  }

  return { problems, answer };
}

function ProblemText({ id, text }: { id: string; text: string | undefined }) {
  return text === undefined ? null : <FieldError id={id}>{text}</FieldError>;
}

function AnswerFields({
  id,
  legend,
  choices,
  noneLabel,
  draft,
  problems,
  currency,
  disabled,
  onChange,
}: {
  id: string;
  legend: string;
  choices: readonly Policy[];
  noneLabel: string | null;
  draft: Draft;
  problems: Problems;
  currency: string;
  disabled: boolean;
  onChange: (change: Partial<Draft>) => void;
}) {
  const options = [
    ...choices.map((value) => ({ value, ...CHOICES[value] })),
    ...(noneLabel === null
      ? []
      : [{ value: "none" as const, label: noneLabel, hint: null }]),
  ];

  return (
    <>
      <FieldSet className="gap-3">
        <FieldLegend id={`${id}-legend`} variant="label">
          {legend}
        </FieldLegend>
        <RadioGroup
          aria-labelledby={`${id}-legend`}
          aria-describedby={problems.choice ? `${id}-choice-error` : undefined}
          aria-invalid={problems.choice ? true : undefined}
          value={draft.choice}
          disabled={disabled}
          onValueChange={(choice: Choice) => onChange({ choice })}
        >
          {options.map(({ value, label, hint }) => (
            <Field key={value} orientation="horizontal">
              <RadioGroupItem
                id={`${id}-${value}`}
                value={value}
                aria-describedby={hint ? `${id}-${value}-hint` : undefined}
              />
              <FieldContent>
                <FieldLabel htmlFor={`${id}-${value}`}>{label}</FieldLabel>
                {hint ? (
                  <FieldDescription id={`${id}-${value}-hint`}>
                    {hint}
                  </FieldDescription>
                ) : null}
              </FieldContent>
            </Field>
          ))}
        </RadioGroup>
        <ProblemText id={`${id}-choice-error`} text={problems.choice} />
      </FieldSet>
      {draft.choice === "has_goods_services" || draft.choice === "in_kind" ? (
        <Field data-invalid={problems.description ? true : undefined}>
          <FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
          <Input
            id={`${id}-description`}
            value={draft.description}
            maxLength={DEDUCTIBILITY_TEXT_MAX}
            disabled={disabled}
            autoComplete="off"
            aria-invalid={problems.description ? true : undefined}
            aria-describedby={
              problems.description ? `${id}-description-error` : undefined
            }
            onChange={(event) => onChange({ description: event.target.value })}
          />
          <ProblemText
            id={`${id}-description-error`}
            text={problems.description}
          />
        </Field>
      ) : null}
      {draft.choice === "has_goods_services" ? (
        <Field data-invalid={problems.value ? true : undefined}>
          <FieldLabel htmlFor={`${id}-value`}>
            Fair market value ({currency.toUpperCase()})
          </FieldLabel>
          <Input
            id={`${id}-value`}
            value={draft.value}
            inputMode="decimal"
            disabled={disabled}
            autoComplete="off"
            aria-invalid={problems.value ? true : undefined}
            aria-describedby={
              problems.value
                ? `${id}-value-hint ${id}-value-error`
                : `${id}-value-hint`
            }
            onChange={(event) => onChange({ value: event.target.value })}
          />
          <FieldDescription id={`${id}-value-hint`}>
            Your good-faith estimate for one gift, not what it cost you.
          </FieldDescription>
          <ProblemText id={`${id}-value-error`} text={problems.value} />
        </Field>
      ) : null}
    </>
  );
}

export function DeductibilityDialog({
  title,
  description,
  legend,
  choices = DEDUCTIBILITY_CHOICES,
  noneLabel,
  current,
  currency,
  save,
  onSettled,
  onClose,
}: {
  title: string;
  description: string;
  legend: string;
  choices?: readonly Policy[];
  noneLabel: string;
  current: DeductibilityAnswer | null;
  currency: string;
  save: (answer: DeductibilityAnswer | null, reason: string) => Promise<void>;
  onSettled: () => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(current, currency));
  const [problems, setProblems] = useState<Problems>({});

  const flight = useSingleFlight();

  const saving = useMutation({
    mutationFn: (input: {
      answer: DeductibilityAnswer | null;
      reason: string;
    }) => save(input.answer, input.reason),
    retry: false,
    onSettled() {
      flight.settle();

      return onSettled();
    },
    onSuccess() {
      toast.success("Answer saved.");
      onClose();
    },
  });

  const change = (next: Partial<Draft>) => {
    setDraft({ ...draft, ...next });
    setProblems({});
  };

  const submit = () => {
    if (saving.isPending) {
      return;
    }

    const read = readDraft(draft, currency);
    setProblems(read.problems);

    if (Object.keys(read.problems).length === 0) {
      flight.start(() =>
        saving.mutate({ answer: read.answer, reason: draft.reason.trim() }),
      );
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !saving.isPending) {
          onClose();
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle className="mr-6">
            <span className="wrap-anywhere">{title}</span>
          </DialogTitle>
          <DialogDescription>
            {description} {ON_NEW_RECEIPTS}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <AnswerFields
            id={id}
            legend={legend}
            choices={choices}
            noneLabel={current === null ? null : noneLabel}
            draft={draft}
            problems={problems}
            currency={currency}
            disabled={saving.isPending}
            onChange={change}
          />
          <Field data-invalid={problems.reason ? true : undefined}>
            <FieldLabel htmlFor={`${id}-reason`}>Reason</FieldLabel>
            <Textarea
              id={`${id}-reason`}
              value={draft.reason}
              maxLength={500}
              disabled={saving.isPending}
              aria-invalid={problems.reason ? true : undefined}
              aria-describedby={
                problems.reason
                  ? `${id}-reason-hint ${id}-reason-error`
                  : `${id}-reason-hint`
              }
              onChange={(event) => change({ reason: event.target.value })}
            />
            <FieldDescription id={`${id}-reason-hint`}>
              It is kept with the change.
            </FieldDescription>
            <ProblemText id={`${id}-reason-error`} text={problems.reason} />
          </Field>
          {saving.isError ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{saving.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving.isPending}>
              Save answer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
