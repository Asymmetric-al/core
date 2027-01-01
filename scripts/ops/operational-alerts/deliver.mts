import { randomUUID } from "node:crypto";

import { ROLES } from "./catalog.mts";
import type { Role } from "./catalog.mts";
import type { Channel } from "./channel.mts";
import type { Addresses } from "./decide.mts";
import type { Message, State } from "./state.mts";

const GIVE_UP_AFTER = 3 * 24 * 3_600_000;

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

function forget(state: State, { role, address, codes }: Message) {
  for (const code of codes) {
    const incident = state.incidents[code];

    if (incident?.told[role]?.address === address) {
      incident.told = { ...incident.told, [role]: undefined };
    }
  }
}

function settle(
  state: State,
  { role, address }: Message,
  outcome: "delivered" | "failed",
  at: string,
) {
  const known = state.contacts[role];

  const contact =
    known?.address === address
      ? known
      : { address, deliveredAt: null, failedAt: null };

  state.contacts[role] =
    outcome === "delivered"
      ? { address, deliveredAt: at, failedAt: null }
      : { ...contact, failedAt: at };
}

export async function readDeliveries(
  state: State,
  channel: Channel,
  addresses: Addresses,
  now: Date,
) {
  const waiting: Message[] = [];

  for (const message of state.messages) {
    if (message.address !== addresses[message.role]) {
      continue;
    }

    const outcome =
      message.providerId === null
        ? "pending"
        : await channel.delivery(message.providerId);

    if (outcome !== "pending") {
      settle(state, message, outcome, now.toISOString());
    } else if (now.getTime() - Date.parse(message.queuedAt) > GIVE_UP_AFTER) {
      settle(state, message, "failed", now.toISOString());
      forget(state, message);
    } else {
      waiting.push(message);
    }
  }

  state.messages = waiting;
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

export const reachesSomebody = (state: State, addresses: Addresses) =>
  ROLES.some((role) => {
    const contact = state.contacts[role];

    return contact?.address !== addresses[role] || contact.failedAt === null;
  });
