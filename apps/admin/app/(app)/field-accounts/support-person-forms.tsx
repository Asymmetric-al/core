"use client";

import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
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
import { useSingleFlight } from "../contributions/single-flight";
import {
  FIELD_ACCOUNTS_QUERY_KEY,
  asksForIdentity,
  saveSupportPerson,
} from "./field-accounts-api";
import type { SupportPersonChange } from "./field-accounts-api";
import { ProblemSummary } from "./problem-summary";
import type { Problem } from "./problem-summary";
import {
  ASSOCIATED,
  END_REASONS,
  LAST_LINE,
  MAY_USE,
  NO_ACCESS,
  NO_SIGN_IN,
  savedWords,
} from "./support-person-words";
import type { Association } from "./support-person-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { useWorkers } from "@/features/mission-control/workers/workers-api";

import { supportAssociationEndReasonSchema } from "@asym/api/field-accounts/answer";
import type {
  SupportAssociationEndReason,
  SupportPerson,
} from "@asym/api/field-accounts/answer";

type KnownWorker = { workerId: string; name: string };

type WithdrawForm = { kind: "withdraw"; name: string; membershipId: string };

export type PersonForm =
  | { kind: "add" }
  | { kind: "associate"; person: KnownWorker }
  | { kind: "give"; person: KnownWorker }
  | { kind: "end"; person: SupportPerson; association: Association }
  | WithdrawForm;

interface FormProps {
  supportAssignmentId: string;
  onSaved: (words: string) => void;
  onCancel: () => void;
}

const REASONS = supportAssociationEndReasonSchema.options;
const PASSED = "Choose a time that hasn’t passed.";

function chosenTime(value: string) {
  const at = new Date(value);

  return Number.isNaN(at.getTime()) ? undefined : at;
}

function hasChosenTime(change: SupportPersonChange) {
  if (change.action === "add") {
    return change.startsAt !== undefined;
  }

  return change.action === "end_association" && change.endsAt !== undefined;
}

function useSave(name: string, onSaved: (words: string) => void) {
  const queryClient = useQueryClient();
  const flight = useSingleFlight();

  const unanswered = useRef<{ content: string; commandId: string } | null>(
    null,
  );

  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY });

  const { mutate, error, isPending } = useMutation({
    mutationFn: (change: SupportPersonChange) => {
      const content = JSON.stringify(change);

      const last =
        unanswered.current?.content === content
          ? unanswered.current
          : { content, commandId: crypto.randomUUID() };

      unanswered.current = last;

      return saveSupportPerson({ ...change, commandId: last.commandId });
    },
    onSuccess: async (saved, change) => {
      await readAgain();
      onSaved(savedWords(name, saved, hasChosenTime(change)));
    },
    onError: async (failure) => {
      if (!isUnknownOutcome(failure)) {
        unanswered.current = null;
      }

      await readAgain();
    },
  });

  return {
    error,
    isPending,
    send: (change: SupportPersonChange) =>
      flight.start(() => mutate(change, { onSettled: flight.settle })),
  };
}

function FormShell<Name extends string>({
  title,
  problems,
  save,
  submitText,
  onChoose,
  onSubmit,
  onCancel,
  children,
}: {
  title: string;
  problems: readonly Problem<Name>[];
  save: ReturnType<typeof useSave>;
  submitText: string;
  onChoose: (field: Name) => void;
  onSubmit: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    if (save.error && !asksForIdentity(save.error)) {
      summary.current?.focus();
    }
  }, [save.error]);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (save.isPending) {
      return;
    }

    if (problems.length > 0) {
      setChecked(true);
      requestAnimationFrame(() => summary.current?.focus());

      return;
    }

    onSubmit();
  };

  return (
    <form
      noValidate
      aria-labelledby={headingId}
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
        problems={checked ? problems : []}
        failure={save.error}
        titles={{
          refused: "It wasn’t saved",
          unknown: "It may have been saved",
        }}
        onChoose={onChoose}
      />
      {children}
      <p className="font-medium">{LAST_LINE}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          aria-disabled={save.isPending}
          className="aria-disabled:cursor-default aria-disabled:opacity-50"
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

function TimeField({
  label,
  description,
  value,
  onChange,
  ref,
}: {
  label: string;
  description: string;
  value: string;
  onChange: (value: string) => void;
  ref: RefObject<HTMLInputElement | null>;
}) {
  return (
    <LabeledField label={label} description={description}>
      <Input
        ref={ref}
        type="datetime-local"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </LabeledField>
  );
}

function StartField(props: {
  value: string;
  onChange: (value: string) => void;
  ref: RefObject<HTMLInputElement | null>;
}) {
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
  checked,
  onChange,
  ref,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  ref?: RefObject<HTMLElement | null>;
}) {
  const id = useId();

  return (
    <Field orientation="horizontal">
      <Checkbox
        ref={ref}
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        aria-describedby={`${id}-description`}
        expandTouchTarget
      />
      <FieldContent className="min-w-0">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription id={`${id}-description`}>
          {description}
        </FieldDescription>
      </FieldContent>
    </Field>
  );
}

