"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { Moment } from "../../_lib/moment";
import { isNoAccess } from "../field-accounts-api";
import { ChangeUpdatesForm } from "./change-updates-form";
import { supportUpdatesQuery } from "./support-updates-api";
import { CHANNELS, KINDS, isAnyOn, sentWords } from "./update-words";

import type { SupportPerson } from "@asym/api/field-accounts/answer";
import type {
  SupportUpdates,
  SupportUpdatesChoice,
} from "@asym/api/field-accounts/support-updates/answer";

const NO_NOTIFICATIONS = "No notifications";

function stateOf(updates: SupportUpdates, offered: SupportUpdates) {
  if (!isAnyOn(updates)) {
    return NO_NOTIFICATIONS;
  }

  return isAnyOn(updates, offered) ? "Gets updates" : `${NO_NOTIFICATIONS} yet`;
}

function ChosenUpdates({
  updates,
  offered,
}: {
  updates: SupportUpdates;
  offered: SupportUpdates;
}) {
  const sendsSome = isAnyOn(offered);

  return (
    <>
      {sendsSome ? null : (
        <p className="text-muted-foreground">Once Asym sends these updates:</p>
      )}
      {KINDS.map(({ kind, title }) => {
        const chosen = CHANNELS.filter(
          ({ channel }) => updates[kind][channel],
        ).map(({ channel, words }) =>
          sentWords(words, !sendsSome || offered[kind][channel]),
        );

        return (
          <p key={kind} className="text-muted-foreground">
            {title}: {chosen.join(" and ") || "nothing"}
          </p>
        );
      })}
    </>
  );
}

function SignInUpdates({
  supportAssignmentId,
  name,
  accessSince,
  choice,
  offered,
  isOld,
  canManage,
  disabled,
}: {
  supportAssignmentId: string;
  name: string;
  accessSince: string | null;
  choice: SupportUpdatesChoice;
  offered: SupportUpdates;
  isOld: boolean;
  canManage: boolean;
  disabled: boolean;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const [changing, setChanging] = useState(false);
  const [notice, setNotice] = useState("");
  const { updates, changedAt } = choice;

  const close = (words: string) => {
    setChanging(false);
    setNotice(words);
    opener.current?.focus();
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        {accessSince ? (
          <p>
            For access since <Moment at={accessSince} />
          </p>
        ) : null}
        <p>{stateOf(updates, offered)}</p>
        {isAnyOn(updates) ? (
          <ChosenUpdates updates={updates} offered={offered} />
        ) : null}
        <p className="text-muted-foreground">
          {changedAt ? (
            <>
              Changed <Moment at={changedAt} />
            </>
          ) : (
            "Not changed so far"
          )}
        </p>
        {isOld ? (
          <p>This is the last reading. Use Refresh before you change it.</p>
        ) : null}
        <p role="status">{notice}</p>
      </div>
      {canManage ? (
        <Button
          ref={opener}
          variant="outline"
          size="sm"
          className="self-start"
          disabled={disabled || isOld || changing}
          focusableWhenDisabled
          onClick={() => {
            setNotice("");
            setChanging(true);
          }}
        >
          Change updates{" "}
          <span className="sr-only">
            for {name}
            {accessSince ? (
              <>
                , access since <Moment at={accessSince} />
              </>
            ) : null}
          </span>
        </Button>
      ) : null}
      {changing ? (
        <ChangeUpdatesForm
          supportAssignmentId={supportAssignmentId}
          name={name}
          choice={choice}
          offered={offered}
          onCancel={() => close("")}
          onSaved={({ superseded }) =>
            close(
              superseded
                ? `The updates for ${name} were saved, and somebody has changed them since.`
                : `The updates for ${name} are saved.`,
            )
          }
        />
      ) : null}
    </div>
  );
}

export function PersonUpdates({
  supportAssignmentId,
  person: { name, access },
  canManage,
  disabled,
}: {
  supportAssignmentId: string;
  person: SupportPerson;
  canManage: boolean;
  disabled: boolean;
}) {
  const query = useQuery({
    ...supportUpdatesQuery(supportAssignmentId),
    enabled: access.length > 0,
  });

  const answer = isNoAccess(query.error) ? undefined : query.data;

  return (
    <div className="flex min-w-0 basis-full flex-col gap-4 border-t pt-3">
      {access.length === 0 ? (
        <div className="flex flex-col gap-0.5">
          <p>{NO_NOTIFICATIONS}</p>
          <p className="text-muted-foreground">
            Updates need workspace access.
          </p>
        </div>
      ) : null}
      {access.map(({ membershipId, grantedAt }) => {
        const choice = answer?.choices.find(
          (each) => each.membershipId === membershipId,
        );

        return answer && choice ? (
          <SignInUpdates
            key={membershipId}
            supportAssignmentId={supportAssignmentId}
            name={name}
            accessSince={access.length > 1 ? grantedAt : null}
            choice={choice}
            offered={answer.offered}
            isOld={query.isRefetchError}
            canManage={canManage}
            disabled={disabled}
          />
        ) : (
          <p key={membershipId} className="text-muted-foreground">
            {query.isFetching
              ? "Reading which updates they get…"
              : "Which updates they get couldn’t be read. Use Refresh to try again."}
          </p>
        );
      })}
    </div>
  );
}
