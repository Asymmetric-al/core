"use client";

import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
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
import { Input } from "@asym/ui/components/shadcn/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { useForm, useSelector } from "@tanstack/react-form";
import type { DeepKeys } from "@tanstack/react-form";
import type { z } from "zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { Moment } from "../_lib/moment";
import { useSingleFlight } from "../contributions/single-flight";
import {
  asksForIdentity,
  saveSupportPerson,
  supportPeopleQueryKey,
} from "./field-accounts-api";
import type { SupportPersonChange } from "./field-accounts-api";
import { ProblemSummary } from "./problem-summary";
import type { Problem } from "./problem-summary";
import {
  addPersonSchema,
  associateSchema,
  chosenTime,
  endAssociationSchema,
} from "./support-person-validation";
import { readOwnListAgain } from "./read-again";
import {
  ASSOCIATED,
  END_REASONS,
  LAST_LINE,
  MAY_USE,
  NO_ACCESS,
  NO_SIGN_IN,
  endTime,
  savedWords,
} from "./support-person-words";
import type {
  Association,
  ObservedPerson,
  SavedTime,
} from "./support-person-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { useWorkers } from "@/features/mission-control/workers/workers-api";
import type { Worker } from "@/features/mission-control/workers/workers-api";

import { supportAssociationEndReasonSchema } from "@asym/api/field-accounts/answer";
import type { SupportPerson } from "@asym/api/field-accounts/answer";

type KnownWorker = { workerId: string; name: string };

type WithdrawForm = {
  kind: "withdraw";
  name: string;
  membershipId: string;
  grantVersion: string;
};

export type PersonForm =
  | { kind: "add" }
  | { kind: "associate"; person: KnownWorker }
  | { kind: "give"; person: KnownWorker }
  | { kind: "end"; person: ObservedPerson; association: Association }
  | WithdrawForm;

interface FormProps {
  supportAssignmentId: string;
  readFailed: boolean;
  onSaved: (words: string) => void;
  onCancel: () => void;
}

const REASONS = supportAssociationEndReasonSchema.options;
const MAY_BE_SAVED = "It may have been saved";

const NAMED_LEVELS = new Set<Worker["securityLevel"]>([
  "standard",
  "sensitive",
]);

function listedName({ displayName, publicAlias, securityLevel }: Worker) {
  return NAMED_LEVELS.has(securityLevel)
    ? displayName
    : publicAlias?.trim() || "Name withheld";
}

type Attempt = { content: string; commandId: string; sentAt: number };

type Saving = {
  change: SupportPersonChange;
  name: string;
  time: SavedTime;
};

function useSave({
  supportAssignmentId,
  onSaved,
}: Pick<FormProps, "supportAssignmentId" | "onSaved">) {
  const queryClient = useQueryClient();
  const flight = useSingleFlight();
  const [unconfirmed, setUnconfirmed] = useState<Attempt | null>(null);
  const unanswered = useRef<Attempt | null>(null);

  const readAgain = () =>
    readOwnListAgain(queryClient, supportPeopleQueryKey(supportAssignmentId));

  const { mutate, error, isPending, variables } = useMutation({
    mutationFn: ({ change }: Saving) => {
      const content = JSON.stringify(change);

      const last =
        unanswered.current?.content === content
          ? unanswered.current
          : { content, commandId: crypto.randomUUID(), sentAt: Date.now() };

      if (last !== unanswered.current) {
        setUnconfirmed(null);
        unanswered.current = last;
      }

      return saveSupportPerson({ ...change, commandId: last.commandId });
    },
    onSuccess: async (saved, { name: savedName, time }) => {
      await readAgain();
      onSaved(savedWords(savedName, saved, time));
    },
    onError: async (failure) => {
      if (isUnknownOutcome(failure)) {
        setUnconfirmed(unanswered.current);
      } else if (!asksForIdentity(failure)) {
        setUnconfirmed(null);
        unanswered.current = null;
      }

      await readAgain();
    },
  });

  return {
    error,
    submitted: JSON.stringify(variables?.change),
    isPending,
    unconfirmed,
    askedAt: (change: SupportPersonChange | null) =>
      unanswered.current?.content === JSON.stringify(change)
        ? unanswered.current.sentAt
        : Date.now(),
    send: (saving: Saving) =>
      flight.start(() => mutate(saving, { onSettled: flight.settle })),
  };
}

