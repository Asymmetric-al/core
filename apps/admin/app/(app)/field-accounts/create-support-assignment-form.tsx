"use client";

import { SUPPORT_ASSIGNMENT_LABEL_LIMIT } from "@asym/api/field-accounts/answer";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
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
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { RefObject, SubmitEvent } from "react";

import { Moment } from "../accounting/moment";
import { useSingleFlight } from "../contributions/single-flight";
import {
  FIELD_ACCOUNTS_QUERY_KEY,
  createSupportAssignment,
} from "./field-accounts-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type { CreateSupportAssignment } from "./field-accounts-api";
import type { LegalEntityChoice } from "@asym/api/field-accounts/answer";

type FieldName = "entity" | "label" | "currency";

type Problems = Partial<Record<FieldName, string>>;

type Draft = Omit<CreateSupportAssignment, "commandId">;

const FIELD_NAMES: readonly FieldName[] = ["entity", "label", "currency"];

function problemWithLabel(label: string) {
  if (!label) {
    return "Enter a name.";
  }

  return (label.match(/./gsu) ?? []).length > SUPPORT_ASSIGNMENT_LABEL_LIMIT
    ? `Keep the name to ${SUPPORT_ASSIGNMENT_LABEL_LIMIT} characters or fewer.`
    : undefined;
}

function problemsOf(
  entity: LegalEntityChoice | undefined,
  label: string,
  accepted: boolean,
): Problems {
  return {
    entity: entity ? undefined : "Choose a legal entity.",
    label: problemWithLabel(label),
    currency:
      entity && !entity.confirmedCurrency && !accepted
        ? "Tick the box to confirm the currency."
        : undefined,
  };
}

const hasProblem = (problems: Problems) =>
  FIELD_NAMES.some((field) => problems[field] !== undefined);

const currencyKey = ({ id, currency }: LegalEntityChoice) =>
  `${id}:${currency}`;

function useCreate(onCreated: () => void) {
  const queryClient = useQueryClient();
  const unanswered = useRef<CreateSupportAssignment | null>(null);

  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY });

  return useMutation({
    mutationFn: (draft: Draft) => {
      const last = unanswered.current;

      const command =
        last?.legalEntityId === draft.legalEntityId &&
        last.label === draft.label
          ? last
          : { ...draft, commandId: crypto.randomUUID() };

      unanswered.current = command;

      return createSupportAssignment(command);
    },
    onSuccess: async () => {
      await readAgain();
      onCreated();
    },
    onError: async (error) => {
      if (!isUnknownOutcome(error)) {
        unanswered.current = null;
      }

      await readAgain();
    },
  });
}

