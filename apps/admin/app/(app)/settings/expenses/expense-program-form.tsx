"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useId, useRef, useState } from "react";
import type { ReactNode, RefObject, SubmitEvent } from "react";

import { Day } from "../../_lib/moment";
import { ProblemSummary } from "../../field-accounts/problem-summary";

import type { ExpenseProgramChange } from "./expense-program-api";
import type {
  ExpenseProgramSetup,
  ExpenseReviewer,
} from "@asym/api/field-accounts/expenses/program-answer";

type FieldName = "startsOn" | "reviewer" | "setup";

const FIELD_NAMES: readonly FieldName[] = ["setup", "reviewer", "startsOn"];

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const REQUIRED = [
  "What it was for",
  "Who was paid",
  "The date",
  "The amount",
  "The currency",
  "A tick for “I paid this myself”",
];

const newestOf = ({ current, planned }: ExpenseProgramSetup) =>
  planned ?? current;

const laterOf = (day: string, other: string) => (day > other ? day : other);

function firstDraft(setup: ExpenseProgramSetup) {
  const newest = newestOf(setup);
  const today = setup.today ?? "";

  const reviewer = setup.reviewers.find(
    ({ reviewerId, problem }) =>
      problem === null && reviewerId === newest?.reviewerId,
  );

  return {
    reviewedTimeZone: setup.timeZone,
    reviewedCurrency: setup.currency,
    reviewerId: reviewer?.reviewerId ?? null,
    startsOn: newest?.state === "on" ? laterOf(newest.startsOn, today) : today,
  };
}

function dayNote({ current }: ExpenseProgramSetup) {
  if (current === null) {
    return " Expenses keep this time zone. Expenses from before this day can’t be sent.";
  }

  return current.state === "on" ? " Until then, nothing changes." : "";
}

function dayProblem(day: string, today: string) {
  if (!DAY.test(day)) {
    return "Enter the day.";
  }

  return day < today ? "Choose today or a later day." : undefined;
}

function problemsOf(
  setup: ExpenseProgramSetup,
  reviewer: ExpenseReviewer | undefined,
  startsOn: string,
): Partial<Record<FieldName, string>> {
  if (setup.today === null || setup.timeZone === null) {
    return { setup: "Choose a time zone for this legal entity first." };
  }

  if (setup.currency === null) {
    return { setup: "Confirm a currency for this legal entity first." };
  }

  const problems = {
    reviewer: reviewer ? undefined : "Choose who reviews.",
    startsOn: dayProblem(startsOn, setup.today),
  };

  const newest = newestOf(setup);

  const unchanged =
    newest?.state === "on" &&
    newest.currency === setup.currency &&
    newest.reviewerId === reviewer?.reviewerId &&
    laterOf(newest.startsOn, setup.today) === startsOn;

  return unchanged
    ? { reviewer: "Nothing is different yet. Change the reviewer or the day." }
    : problems;
}

function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) {
  const id = useId();

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-base font-medium">
        {number}. {title}
      </h2>
      {children}
    </section>
  );
}