function usePersonForm<Values, Name extends string>({
  defaultValues,
  fields,
  dateField,
  schema,
  request,
  save,
  readFailed,
}: {
  defaultValues: Values;
  fields: readonly Name[];
  dateField: DeepKeys<Values>;
  schema: (now: number) => z.ZodType<Values, Values>;
  request: (values: Values) => Saving | null;
  save: ReturnType<typeof useSave>;
  readFailed: boolean;
}) {
  const checkedAt = useRef<number | null>(null);
  const summary = useRef<HTMLDivElement>(null);

  const focusSummary = () => {
    requestAnimationFrame(() => summary.current?.focus());
  };

  const form = useForm({
    defaultValues,
    validators: {
      onChange: ({ value, formApi }) => {
        const { unconfirmed } = save;

        const now =
          unconfirmed &&
          unconfirmed.content === JSON.stringify(request(value)?.change)
            ? unconfirmed.sentAt
            : checkedAt.current;

        return now === null
          ? undefined
          : formApi.parseValuesWithSchema(schema(now));
      },
    },
    onSubmitInvalid: focusSummary,
    onSubmit: ({ value }) => {
      const saving = request(value);

      if (
        saving &&
        (!readFailed ||
          save.unconfirmed?.content === JSON.stringify(saving.change))
      ) {
        save.send(saving);
      }
    },
  });

  const values = useSelector(form.store, (state) => state.values);
  const errors = useSelector(form.store, (state) => state.errorMap.onChange);
  const change = request(values)?.change ?? null;

  const problemOf = (field: Name) => errors?.[field]?.[0]?.message;

  const problems = fields.flatMap((field) => {
    const text = problemOf(field);

    return text ? [{ field, text }] : [];
  });

  const submit = () => {
    if (form.state.isSubmitting) {
      return;
    }

    checkedAt.current = save.askedAt(change);
    runDetached(form.validateField(dateField, "submit"));

    if (!form.state.isValid) {
      focusSummary();

      return;
    }

    runDetached(form.handleSubmit());
  };

  return {
    values,
    setFieldValue: form.setFieldValue,
    problemOf,
    submission: { change, problems, summary, submit },
  };
}

