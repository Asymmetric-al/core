import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useSingleFlight } from "../../contributions/single-flight";
import { asksForIdentity } from "../field-accounts-api";
import { readOwnListAgain } from "../read-again";
import { saveSupportUpdates, supportUpdatesQuery } from "./support-updates-api";
import type { SaveSupportUpdates } from "./support-updates-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type {
  SupportUpdates,
  SupportUpdatesChoice,
  SupportUpdatesSaved,
} from "@asym/api/field-accounts/support-updates/answer";

const isSame = (one: SupportUpdates, other: SupportUpdates) =>
  JSON.stringify(one) === JSON.stringify(other);

export function useSaveUpdates({
  supportAssignmentId,
  choice: { membershipId, version },
  onSaved,
}: {
  supportAssignmentId: string;
  choice: SupportUpdatesChoice;
  onSaved: (saved: SupportUpdatesSaved) => void;
}) {
  const queryClient = useQueryClient();
  const flight = useSingleFlight();
  const seen = useRef(version);
  const unanswered = useRef<SaveSupportUpdates | null>(null);
  const [answerLost, setAnswerLost] = useState(false);
  const { queryKey } = supportUpdatesQuery(supportAssignmentId);

  const { mutate, error, isPending } = useMutation({
    mutationFn: (updates: SupportUpdates) => {
      const last = unanswered.current;

      const command =
        last && isSame(last.updates, updates)
          ? last
          : {
              supportAssignmentId,
              membershipId,
              expectedVersion: seen.current,
              updates,
              commandId: crypto.randomUUID(),
            };

      unanswered.current = command;

      return saveSupportUpdates(command);
    },
    onSuccess: async (saved) => {
      await readOwnListAgain(queryClient, queryKey);
      onSaved(saved);
    },
    onError: async (failure) => {
      if (isUnknownOutcome(failure)) {
        setAnswerLost(true);
      } else if (!asksForIdentity(failure)) {
        setAnswerLost(false);
        unanswered.current = null;
      }

      await readOwnListAgain(queryClient, queryKey);

      const now = queryClient
        .getQueryData(queryKey)
        ?.choices.find((each) => each.membershipId === membershipId);

      seen.current = now?.version ?? seen.current;
    },
    onSettled: flight.settle,
  });

  return {
    error,
    isPending,
    answerLost,
    send: (updates: SupportUpdates) => flight.start(() => mutate(updates)),
  };
}
