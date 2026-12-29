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
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject, SubmitEvent } from "react";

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
import { readOwnListAgain } from "./read-again";
import {
  ASSOCIATED,
  END_REASONS,
  LAST_LINE,
  MAY_USE,
  NO_ACCESS,
  NO_SIGN_IN,
  savedWords,
} from "./support-person-words";
import type { Association, SavedTime } from "./support-person-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { useWorkers } from "@/features/mission-control/workers/workers-api";
import type { Worker } from "@/features/mission-control/workers/workers-api";

import { supportAssociationEndReasonSchema } from "@asym/api/field-accounts/answer";
import type {
  SupportAssociationEndReason,
  SupportPerson,
} from "@asym/api/field-accounts/answer";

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
  | { kind: "end"; person: SupportPerson; association: Association }
  | WithdrawForm;

interface FormProps {
  supportAssignmentId: string;
  readFailed: boolean;
  onSaved: (words: string) => void;
  onCancel: () => void;
}

const REASONS = supportAssociationEndReasonSchema.options;
const MAY_BE_SAVED = "It may have been saved";
const PASSED = "Choose a time that hasn’t passed.";

function chosenTime(value: string) {
  const at = new Date(value);
  const [year, month, day, hour, minute] = value.split(/[-T:]/u).map(Number);

  return /^\d{4}-/u.test(value) &&
    at.getUTCFullYear() <= 9999 &&
    at.getFullYear() === year &&
    at.getMonth() + 1 === month &&
    at.getDate() === day &&
    at.getHours() === hour &&
    at.getMinutes() === minute
    ? at
    : undefined;
}

function timeProblem(input: HTMLInputElement | null | undefined) {
  if (input?.validity.badInput) {
    return "Enter a complete date and time or clear the field.";
  }

  if (!input?.value || chosenTime(input.value)) {
    return null;
  }

  return /^\d{4}-/u.test(input.value)
    ? "Choose a time that exists in your time zone."
    : "Enter a valid date and time with a four-digit year.";
}

const NAMED_LEVELS = new Set<Worker["securityLevel"]>([
  "standard",
  "sensitive",
]);

function listedName({ displayName, publicAlias, securityLevel }: Worker) {
  return NAMED_LEVELS.has(securityLevel)
    ? displayName
    : publicAlias?.trim() || "Name withheld";
}

type Saving = {
  change: SupportPersonChange;
  name: string;
  time: SavedTime;
};

function useSave(
  {
    supportAssignmentId,
    onSaved,
  }: Pick<FormProps, "supportAssignmentId" | "onSaved">,
  name: string,
) {
  const queryClient = useQueryClient();
  const flight = useSingleFlight();
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);

  const unanswered = useRef<{
    content: string;
    commandId: string;
    sentAt: number;
  } | null>(null);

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
    onError: async (failure, { change }) => {
      if (isUnknownOutcome(failure)) {
        setUnconfirmed(JSON.stringify(change));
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
    send: (change: SupportPersonChange, time: SavedTime = "now") =>
      flight.start(() =>
        mutate({ change, name, time }, { onSettled: flight.settle }),
      ),
  };
}

