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
import {
  focusOn,
  pageHeading,
  useFocusHandoff,
  useLoadRetry,
} from "@asym/ui/hooks";
import { useCallback, useId, useRef, useState } from "react";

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
  readOnly = false,
  onChange,
}: {
  id?: string;
  label: string;
  value: SealedCareRole;
  disabled: boolean;
  readOnly?: boolean;
  onChange: (careRole: SealedCareRole) => void;
}) {
  return (
    <Select<SealedCareRole>
      items={CARE_ROLE_LABELS}
      value={value}
      disabled={disabled}
      readOnly={readOnly}
      onValueChange={(next) => {
        if (next && !readOnly) {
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
  const containerRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const candidates = useSealedCarePeople(caseId);
  const { pending, change } = usePersonChange(caseId);
  const [userId, setUserId] = useState<string | null>(null);
  const [careRole, setCareRole] = useState<SealedCareRole>("carer");

  const landInSection = useCallback(
    () =>
      containerRef.current?.querySelector<HTMLElement>(`[id="${id}-person"]`) ??
      containerRef.current?.querySelector<HTMLElement>(
        "[data-slot='add-person-empty']",
      ) ??
      retryRef.current ??
      pageHeading(containerRef.current),
    [id],
  );

  const {
    error: retryError,
    retrying,
    retry,
    failureView,
  } = useLoadRetry({
    error: candidates.error,
    loading: candidates.isFetching,
    onRetry: () => candidates.refetch({ cancelRefetch: false }),
    landing: landInSection,
    retryRef,
    resetKey: caseId,
  });

  const formHandoff = useFocusHandoff(
    () =>
      focusOn(retryRef.current) ||
      focusOn(
        containerRef.current?.querySelector<HTMLElement>(
          "[data-slot='add-person-empty']",
        ),
      ) ||
      focusOn(pageHeading(containerRef.current)),
  );

  const { data, loadError, refreshError } = readKeptLoad({
    data: candidates.data,
    error: candidates.isPending ? retryError : candidates.error,
  });

  const people = data?.people ?? [];
  const chosen = people.find((person) => person.user_id === userId);
  const rechecking = candidates.fetchStatus !== "idle";
  const blocked = pending || rechecking;

  if (userId !== null && !chosen) {
    setUserId(null);
    setCareRole("carer");
  }

  if (candidates.isPending && !retryError) {
    return null;
  }

  if (loadError || refreshError) {
    return (
      <div ref={containerRef}>
        <p
          key="add-person-error"
          ref={failureView}
          role="alert"
          className="text-sm"
        >
          {refreshError
            ? "The list may be out of date. Retry to check who you can add."
            : "Couldn’t load the people you can add."}{" "}
          <Button
            ref={retryRef}
            variant="outline"
            size="sm"
            disabled={pending || retrying || rechecking}
            focusableWhenDisabled
            onClick={retry}
          >
            {refreshError ? "Retry" : "Try again"}
          </Button>
        </p>
      </div>
    );
  }

  if (people.length === 0) {
    return (
      <div ref={containerRef}>
        <p
          key="add-person-empty"
          data-slot="add-person-empty"
          className="text-sm text-muted-foreground"
        >
          There is nobody else with Member Care access to add.
        </p>
      </div>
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
    <div ref={containerRef}>
      <form
        key="add-person-form"
        ref={formHandoff}
        className="flex flex-col gap-3 rounded-lg border p-3"
        onSubmit={(event) => {
          event.preventDefault();

          if (chosen && !blocked) {
            add(chosen.user_id).catch(globalThis.reportError);
          }
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-person`}>Add somebody</Label>
          <Select<string>
            items={items}
            value={userId}
            disabled={pending}
            readOnly={rechecking}
            onValueChange={(next) => {
              if (!blocked) {
                setUserId(next);
              }
            }}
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
            disabled={pending}
            readOnly={rechecking}
            onChange={(next) => {
              if (!blocked) {
                setCareRole(next);
              }
            }}
          />
          <p className="text-sm text-muted-foreground">{CARE_ROLE_HINT}</p>
        </div>
        <div>
          <Button
            type="submit"
            size="sm"
            disabled={pending || !chosen}
            aria-disabled={rechecking || undefined}
            aria-busy={rechecking || undefined}
          >
            {pending ? "Adding…" : "Add to case"}
          </Button>
        </div>
      </form>
    </div>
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
