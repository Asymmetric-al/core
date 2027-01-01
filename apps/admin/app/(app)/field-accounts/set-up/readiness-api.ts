import {
  preparedReadinessSchema,
  readinessSchema,
} from "@asym/api/field-accounts/readiness/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  isUnknownOutcome,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";

import { useSingleFlight } from "../../contributions/single-flight";
import { FIELD_ACCOUNTS_QUERY_KEY, isNoAccess } from "../field-accounts-api";

import type { OpeningScope } from "./opening-shadow-api";

const ROUTE = "/api/admin/field-accounts/readiness";

export const readinessKey = ({ legalEntityId, currency }: OpeningScope) =>
  [...FIELD_ACCOUNTS_QUERY_KEY, "readiness", legalEntityId, currency] as const;

type Change = { expectedVersion: number; manifestId: string; shadowId: string };

const UNREAD = "Couldn’t check this opening";

export function useReadiness(scope: OpeningScope, onAnswered: () => void) {
  const client = useQueryClient();
  const flight = useSingleFlight();

  const unanswered = useRef<{ content: string; commandId: string } | null>(
    null,
  );

  const queryKey = readinessKey(scope);

  const reading = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      readRoute(
        () => ownApiFetch(`${ROUTE}?${new URLSearchParams(scope)}`, { signal }),
        readinessSchema,
        { refused: UNREAD, unread: UNREAD },
      ),
    gcTime: 0,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  const saving = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: (change: Change) => {
      const content = JSON.stringify({ ...scope, ...change });

      const command =
        unanswered.current?.content === content
          ? unanswered.current
          : { content, commandId: crypto.randomUUID() };

      unanswered.current = command;

      return writeRoute(
        () =>
          ownApiFetch(ROUTE, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...scope,
              ...change,
              commandId: command.commandId,
            }),
          }),
        preparedReadinessSchema,
        {
          refused:
            "The review wasn’t saved. Check what changed before trying again.",
          unknown:
            "We couldn’t confirm the review. Refresh to check whether it was saved.",
        },
      );
    },
    onSettled: async (_, error) => {
      if (!isUnknownOutcome(error)) {
        unanswered.current = null;
      }

      await client.invalidateQueries({ queryKey });
      flight.settle();
      onAnswered();
    },
  });

  const { reset } = saving;

  const confirmed =
    saving.isError &&
    !isNoAccess(saving.error) &&
    reading.isSuccess &&
    reading.fetchStatus === "idle" &&
    reading.data.review !== null &&
    !reading.data.changes.length &&
    reading.data.version > saving.variables.expectedVersion;

  useEffect(() => {
    if (confirmed) {
      unanswered.current = null;
      reset();
    }
  }, [confirmed, reset]);

  return {
    reading,
    saving,
    save: (change: Change) => flight.start(() => saving.mutate(change)),
  };
}
