import { randomUUID } from "node:crypto";

import type { Role } from "./catalog.mts";
import type { Channel } from "./channel.mts";
import type { Addresses } from "./decide.mts";
import type { Message, State } from "./state.mts";

const GIVE_UP_AFTER = 3 * 24 * 3_600_000;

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
});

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

function recordDelivery(
  state: State,
  { role, address, codes, queuedAt }: Message,
) {
  for (const code of codes) {
    const incident = state.incidents[code];

    if (incident && queuedAt >= incident.openedAt) {
      incident.reached = { ...incident.reached, [role]: address };
    }

    const { [role]: recovery, ...others } = state.recoveries[code] ?? {};

    if (recovery?.address === address && recovery.queuedAt === queuedAt) {
      state.recoveries[code] = others;
    }
  }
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
) {
  const waiting: Message[] = [];
  const outcomes = new Map<string, Outcome>();

  for (const message of state.messages) {
    if (message.address !== addresses[message.role]) {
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

    settle(state, message, outcome);
    outcomes.set(message.id, outcome);

    if (outcome === "failed") {
      forget(state, message);
    } else {
      recordDelivery(state, message);
    }
  }

  state.messages = waiting;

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
      message.providerId = await channel.send(
        message,
        recipients[message.role],
      );
      await save();
    }
  }

  return state.messages.every(({ providerId }) => providerId !== null);
}