function FormShell<Name extends string>({
  title,
  problemsAt,
  save,
  readFailed,
  submitText,
  change,
  timeAt,
  timeField,
  onChoose,
  onCancel,
  children,
}: {
  title: string;
  problemsAt: (now: number) => readonly Problem<Name>[];
  save: ReturnType<typeof useSave>;
  readFailed: boolean;
  submitText: string;
  change: SupportPersonChange | null;
  timeAt?: (now: number) => SavedTime;
  timeField?: { field: Name; ref: RefObject<HTMLInputElement | null> };
  onChoose: (field: Name) => void;
  onCancel: () => void;
  children: (problemOf: (field: Name) => string | undefined) => ReactNode;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [timeError, setTimeError] = useState<string | null>(null);
  const draft = JSON.stringify(change);
  const retry = save.unconfirmed === draft;
  const disabled = save.isPending || (readFailed && !retry);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const validate = (now: number, timeIssue: string | null) => {
    const issues = problemsAt(now);

    if (!timeField || !timeIssue) {
      return issues;
    }

    return [
      ...issues.filter(({ field }) => field !== timeField.field),
      {
        field: timeField.field,
        text: timeIssue,
      },
    ];
  };

  const problems = checkedAt === null ? [] : validate(checkedAt, timeError);

  const clearTimeError = () => {
    if (timeError) {
      setTimeError(timeProblem(timeField?.ref.current));
    }
  };

  const problemOf = (name: Name) =>
    problems.find(({ field }) => field === name)?.text;

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (disabled) {
      return;
    }

    const validationTime = save.askedAt(change);
    const timeIssue = timeProblem(timeField?.ref.current);
    setTimeError(timeIssue);

    if (validate(validationTime, timeIssue).length > 0) {
      setCheckedAt(validationTime);
      requestAnimationFrame(() => summary.current?.focus());

      return;
    }

    if (change) {
      save.send(change, timeAt?.(Date.now()));
    }
  };

  return (
    <form
      noValidate
      aria-labelledby={headingId}
      onInput={clearTimeError}
      onSubmit={submit}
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
            retry && problems.length === 0 ? MAY_BE_SAVED : "It wasn’t saved",
          unknown: MAY_BE_SAVED,
        }}
        onChoose={onChoose}
      />
      {save.unconfirmed && !retry && !save.isPending ? (
        <p role="status">
          Your earlier request may have been saved. Check the list before
          sending a different request.
        </p>
      ) : null}
      {children(problemOf)}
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
  const [worker, setWorker] = useState<Worker | null>(null);
  const [associate, setAssociate] = useState(false);
  const [giveAccess, setGiveAccess] = useState(false);
  const [starts, setStarts] = useState("");

  const save = useSave(
    { supportAssignmentId, onSaved },
    worker ? listedName(worker) : "",
  );

  const startsAt = associate ? chosenTime(starts) : undefined;

  const problemsAt = (now: number) => {
    const problems: Problem<"missionary" | "answer" | "starts">[] = [];

    if (!worker) {
      problems.push({ field: "missionary", text: "Choose a missionary." });
    }

    if (!associate && !giveAccess) {
      problems.push({ field: "answer", text: "Choose at least one." });
    }

    if (startsAt && startsAt.getTime() < now) {
      problems.push({ field: "starts", text: PASSED });
    }

    return problems;
  };

  return (
    <FormShell
      title="Add a person"
      readFailed={readFailed}
      timeField={associate ? { field: "starts", ref: startField } : undefined}
      submitText="Save"
      problemsAt={problemsAt}
      save={save}
      onCancel={onCancel}
      onChoose={(field) => {
        if (field === "missionary") {
          missionaryField.current?.querySelector("button")?.focus();
        } else {
          (field === "starts" ? startField : associateField).current?.focus();
        }
      }}
      change={
        worker && {
          action: "add",
          supportAssignmentId,
          workerId: worker.assignmentId,
          associate,
          giveAccess,
          startsAt: startsAt?.toISOString(),
        }
      }
      timeAt={() => (startsAt ? "chosen" : "now")}
    >
      {(problemOf) => (
        <>
          <MissionaryField
            fieldRef={missionaryField}
            listed={listed}
            problem={problemOf("missionary")}
            value={worker}
            readOnly={save.isPending}
            onChange={setWorker}
          />
          <Question
            ref={associateField}
            label={ASSOCIATED}
            description="This person takes part in this support. It doesn’t let them see anything."
            problem={problemOf("answer")}
            checked={associate}
            readOnly={save.isPending}
            onChange={setAssociate}
          />
          {associate ? (
            <StartField
              ref={startField}
              problem={problemOf("starts")}
              value={starts}
              readOnly={save.isPending}
              onChange={setStarts}
            />
          ) : null}
          <Question
            label={MAY_USE}
            description="This person can open this support account when they sign in."
            checked={giveAccess}
            readOnly={save.isPending}
            onChange={setGiveAccess}
          />
        </>
      )}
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
  const [starts, setStarts] = useState("");
  const save = useSave({ supportAssignmentId, onSaved }, person.name);
  const startsAt = chosenTime(starts);

  return (
    <FormShell
      title={`Associate ${person.name}`}
      readFailed={readFailed}
      timeField={{ field: "starts", ref: startField }}
      submitText="Associate"
      problemsAt={(now) =>
        startsAt && startsAt.getTime() < now
          ? [{ field: "starts", text: PASSED }]
          : []
      }
      save={save}
      onCancel={onCancel}
      onChoose={() => startField.current?.focus()}
      change={{
        action: "add",
        supportAssignmentId,
        workerId: person.workerId,
        associate: true,
        giveAccess: false,
        startsAt: startsAt?.toISOString(),
      }}
      timeAt={() => (startsAt ? "chosen" : "now")}
    >
      {(problemOf) => (
        <>
          <p>Starting this doesn’t change what they can see.</p>
          <StartField
            ref={startField}
            problem={problemOf("starts")}
            value={starts}
            readOnly={save.isPending}
            onChange={setStarts}
          />
        </>
      )}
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
  const save = useSave({ supportAssignmentId, onSaved }, person.name);

  return (
    <FormShell
      title={`Give access to ${person.name}`}
      readFailed={readFailed}
      submitText="Give access"
      problemsAt={() => []}
      save={save}
      onCancel={onCancel}
      onChoose={onCancel}
      change={{
        action: "add",
        supportAssignmentId,
        workerId: person.workerId,
        associate: false,
        giveAccess: true,
      }}
    >
      {() => (
        <p>
          They can open this support account when they sign in. Giving access
          doesn’t associate them with this support balance.
        </p>
      )}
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
  person: SupportPerson;
  listed: readonly SupportPerson[];
  association: Association;
  onWithdraw: (form: WithdrawForm) => void;
}) {
  const id = useId();
  const reasonField = useRef<HTMLFieldSetElement>(null);
  const endField = useRef<HTMLInputElement>(null);

  const [reason, setReason] = useState<SupportAssociationEndReason | null>(
    null,
  );

  const [ends, setEnds] = useState("");
  const save = useSave({ supportAssignmentId, onSaved }, person.name);
  const endsAt = chosenTime(ends);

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

  const endProblem = (now: number) => {
    if (!endsAt) {
      return null;
    }

    if (endsAt.getTime() < now) {
      return PASSED;
    }

    if (endsAt.getTime() < start) {
      return "Choose a time after the association starts.";
    }

    return presentEnd && endsAt.getTime() >= Date.parse(presentEnd)
      ? "Choose a time before the end it has now."
      : null;
  };

  const problemsAt = (now: number) => {
    const problems: Problem<"reason" | "ends">[] = [];
    const text = endProblem(now);

    if (!reason) {
      problems.push({ field: "reason", text: "Choose a reason." });
    }

    if (text) {
      problems.push({ field: "ends", text });
    }

    return problems;
  };

  const timeAt = (now: number): SavedTime => {
    if (start > now && (endsAt?.getTime() ?? start) === start) {
      return "never";
    }

    return endsAt ? "chosen" : "now";
  };

  return (
    <FormShell
      title={`${action} of ${person.name}`}
      readFailed={readFailed}
      timeField={{ field: "ends", ref: endField }}
      submitText={action}
      problemsAt={problemsAt}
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
      change={
        reason && {
          action: "end_association",
          supportAssignmentId,
          participantId: association.participantId,
          reason,
          endsAt: endsAt?.toISOString(),
        }
      }
      timeAt={timeAt}
    >
      {(problemOf) => (
        <>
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
                Access changed. Cancel and review the latest list before
                withdrawing access.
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
              value={reason}
              readOnly={save.isPending}
              onValueChange={(next) => {
                const chosen =
                  supportAssociationEndReasonSchema.safeParse(next);

                setReason(chosen.success ? chosen.data : null);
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
            value={ends}
            readOnly={save.isPending}
            onChange={setEnds}
          />
          <p>An end can only be moved to an earlier time.</p>
        </>
      )}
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
  const save = useSave({ supportAssignmentId, onSaved }, name);

  return (
    <FormShell
      title={`Withdraw access of ${name}`}
      readFailed={readFailed}
      submitText="Withdraw access"
      problemsAt={() => []}
      save={save}
      onCancel={onCancel}
      onChoose={onCancel}
      change={{
        action: "withdraw_access",
        supportAssignmentId,
        membershipId,
        grantVersion,
      }}
    >
      {() => (
        <>
          <p>
            They can’t open this support account from their next request on.
          </p>
          <p>Withdrawing access doesn’t end their association.</p>
        </>
      )}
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
