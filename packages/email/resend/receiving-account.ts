import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import { RESEND_LIMITS } from "../constants";
import { normalizeDomain } from "../mailbox";
import { extractResendErrorDetails } from "./errors";
import { collectResendPages } from "./pagination";
import {
  failureOf,
  providerId,
  providerMoment,
  readListedDomain,
} from "./receiving";
import type { ReceivingDomain, ReceivingReadFailure } from "./receiving";
import { createResendClientInstance } from "./sdk";

import type { Resend } from "resend";

export interface ReceivingAccountQuestion {
  addresses: readonly string[];
  events: readonly string[];
  sent: readonly { id: string; sentAt: string }[];
  knownWebhook: string | null;
  knownMessage: string | null;
  isSameSender: boolean;
  isKeyProved: boolean;
}

export interface SignedAddress {
  outcome:
    | "ready"
    | "missing"
    | "several"
    | "disabled"
    | "events_missing"
    | "unavailable";
  webhookId: string | null;
  createdAt: string | null;
  missingEvents: string[];
  secret: string | null;
}

export interface ReceivingAccountFinding {
  outcome: "same";
  messageId: string | null;
  webhookId: string | null;
  isKnownAccount: boolean;
  webhookIds: string[];
  verifiedDomains: string[];
  address: SignedAddress | null;
  domains: { isComplete: boolean; domains: ReceivingDomain[] };
}

export type ReceivingAccountAnswer =
  | ReceivingAccountFinding
  | {
      outcome:
        | "other_account"
        | "no_recent_message"
        | "too_early"
        | ReceivingReadFailure;
    };

type Proof =
  | { outcome: "same"; messageId: string | null; webhookId: string | null }
  | Exclude<ReceivingAccountAnswer, ReceivingAccountFinding>;

interface RequestLimit {
  signal: AbortSignal;
}

interface Asked<Data> {
  data: Data | null;
  error: { name: string; statusCode: number | null } | null;
}

type Ask = <Answer>(
  request: (client: Resend, limit: RequestLimit) => Promise<Answer>,
) => Promise<Answer>;

const PAUSE_MS = 1000 / RESEND_LIMITS.receivingRequestsPerSecond;
const APPEARS_WITHIN_MS = 60_000;
const NOT_VERIFIED = new Set(["pending", "not_started", "failed"]);

const webhookRow = z.object({
  id: providerId,
  endpoint: z.string(),
  status: z.string(),
  events: z.array(z.string()).nullish(),
});

const webhookDetails = webhookRow.extend({
  created_at: providerMoment,
  signing_secret: z.string().regex(/^whsec_[\w+/=-]{8,250}$/),
});

const domainRow = z.object({
  id: providerId,
  name: z.string().min(1).max(254),
  status: z.string(),
  capabilities: z.object({ receiving: z.string() }).nullish(),
});

type WebhookRow = z.infer<typeof webhookRow>;

type DomainRow = z.infer<typeof domainRow>;

class ReadStoppedError extends Error {
  readonly outcome: ReceivingReadFailure;

  constructor(outcome: ReceivingReadFailure) {
    super("Resend did not answer a question about the receiving account.");
    this.name = "ReadStoppedError";
    this.outcome = outcome;
  }
}

function askSlowly(apiKey: string, wait: (ms: number) => Promise<void>): Ask {
  const client = createResendClientInstance(apiKey);
  const signal = AbortSignal.timeout(RESEND_LIMITS.requestTimeoutMs);
  let nextAt = 0;

  return async (request) => {
    const now = Date.now();
    const at = Math.max(now, nextAt);
    nextAt = at + PAUSE_MS;

    if (at > now && !signal.aborted) {
      await wait(at - now);
    }

    return await request(client, { signal });
  };
}

function isThere(id: string, { data, error }: Asked<{ id: string }>): boolean {
  if (error && extractResendErrorDetails(error).name === "not_found") {
    return false;
  }

  if (error || data?.id !== id) {
    throw new ReadStoppedError(error ? failureOf(error) : "unavailable");
  }

  return true;
}

const hasMessage = async (ask: Ask, id: string) =>
  isThere(
    id,
    await ask(async ({ emails }, limit) => await emails.get(id, limit)),
  );

const hasWebhook = async (ask: Ask, id: string) =>
  isThere(
    id,
    await ask(async ({ webhooks }, limit) => await webhooks.get(id, limit)),
  );

async function readAll<Row extends { id: string }>(
  ask: Ask,
  row: z.ZodType<Row>,
  maxPages: number,
  list: (
    client: Resend,
    cursor: { limit: number; after?: string },
    limit: RequestLimit,
  ) => Promise<Asked<unknown>>,
): Promise<Row[]> {
  const page = z.object({
    has_more: z.boolean(),
    data: z.array(row),
  });

  const listed = await collectResendPages({
    fetchPage: async (cursor) => {
      const { data, error } = await ask(
        async (client, limit) => await list(client, cursor, limit),
      );

      return { data: page.safeParse(data).data ?? null, error };
    },
    rowsOf: ({ data }) => data,
    idOf: ({ id }) => id,
    maxPages,
  });

  if (listed.error || !listed.complete) {
    throw new ReadStoppedError(
      listed.error ? failureOf(listed.error) : "unavailable",
    );
  }

  return [...new Map(listed.rows.map((found) => [found.id, found])).values()];
}