function ProblemSummary({
  problems,
  failure,
  onChoose,
  ref,
}: {
  problems: Problems;
  failure: Error | null;
  onChoose: (field: FieldName) => void;
  ref: RefObject<HTMLDivElement | null>;
}) {
  const shown = FIELD_NAMES.filter((field) => problems[field] !== undefined);
  const missing = shown.length > 0;

  if (!missing && !failure) {
    return null;
  }

  return (
    <Alert ref={ref} tabIndex={-1} variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {!missing && isUnknownOutcome(failure)
          ? "We don’t know if the support assignment was created"
          : "The support assignment wasn’t created"}
      </AlertTitle>
      <AlertDescription>
        {missing ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {shown.map((field) => (
              <li key={field}>
                <a
                  href={`#${field}`}
                  className="underline underline-offset-4"
                  onClick={(event) => {
                    event.preventDefault();
                    onChoose(field);
                  }}
                >
                  {problems[field]}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p>{failure?.message}</p>
        )}
      </AlertDescription>
    </Alert>
  );
}

function LegalEntityField({
  legalEntities,
  value,
  onChange,
  problem,
  ref,
}: {
  legalEntities: readonly LegalEntityChoice[];
  value: string | null;
  onChange: (id: string | null) => void;
  problem: string | undefined;
  ref: RefObject<HTMLButtonElement | null>;
}) {
  const id = useId();

  return (
    <Field data-invalid={problem !== undefined}>
      <FieldLabel htmlFor={id}>Legal entity</FieldLabel>
      <Select
        value={value}
        items={Object.fromEntries(
          legalEntities.map((entity) => [entity.id, entity.name]),
        )}
        onValueChange={onChange}
      >
        <SelectTrigger
          ref={ref}
          id={id}
          className="w-full"
          aria-invalid={problem !== undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
        >
          <SelectValue placeholder="Choose a legal entity" />
        </SelectTrigger>
        <SelectContent>
          {legalEntities.map((entity) => (
            <SelectItem key={entity.id} value={entity.id}>
              {entity.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {problem ? <FieldError id={`${id}-problem`}>{problem}</FieldError> : null}
    </Field>
  );
}

function CurrencyField({
  entity,
  accepted,
  onAccept,
  problem,
  ref,
}: {
  entity: LegalEntityChoice;
  accepted: boolean;
  onAccept: (accepted: boolean) => void;
  problem: string | undefined;
  ref: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const { confirmedCurrency } = entity;

  if (confirmedCurrency) {
    return (
      <p className="text-sm text-muted-foreground wrap-anywhere">
        Its field account will use {confirmedCurrency.currency.toUpperCase()},
        the currency confirmed for {entity.name} on{" "}
        <Moment at={confirmedCurrency.confirmedAt} />.
      </p>
    );
  }

  return (
    <Field orientation="horizontal" data-invalid={problem !== undefined}>
      <Checkbox
        ref={ref}
        id={id}
        checked={accepted}
        onCheckedChange={onAccept}
        aria-invalid={problem !== undefined}
        aria-describedby={
          problem ? `${id}-description ${id}-problem` : `${id}-description`
        }
        expandTouchTarget
      />
      <FieldContent>
        <FieldLabel htmlFor={id} className="wrap-anywhere">
          Use {entity.currency.toUpperCase()} for the Field Accounts of{" "}
          {entity.name}
        </FieldLabel>
        <FieldDescription id={`${id}-description`}>
          This is the currency this legal entity records its gifts in. You
          confirm it once, and it can’t be changed on this page.
        </FieldDescription>
        {problem ? (
          <FieldError id={`${id}-problem`}>{problem}</FieldError>
        ) : null}
      </FieldContent>
    </Field>
  );
}

export function CreateSupportAssignmentForm({
  legalEntities,
  onCreated,
  onCancel,
}: {
  legalEntities: readonly LegalEntityChoice[];
  onCreated: () => void;
  onCancel: () => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const entityField = useRef<HTMLButtonElement>(null);
  const labelField = useRef<HTMLInputElement>(null);
  const currencyField = useRef<HTMLElement>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [acceptedCurrency, setAcceptedCurrency] = useState("");
  const [checked, setChecked] = useState(false);
  const flight = useSingleFlight();
  const create = useCreate(onCreated);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    if (create.error) {
      summary.current?.focus();
    }
  }, [create.error]);

  const only = legalEntities.length === 1 ? legalEntities[0] : undefined;
  const entity = only ?? legalEntities.find(({ id }) => id === chosen);

  const accepted =
    entity !== undefined && acceptedCurrency === currencyKey(entity);

  const found = problemsOf(entity, label.trim(), accepted);
  const problems = checked ? found : {};

  const focusField = (field: FieldName) => {
    const fields = {
      entity: entityField,
      label: labelField,
      currency: currencyField,
    };

    fields[field].current?.focus();
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (create.isPending) {
      return;
    }

    if (!entity || hasProblem(found)) {
      setChecked(true);
      requestAnimationFrame(() => summary.current?.focus());

      return;
    }

    const { confirmedCurrency } = entity;

    flight.start(() =>
      create.mutate(
        {
          legalEntityId: entity.id,
          label: label.trim(),
          currency: confirmedCurrency?.currency ?? entity.currency,
          currencyVersion: confirmedCurrency?.version ?? 0,
          confirmCurrency: confirmedCurrency === null,
        },
        { onSettled: flight.settle },
      ),
    );
  };

  return (
    <form
      noValidate
      aria-labelledby={headingId}
      onSubmit={submit}
      className="flex max-w-prose flex-col gap-6"
    >
      <h3
        ref={heading}
        id={headingId}
        tabIndex={-1}
        className="text-base font-medium"
      >
        New support assignment
      </h3>
      <ProblemSummary
        ref={summary}
        problems={problems}
        failure={create.error}
        onChoose={focusField}
      />
      {only ? null : (
        <LegalEntityField
          ref={entityField}
          legalEntities={legalEntities}
          value={chosen}
          onChange={setChosen}
          problem={problems.entity}
        />
      )}
      <LabeledField
        label="Name"
        description="Shown to finance staff only."
        error={problems.label}
      >
        <Input
          ref={labelField}
          autoComplete="off"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      </LabeledField>
      {entity ? (
        <CurrencyField
          key={entity.id}
          ref={currencyField}
          entity={entity}
          accepted={accepted}
          onAccept={(next) =>
            setAcceptedCurrency(next ? currencyKey(entity) : "")
          }
          problem={problems.currency}
        />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={create.isPending} focusableWhenDisabled>
          {create.isPending ? "Creating…" : "Create"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={create.isPending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
