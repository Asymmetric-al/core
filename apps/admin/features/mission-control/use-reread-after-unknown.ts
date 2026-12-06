"use client";

import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { isIncompleteWrite, isUnknownOutcome } from "./route-answer";

import type { QueryKey } from "@tanstack/react-query";

export const WHOLE = "*";

export interface UnconfirmedWrite {
  incomplete: boolean;
  message: string;
}

export interface HeldWrite extends UnconfirmedWrite {
  thing: string;
}

interface Hold extends UnconfirmedWrite {
  ticket: number;
}

interface ReadState {
  failed: boolean;
  holds: Readonly<Record<string, Hold>>;
}

export interface ReadSource {
  refetch: () => Promise<{ isSuccess: boolean }>;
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

  const holds = Object.entries(state.holds);
  const unavailable = holds.length > 0;
  const newest = holds.reduce<[string, Hold] | undefined>(
    (found, held) =>
      !found || held[1].ticket > found[1].ticket ? held : found,
    undefined,
  );
  const write: HeldWrite | undefined = newest && {
    thing: newest[0],
    incomplete: newest[1].incomplete,
    message: newest[1].message,
  };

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
    write,
    readFailed: state.failed && unavailable,
    readAgain,
    afterWriteError,
    settledError,
  };
}