async function proveByMessage(
  ask: Ask,
  sent: ReceivingAccountQuestion["sent"],
): Promise<Proof> {
  const usable = sent.filter(({ id }) => providerId.safeParse(id).success);

  for (const { id } of usable) {
    if (await hasMessage(ask, id)) {
      return { outcome: "same", messageId: id, webhookId: null };
    }
  }

  if (usable.length === 0) {
    return { outcome: "no_recent_message" };
  }

  const isMissed = usable.some(
    ({ sentAt }) => Date.now() - Date.parse(sentAt) >= APPEARS_WITHIN_MS,
  );

  return { outcome: isMissed ? "other_account" : "too_early" };
}

async function prove(
  ask: Ask,
  { isSameSender, isKeyProved, knownWebhook, sent }: ReceivingAccountQuestion,
): Promise<Proof> {
  if (isSameSender) {
    if (knownWebhook !== null && (await hasWebhook(ask, knownWebhook))) {
      return { outcome: "same", messageId: null, webhookId: knownWebhook };
    }

    if (isKeyProved) {
      return { outcome: "same", messageId: null, webhookId: null };
    }
  }

  return await proveByMessage(ask, sent);
}

const addressOnly = (
  outcome: SignedAddress["outcome"],
  webhookId: string | null = null,
): SignedAddress => ({
  outcome,
  webhookId,
  createdAt: null,
  missingEvents: [],
  secret: null,
});

const canonical = (address: string) => URL.parse(address)?.href;

async function readSignedAddress(
  ask: Ask,
  { addresses, events }: ReceivingAccountQuestion,
  webhooks: WebhookRow[],
): Promise<SignedAddress | null> {
  if (addresses.length === 0) {
    return null;
  }

  const accepted = new Set(addresses.map((address) => new URL(address).href));

  const isOurs = ({ endpoint }: WebhookRow) =>
    accepted.has(canonical(endpoint) ?? "");

  const ours = webhooks.filter(isOurs);
  const [on, ...more] = ours.filter(({ status }) => status === "enabled");

  if (more.length > 0) {
    return addressOnly("several");
  }

  if (!on) {
    const [off] = ours;

    return off ? addressOnly("disabled", off.id) : addressOnly("missing");
  }

  const { data, error } = await ask(
    async (client, limit) => await client.webhooks.get(on.id, limit),
  );

  const failure = error && failureOf(error);

  if (failure && failure !== "unavailable") {
    throw new ReadStoppedError(failure);
  }

  const { data: details } = webhookDetails.safeParse(data);

  if (details?.id !== on.id || !isOurs(details)) {
    return addressOnly("unavailable");
  }

  if (details.status !== "enabled") {
    return addressOnly("disabled", on.id);
  }

  const reported = new Set(details.events);
  const missingEvents = events.filter((event) => !reported.has(event));

  return {
    outcome: missingEvents.length > 0 ? "events_missing" : "ready",
    webhookId: on.id,
    createdAt: details.created_at,
    missingEvents,
    secret: details.signing_secret,
  };
}

async function readDomains(
  ask: Ask,
  listed: DomainRow[],
): Promise<ReceivingAccountFinding["domains"]> {
  const receiving = listed.flatMap(({ id, name: given, capabilities }) => {
    const name = normalizeDomain(given);

    return name === null || capabilities?.receiving === "disabled"
      ? []
      : [{ id, name }];
  });

  const domains: ReceivingDomain[] = [];
  let isComplete = receiving.length <= RESEND_LIMITS.maxReceivingDomains;

  for (const { id, name } of receiving.slice(
    0,
    RESEND_LIMITS.maxReceivingDomains,
  )) {
    const answer = await ask(
      async (client, { signal }) =>
        await readListedDomain(client.domains, id, name, signal),
    );

    if (
      answer.outcome === "key_refused" ||
      answer.outcome === "key_sends_only"
    ) {
      throw new ReadStoppedError(answer.outcome);
    }

    if (answer.outcome === "read") {
      domains.push(answer.domain);
    }

    isComplete &&= answer.outcome !== "unavailable";
  }

  return { isComplete, domains };
}

function verifiedNames(listed: DomainRow[]): string[] {
  const names = listed
    .filter(({ status }) => !NOT_VERIFIED.has(status))
    .flatMap(({ name }) => [normalizeDomain(name), name.toLowerCase()]);

  return [...new Set(names)].filter((name) => name !== null);
}

async function readAccount(
  ask: Ask,
  question: ReceivingAccountQuestion,
): Promise<ReceivingAccountAnswer> {
  const proof = await prove(ask, question);

  if (proof.outcome !== "same") {
    return proof;
  }

  const { isSameSender, knownWebhook, knownMessage } = question;

  const webhooks = await readAll(
    ask,
    webhookRow,
    RESEND_LIMITS.maxWebhookListPages,
    async (client, cursor, limit) => await client.webhooks.list(cursor, limit),
  );

  const isKnownAccount =
    isSameSender ||
    webhooks.some(({ id }) => id === knownWebhook) ||
    (knownMessage !== null && (await hasMessage(ask, knownMessage)));

  const listed = await readAll(
    ask,
    domainRow,
    RESEND_LIMITS.maxDomainListPages,
    async (client, cursor, limit) => await client.domains.list(cursor, limit),
  );

  return {
    ...proof,
    isKnownAccount,
    webhookIds: webhooks.map(({ id }) => id),
    verifiedDomains: verifiedNames(listed),
    address: await readSignedAddress(ask, question, webhooks),
    domains: await readDomains(ask, listed),
  };
}

export async function readReceivingAccount(
  apiKey: string,
  question: ReceivingAccountQuestion,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<ReceivingAccountAnswer> {
  try {
    return await readAccount(askSlowly(apiKey, wait), question);
  } catch (error) {
    if (error instanceof ReadStoppedError) {
      return { outcome: error.outcome };
    }

    throw error;
  }
}
