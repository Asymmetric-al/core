"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import { runDetached } from "../../_lib/route-guards";
import { FIELD_ACCOUNTS_QUERY_KEY } from "../field-accounts-api";
import {
  continueComparison,
  openingShadowQueryKey,
  startComparison,
} from "./opening-shadow-api";

import { readinessKey } from "./readiness-api";
import type { OpeningScope, StartComparison } from "./opening-shadow-api";

export type Progress = { giftsDone: number; giftsExpected: number };

type About = { version: number; begun: boolean };

type Asked =
  | StartComparison
  | ({ shadowId: string; version: number } & Progress);

const WAIT_MS = 2000;

const LOST_IN_A_ROW = 3;

const waited = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, WAIT_MS);
  });

export function useComparison(scope: OpeningScope) {
  const queryClient = useQueryClient();
  const wanted = useRef(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [about, setAbout] = useState<About | null>(null);
  const [pausing, setPausing] = useState(false);

  const unanswered = useRef<{ content: string; commandId: string } | null>(
    null,
  );

  useEffect(
    () => () => {
      wanted.current = false;
    },
    [],
  );

  const begin = async (start: StartComparison) => {
    const content = JSON.stringify(start);

    const command =
      unanswered.current?.content === content
        ? unanswered.current
        : { content, commandId: crypto.randomUUID() };

    unanswered.current = command;

    try {
      const { shadowId } = await startComparison({
        ...scope,
        ...start,
        commandId: command.commandId,
      });

      unanswered.current = null;

      return shadowId;
    } catch (error) {
      if (!isUnknownOutcome(error)) {
        unanswered.current = null;
        setAbout(null);
      }

      throw error;
    }
  };

  const goThrough = async (shadowId: string) => {
    let before: number | null = null;
    let lost = 0;

    while (wanted.current) {
      try {
        const answer = await continueComparison({ ...scope, shadowId });

        if (answer.outcome !== "working") {
          return { ...answer, shadowId };
        }

        setProgress(answer);

        if (answer.giftsDone === before) {
          await waited();
        }

        before = answer.giftsDone;
        lost = 0;
      } catch (error) {
        lost += 1;

        if (!isUnknownOutcome(error) || lost === LOST_IN_A_ROW) {
          throw error;
        }

        await waited();
      }
    }

    return { outcome: "paused", shadowId } as const;
  };

  const run = useMutation({
    networkMode: "always",
    mutationFn: async (asked: Asked) => {
      const begun = "shadowId" in asked;
      const version = begun ? asked.version : asked.expectedVersion + 1;
      setAbout({ version, begun });
      setProgress(begun ? asked : null);
      const shadowId = begun ? asked.shadowId : await begin(asked);
      setAbout({ version, begun: true });

      return await goThrough(shadowId);
    },
    onSettled: async (ended, error) => {
      wanted.current = false;

      const readAgain = queryClient.invalidateQueries({
        queryKey: openingShadowQueryKey(scope),
      });

      if (error || ended?.outcome === "out_of_date") {
        runDetached(
          queryClient.invalidateQueries(
            { queryKey: FIELD_ACCOUNTS_QUERY_KEY },
            { cancelRefetch: false },
          ),
        );
      }

      await readAgain;
      await queryClient.invalidateQueries({ queryKey: readinessKey(scope) });
      setPausing(false);
    },
  });

  return {
    running: run.isPending,
    pausing,
    about,
    progress,
    ended: run.data ?? null,
    error: run.error,
    go: (asked: Asked) => {
      if (!wanted.current && !run.isPending) {
        wanted.current = true;
        run.mutate(asked);
      }
    },
    pause: () => {
      wanted.current = false;
      setPausing(true);
    },
  };
}