function FormShell<Name extends string>({
  title,
  save,
  readFailed,
  submitText,
  change,
  problems,
  summary,
  submit,
  onChoose,
  onCancel,
  children,
}: {
  title: string;
  save: ReturnType<typeof useSave>;
  readFailed: boolean;
  submitText: string;
  change: SupportPersonChange | null;
  problems?: readonly Problem<Name>[];
  summary?: RefObject<HTMLDivElement | null>;
  submit: () => void;
  onChoose?: (field: Name) => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const draft = JSON.stringify(change);
  const { unconfirmed } = save;
  const retry = unconfirmed?.content === draft;
  const disabled = save.isPending || (readFailed && !retry);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <form
      noValidate
      aria-labelledby={headingId}
      onSubmit={(event) => {
        event.preventDefault();

        if (!disabled) {
          submit();
        }
      }}
      className="flex max-w-prose min-w-0 flex-col gap-4"
    >
      <h4
        ref={heading}
        id={headingId}
        tabIndex={-1}
        className="text-base font-medium"
      >
        {title}
      </h4>
      <ProblemSummary
        ref={summary}
        problems={problems}
        failure={save.submitted === draft ? save.error : null}
        titles={{
          refused:
            retry && (problems?.length ?? 0) === 0
              ? MAY_BE_SAVED
              : "It wasn’t saved",
          unknown: MAY_BE_SAVED,
        }}
        onChoose={onChoose}
      />
      {unconfirmed && !retry && !save.isPending ? (
        <p role="status">
          Your earlier request may have been saved. Check the list before
          sending a different request.
        </p>
      ) : null}
      {children}
      <p>Responsibilities and notification preferences stay the same.</p>
      <p className="font-medium">{LAST_LINE}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          aria-disabled={disabled}
          data-disabled={disabled ? "" : undefined}
        >
          {save.isPending ? "Saving…" : submitText}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={save.isPending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

interface TimeFieldProps {
  problem: string | undefined;
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
  ref: RefObject<HTMLInputElement | null>;
}

function TimeField({
  label,
  description,
  problem,
  value,
  readOnly,
  onChange,
  ref,
}: TimeFieldProps & { label: string; description: string }) {
  return (
    <LabeledField label={label} description={description} error={problem}>
      <Input
        ref={ref}
        type="datetime-local"
        value={value}
        readOnly={readOnly}
        onInput={(event) => {
          if (event.currentTarget.value === value) {
            onChange(value);
          }
        }}
        onChange={(event) => onChange(event.target.value)}
      />
    </LabeledField>
  );
}

function StartField(props: TimeFieldProps) {
  return (
    <TimeField
      label="Starts"
      description="In your own time zone. Leave it empty to start now."
      {...props}
    />
  );
}

function Question({
  label,
  description,
  problem,
  checked,
  readOnly,
  onChange,
  ref,
}: {
  label: string;
  description: string;
  problem?: string;
  checked: boolean;
  readOnly: boolean;
  onChange: (checked: boolean) => void;
  ref?: RefObject<HTMLElement | null>;
}) {
  const id = useId();

  return (
    <Field orientation="horizontal" data-invalid={problem !== undefined}>
      <Checkbox
        ref={ref}
        id={id}
        checked={checked}
        readOnly={readOnly}
        onCheckedChange={onChange}
        aria-invalid={problem !== undefined}
        aria-describedby={
          problem ? `${id}-description ${id}-problem` : `${id}-description`
        }
        expandTouchTarget
      />
      <FieldContent className="min-w-0">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription id={`${id}-description`}>
          {description}
        </FieldDescription>
        {problem ? (
          <FieldError id={`${id}-problem`}>{problem}</FieldError>
        ) : null}
      </FieldContent>
    </Field>
  );
}

function MissionaryField({
  listed,
  problem,
  value,
  readOnly,
  onChange,
  fieldRef,
}: {
  listed: readonly SupportPerson[];
  problem: string | undefined;
  value: Worker | null;
  readOnly: boolean;
  onChange: (worker: Worker | null) => void;
  fieldRef: RefObject<HTMLDivElement | null>;
}) {
  const id = useId();
  const { data, isLoadingError, isFetching, refetch } = useWorkers();

  if (isLoadingError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <p>The missionaries couldn’t load.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isFetching}
            focusableWhenDisabled
            onClick={() => runDetached(refetch())}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const here = new Set(listed.map(({ personId }) => personId));

  const offered = (data ?? []).filter(
    ({ partyId, assignmentId }) =>
      !here.has(partyId) && assignmentId !== value?.assignmentId,
  );

  const choices = value ? [value, ...offered] : offered;

  return (
    <Field ref={fieldRef} data-invalid={problem !== undefined}>
      <FieldLabel id={`${id}-label`} htmlFor={id}>
        Missionary
      </FieldLabel>
      <SearchableSelect
        id={id}
        aria-labelledby={`${id}-label`}
        aria-invalid={problem !== undefined}
        aria-describedby={problem ? `${id}-hint ${id}-problem` : `${id}-hint`}
        searchLabel="Search missionaries by name or alias"
        items={choices.map(({ assignmentId, displayName, publicAlias }) => ({
          value: assignmentId,
          label: publicAlias
            ? `${displayName} (alias ${publicAlias})`
            : displayName,
        }))}
        value={value?.assignmentId ?? null}
        onValueChange={(next) =>
          onChange(
            choices.find(({ assignmentId }) => assignmentId === next) ?? null,
          )
        }
        disabled={!data}
        readOnly={readOnly}
        required
        placeholder={data ? "Choose a missionary" : "Loading missionaries…"}
      />
      <FieldDescription id={`${id}-hint`}>
        People already on this list aren’t offered.
      </FieldDescription>
      {problem ? <FieldError id={`${id}-problem`}>{problem}</FieldError> : null}
      {value && !value.hasLogin ? <p>{NO_SIGN_IN}</p> : null}
    </Field>
  );
}

function AddForm({
  supportAssignmentId,
  readFailed,
  listed,
  onSaved,
  onCancel,
}: FormProps & { listed: readonly SupportPerson[] }) {
  const missionaryField = useRef<HTMLDivElement>(null);
  const associateField = useRef<HTMLElement>(null);
  const startField = useRef<HTMLInputElement>(null);
  const save = useSave({ supportAssignmentId, onSaved });

  const { values, setFieldValue, problemOf, submission } = usePersonForm({
    defaultValues: {
      missionary: null,
      associate: false,
      giveAccess: false,
      starts: "",
    },
    fields: ["missionary", "associate", "starts"],
    dateField: "starts",
    schema: (now) =>
      addPersonSchema(now, startField.current?.validity.badInput ?? false),
    request: ({ missionary, associate, giveAccess, starts }) => {
      if (!missionary) {
        return null;
      }

      const startsAt = associate ? chosenTime(starts) : undefined;

      return {
        name: listedName(missionary),
        change: {
          action: "add",
          supportAssignmentId,
          workerId: missionary.assignmentId,
          associate,
          giveAccess,
          startsAt: startsAt?.toISOString(),
        },
        time: startsAt ? "chosen" : "now",
      };
    },
    save,
    readFailed,
  });

  return (
    <FormShell
      title="Add a person"
      readFailed={readFailed}
      submitText="Save"
      {...submission}
      save={save}
      onCancel={onCancel}
      onChoose={(field) => {
        if (field === "missionary") {
          missionaryField.current?.querySelector("button")?.focus();
        } else {
          (field === "starts" ? startField : associateField).current?.focus();
        }
      }}
    >
      <MissionaryField
        fieldRef={missionaryField}
        listed={listed}
        problem={problemOf("missionary")}
        value={values.missionary}
        readOnly={save.isPending}
        onChange={(next) => setFieldValue("missionary", next)}
      />
      <Question
        ref={associateField}
        label={ASSOCIATED}
        description="This person takes part in this support. It doesn’t let them see anything."
        problem={problemOf("associate")}
        checked={values.associate}
        readOnly={save.isPending}
        onChange={(next) => setFieldValue("associate", next)}
      />
      {values.associate ? (
        <StartField
          ref={startField}
          problem={problemOf("starts")}
          value={values.starts}
          readOnly={save.isPending}
          onChange={(next) => setFieldValue("starts", next)}
        />
      ) : null}
      <Question
        label={MAY_USE}
        description="This person can open this support account when they sign in, if your organization shows it to missionaries."
        checked={values.giveAccess}
        readOnly={save.isPending}
        onChange={(next) => setFieldValue("giveAccess", next)}
      />
    </FormShell>
  );
}

function AssociateForm({
  person,
  supportAssignmentId,
  readFailed,
  onSaved,
  onCancel,
}: FormProps & { person: KnownWorker }) {
  const startField = useRef<HTMLInputElement>(null);
  const save = useSave({ supportAssignmentId, onSaved });

  const { values, setFieldValue, problemOf, submission } = usePersonForm({
    defaultValues: { starts: "" },
    fields: ["starts"],
    dateField: "starts",
    schema: (now) =>
      associateSchema(now, startField.current?.validity.badInput ?? false),
    request: ({ starts }) => {
      const startsAt = chosenTime(starts);

      return {
        name: person.name,
        change: {
          action: "add",
          supportAssignmentId,
          workerId: person.workerId,
          associate: true,
          giveAccess: false,
          startsAt: startsAt?.toISOString(),
        },
        time: startsAt ? "chosen" : "now",
      };
    },
    save,
    readFailed,
  });

  return (
    <FormShell
      title={`Associate ${person.name}`}
      readFailed={readFailed}
      submitText="Associate"
      {...submission}
      save={save}
      onCancel={onCancel}
      onChoose={() => startField.current?.focus()}
    >
      <p>Starting this doesn’t change what they can see.</p>
      <StartField
        ref={startField}
        problem={problemOf("starts")}
        value={values.starts}
        readOnly={save.isPending}
        onChange={(next) => setFieldValue("starts", next)}
      />
    </FormShell>
  );
}

function GiveForm({
  person,
  supportAssignmentId,
  readFailed,
  onSaved,
  onCancel,
}: FormProps & { person: KnownWorker }) {
  const save = useSave({ supportAssignmentId, onSaved });

  const change: SupportPersonChange = {
    action: "add",
    supportAssignmentId,
    workerId: person.workerId,
    associate: false,
    giveAccess: true,
  };

  return (
    <FormShell
      title={`Give access to ${person.name}`}
      readFailed={readFailed}
      submitText="Give access"
      save={save}
      onCancel={onCancel}
      change={change}
      submit={() => save.send({ change, name: person.name, time: "now" })}
    >
      <p>
        They can open this support account when they sign in, if your
        organization shows it to missionaries. Giving access doesn’t associate
        them with this support balance.
      </p>
    </FormShell>
  );
}

function EndForm({
  person,
  listed,
  association,
  supportAssignmentId,
  readFailed,
  onSaved,
  onCancel,
  onWithdraw,
}: FormProps & {
  person: ObservedPerson;
  listed: readonly SupportPerson[];
  association: Association;
  onWithdraw: (form: WithdrawForm) => void;
}) {
  const id = useId();
  const reasonField = useRef<HTMLFieldSetElement>(null);
  const endField = useRef<HTMLInputElement>(null);

  const save = useSave({ supportAssignmentId, onSaved });

  const latest = listed.find(
    ({ personId }) => personId === person.personId,
  )?.access;

  const reviewed =
    latest?.length === person.access.length &&
    person.access.every(({ membershipId, grantVersion }) =>
      latest.some(
        (grant) =>
          grant.membershipId === membershipId &&
          grant.grantVersion === grantVersion,
      ),
    )
      ? person.access
      : null;

  const start = Date.parse(association.startsAt);
  const presentEnd = association.endsAt;
  const action = presentEnd ? "Change the end" : "End association";

  const { values, setFieldValue, problemOf, submission } = usePersonForm({
    defaultValues: { reason: null, ends: "" },
    fields: ["reason", "ends"],
    dateField: "ends",
    schema: (now) =>
      endAssociationSchema(
        now,
        endField.current?.validity.badInput ?? false,
        start,
        presentEnd,
      ),
    request: ({ reason, ends }) => {
      if (!reason) {
        return null;
      }

      const endsAt = chosenTime(ends);

      return {
        name: person.name,
        change: {
          action: "end_association",
          supportAssignmentId,
          participantId: association.participantId,
          reason,
          endsAt: endsAt?.toISOString(),
        },
        time: endTime(start, person.observedAt, endsAt),
      };
    },
    save,
    readFailed,
  });

  return (
    <FormShell
      title={`${action} of ${person.name}`}
      readFailed={readFailed}
      submitText={action}
      {...submission}
      save={save}
      onCancel={onCancel}
      onChoose={(field) => {
        if (field === "ends") {
          endField.current?.focus();
        } else {
          reasonField.current
            ?.querySelector<HTMLElement>("[role=radio]")
            ?.focus();
        }
      }}
    >
      <div className="flex flex-col gap-2">
        <p>
          From <Moment at={association.startsAt} />
          {presentEnd ? (
            <>
              {" "}
              until <Moment at={presentEnd} />
            </>
          ) : null}
        </p>
        <p>Ending this doesn’t change what they can see.</p>
        {reviewed === null ? (
          <p role="status">
            Access changed. Cancel and review the latest list before withdrawing
            access.
          </p>
        ) : null}
        {reviewed?.length === 0 ? <p>{NO_ACCESS}</p> : null}
        {reviewed?.map(({ membershipId, grantVersion }) => (
          <div
            key={membershipId}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <p>{MAY_USE}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={save.isPending || readFailed}
              onClick={() =>
                onWithdraw({
                  kind: "withdraw",
                  name: person.name,
                  membershipId,
                  grantVersion,
                })
              }
            >
              Withdraw access
            </Button>
          </div>
        ))}
      </div>
      <FieldSet ref={reasonField}>
        <FieldLegend id={`${id}-reason`} variant="label">
          Reason
        </FieldLegend>
        <RadioGroup
          aria-labelledby={`${id}-reason`}
          aria-invalid={problemOf("reason") !== undefined}
          aria-describedby={problemOf("reason") && `${id}-reason-problem`}
          required
          value={values.reason}
          readOnly={save.isPending}
          onValueChange={(next) => {
            const chosen = supportAssociationEndReasonSchema.safeParse(next);

            setFieldValue("reason", chosen.success ? chosen.data : null);
          }}
        >
          {REASONS.map((option) => (
            <Field key={option} orientation="horizontal">
              <RadioGroupItem id={`${id}-${option}`} value={option} />
              <FieldLabel htmlFor={`${id}-${option}`}>
                {END_REASONS[option]}
              </FieldLabel>
            </Field>
          ))}
        </RadioGroup>
        {problemOf("reason") ? (
          <FieldError id={`${id}-reason-problem`}>
            {problemOf("reason")}
          </FieldError>
        ) : null}
      </FieldSet>
      <TimeField
        ref={endField}
        label="Ends"
        problem={problemOf("ends")}
        description="In your own time zone. Leave it empty to end an active association now or cancel one that hasn’t started."
        value={values.ends}
        readOnly={save.isPending}
        onChange={(next) => setFieldValue("ends", next)}
      />
      <p>An end can only be moved to an earlier time.</p>
    </FormShell>
  );
}

function WithdrawAccessForm({
  name,
  membershipId,
  grantVersion,
  supportAssignmentId,
  readFailed,
  onSaved,
  onCancel,
}: FormProps & Omit<WithdrawForm, "kind">) {
  const save = useSave({ supportAssignmentId, onSaved });

  const change: SupportPersonChange = {
    action: "withdraw_access",
    supportAssignmentId,
    membershipId,
    grantVersion,
  };

  return (
    <FormShell
      title={`Withdraw access of ${name}`}
      readFailed={readFailed}
      submitText="Withdraw access"
      save={save}
      onCancel={onCancel}
      change={change}
      submit={() => save.send({ change, name, time: "now" })}
    >
      <p>They can’t open this support account from their next request on.</p>
      <p>Withdrawing access doesn’t end their association.</p>
    </FormShell>
  );
}

export function SupportPersonForm({
  form,
  listed,
  onWithdraw,
  ...props
}: FormProps & {
  form: PersonForm;
  listed: readonly SupportPerson[];
  onWithdraw: (form: WithdrawForm) => void;
}) {
  if (form.kind === "add") {
    return <AddForm {...props} listed={listed} />;
  }

  if (form.kind === "associate") {
    return <AssociateForm {...props} person={form.person} />;
  }

  if (form.kind === "give") {
    return <GiveForm {...props} person={form.person} />;
  }

  return form.kind === "end" ? (
    <EndForm
      {...props}
      person={form.person}
      listed={listed}
      association={form.association}
      onWithdraw={onWithdraw}
    />
  ) : (
    <WithdrawAccessForm
      {...props}
      name={form.name}
      membershipId={form.membershipId}
      grantVersion={form.grantVersion}
    />
  );
}
