"use client";

import { readRefusalKind } from "@asym/database/load-failure";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useSingleFlight } from "../../contributions/single-flight";
import {
  EXPENSE_PROGRAM_QUERY_KEY,
  isStale,
  saveExpenseProgram,
} from "./expense-program-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type {
  ExpenseProgramChange,
  ExpenseProgramCommand,
} from "./expense-program-api";
import type {
  ExpenseProgramAnswer,
  ExpenseProgramSetup,
} from "@asym/api/field-accounts/expenses/program-answer";
import type { QueryKey } from "@tanstack/react-query";

const contentOf = (change: ExpenseProgramChange) =>
  JSON.stringify(
    change.state === "on"
      ? [
          change.legalEntityId,
          "on",
          change.startsOn,
          change.reviewerId,
          change.expectedTimeZone,
          change.expectedCurrency,
        ]
      : [change.legalEntityId, "off"],
  );

export const isSameChange = (
  one: ExpenseProgramChange,
  other: ExpenseProgramChange,
) => contentOf(one) === contentOf(other);

export function useSaveExpenseProgram(
  setup: ExpenseProgramSetup,
  queryKey: QueryKey,
) {
  const queryClient = useQueryClient();
  const [seen, setSeen] = useState(setup.version);
  const [lost, setLost] = useState<ExpenseProgramCommand | null>(null);
  const flight = useSingleFlight();

  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: EXPENSE_PROGRAM_QUERY_KEY });

  const catchUp = () => {
    const shown = queryClient.getQueryData<ExpenseProgramAnswer>(queryKey);
    setSeen((before) => Math.max(before, shown?.setup?.version ?? 0));
  };

  const mutation = useMutation({
    mutationFn: (command: ExpenseProgramCommand) => saveExpenseProgram(command),
    onSuccess: async (saved) => {
      setLost(null);
      setSeen(saved.version);
      await readAgain();
    },
    onError: async (error, command) => {
      setLost(isUnknownOutcome(error) ? command : null);

      if (readRefusalKind(error) !== null) {
        await queryClient.resetQueries({ queryKey: EXPENSE_PROGRAM_QUERY_KEY });

        return;
      }

      await readAgain();

      if (isStale(error)) {
        catchUp();
      }
    },
  });

  const saved = mutation.data;

  const awaitingSavedSetup =
    saved !== undefined &&
    (setup.version < saved.version ||
      (saved.superseded && setup.version === saved.version));

  const lostIsPast = lost !== null && setup.version > lost.expectedVersion + 1;
  const unanswered = lostIsPast ? null : lost;

  if (
    (lostIsPast && seen === lost.expectedVersion) ||
    (saved?.superseded && seen === saved.version && setup.version > seen)
  ) {
    setSeen(setup.version);
  }

  const send = (command: ExpenseProgramCommand) =>
    flight.start(() => mutation.mutate(command, { onSettled: flight.settle }));

  return {
    save: (change: ExpenseProgramChange, expectedVersion = seen) => {
      if (awaitingSavedSetup) {
        return;
      }

      if (unanswered && isSameChange(unanswered, change)) {
        send(unanswered);

        return;
      }

      send({
        ...change,
        expectedVersion,
        commandId: crypto.randomUUID(),
      });
    },
    unanswered,
    sendAgain: () => {
      if (unanswered) {
        send(unanswered);
      }
    },
    saved,
    awaitingSavedSetup,
    changedSince:
      lostIsPast ||
      (saved !== undefined &&
        (saved.superseded || setup.version > saved.version)),
    error: lostIsPast ? null : mutation.error,
    isPending: mutation.isPending,
  };
}
