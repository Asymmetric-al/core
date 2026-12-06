"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { isIncompleteWrite, isUnknownOutcome } from "./route-answer";

import type { QueryKey } from "@tanstack/react-query";

export const WHOLE = "*";

export interface UnconfirmedWrite {
  incomplete: boolean;
  message: string;
}

interface Hold extends UnconfirmedWrite {
  ticket: number;
}

interface ReadState {
  failed: boolean;
  holds: Readonly<Record<string, Hold>>;
}

interface ReadSource {
  refetch: () => Promise<{ isSuccess: boolean }>;
}

export interface ReadQuery extends ReadSource {
  dataUpdatedAt: number;
}

const NOTHING_HELD: ReadState = { failed: false, holds: {} };
let states = new Map<string, ReadState>();
const listeners = new Set<() => void>();
let lastTicket = 0;

function stateOf(key: string) {
  return states.get(key) ?? NOTHING_HELD;
}

function notify() {
  for (const listener of listeners) listener();
}

function change(key: string, next: ReadState) {
  states.set(key, next);
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function forgetUnconfirmedWrites() {
  states = new Map();
  notify();
}

export function isUnconfirmedWrite(error: unknown): error is Error {
  return isUnknownOutcome(error) || isIncompleteWrite(error);
}

function holdUntilRead(key: string, thing: string, error: Error) {
  const state = stateOf(key);
  change(key, {
    failed: false,
    holds: {
      ...state.holds,
      [thing]: {
        incomplete: isIncompleteWrite(error),
        message: error.message,
        ticket: ++lastTicket,
      },
    },
  });
}

function finishRead(key: string, ticket: number, read: boolean) {
  const state = stateOf(key);
  const answered = Object.keys(state.holds).filter(
    (thing) => state.holds[thing]!.ticket < ticket,
  );
  if (answered.length === 0) return [];
  if (!read) {
    if (!state.failed) change(key, { ...state, failed: true });
    return [];
  }
  change(key, {
    failed: false,
    holds: Object.fromEntries(
      Object.entries(state.holds).filter(
        ([thing]) => !answered.includes(thing),
      ),
    ),
  });
  return answered;
}

export function useRereadAfterUnknown(
  queryKey: QueryKey,
  source: ReadSource,
  onReleased?: (things: string[]) => void,
) {
  const key = JSON.stringify(queryKey);
  const state = useSyncExternalStore(
    subscribe,
    () => stateOf(key),
    () => NOTHING_HELD,
  );

  const readAgain = () => {
    const ticket = ++lastTicket;
    void source.refetch().then((result) => {
      const released = finishRead(key, ticket, result.isSuccess);
      if (released.length > 0) onReleased?.(released);
    });
  };

  const readHeldOnMount = useEffectEvent(() => {
    if (Object.keys(stateOf(key).holds).length > 0) readAgain();
  });
  useEffect(() => readHeldOnMount(), [key]);

  const afterWriteError = (error: Error, thing: string = WHOLE) => {
    if (!isUnconfirmedWrite(error)) return;
    holdUntilRead(key, thing, error);
    readAgain();
  };

  const holds = Object.values(state.holds);
  const unavailable = holds.length > 0;
  const write = holds.reduce<Hold | undefined>(
    (newest, hold) => (!newest || hold.ticket > newest.ticket ? hold : newest),
    undefined,
  );

  const settledError = (error: Error | null) =>
    error &&
    !isUnknownOutcome(error) &&
    !(isIncompleteWrite(error) && unavailable)
      ? error
      : null;

  return {
    holds: state.holds,
    unavailable,
    held: (thing: string) => Object.hasOwn(state.holds, thing),
    write: write as UnconfirmedWrite | undefined,
    readFailed: state.failed && unavailable,
    readAgain,
    afterWriteError,
    settledError,
  };
}

export function useHoldUntilNewerRead(readAt: number) {
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const hold = useCallback(() => setHeldAt(readAt), [readAt]);
  return { unavailable: heldAt !== null && readAt <= heldAt, hold };
}

export function useHoldUntilRead(read: () => Promise<boolean>) {
  const holds = useRef(0);
  const [heldAt, setHeldAt] = useState<number | null>(null);

  const reread = useCallback(async () => {
    const startedAt = holds.current;
    const succeeded = await read();
    if (succeeded) {
      setHeldAt((held) => (held !== null && held <= startedAt ? null : held));
    }
    return succeeded;
  }, [read]);

  const afterWriteError = useCallback(
    async (error: unknown) => {
      if (!isUnknownOutcome(error)) return;
      holds.current += 1;
      setHeldAt(holds.current);
      await reread();
    },
    [reread],
  );

  return { unavailable: heldAt !== null, afterWriteError, reread };
}
