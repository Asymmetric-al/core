"use client";

import type { RouteAccepted } from "@asym/api/email/reply-destination-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useId, useRef, useState } from "react";

import { useFieldRefusal } from "../../hooks/use-field-refusal";
import { useAcceptRouteTest } from "../../hooks/use-reply-destinations";
import { useSpokenAnswer } from "../../hooks/use-spoken-answer";
import { useSupportInboxCover } from "../../hooks/use-support-inbox-settings";
import { SettingsListState } from "../settings/SettingsListState";
import { NO_NAME } from "../settings/inbox/PeopleChoice";
import type { StaffMember } from "../settings/inbox/PeopleChoice";
import { CommandNotice } from "./CommandNotice";

const staffLabel = ({ email, name }: StaffMember) =>
  email === null ? (name ?? NO_NAME) : `${name ?? NO_NAME} (${email})`;

const ENDED = "This test has ended. Reload the page to go on.";

const isAboutPerson = ({ code }: { code: string }) =>
  code === "monitor_missing";

const personProblem = (answer: RouteAccepted | null) =>
  answer?.outcome === "unmet"
    ? answer.unmet.find((part) => isAboutPerson(part))?.message
    : undefined;

function testProblem(answer: RouteAccepted | null) {
  if (answer?.outcome === "ended") {
    return ENDED;
  }

  return answer?.outcome === "unmet"
    ? answer.unmet
        .filter((part) => !isAboutPerson(part))
        .map(({ message }) => message)
        .join(" ") || null
    : null;
}

interface Tested {
  readonly checkId: string;
  readonly setupId: string;
}

function AcceptForm({
  checkId,
  setupId,
  staff,
}: Tested & { staff: readonly StaffMember[] }) {
  const id = useId();
  const field = useRef<HTMLButtonElement>(null);
  const [person, setPerson] = useState<string | null>(null);
  const [isMissing, setIsMissing] = useState(false);

  const command = useAcceptRouteTest(setupId);
  const { answer, isLocked, isPending, isUnconfirmed } = command;
  const refused = personProblem(answer);
  const form = useFieldRefusal(refused);
  const error = isMissing ? "Choose a person." : refused;
  const problem = testProblem(answer);

  useSpokenAnswer(problem);

  return (
    <form
      ref={form}
      noValidate
      className="flex w-full flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();

        if (isUnconfirmed) {
          command.sendAgain();
        } else if (person === null) {
          setIsMissing(true);
          field.current?.focus();
        } else {
          command.run({ checkId, monitoredBy: person });
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Who reads what arrives here?</FieldLabel>
        <Select
          wrapLabels
          items={staff.map((member) => ({
            value: member.id,
            label: staffLabel(member),
          }))}
          value={person}
          readOnly={isLocked}
          onValueChange={(next) => {
            setPerson(next);
            setIsMissing(false);
            command.forget();
          }}
        >
          <div className="sm:max-w-sm">
            <SelectTrigger
              ref={field}
              id={id}
              className="w-full"
              aria-invalid={Boolean(error)}
              aria-describedby={`${id}-about`}
            >
              <SelectValue placeholder="Choose a person" />
            </SelectTrigger>
          </div>
          <SelectContent>
            {staff.map((member) => (
              <SelectItem key={member.id} value={member.id}>
                {staffLabel(member)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error ? (
          <FieldError id={`${id}-about`}>{error}</FieldError>
        ) : (
          <FieldDescription id={`${id}-about`}>
            Choose somebody who looks at this inbox regularly.
          </FieldDescription>
        )}
      </Field>
      {problem === null ? null : (
        <p className="text-sm leading-relaxed">{problem}</p>
      )}
      <CommandNotice command={command} title="The test isn’t accepted" />
      <Button type="submit" disabled={isPending} focusableWhenDisabled>
        {isPending && "One moment…"}
        {!isPending && (isUnconfirmed ? "Send again" : "Accept the test")}
      </Button>
    </form>
  );
}

export function AcceptTest({ checkId, setupId }: Tested) {
  const { data, isError, isLoading, refetch } = useSupportInboxCover();

  return (
    <SettingsListState
      noun="your staff"
      isLoading={isLoading}
      isError={isError}
      itemCount={data ? 1 : 0}
      onRetry={refetch}
    >
      <AcceptForm
        checkId={checkId}
        setupId={setupId}
        staff={data?.staff ?? []}
      />
    </SettingsListState>
  );
}
