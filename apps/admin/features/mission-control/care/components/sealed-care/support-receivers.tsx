"use client";

import type { SealedCareReceiver } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { useId } from "react";

import {
  useSealedCareReceiving,
  useSetSealedCareReceiver,
} from "../../hooks/use-care";
import { runChange } from "./run-change";

function ReceiverSwitch({ person }: { person: SealedCareReceiver }) {
  const id = useId();
  const { formatDateTime } = useLocaleFormat();
  const set = useSetSealedCareReceiver();

  const notes = [
    person.receives && !person.has_access
      ? "Can’t receive now: no Member Care access."
      : null,
    person.receives && person.named_at
      ? `Chosen by ${person.named_by_name ?? "somebody"} on ${formatDateTime(person.named_at, { dateStyle: "medium" })}.`
      : null,
  ].flatMap((note) => note ?? []);

  return (
    <Field orientation="horizontal">
      <Switch
        id={id}
        aria-describedby={`${id}-notes`}
        checked={person.receives}
        disabled={set.isPending}
        onCheckedChange={(receives) => {
          runChange(
            () => set.mutateAsync({ userId: person.user_id, receives }),
            {
              done: receives
                ? `${person.is_you ? "You receive" : `${person.name} receives`} conversations from Support`
                : `${person.is_you ? "You no longer receive" : `${person.name} no longer receives`} conversations from Support`,
              failure:
                "This may not be saved. Check the list before you try again.",
            },
          ).catch(globalThis.reportError);
        }}
      />
      <FieldContent>
        <FieldLabel htmlFor={id}>
          <span className="wrap-anywhere">
            {person.name}
            {person.is_you ? " (you)" : null}
          </span>
        </FieldLabel>
        <FieldDescription id={`${id}-notes`}>
          {notes.join(" ")}
        </FieldDescription>
      </FieldContent>
    </Field>
  );
}

export function SupportReceivers() {
  const query = useSealedCareReceiving();
  const people = query.data?.people ?? [];

  const covered = people.some((person) => person.receives && person.has_access);

  if (query.isPending) {
    return (
      <div aria-busy="true">
        <Skeleton className="h-24 rounded-lg" />
      </div>
    );
  }

  if (!query.data) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn’t load who receives conversations</AlertTitle>
        <AlertDescription>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              query.refetch().catch(globalThis.reportError);
            }}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <p>
        Support can hand over a private or pastoral conversation and seal it.
        Everybody you choose here can open every conversation that waits, and is
        named on it. Nobody else can, administrators included. Each change is on
        record.
      </p>
      {covered ? null : (
        <Alert variant="warning" role="note">
          <AlertTitle>Nobody can receive one now</AlertTitle>
          <AlertDescription>
            Support can’t hand over a conversation until you choose somebody
            with Member Care access.
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-4 text-foreground">
        {people.map((person) => (
          <ReceiverSwitch key={person.user_id} person={person} />
        ))}
      </div>
      {query.isRefetchError ? (
        <DataGridRefreshNotice
          className="px-0"
          error={{
            title: "Couldn’t refresh who receives conversations",
            message: "This list may be out of date.",
            retryLabel: "Try again",
            onRetry: () => {
              query
                .refetch({ cancelRefetch: false })
                .catch(globalThis.reportError);
            },
          }}
        />
      ) : null}
    </div>
  );
}
