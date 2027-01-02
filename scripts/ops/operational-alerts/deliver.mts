import { randomUUID } from "node:crypto";

import type { Code, Findings, Role } from "./catalog.mts";
import type { Channel } from "./channel.mts";
import type { Addresses } from "./decide.mts";
import { makeRecovery, recoveryDue } from "./state.mts";
import type { Message, State } from "./state.mts";

const GIVE_UP_AFTER = 3 * 24 * 3_600_000;
const LOOKUP_BUDGET = 2 * 60_000;

type Outcome = "delivered" | "failed";

export const newMessage = (
  role: Role,
  address: string,
  content: Pick<Message, "subject" | "text" | "codes">,
  now: Date,
): Message => ({
  ...content,
  id: randomUUID(),
  role,
  address,
  queuedAt: now.toISOString(),
  providerId: null,
  attempted: false,
});

const mayHaveArrived = ({ providerId, attempted }: Message) =>
  providerId === null && attempted !== false;

function forget(state: State, { role, address, codes, queuedAt }: Message) {
  for (const code of codes) {
    const incident = state.incidents[code];

    const told = incident?.told[role];

    if (incident && told?.address === address && told.at <= queuedAt) {
      const { [role]: _forgotten, ...others } = incident.told;
      incident.told = others;
    }
  }
}

function settleLateOpening(
  state: State,
  { id, role, address, codes }: Message,
  outcome: Outcome,
) {
  for (const code of codes) {
    const { [role]: recovery, ...others } = state.recoveries[code] ?? {};

    if (recovery?.address !== address || !recovery.awaiting?.includes(id)) {
      continue;
    }

    const awaiting = recovery.awaiting.filter((pending) => pending !== id);

    if (outcome === "delivered") {
      state.recoveries[code] = {
        ...others,
        [role]: makeRecovery(address, null, { awaiting, due: true }),
      };
    } else if (awaiting.length > 0) {
      state.recoveries[code] = {
        ...others,
        [role]: makeRecovery(address, recovery.queuedAt, {
          awaiting,
          due: recovery.due,
        }),
      };
    } else if (recoveryDue(recovery)) {
      state.recoveries[code] = {
        ...others,
        [role]: makeRecovery(address, recovery.queuedAt),
      };
    } else {
      state.recoveries[code] = others;
    }
  }
}

function recordReached(
  state: State,
  { role, address, codes, queuedAt }: Message,
) {
  for (const code of codes) {
    const incident = state.incidents[code];

    if (incident && queuedAt >= incident.openedAt) {
      incident.reached = { ...incident.reached, [role]: address };
    }
  }
}

function recordDelivery(state: State, message: Message) {
  const { role, address, codes, queuedAt } = message;
  recordReached(state, message);

  for (const code of codes) {
    const { [role]: recovery, ...others } = state.recoveries[code] ?? {};

    if (recovery?.address === address && recovery.queuedAt === queuedAt) {
      state.recoveries[code] = recovery.awaiting
        ? {
            ...others,
            [role]: { address, queuedAt: null, awaiting: recovery.awaiting },
          }
        : others;
    }
  }
}

const hasClosingFor = (text: string, code: Code) =>
  text
    .split("\n")
    .some(
      (line) =>
        (line.startsWith("RECOVERED: ") ||
          line.startsWith("NOT WATCHED NOW: ")) &&
        line.endsWith(`[${code}]`),
    );

export function dropSupersededMail(state: State, findings: Findings) {
  state.messages = state.messages.filter((message) => {
    if (message.providerId !== null) {
      return true;
    }

    const superseded = message.codes.some((code) => {
      const recovery = state.recoveries[code]?.[message.role];
      const latest = findings.get(code)?.state;

      const isClosing =
        (recovery?.address === message.address &&
          recovery.queuedAt === message.queuedAt) ||
        hasClosingFor(message.text, code);

      return isClosing && latest !== "off" && latest !== "clear";
    });

    if (superseded) {
      if (mayHaveArrived(message)) {
        settleLateOpening(state, message, "delivered");
        recordReached(state, message);
      } else {
        settleLateOpening(state, message, "failed");
      }

      forget(state, message);
    }

    return !superseded;
  });
}

const later = (one: string | null, other: string) =>
  one !== null && one > other ? one : other;

function settle(
  state: State,
  { role, address, queuedAt }: Message,
  outcome: Outcome,
) {
  const known = state.contacts[role];

  const contact =
    known?.address === address
      ? known
      : { address, deliveredAt: null, failedAt: null };

  state.contacts[role] =
    outcome === "delivered"
      ? { ...contact, deliveredAt: later(contact.deliveredAt, queuedAt) }
      : { ...contact, failedAt: later(contact.failedAt, queuedAt) };
}

export async function readDeliveries(
  state: State,
  channel: Channel,
  addresses: Addresses,
  now: Date,
  {
    budget = LOOKUP_BUDGET,
    clock = () => performance.now(),
  }: { budget?: number; clock?: () => number } = {},
) {
  const startedAt = clock();
  const unchecked: Message[] = [];
  const waiting: Message[] = [];
  const outcomes = new Map<string, Outcome>();

  for (const message of state.messages) {
    if (message.address !== addresses[message.role]) {
      continue;
    }

    if (message.providerId !== null && clock() - startedAt >= budget) {
      unchecked.push(message);
      continue;
    }

    const answer =
      message.providerId === null
        ? "pending"
        : await channel.delivery(message.providerId);

    const expired =
      now.getTime() - Date.parse(message.queuedAt) > GIVE_UP_AFTER;

    const outcome = answer === "pending" && expired ? "failed" : answer;

    if (outcome === "pending") {
      waiting.push(message);
      continue;
    }

    const uncertain =
      answer === "pending" &&
      (message.providerId !== null || mayHaveArrived(message));

    settle(state, message, outcome);
    settleLateOpening(state, message, uncertain ? "delivered" : outcome);
    outcomes.set(message.id, outcome);

    if (outcome === "failed") {
      if (uncertain) {
        recordReached(state, message);
      }

      forget(state, message);
    } else {
      recordDelivery(state, message);
    }
  }

  state.messages = [...unchecked, ...waiting];

  return outcomes;
}

export async function sendWaiting(
  state: State,
  channel: Channel,
  recipients: Record<Role, string>,
  save: () => Promise<void>,
) {
  for (const message of state.messages) {
    if (message.providerId === null) {
      const { attempted } = message;
      message.attempted = true;
      await save();

      const { providerId, rejected } = await channel.send(
        message,
        recipients[message.role],
      );

      message.providerId = providerId;

      if (rejected) {
        message.attempted = attempted;
      }

      await save();
    }
  }

  return state.messages.every(({ providerId }) => providerId !== null);
}
