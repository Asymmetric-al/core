import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { runDetached } from "../../_lib/route-guards";
import { useSingleFlight } from "../../contributions/single-flight";
import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";
import { OPENINGS_QUERY_KEY, latestOpening } from "./set-up-api";

import type { LatestOpening, OpeningScope } from "./set-up-api";
import type { Openings } from "@asym/api/field-accounts/opening/answer";

type Saved = { superseded: boolean };

export type Answered = {
  onSaved: (saved: Saved) => void;
  onRefused: (failure: Error) => void;
};

export function useOpeningCommand<Change extends OpeningScope>(
  send: (command: Change & { commandId: string }) => Promise<Saved>,
  isDone: (opening: LatestOpening, change: Change) => boolean,
) {
  const queryClient = useQueryClient();
  const flight = useSingleFlight();

  const unanswered = useRef<{ content: string; commandId: string } | null>(
    null,
  );

  const readAgain = async () => {
    runDetached(
      queryClient.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }),
    );
    await queryClient.invalidateQueries(
      { queryKey: OPENINGS_QUERY_KEY },
      { cancelRefetch: false },
    );
  };

  const isDoneAnyway = (change: Change) =>
    isDone(
      latestOpening(
        queryClient.getQueryData<Openings>(OPENINGS_QUERY_KEY),
        change,
      ),
      change,
    );

  const { mutate, reset, error, isPending } = useMutation({
    mutationFn: ({ change }: Answered & { change: Change }) => {
      const content = JSON.stringify(change);

      const command =
        unanswered.current?.content === content
          ? unanswered.current
          : { content, commandId: crypto.randomUUID() };

      unanswered.current = command;

      return send({ ...change, commandId: command.commandId });
    },
    onSuccess: async (saved, { onSaved }) => {
      await readAgain();
      unanswered.current = null;
      onSaved(saved);
    },
    onError: async (failure, { change, onSaved, onRefused }) => {
      await readAgain();

      if (!isUnknownOutcome(failure)) {
        unanswered.current = null;
        onRefused(failure);
      } else if (isDoneAnyway(change)) {
        unanswered.current = null;
        onSaved({ superseded: false });
      }
    },
    onSettled: flight.settle,
  });

  const save = (change: Change, answered: Answered) =>
    flight.start(() => mutate({ change, ...answered }));

  return { save, reset, error, isPending };
}
