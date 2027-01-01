"use client";

import { BOOK_CHECK_CHANGED } from "@asym/api/admin/accounting/book-check-answer";
import type {
  BookCheck,
  BookCheckAnswer,
  BookCheckEnded,
} from "@asym/api/admin/accounting/book-check-answer";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { ACCOUNTING_QUERY_KEY, isNotAllowed } from "./accounting-api";
import {
  BOOK_CHECK_QUERY_KEY,
  checkBookPart,
  confirmBookCheck,
  keepFailedCheck,
  loadBookCheck,
} from "./book-check-api";
import { NOT_ALLOWED } from "./books-words";
import { useChange } from "./use-change";

import type { BookCheckAsked } from "./book-check-api";
import type { ChangeRules } from "./use-change";

export function useBookCheck() {
  const { data, isError, refetch } = useQuery({
    queryKey: BOOK_CHECK_QUERY_KEY,
    queryFn: ({ signal }) => loadBookCheck(signal),
    staleTime: 30_000,
    retry: false,
  });

  return {
    check: data?.state === "found" ? data.check : null,
    failed: isError,
    retry: () => runDetached(refetch()),
  };
}

export function useBookHold() {
  const { check } = useBookCheck();

  return check?.state === "native" ? check.hold : null;
}

const endedAfter = ({ earlier }: BookCheck, sequence: number) =>
  earlier.find((one) => one.sequence === sequence + 1);

export function useCheckRun() {
  const queryClient = useQueryClient();
  const here = useRef(true);
  const [checked, setChecked] = useState<number | null>(null);

  useEffect(() => {
    here.current = true;

    return () => {
      here.current = false;
    };
  }, []);

  const readAgain = async () => {
    const answer = await queryClient.query({
      queryKey: BOOK_CHECK_QUERY_KEY,
      queryFn: ({ signal }) => loadBookCheck(signal),
      staleTime: 0,
      retry: false,
    });

    return answer.state === "found" ? answer.check : null;
  };

  const checkParts = async ({ legalEntityId, progress }: BookCheck) => {
    if (!progress) {
      return;
    }

    let after = progress.lastEntryId;
    let done = progress.checked;
    let more = !progress.complete;
    setChecked(done);

    while (more && here.current) {
      const part = await checkBookPart(
        {
          legalEntityId,
          expectedSequence: progress.sequence,
          afterEntryId: after,
        },
        crypto.randomUUID(),
      );

      after = part.lastEntryId;
      done += part.entries;
      ({ more } = part);
      setChecked(done);
    }
  };

  const keepFailure = async ({
    legalEntityId,
    progress,
    result,
  }: BookCheck) => {
    if (!progress || !result || result.canPass) {
      return;
    }

    try {
      await keepFailedCheck({
        legalEntityId,
        expectedSequence: progress.sequence,
        resultSha256: result.resultSha256,
      });
    } catch (error) {
      const now = await readAgain();

      if (!now || !endedAfter(now, progress.sequence)) {
        throw error;
      }
    }
  };

  const run = useMutation({
    mutationFn: async () => {
      const before = await readAgain();

      if (!before?.hold) {
        return null;
      }

      await checkParts(before);
      const after = here.current ? await readAgain() : null;

      if (after?.hold) {
        await keepFailure(after);
      }

      return after?.result ?? null;
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      setChecked(null);
    },
  });

  const { error } = run;
  const refusal = error && isNotAllowed(error) ? NOT_ALLOWED : error?.message;

  return {
    running: run.isPending,
    checked,
    found: run.data ?? null,
    problem: refusal ?? null,
    start: (whenDone: () => void) =>
      run.mutate(undefined, { onSettled: whenDone }),
  };
}

const RULES: ChangeRules<BookCheckAsked, BookCheck, BookCheckEnded> = {
  send: confirmBookCheck,
  latest: (queryClient) => {
    const latest =
      queryClient.getQueryData<BookCheckAnswer>(BOOK_CHECK_QUERY_KEY);

    return latest?.state === "found" ? latest.check : null;
  },
  fateOf: ({ change, commandId }, check) => {
    const { expectedSequence, reason } = change;
    const ended = endedAfter(check, expectedSequence);

    if (ended) {
      if (ended.commandId !== commandId) {
        return "overtaken";
      }

      return ended.reason === reason ? "stored" : "earlier";
    }

    return check.progress?.sequence === expectedSequence
      ? "unknown"
      : "overtaken";
  },
  titlesOf: () => ({
    refused: "The check wasn’t confirmed",
    lost: "Your confirmation isn’t confirmed yet",
    saved: "The check was confirmed",
  }),
  overtaken: BOOK_CHECK_CHANGED,
};

export const useCheckConfirmation = (
  check: BookCheck,
  heading: RefObject<HTMLHeadingElement | null>,
  onAnswer: (answer: BookCheckEnded | null) => void,
) => useChange(RULES, check, heading, onAnswer);
