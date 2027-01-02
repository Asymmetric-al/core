"use client";

import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { isIncompleteWrite, isUnknownOutcome } from "./route-answer";

import type { QueryKey } from "@tanstack/react-query";

export const WHOLE = "*";

export interface UnconfirmedWrite {
  incomplete: boolean;
  message: string;
  readExplanation?: string;
}

export interface HeldWrite extends UnconfirmedWrite {
  thing: string;
}

export interface Hold extends UnconfirmedWrite {
  ticket: number;
  failed: boolean;
  lastRead?: number;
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

export type AccountsFor<T = unknown> = (
  data: T,
) => boolean | { explanation: string };

const NOTHING_HELD: ReadState = { holds: {} };
let states = new Map<string, ReadState>();
let accounts = new Map<string, AccountsFor>();
let readsBegun = new Map<string, number>();
const listeners = new Set<() => void>();
let lastTicket = 0;

function stateOf(key: string) {
  return states.get(key) ?? NOTHING_HELD;
}

function accountsKey(key: string, thing: string) {
  return JSON.stringify([key, thing]);
}

function notify() {
  for (const listener of listeners) {
    listener();
  }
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
  readsBegun = new Map();
  notify();
}

export function heldThingsOf(queryKey: QueryKey): string[] {
  return Object.keys(stateOf(JSON.stringify(queryKey)).holds);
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

  if (accountsFor) {
    accounts.set(accountsKey(key, thing), accountsFor);
  } else {
    accounts.delete(accountsKey(key, thing));
  }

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

  if (!Object.hasOwn(state.holds, thing)) {
    return;
  }

  accounts.delete(accountsKey(key, thing));
  change(key, {
    holds: Object.fromEntries(
      Object.entries(state.holds).filter(([held]) => held !== thing),
    ),
  });
}

function newestOf(holds: [string, Hold][]) {
  let found: [string, Hold] | undefined;

  for (const held of holds) {
    if (!found || held[1].ticket > found[1].ticket) {
      found = held;
    }
  }

  return found;
}

function finishRead(key: string, ticket: number, read: ReadResult) {
  const state = stateOf(key);
  const holds = { ...state.holds };
  const released: string[] = [];
  let answered = false;

  for (const [thing, hold] of Object.entries(state.holds)) {
    if (ticket <= hold.ticket) {
      continue;
    }

    const id = accountsKey(key, thing);
    const result = read.isSuccess && (accounts.get(id)?.(read.data) ?? true);

    if (
      result !== true &&
      hold.lastRead !== undefined &&
      ticket <= hold.lastRead
    ) {
      continue;
    }

    answered = true;

    if (result === true) {
      accounts.delete(id);
      released.push(thing);
    } else {
      holds[thing] = {
        ...hold,
        lastRead: ticket,
        failed: result === false,
        readExplanation: result === false ? undefined : result.explanation,
      };
    }
  }

  if (answered) {
    change(key, {
      holds: Object.fromEntries(
        Object.entries(holds).filter(([thing]) => !released.includes(thing)),
      ),
    });
  }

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

    if (released.length > 0) {
      onReleased?.(released, read.data);
    }
  };

  const readAgain = () => {
    const ticket = readStarted();
    readsBegun.set(key, ticket);

    const loadingFirst =
      source.isFetching === true && source.data === undefined;

    const read = loadingFirst
      ? source.refetch().then(() => source.refetch())
      : source.refetch();

    read
      .then((result) => readApplied(ticket, result))
      .catch(globalThis.reportError);
  };

  const holds = Object.entries(state.holds);
  const newest = newestOf(holds);
  const newestTicket = newest?.[1].ticket ?? 0;

  const readHeldOnMount = useEffectEvent((heldKey: string) => {
    if (Object.keys(stateOf(heldKey).holds).length > 0) {
      readAgain();
    }
  });

  useEffect(() => readHeldOnMount(key), [key]);

  const readLateHold = useEffectEvent((heldKey: string, ticket: number) => {
    if (ticket > (readsBegun.get(heldKey) ?? 0)) {
      readAgain();
    }
  });

  useEffect(() => readLateHold(key, newestTicket), [key, newestTicket]);

  const afterWriteErrorOn = (
    writtenKey: QueryKey,
    error: Error,
    thing: string = WHOLE,
    accountsFor?: AccountsFor<T | undefined>,
  ) => {
    if (!isUnknownOutcome(error) && !isIncompleteWrite(error)) {
      return;
    }

    const written = JSON.stringify(writtenKey);
    holdUntilRead(
      written,
      thing,
      error,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- AL-2728: Each query key owns one read type across remounts. Only a read for that key may invoke this stored predicate.
      accountsFor as AccountsFor | undefined,
    );

    if (written === key) {
      readAgain();
    }
  };

  const afterWriteError = (
    error: Error,
    thing: string = WHOLE,
    accountsFor?: AccountsFor<T | undefined>,
  ) => afterWriteErrorOn(queryKey, error, thing, accountsFor);

  const unavailable = holds.length > 0;
  const shown = newestOf(holds.filter(([, hold]) => hold.failed)) ?? newest;

  const write: HeldWrite | undefined = shown && {
    thing: shown[0],
    incomplete: shown[1].incomplete,
    message: shown[1].message,
    readExplanation: shown[1].readExplanation,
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
