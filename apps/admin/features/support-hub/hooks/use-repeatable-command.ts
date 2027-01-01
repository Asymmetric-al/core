"use client";

import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { isUsedUp, refusalCode } from "../lib/address-refusal";

import {
  isUnknownOutcome,
  RefusedWrite,
} from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";

interface Attempt<Input> {
  readonly input: Input;
  readonly requestId: string;
}

export interface CommandState {
  readonly error: Error | null;
  readonly isLocked: boolean;
  readonly isPending: boolean;
  readonly isUnconfirmed: boolean;
}

export interface RepeatableCommand<Input> extends CommandState {
  readonly forget: () => void;
  readonly run: (input: Input, requestId?: string) => void;
  readonly sendAgain: () => void;
}

export interface AnsweredCommand<
  Input,
  Answer,
> extends RepeatableCommand<Input> {
  readonly answer: Answer | null;
}

const SWITCHED_OFF = new Set<string | null>([
  "address_setup_off",
  "sending_off",
]);

const answersForEarlierAttempt = (error: Error) =>
  error instanceof RefusedWrite &&
  error.status !== 401 &&
  error.status !== 403 &&
  !SWITCHED_OFF.has(refusalCode(error));

export function useRepeatableCommand<Input extends RouteBody, Answer>({
  superseded,
  mutationKey,
  send,
  onDone,
  onFailed,
}: {
  superseded?: (input: Input) => boolean;
  mutationKey?: readonly string[];
  send: (input: Input, requestId: string) => Promise<Answer>;
  onDone: (answer: Answer) => void | Promise<void>;
  onFailed: (error: Error) => void;
}): AnsweredCommand<Input, Answer> {
  const kept = useRef<{ typed: string; requestId: string } | null>(null);
  const [uncertain, setUncertain] = useState<Attempt<Input> | null>(null);
  const isSuperseded = uncertain !== null && superseded?.(uncertain.input);
  const unconfirmed = isSuperseded ? null : uncertain;

  const { data, error, isPending, mutate, reset } = useMutation({
    gcTime: 0,
    mutationKey,
    mutationFn: ({ input, requestId }: Attempt<Input>) =>
      send(input, requestId),
    onSuccess: async (answer) => {
      kept.current = null;
      setUncertain(null);
      await onDone(answer);
    },
    onError: (failure, attempt) => {
      const isOpen =
        isUnknownOutcome(failure) ||
        (unconfirmed !== null && !answersForEarlierAttempt(failure));

      if (isUsedUp(failure)) {
        kept.current = null;
      }

      setUncertain(isOpen ? attempt : null);
      onFailed(failure);
    },
  });

  return {
    answer: data ?? null,
    isPending,
    isUnconfirmed: unconfirmed !== null,
    isLocked: isPending || unconfirmed !== null,
    error: isPending || isSuperseded ? null : error,
    forget: () => {
      if (unconfirmed === null) {
        reset();
      }
    },
    run: (input: Input, requestId?: string) => {
      if (isPending || unconfirmed) {
        return;
      }

      const typed = JSON.stringify(input);

      if (requestId !== undefined) {
        kept.current = { typed, requestId };
      } else if (kept.current?.typed !== typed) {
        kept.current = { typed, requestId: crypto.randomUUID() };
      }

      mutate({ input, requestId: kept.current.requestId });
    },
    sendAgain: () => {
      if (!isPending && unconfirmed) {
        mutate(unconfirmed);
      }
    },
  };
}
