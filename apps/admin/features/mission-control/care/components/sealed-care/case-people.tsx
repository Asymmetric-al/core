"use client";

import { readKeptLoad } from "@asym/database/load-failure";
import { SEALED_CARE_REVIEW_FIRST } from "@asym/database/sealed-care";
import type {
  SealedCareCase,
  SealedCareRole,
} from "@asym/database/sealed-care";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useId, useState } from "react";

import {
  useSealedCarePeople,
  useSetSealedCarePerson,
} from "../../hooks/use-care";
import { CaseCard } from "./case-card";
import { runChange } from "./run-change";
import { CARE_ROLE_HINT, CARE_ROLE_LABELS } from "./sealed-care-words";
import { useEmergencyClock } from "./use-emergency-clock";

type CasePerson = SealedCareCase["people"][number];

const CARE_ROLES = ["lead", "counselor", "carer"] as const;

const COULD_NOT_CHANGE =
  "This may not be saved. Check the list before you try again.";

function CareRoleSelect({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id?: string;
  label: string;
  value: SealedCareRole;
  disabled: boolean;
  onChange: (careRole: SealedCareRole) => void;
}) {
  return (
    <Select<SealedCareRole>
      items={CARE_ROLE_LABELS}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger id={id} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {CARE_ROLES.map((careRole) => (
          <SelectItem key={careRole} value={careRole}>
            {CARE_ROLE_LABELS[careRole]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function usePersonChange(caseId: string) {
  const set = useSetSealedCarePerson(caseId);

  return {
    pending: set.isPending,
    change: async (
      userId: string,
      careRole: SealedCareRole | null,
      done: string,
    ) =>
      await runChange(() => set.mutateAsync({ userId, careRole }), {
        done,
        failure: COULD_NOT_CHANGE,
      }),
  };
}

function PersonControls({
  caseId,
  person,
}: {
  caseId: string;
  person: CasePerson;
}) {
  const { pending, change } = usePersonChange(caseId);
  const [removing, setRemoving] = useState(false);
  const who = person.is_you ? "yourself" : person.name;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <CareRoleSelect
        label={`Role of ${person.is_you ? "yourself" : person.name}`}
        value={person.care_role}
        disabled={pending}
        onChange={(careRole) => {
          if (careRole !== person.care_role) {
            change(person.user_id, careRole, "Role changed").catch(
              globalThis.reportError,
            );
          }
        }}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => setRemoving(true)}
      >
        Remove <span className="sr-only">{who}</span>
      </Button>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {person.is_you ? "Leave this case?" : `Remove ${person.name}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {person.is_you
                ? "This case closes for you right away. Only a lead can add you again."
                : "This case closes for them right away. Their notes stay."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setRemoving(false);
                change(
                  person.user_id,
                  null,
                  person.is_you ? "You left the case" : "Person removed",
                ).catch(globalThis.reportError);
              }}
            >
              {person.is_you ? "Leave case" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AddPerson({ caseId }: { caseId: string }) {
  const id = useId();
  const candidates = useSealedCarePeople(caseId);
  const { pending, change } = usePersonChange(caseId);
  const [userId, setUserId] = useState<string | null>(null);
  const [careRole, setCareRole] = useState<SealedCareRole>("carer");
  const { data, loadError, refreshError } = readKeptLoad(candidates);
  const people = data?.people ?? [];
  const chosen = people.find((person) => person.user_id === userId);
  const disabled = pending || candidates.fetchStatus !== "idle";

  if (userId !== null && !chosen) {
    setUserId(null);
    setCareRole("carer");
  }

  if (candidates.isPending) {
    return null;
  }

  if (loadError || refreshError) {
    return (
      <p role="alert" className="text-sm">
        {refreshError
          ? "The list may be out of date. Retry to check who you can add."
          : "Couldn’t load the people you can add."}{" "}
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => {
            candidates
              .refetch({ cancelRefetch: false })
              .catch(globalThis.reportError);
          }}
        >
          {refreshError ? "Retry" : "Try again"}
        </Button>
      </p>
    );
  }

  if (people.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        There is nobody else with Member Care access to add.
      </p>
    );
  }

  const items = people.map(({ user_id: value, name: label }) => ({
    value,
    label,
  }));

  const add = async (person: string) => {
    if (await change(person, careRole, "Person added")) {
      setUserId(null);
    }
  };

  return (
    <form
      className="flex flex-col gap-3 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();

        if (chosen && !disabled) {
          add(chosen.user_id).catch(globalThis.reportError);
        }
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-person`}>Add somebody</Label>
        <Select<string>
          items={items}
          value={userId}
          disabled={disabled}
          onValueChange={setUserId}
        >
          <SelectTrigger id={`${id}-person`} aria-label="Add somebody">
            <SelectValue placeholder="Choose a person" />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-role`}>Role on this case</Label>
        <CareRoleSelect
          id={`${id}-role`}
          label="Role on this case"
          value={careRole}
          disabled={disabled}
          onChange={setCareRole}
        />
        <p className="text-sm text-muted-foreground">{CARE_ROLE_HINT}</p>
      </div>
      <div>
        <Button type="submit" size="sm" disabled={disabled || !chosen}>
          {pending ? "Adding…" : "Add to case"}
        </Button>
      </div>
    </form>
  );
}

function EmergencyViewer({
  person,
}: {
  person: SealedCareCase["emergency_people"][number];
}) {
  const clock = useEmergencyClock(person.expires_at);

  return clock.over ? null : (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <span className="wrap-anywhere">
        {person.name}
        {person.is_you ? " (you)" : null}
      </span>
      <Badge variant="warning">Emergency access · {clock.label}</Badge>
    </li>
  );
}

export function CasePeople({ sealed }: { sealed: SealedCareCase }) {
  const awaitsReview = sealed.standing === "lead" && sealed.awaits_review;
  const leads = sealed.standing === "lead" && !awaitsReview;

  return (
    <CaseCard
      title="Who can see this"
      description="Nobody else can open this case or learn that it exists, administrators included, unless they use emergency access."
    >
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col gap-3 text-sm">
          {sealed.people.map((person) => (
            <li key={person.user_id} className="flex flex-col gap-2">
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="wrap-anywhere">
                  {person.name}
                  {person.is_you ? " (you)" : null}
                </span>
                {leads ? null : (
                  <Badge variant="secondary">
                    {CARE_ROLE_LABELS[person.care_role]}
                  </Badge>
                )}
              </span>
              {person.has_access ? null : (
                <span className="text-muted-foreground">
                  Can’t see it now: no Member Care access
                </span>
              )}
              {leads ? (
                <PersonControls caseId={sealed.id} person={person} />
              ) : null}
            </li>
          ))}
          {sealed.emergency_people.map((person) => (
            <EmergencyViewer
              key={`${person.name}-${person.expires_at}`}
              person={person}
            />
          ))}
        </ul>
        {awaitsReview ? (
          <p className="text-sm">{SEALED_CARE_REVIEW_FIRST}</p>
        ) : null}
        {leads ? <AddPerson key={sealed.id} caseId={sealed.id} /> : null}
      </div>
    </CaseCard>
  );
}