function ReviewerField({
  reviewers,
  value,
  onChange,
  problem,
  ref,
}: {
  reviewers: readonly ExpenseReviewer[];
  value: string | null;
  onChange: (id: string | null) => void;
  problem: string | undefined;
  ref: RefObject<HTMLButtonElement | null>;
}) {
  const id = useId();

  const choices = reviewers.filter(
    ({ problem: why }) => why !== "reviewer_not_eligible",
  );

  const claimants = choices.filter(({ problem: why }) => why !== null);

  return (
    <Field data-invalid={problem !== undefined}>
      <FieldLabel htmlFor={id}>Reviewer</FieldLabel>
      <Select
        value={value}
        items={Object.fromEntries(
          choices.map(({ reviewerId, name }) => [reviewerId, name]),
        )}
        onValueChange={onChange}
      >
        <SelectTrigger
          ref={ref}
          id={id}
          className="w-full"
          aria-required="true"
          aria-invalid={problem !== undefined}
          aria-describedby={
            problem ? `${id}-problem ${id}-description` : `${id}-description`
          }
        >
          <SelectValue placeholder="Choose a person" />
        </SelectTrigger>
        <SelectContent>
          {choices.map(({ reviewerId, name, problem: why }) => (
            <SelectItem
              key={reviewerId}
              value={reviewerId}
              disabled={why !== null}
            >
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldDescription id={`${id}-description`}>
        Finance staff who can open this legal entity.
        {claimants.length > 0
          ? ` Nobody reviews expenses for work they take part in, so you can’t choose ${claimants
              .map(({ name }) => name)
              .join(", ")}.`
          : null}
      </FieldDescription>
      {problem ? <FieldError id={`${id}-problem`}>{problem}</FieldError> : null}
    </Field>
  );
}

function WhoCanSubmit() {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>
        Missionaries who take part in a support assignment of this legal entity
        and have access to it. You manage both under{" "}
        <Link href="/field-accounts" className="underline underline-offset-4">
          Field Accounts
        </Link>
        .
      </p>
      <p>
        Each person sends only their own expenses. The page where they do that
        isn’t there yet.
      </p>
      <p className="text-muted-foreground">
        Staff without a support assignment, such as staff at the home office,
        can’t send expenses yet.
      </p>
    </div>
  );
}

function WhatIsRequired() {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>Every expense needs:</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {REQUIRED.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p className="text-muted-foreground">Receipts can’t be added yet.</p>
    </div>
  );
}

export function useExpenseProgramDraft(setup: ExpenseProgramSetup) {
  const [draft, setDraft] = useState(() => firstDraft(setup));

  const reviewer = setup.reviewers.find(
    ({ reviewerId, problem }) =>
      problem === null && reviewerId === draft.reviewerId,
  );

  const needsReview =
    setup.timeZone !== null &&
    setup.currency !== null &&
    (setup.timeZone !== draft.reviewedTimeZone ||
      setup.currency !== draft.reviewedCurrency);

  const change: ExpenseProgramChange | null =
    reviewer &&
    !needsReview &&
    setup.timeZone !== null &&
    setup.currency !== null
      ? {
          legalEntityId: setup.legalEntityId,
          state: "on",
          startsOn: draft.startsOn,
          reviewerId: reviewer.reviewerId,
          expectedTimeZone: setup.timeZone,
          expectedCurrency: setup.currency,
        }
      : null;

  return { draft, setDraft, reviewer, change, needsReview };
}

export function ExpenseProgramForm({
  setup,
  form,
  isPending,
  awaitingSavedSetup,
  repeats,
  onSave,
}: {
  setup: ExpenseProgramSetup;
  form: ReturnType<typeof useExpenseProgramDraft>;
  isPending: boolean;
  awaitingSavedSetup: boolean;
  repeats: boolean;
  onSave: (change: ExpenseProgramChange) => void;
}) {
  const id = useId();
  const { draft, setDraft, reviewer, change, needsReview } = form;
  const [checked, setChecked] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const reviewerField = useRef<HTMLButtonElement>(null);
  const dayField = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);

  const found = repeats ? {} : problemsOf(setup, reviewer, draft.startsOn);
  const problems = checked ? found : {};
  const isRunning = setup.current?.state === "on";
  const dayLabel = isRunning ? "Takes effect on" : "First day";
  const isOn = newestOf(setup)?.state === "on";
  const save = isOn ? "Save changes" : "Turn on";

  const disabled =
    isPending || !setup.canStart || awaitingSavedSetup || needsReview;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (disabled) {
      return;
    }

    if (!change || FIELD_NAMES.some((name) => found[name] !== undefined)) {
      setChecked(true);
      requestAnimationFrame(() => summary.current?.focus());

      return;
    }

    setChecked(false);
    onSave(change);
  };

  return (
    <form
      noValidate
      aria-label="Set up expenses"
      onSubmit={submit}
      className="flex flex-col gap-8"
    >
      <ProblemSummary
        ref={summary}
        problems={FIELD_NAMES.flatMap((field) => {
          const text = problems[field];

          return text === undefined ? [] : [{ field, text }];
        })}
        failure={null}
        onChoose={(field) =>
          (field === "startsOn" ? dayField : reviewerField).current?.focus()
        }
      />
      <Step number={1} title="Who can send expenses">
        <WhoCanSubmit />
      </Step>
      <Step number={2} title="What is required">
        <WhatIsRequired />
      </Step>
      <Step number={3} title="Who reviews">
        <ReviewerField
          ref={reviewerField}
          reviewers={setup.reviewers}
          value={reviewer?.reviewerId ?? null}
          onChange={(reviewerId) =>
            setDraft((before) => ({ ...before, reviewerId }))
          }
          problem={problems.reviewer}
        />
      </Step>
      <Step number={4} title={isOn ? "Review and save" : "Review and turn on"}>
        <LabeledField
          label={dayLabel}
          description={
            setup.timeZone
              ? `The day counts in the time zone ${setup.timeZone}.${dayNote(setup)}`
              : undefined
          }
          error={problems.startsOn}
        >
          <Input
            ref={dayField}
            type="date"
            required
            min={setup.today ?? undefined}
            value={draft.startsOn}
            onChange={(event) => {
              const startsOn = event.target.value;
              setDraft((before) => ({ ...before, startsOn }));
            }}
          />
        </LabeledField>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <dt className="text-muted-foreground">Reviewer</dt>
          <dd className="wrap-anywhere">{reviewer?.name ?? "Not chosen"}</dd>
          <dt className="text-muted-foreground">{dayLabel}</dt>
          <dd>
            {DAY.test(draft.startsOn) ? (
              <Day on={draft.startsOn} />
            ) : (
              "Not chosen"
            )}
          </dd>
          <dt className="text-muted-foreground">Currency</dt>
          <dd>{setup.currency?.toUpperCase() ?? "Not confirmed"}</dd>
        </dl>
        <div className="flex flex-col items-start gap-2">
          {needsReview ? (
            <>
              <p role="alert" className="text-sm">
                The time zone or currency changed. Check the day and currency
                above before saving.
              </p>
              <Button
                type="button"
                variant="outline"
                size="multiline"
                onClick={() => {
                  setDraft((before) => ({
                    ...before,
                    reviewedTimeZone: setup.timeZone,
                    reviewedCurrency: setup.currency,
                  }));
                  requestAnimationFrame(() => saveButton.current?.focus());
                }}
              >
                I’ve checked the day and currency
              </Button>
            </>
          ) : null}
          <Button
            ref={saveButton}
            type={setup.canStart ? "submit" : "button"}
            disabled={disabled}
            focusableWhenDisabled={!setup.canStart}
            aria-describedby={setup.canStart ? undefined : `${id}-not-yet`}
          >
            {isPending ? "Saving…" : save}
          </Button>
          {setup.canStart ? null : (
            <p id={`${id}-not-yet`} className="text-sm text-muted-foreground">
              Not available yet.
            </p>
          )}
        </div>
      </Step>
    </form>
  );
}