function MissionaryField({
  listed,
  value,
  onChange,
  fieldRef,
}: {
  listed: readonly SupportPerson[];
  value: string | null;
  onChange: (worker: KnownWorker | null) => void;
  fieldRef: RefObject<HTMLDivElement | null>;
}) {
  const id = useId();
  const { data, isError, isFetching, refetch } = useWorkers();

  if (isError) {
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

  const choices = (data ?? []).filter(({ partyId }) => !here.has(partyId));

  const chosen = choices.find(({ assignmentId }) => assignmentId === value);

  return (
    <Field ref={fieldRef}>
      <FieldLabel id={`${id}-label`} htmlFor={id}>
        Missionary
      </FieldLabel>
      <SearchableSelect
        id={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        searchLabel="Search missionaries by name or alias"
        items={choices.map(({ assignmentId, displayName, publicAlias }) => ({
          value: assignmentId,
          label: publicAlias
            ? `${displayName} (alias ${publicAlias})`
            : displayName,
        }))}
        value={chosen?.assignmentId ?? null}
        onValueChange={(next) => {
          const worker = choices.find(
            ({ assignmentId }) => assignmentId === next,
          );

          onChange(
            worker
              ? { workerId: worker.assignmentId, name: worker.displayName }
              : null,
          );
        }}
        disabled={!data}
        required
        placeholder={data ? "Choose a missionary" : "Loading missionaries…"}
      />
      <FieldDescription id={`${id}-hint`}>
        People already on this list aren’t offered.
      </FieldDescription>
      {chosen && !chosen.hasLogin ? (
        <p>{NO_SIGN_IN}. You can associate them now and give access later.</p>
      ) : null}
    </Field>
  );
}

function AddForm({
  supportAssignmentId,
  listed,
  onSaved,
  onCancel,
}: FormProps & { listed: readonly SupportPerson[] }) {
  const missionaryField = useRef<HTMLDivElement>(null);
  const associateField = useRef<HTMLElement>(null);
  const startField = useRef<HTMLInputElement>(null);
  const [worker, setWorker] = useState<KnownWorker | null>(null);
  const [associate, setAssociate] = useState(false);
  const [giveAccess, setGiveAccess] = useState(false);
  const [starts, setStarts] = useState("");
  const [openedAt] = useState(() => Date.now());
  const save = useSave(worker?.name ?? "", onSaved);
  const startsAt = associate ? chosenTime(starts) : undefined;
  const problems: Problem<"missionary" | "answer" | "starts">[] = [];

  if (!worker) {
    problems.push({ field: "missionary", text: "Choose a missionary." });
  }

  if (!associate && !giveAccess) {
    problems.push({ field: "answer", text: "Choose at least one." });
  }

  if (startsAt && startsAt.getTime() < openedAt) {
    problems.push({ field: "starts", text: PASSED });
  }

  return (
    <FormShell
      title="Add a person"
      submitText="Save"
      problems={problems}
      save={save}
      onCancel={onCancel}
      onChoose={(field) => {
        if (field === "missionary") {
          missionaryField.current?.querySelector("button")?.focus();
        } else {
          (field === "starts" ? startField : associateField).current?.focus();
        }
      }}
      onSubmit={() => {
        if (worker) {
          save.send({
            action: "add",
            supportAssignmentId,
            workerId: worker.workerId,
            associate,
            giveAccess,
            startsAt: startsAt?.toISOString(),
          });
        }
      }}
    >
      <MissionaryField
        fieldRef={missionaryField}
        listed={listed}
        value={worker?.workerId ?? null}
        onChange={setWorker}
      />
      <Question
        ref={associateField}
        label={ASSOCIATED}
        description="This person takes part in this support. It doesn’t let them see anything."
        checked={associate}
        onChange={setAssociate}
      />
      {associate ? (
        <StartField ref={startField} value={starts} onChange={setStarts} />
      ) : null}
      <Question
        label={MAY_USE}
        description="This person can open this support account when they sign in."
        checked={giveAccess}
        onChange={setGiveAccess}
      />
    </FormShell>
  );
}

function AssociateForm({
  person,
  supportAssignmentId,
  onSaved,
  onCancel,
}: FormProps & { person: KnownWorker }) {
  const startField = useRef<HTMLInputElement>(null);
  const [starts, setStarts] = useState("");
  const [openedAt] = useState(() => Date.now());
  const save = useSave(person.name, onSaved);
  const startsAt = chosenTime(starts);

  return (
    <FormShell
      title={`Associate ${person.name}`}
      submitText="Associate"
      problems={
        startsAt && startsAt.getTime() < openedAt
          ? [{ field: "starts", text: PASSED }]
          : []
      }
      save={save}
      onCancel={onCancel}
      onChoose={() => startField.current?.focus()}
      onSubmit={() =>
        save.send({
          action: "add",
          supportAssignmentId,
          workerId: person.workerId,
          associate: true,
          giveAccess: false,
          startsAt: startsAt?.toISOString(),
        })
      }
    >
      <p>Starting this doesn’t change what they can see.</p>
      <StartField ref={startField} value={starts} onChange={setStarts} />
    </FormShell>
  );
}

function GiveForm({
  person,
  supportAssignmentId,
  onSaved,
  onCancel,
}: FormProps & { person: KnownWorker }) {
  const save = useSave(person.name, onSaved);

  return (
    <FormShell
      title={`Give access to ${person.name}`}
      submitText="Give access"
      problems={[]}
      save={save}
      onCancel={onCancel}
      onChoose={onCancel}
      onSubmit={() =>
        save.send({
          action: "add",
          supportAssignmentId,
          workerId: person.workerId,
          associate: false,
          giveAccess: true,
        })
      }
    >
      <p>
        They can open this support account when they sign in. Giving access
        doesn’t associate them with this support balance.
      </p>
    </FormShell>
  );
}

function EndForm({
  person,
  association,
  supportAssignmentId,
  onSaved,
  onCancel,
  onWithdraw,
}: FormProps & {
  person: SupportPerson;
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
  const [openedAt] = useState(() => Date.now());
  const save = useSave(person.name, onSaved);
  const endsAt = chosenTime(ends);
  const problems: Problem<"reason" | "ends">[] = [];

  if (!reason) {
    problems.push({ field: "reason", text: "Choose a reason." });
  }

  if (endsAt && endsAt.getTime() < openedAt) {
    problems.push({ field: "ends", text: PASSED });
  } else if (endsAt && endsAt.getTime() < Date.parse(association.startsAt)) {
    problems.push({
      field: "ends",
      text: "Choose a time after the association starts.",
    });
  }

  return (
    <FormShell
      title={`End association of ${person.name}`}
      submitText="End association"
      problems={problems}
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
      onSubmit={() => {
        if (reason) {
          save.send({
            action: "end_association",
            supportAssignmentId,
            participantId: association.participantId,
            reason,
            endsAt: endsAt?.toISOString(),
          });
        }
      }}
    >
      <div className="flex flex-col gap-2">
        <p>Ending this doesn’t change what they can see.</p>
        {person.access.length === 0 ? <p>{NO_ACCESS}</p> : null}
        {person.access.map(({ membershipId }) => (
          <div
            key={membershipId}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <p>{MAY_USE}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={save.isPending}
              onClick={() =>
                onWithdraw({
                  kind: "withdraw",
                  name: person.name,
                  membershipId,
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
          value={reason}
          onValueChange={(next) => {
            const chosen = supportAssociationEndReasonSchema.safeParse(next);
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
      </FieldSet>
      <TimeField
        ref={endField}
        label="Ends"
        description="In your own time zone. Leave it empty to end it now."
        value={ends}
        onChange={setEnds}
      />
    </FormShell>
  );
}

function WithdrawAccessForm({
  name,
  membershipId,
  supportAssignmentId,
  onSaved,
  onCancel,
}: FormProps & { name: string; membershipId: string }) {
  const save = useSave(name, onSaved);

  return (
    <FormShell
      title={`Withdraw access of ${name}`}
      submitText="Withdraw access"
      problems={[]}
      save={save}
      onCancel={onCancel}
      onChoose={onCancel}
      onSubmit={() =>
        save.send({
          action: "withdraw_access",
          supportAssignmentId,
          membershipId,
        })
      }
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
      association={form.association}
      onWithdraw={onWithdraw}
    />
  ) : (
    <WithdrawAccessForm
      {...props}
      name={form.name}
      membershipId={form.membershipId}
    />
  );
}
