import {
  profileSchema,
  publicationSavedSchema,
  publicationSchema,
} from "@asym/api/field-accounts/publication/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { runDetached } from "../../_lib/route-guards";
import { useSingleFlight } from "../../contributions/single-flight";
import {
  FIELD_ACCOUNTS_QUERY_KEY,
  asksForIdentity,
  isNoAccess,
} from "../field-accounts-api";
import { ProblemSummary } from "../problem-summary";

import {
  RefusedWriteError,
  isUnknownOutcome,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

import type {
  PublicationEntity,
  PublicationProfile,
} from "@asym/api/field-accounts/publication/answer";

const route = "/api/admin/field-accounts/publication";
const unread = "We couldn’t check what missionaries can see.";

const names: Record<PublicationProfile, string> = {
  activity_only: "Activity only",
  balance_and_activity: "Balance and activity",
  hidden: "Nothing",
};

const previews: Record<PublicationProfile, string> = {
  activity_only: "Recent gifts and reversals only, including any corrections.",
  balance_and_activity:
    "Recent gifts, reversals and corrections, plus the support balance and time checked for each currency.",
  hidden:
    "No menu link, page, activity or balance, even for people with access.",
};

type Selection = {
  legalEntityId: string;
  expectedVersion: number;
  profile: PublicationProfile;
  commandId: string;
};

function save(selection: Selection) {
  return writeRoute(
    () =>
      ownApiFetch(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selection),
      }),
    publicationSavedSchema,
    {
      refused: "Nothing changed. Review the choice before trying again.",
      unknown: "Try again with the same choice. It won’t be saved twice.",
    },
  );
}

function Choice({
  entity,
  refresh,
}: {
  entity: PublicationEntity;
  refresh: () => Promise<void>;
}) {
  const heading = useId();
  const { formatDateTime } = useLocaleFormat();
  const [editing, setEditing] = useState(false);
  const [selection, select] = useState<Selection | null>(null);
  const [notice, setNotice] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const flight = useSingleFlight();

  const { error, isPending, mutate, reset } = useMutation({
    mutationFn: save,
    retry: false,
    gcTime: 0,
    onSuccess: async (result) => {
      setNotice(
        result.superseded
          ? "Your choice was saved. A newer choice has since replaced it."
          : "Missionary view saved.",
      );
      select(null);
      setEditing(false);
      await refresh();
      opener.current?.focus();
    },
  });

  const openerLabel = entity.profile
    ? "Change missionary view"
    : "Choose missionary view";

  const retry = isUnknownOutcome(error);
  const saveLabel = retry ? "Try again" : "Save view";
  const stale = error instanceof RefusedWriteError && error.status === 409;

  const close = () => {
    setEditing(false);
    select(null);
    reset();
    opener.current?.focus();
  };

  if (isNoAccess(error) && !asksForIdentity(error)) {
    return (
      <p role="alert">
        You can no longer change this view. Refresh Field Accounts.
      </p>
    );
  }

  return (
    <section
      aria-labelledby={heading}
      className="flex min-w-0 flex-col items-start gap-3 rounded-lg border p-4 text-sm wrap-anywhere"
    >
      <h3 id={heading} className="font-medium">
        {entity.name}
      </h3>
      <p className="text-muted-foreground">
        {entity.profile
          ? names[entity.profile]
          : "No view chosen. Missionaries see nothing."}
        {entity.effectiveAt ? (
          <>
            {" "}
            · Since{" "}
            <time dateTime={entity.effectiveAt}>
              {formatDateTime(entity.effectiveAt, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </>
        ) : null}
      </p>
      {notice ? <p role="status">{notice}</p> : null}
      <Button
        ref={opener}
        variant="outline"
        aria-expanded={editing}
        onClick={() => {
          if (editing) {
            close();

            return;
          }

          setNotice("");
          setEditing(true);
        }}
        disabled={isPending || retry}
        focusableWhenDisabled
      >
        {editing ? "Cancel" : openerLabel}
      </Button>
      {editing ? (
        <div className="flex min-w-0 flex-col items-start gap-3">
          <ProblemSummary failure={error} />
          {stale ? (
            <Button
              variant="outline"
              onClick={() => {
                close();
                runDetached(refresh());
              }}
            >
              Review current view
            </Button>
          ) : (
            <>
              <fieldset className="flex min-w-0 flex-wrap gap-2">
                <legend className="mb-2 font-medium">
                  What should missionaries see?
                </legend>
                {profileSchema.options.map((profile) => (
                  <Button
                    key={profile}
                    variant={
                      selection?.profile === profile ? "default" : "outline"
                    }
                    aria-pressed={selection?.profile === profile}
                    disabled={isPending || retry}
                    onClick={() => {
                      reset();
                      select({
                        legalEntityId: entity.id,
                        expectedVersion: entity.version,
                        profile,
                        commandId: crypto.randomUUID(),
                      });
                    }}
                  >
                    {names[profile]}
                  </Button>
                ))}
              </fieldset>
              <div role="status" className="max-w-prose">
                {selection ? (
                  <p>
                    <strong>Preview for {entity.name}</strong> ·{" "}
                    {previews[selection.profile]}
                  </p>
                ) : null}
              </div>
              {selection ? (
                <>
                  <p className="max-w-prose">
                    {selection.profile === "hidden"
                      ? "This choice applies from the next visit. It doesn’t change accounts, amounts or access. You can show a view again later."
                      : "This choice applies from the next visit, including earlier activity. Only people with access can see a started account. Before it starts, they only see that it hasn’t started yet. Saving won’t start accounts or give anyone access."}
                  </p>
                  <Button
                    disabled={isPending}
                    focusableWhenDisabled
                    onClick={() =>
                      flight.start(() =>
                        mutate(selection, { onSettled: flight.settle }),
                      )
                    }
                  >
                    {isPending ? "Saving…" : saveLabel}
                  </Button>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function MissionaryView() {
  const heading = useId();

  const { data, error, isPending, refetch } = useQuery({
    queryKey: [...FIELD_ACCOUNTS_QUERY_KEY, "publication"],
    queryFn: ({ signal }) =>
      readRoute(() => ownApiFetch(route, { signal }), publicationSchema, {
        refused: unread,
        unread,
      }),
    retry: false,
    gcTime: 0,
  });

  if (isNoAccess(error)) {
    return null;
  }

  return (
    <section aria-labelledby={heading} className="flex min-w-0 flex-col gap-3">
      <h2 id={heading} className="text-lg font-semibold">
        What missionaries can see
      </h2>
      {error ? (
        <p role="alert">{unread} Refresh Field Accounts to try again.</p>
      ) : null}
      {isPending ? (
        <div role="status">
          <span className="sr-only">Loading what missionaries can see</span>
          <Skeleton aria-busy="true" className="h-20 rounded-lg" />
        </div>
      ) : null}
      {data && !error
        ? data.legalEntities.map((entity) => (
            <Choice
              key={entity.id}
              entity={entity}
              refresh={async () => {
                await refetch();
              }}
            />
          ))
        : null}
    </section>
  );
}
