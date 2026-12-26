import type { Agent, AgentConnection } from "@asym/api/admin/agents/answers";
import {
  AGENT_CAPABILITIES,
  CAPABILITY_REGISTRY,
} from "@asym/auth/capabilities";

interface RightWords {
  readonly label: string;
  readonly detail: string;
  readonly does: string;
}

const RIGHT_WORDS = new Map<string, RightWords>([
  [
    "accounting.view",
    {
      label: "Read accounting reports",
      detail:
        "What each account and fund holds in the books of one Legal Entity, month by month, and what those books may still be missing. It can’t change anything.",
      does: "read the accounting reports you can read",
    },
  ],
]);

const REGISTERED = new Map<string, { label: string; description: string }>(
  Object.entries(CAPABILITY_REGISTRY),
);

export function rightWords(capability: string): RightWords {
  const known = RIGHT_WORDS.get(capability);

  if (known) {
    return known;
  }

  const registered = REGISTERED.get(capability);
  const label = registered?.label ?? "A right this page doesn’t know";

  return {
    label,
    detail: registered?.description ?? "",
    does: `use “${label}”`,
  };
}

export const hasOwnWords = (capability: string) => RIGHT_WORDS.has(capability);

export const lendableRights = (held: readonly string[]) =>
  AGENT_CAPABILITIES.filter((capability) => held.includes(capability));

const twoDigits = (value: number) => String(value).padStart(2, "0");

export const dateFieldValue = (day: Date) =>
  [
    String(day.getFullYear()).padStart(4, "0"),
    twoDigits(day.getMonth() + 1),
    twoDigits(day.getDate()),
  ].join("-");

export function inDays(days: number, now = new Date()) {
  const day = new Date(now);
  day.setDate(day.getDate() + days);

  return day;
}

export function endOfDay(value: string): string | null {
  const end = new Date(`${value}T00:00:00`);

  if (Number.isNaN(end.getTime())) {
    return null;
  }

  end.setDate(end.getDate() + 1);

  return end.toISOString();
}

export const isPast = (moment: string | null, now = Date.now()) =>
  moment !== null && new Date(moment).getTime() <= now;

export const usableRights = (agent: Agent) =>
  isPast(agent.expiresAt)
    ? []
    : agent.rights
        .filter(({ isOffered, isHeldByOwner }) => isOffered && isHeldByOwner)
        .map(({ capability }) => capability);

export const ownerText = ({ isOwn, ownerName }: Agent) =>
  isOwn ? "you" : (ownerName ?? "a colleague");

export function whyNotUsable(
  agent: Agent,
  { isOffered, isHeldByOwner }: Agent["rights"][number],
): string | null {
  if (!isOffered) {
    return "Agents can’t have this right any more.";
  }

  if (isHeldByOwner) {
    return null;
  }

  return agent.isOwn
    ? "You don’t have this right any more."
    : `${agent.ownerName ?? "Its owner"} doesn’t have this right any more.`;
}

const listOf = new Intl.ListFormat("en-US", { type: "conjunction" });

export function rightsSentence(
  name: string,
  capabilities: readonly string[],
  lastDay: string | null,
) {
  const who = name.trim() || "This agent";

  if (capabilities.length === 0) {
    return `${who} can’t do anything until you give it a right.`;
  }

  const does = listOf.format(
    capabilities.map((capability) => rightWords(capability).does),
  );

  return lastDay === null
    ? `${who} can ${does}, until you stop it.`
    : `${who} can ${does}, until the end of ${lastDay}.`;
}

const STOP_CAUSES = new Map([
  ["person", "Stopped by a person"],
  ["owner_left", "Stopped because its owner left the organization"],
  ["owner_changed", "Stopped because its owner’s role changed"],
]);

export const stopText = (cause: string | null) =>
  STOP_CAUSES.get(cause ?? "") ?? "Stopped";

const END_CAUSES = new Map([
  ["person", "Disconnected by a person"],
  ["client", "The program disconnected itself"],
  [
    "reuse",
    "Ended because an old key was used twice, which can mean it was stolen",
  ],
  ["address_lost", "Ended because your organization’s web address changed"],
  ["expired", "Ended after its 90 days"],
  ["idle", "Ended because the program didn’t use it for 35 days"],
  ["agent_person", "Ended when the agent was stopped"],
  ["agent_owner_left", "Ended when the agent’s owner left the organization"],
  ["agent_owner_changed", "Ended when the role of the agent’s owner changed"],
]);

export const endText = ({ endCause }: AgentConnection) =>
  END_CAUSES.get(endCause ?? "") ?? "Ended";
