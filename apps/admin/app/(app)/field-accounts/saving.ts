import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { useRef } from "react";

import { runDetached } from "../_lib/route-guards";
import { useSingleFlight } from "../contributions/single-flight";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export type Command = { commandId: string };

type Answered<Saved> = {
  onSaved: (saved: Saved) => void;
  onRefused?: ((failure: Error) => void) | undefined;
};

export function useSavingOnce<Change extends object, Saved>(
  save: (command: Change & Command) => Promise<Saved>,
  queryKey: QueryKey,
) {
  const queryClient = useQueryClient();
  const flight = useSingleFlight();

  const unanswered = useRef<{ content: string; commandId: string } | null>(
    null,
  );

  const { mutate, reset, error, isPending } = useMutation({
    mutationFn: ({ change }: { change: Change } & Answered<Saved>) => {
      const content = JSON.stringify(change);

      const command =
        unanswered.current?.content === content
          ? unanswered.current
          : { content, commandId: crypto.randomUUID() };

      unanswered.current = command;

      return save({ ...change, commandId: command.commandId });
    },
    onSettled: () => {
      runDetached(queryClient.invalidateQueries({ queryKey }));
    },
    onSuccess: (saved, { onSaved }) => {
      unanswered.current = null;
      onSaved(saved);
    },
    onError: (failure, { onRefused }) => {
      if (!isUnknownOutcome(failure)) {
        unanswered.current = null;
        onRefused?.(failure);
      }
    },
  });

  return {
    error,
    isPending,
    reset,
    send: (change: Change, answered: Answered<Saved>) =>
      flight.start(() =>
        mutate({ change, ...answered }, { onSettled: flight.settle }),
      ),
  };
}
