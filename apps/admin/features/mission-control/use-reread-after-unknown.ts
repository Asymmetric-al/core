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
  failed: boolean;
}

interface ReadState {
  holds: Readonly<Record<string, Hold>>;
}

export interface ReadResult<T = unknown> {
  isSuccess: boolean;
  data?: T;
}

export interface ReadSource<T = unknown> {
  refetch: () => Promise<ReadResult<T>>;
  isFetching?: boolean;
  data?: T;
}

export type AccountsFor = (data: unknown) => boolean;

const NOTHING_HELD: ReadState = { holds: {} };
let states = new Map<string, ReadState>();
let accounts = new Map<string, AccountsFor>();
const listeners = new Set<() => void>();
let lastTicket = 0;

function stateOf(key: string) {
  return states.get(key) ?? NOTHING_HELD;
}

function accountsKey(key: string, thing: string) {
  return JSON.stringify([key, thing]);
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
  accounts = new Map();
  notify();
}

export function isUnconfirmedWrite(error: unknown): error is Error {
  return isUnknownOutcome(error) || isIncompleteWrite(error);
}

function holdUntilRead(
  key: string,
  thing: string,
  error: Error,
  accountsFor?: AccountsFor,
) {
  const state = stateOf(key);
  if (accountsFor) accounts.set(accountsKey(key, thing), accountsFor);
  else accounts.delete(accountsKey(key, thing));
  change(key, {
    holds: {
      ...state.holds,
      [thing]: {
        incomplete: isIncompleteWrite(error),
        message: error.message,
        ticket: ++lastTicket,
        failed: false,
      },
    },
  });
}

function releaseByChoice(key: string, thing: string) {
  const state = stateOf(key);
  if (!Object.hasOwn(state.holds, thing)) return;
  accounts.delete(accountsKey(key, thing));
  change(key, {
    holds: Object.fromEntries(
      Object.entries(state.holds).filter(([held]) => held !== thing),
    ),
  });
}

function finishRead(key: string, ticket: number, read: ReadResult) {
  const state = stateOf(key);
  const answered = Object.keys(state.holds).filter(
    (thing) => state.holds[thing]!.ticket < ticket,
  );
  const released = read.isSuccess
    ? answered.filter(
        (thing) => accounts.get(accountsKey(key, thing))?.(read.data) ?? true,
      )
    : [];
  const unconfirmed = answered.filter(
    (thing) => !released.includes(thing) && !state.holds[thing]!.failed,
  );
  if (released.length === 0 && unconfirmed.length === 0) return [];
  for (const thing of released) accounts.delete(accountsKey(key, thing));
  change(key, {
    holds: Object.fromEntries(
      Object.entries(state.holds)
        .filter(([thing]) => !released.includes(thing))
        .map(([thing, hold]) => [
          thing,
          unconfirmed.includes(thing) ? { ...hold, failed: true } : hold,
        ]),
    ),
  });
  return released;
}

export function useRereadAfterUnknown<T = unknown>(
  queryKey: QueryKey,
  source: ReadSource<T>,
  onReleased?: (things: string[], data: T | undefined) => void,
) {
  const key = JSON.stringify(queryKey);
  const state = useSyncExternalStore(
    subscribe,
    () => stateOf(key),
    () => NOTHING_HELD,
  );

  const readStarted = () => ++lastTicket;

  const readApplied = (ticket: number, read: ReadResult<T>) => {
    const released = finishRead(key, ticket, read);
    if (released.length > 0) onReleased?.(released, read.data);
  };

  const readAgain = () => {
    const ticket = readStarted();
    const loadingFirst =
      source.isFetching === true && source.data === undefined;
    const read = loadingFirst
      ? source.refetch().then(() => source.refetch())
      : source.refetch();
    void read.then((result) => readApplied(ticket, result));
  };

  const readHeldOnMount = useEffectEvent(() => {
    if (Object.keys(stateOf(key).holds).length > 0) readAgain();
  });
  useEffect(() => readHeldOnMount(), [key]);

  const afterWriteErrorOn = (
    writtenKey: QueryKey,
    error: Error,
    thing: string = WHOLE,
    accountsFor?: (data: T | undefined) => boolean,
  ) => {
    if (!isUnconfirmedWrite(error)) return;
    const written = JSON.stringify(writtenKey);
    holdUntilRead(
      written,
      thing,
      error,
      accountsFor as AccountsFor | undefined,
    );
    if (written === key) readAgain();
  };

  const afterWriteError = (
    error: Error,
    thing: string = WHOLE,
    accountsFor?: (data: T | undefined) => boolean,
  ) => afterWriteErrorOn(queryKey, error, thing, accountsFor);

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
    readFailed: holds.some(([, hold]) => hold.failed),
    readAgain,
    readStarted,
    readApplied,
    afterWriteError,
    afterWriteErrorOn,
    settledError,
    releaseByChoice: (thing: string = WHOLE) => releaseByChoice(key, thing),
  };
}
