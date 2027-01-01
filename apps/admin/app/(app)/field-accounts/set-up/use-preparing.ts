import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { runDetached } from "../../_lib/route-guards";
import { counted } from "./opening-words";
import {
  OPENINGS_QUERY_KEY,
  prepareOpening,
  reviewOpening,
} from "./set-up-api";
import { useOpeningCommand } from "./use-opening-command";

import type {
  LatestOpening,
  OpeningEntity,
  OpeningHolding,
  Preparation,
} from "./set-up-api";
import type { OpeningReview } from "@asym/api/field-accounts/opening/answer";

export const CHANGED_AFTER =
  "It was saved, but somebody changed the opening after that. Look at what it says now.";

const saysTheSame = (
  opening: LatestOpening,
  { reviewedSha256 }: { reviewedSha256: string },
) => opening?.manifestSha256 === reviewedSha256;

export type Say = (words: string, takesFocus?: boolean) => void;

export type Refusal = { of: "save" | "discard"; failure: Error };

export function usePreparing(
  { id, today }: OpeningEntity,
  { opening, currency }: OpeningHolding,
  say: Say,
) {
  const queryClient = useQueryClient();
  const scope = { legalEntityId: id, currency };
  const version = opening?.version ?? 0;
  const prepared = opening?.state === "prepared" ? opening : null;
  const [day, setDay] = useState(prepared?.throughDate ?? today ?? "");
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  const review = useMutation({
    mutationFn: (throughDate: string) =>
      reviewOpening({ ...scope, throughDate }),
  });

  const saving = useOpeningCommand<Preparation>(prepareOpening, saysTheSame);

  const startAnew = () => {
    review.reset();
    saving.reset();
    setRefusal(null);
    say("");
  };

  const startReview = (throughDate: string, takesFocus = false) => {
    startAnew();
    setDay(throughDate);
    say(
      "Asym is going through everything from before this day. That can take a minute.",
      takesFocus,
    );
    review.mutate(throughDate, {
      onSuccess: (answer) => {
        if (answer.outcome === "blocked") {
          const reasons = counted(
            answer.causes.length,
            "reason is",
            "reasons are",
          );

          say(`An opening from this day isn’t possible yet. ${reasons} below.`);

          return;
        }

        say(
          saysTheSame(opening, answer)
            ? "The review is finished. Nothing has changed since the opening was prepared."
            : "The review is finished. Nothing is saved yet.",
        );

        if (answer.version > version) {
          runDetached(
            queryClient.invalidateQueries({ queryKey: OPENINGS_QUERY_KEY }),
          );
        }
      },
      onError: () => say(""),
    });
  };

  const prepare = ({
    version: expectedVersion,
    throughDate,
    reviewedSha256,
  }: OpeningReview) =>
    saving.save(
      { ...scope, expectedVersion, throughDate, reviewedSha256, stated: true },
      {
        onSaved: ({ superseded }) => {
          startAnew();
          say(
            superseded
              ? CHANGED_AFTER
              : "The opening is prepared. Preparing it doesn’t start the accounts.",
            true,
          );
        },
        onRefused: (failure) => {
          startAnew();
          setRefusal({ of: "save", failure });
        },
      },
    );

  const answer = review.data;

  return {
    scope,
    prepared,
    day,
    changeDay: (next: string) => {
      startAnew();
      setDay(next);
    },
    startAnew,
    startReview,
    isReviewing: review.isPending,
    reviewFailure: review.error,
    answer,
    reviewedDay: review.variables ?? "",
    isOvertaken:
      answer?.outcome === "reviewed" &&
      answer.version < version &&
      !saysTheSame(opening, answer),
    prepare,
    isSaving: saving.isPending,
    unanswered: saving.error,
    refusal,
    setRefusal,
  };
}

export type Preparing = ReturnType<typeof usePreparing>;
