import { setTimeout as sleep } from "node:timers/promises";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";
import { RESEND_LIMITS } from "@asym/email/constants";
import { listReceivedPage } from "@asym/email/resend";
import type { ArrivedMail, ReceivedPage } from "@asym/email/resend";
import type { captureError } from "@asym/lib/monitoring/sentry";
import { z } from "zod";

import { readMissingOriginal } from "./adapters/received-mail";
import { reportFailureCode } from "./report-failure";
import { dispatchInboundMessage } from "../email/inbound-delivery";
import type { InboundDispatchResult } from "../email/inbound-delivery";
import { isInboundTenantActive } from "../email/inbound-tenant";
import { arrivalMessage, storedArrival } from "../email/receiving/arrivals";
import {
  answerOf,
  CommandError,
  reportCause,
} from "../email/receiving/commands";
import {
  isKeyRefusal,
  noteKeyRefusal,
  openReceivingKey,
} from "../email/receiving/keys";
import { storedSecretSchema } from "../email/receiving/sealing";
import { isReceivingOn, receivingEnvironment } from "../email/receiving/switch";

const MOST_AT_A_TIME = 250;
const SIDE_BY_SIDE = 5;
const STARTS_WORK_FOR_MS = 90_000;
const ASKS_EVERY_MS = 1000 / RESEND_LIMITS.receivingRequestsPerSecond;

export interface ReceivedMailRecoveryPorts {
  client: AdminSupabaseClient;
  handOver?: (
    client: AdminSupabaseClient,
    tenantId: string,
    rowId: string,
    emailId: string,
  ) => Promise<{ outcome: InboundDispatchResult["outcome"] }>;
  wait?: (ms: number) => Promise<void>;
}

export interface ReceivedMailRecovery {
  resumed: number;
  found: number;
  originals: number;
  lookups: number;
  failed: number;
  complete: boolean;
}

const messageSchema = z.object({
  tenant_id: z.guid(),
  id: z.guid(),
  resend_email_id: z.string(),
});

const lookupSchema = z.object({
  tenant_id: z.guid(),
  generation: z.int(),
  since: z.string(),
  after_message: z.string().nullable(),
  changed_at: z.string(),
  key: storedSecretSchema,
});

const dueSchema = z.object({
  asked_at: z.string(),
  read_again: z.array(messageSchema),
  originals: z.array(messageSchema),
  lookups: z.array(lookupSchema),
});

const notedSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("noted"), changed_at: z.string() }),
  z.object({ outcome: z.literal("stale") }),
]);

type Message = z.infer<typeof messageSchema>;

type Lookup = z.infer<typeof lookupSchema>;

interface Place {
  after: string | null;
  changedAt: string;
}

interface Progress {
  state: "finished" | "goes_on" | "stopped";
  after: string | null;
}

interface Job extends Required<ReceivedMailRecoveryPorts> {
  endsAt: number;
  summary: ReceivedMailRecovery;
  nextAskAt: Map<string, number>;
  away: Set<string>;
}

const hasTime = ({ endsAt }: Job) => Date.now() < endsAt;

async function mayAsk(job: Job, tenantId: string): Promise<boolean> {
  const { nextAskAt, away, wait } = job;
  const isOpen = () => hasTime(job) && !away.has(tenantId);

  if (!isOpen()) {
    return false;
  }

  const now = Date.now();
  const at = Math.max(now, nextAskAt.get(tenantId) ?? now);
  nextAskAt.set(tenantId, at + ASKS_EVERY_MS);

  if (at > now) {
    await wait(at - now);
  }

  return isOpen();
}

async function workThrough<Item>(
  job: Job,
  items: readonly Item[],
  whatFailed: string,
  work: (item: Item) => Promise<boolean>,
): Promise<void> {
  const { summary } = job;
  const left = items.values();

  const worker = async () => {
    for (const item of left) {
      if (!hasTime(job)) {
        summary.complete = false;

        return;
      }

      try {
        const isDone = await work(item);
        summary.complete &&= isDone;
      } catch (error) {
        reportCause(whatFailed, error);
        summary.failed += 1;
        summary.complete = false;
      }
    }
  };

  summary.complete &&= items.length < MOST_AT_A_TIME;
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, worker));
}

async function handOn(
  { client, handOver }: Job,
  { tenant_id: tenantId, id, resend_email_id: emailId }: Message,
): Promise<boolean> {
  const { outcome } = await handOver(client, tenantId, id, emailId);

  if (outcome === "failed") {
    throw new CommandError("hand_over_failed");
  }

  return outcome !== "held";
}

async function storeFound(
  job: Job,
  { tenant_id: tenantId, key }: Lookup,
  mail: ArrivedMail,
): Promise<boolean> {
  const stored = answerOf(
    storedArrival,
    await job.client.rpc("mail_receiving_store", {
      p_expected_tenant_id: tenantId,
      p_secret_id: key.id,
      p_environment: receivingEnvironment(),
      p_message: arrivalMessage(mail),
    }),
  );

  if (stored.outcome !== "stored" || !(stored.created || stored.again)) {
    return stored.outcome !== "closed";
  }

  job.summary[stored.created ? "found" : "resumed"] += 1;

  try {
    await handOn(job, {
      tenant_id: tenantId,
      id: stored.id,
      resend_email_id: mail.id,
    });
  } catch (error) {
    reportCause("A found message was not handed to its worker", error);
    job.summary.failed += 1;
    job.summary.complete = false;
  }

  return true;
}

async function takePage(
  job: Job,
  lookup: Lookup,
  page: ReceivedPage,
  after: string | null,
): Promise<Progress | null> {
  if (page.outcome !== "read") {
    return {
      state: "stopped",
      after: page.outcome === "restart" ? null : after,
    };
  }

  const isWanted = ({ receivedAt }: ArrivedMail) =>
    Date.parse(receivedAt) >= Date.parse(lookup.since);

  if (page.unreadable > 0) {
    reportCause(
      "Received messages that Resend listed could not be read",
      new CommandError(`received_entries_unreadable_${page.unreadable}`),
    );
    job.summary.failed += page.unreadable;
    job.summary.complete = false;
  }

  let last = after;

  for (const mail of page.mails) {
    if (isWanted(mail)) {
      if (!hasTime(job)) {
        return { state: "stopped", after: last };
      }

      if (!(await storeFound(job, lookup, mail))) {
        return null;
      }
    }

    last = mail.id;
  }

  return page.hasMore && page.mails.slice(-1).every(isWanted)
    ? { state: "goes_on", after: last }
    : { state: "finished", after: null };
}

async function notePlace(
  { client }: Job,
  { tenant_id: tenantId, generation }: Lookup,
  changedAt: string,
  { state, after }: Progress,
): Promise<string | null> {
  const noted = answerOf(
    notedSchema,
    await client.rpc(
      "mail_receiving_note_lookup",
      rpcArgs("mail_receiving_note_lookup", {
        p_expected_tenant_id: tenantId,
        p_generation: generation,
        p_changed_at: changedAt,
        p_next_message: after,
        p_finished: state === "finished",
      }),
    ),
  );

  return noted.outcome === "noted" ? noted.changed_at : null;
}

async function lookUp(
  job: Job,
  lookup: Lookup,
  askedAt: string,
): Promise<boolean> {
  const { tenant_id: tenantId, key } = lookup;
  const plain = openReceivingKey(key, tenantId);

  if (plain === null) {
    throw new CommandError("receiving_key_unopened");
  }

  let place: Place = {
    after: lookup.after_message,
    changedAt: lookup.changed_at,
  };

  while (
    (await mayAsk(job, tenantId)) &&
    (await isInboundTenantActive(job.client, tenantId))
  ) {
    const page = await listReceivedPage(plain, place.after);

    if (page.outcome === "incomplete") {
      throw new CommandError("received_page_incomplete");
    }

    if (page.outcome === "unavailable") {
      job.away.add(tenantId);
    }

    if (isKeyRefusal(page.outcome)) {
      const used = { tenantId, keyId: key.id, askedAt };

      if (!(await noteKeyRefusal(job.client, used, page.outcome))) {
        throw new CommandError("key_refusal_unrecorded");
      }

      return false;
    }

    const progress = await takePage(job, lookup, page, place.after);

    const changedAt =
      progress && (await notePlace(job, lookup, place.changedAt, progress));

    if (!progress || !changedAt || progress.state === "stopped") {
      return false;
    }

    if (progress.state === "finished") {
      job.summary.lookups += 1;

      return true;
    }

    place = { after: progress.after, changedAt };
  }

  return false;
}

async function readOriginalAgain(
  job: Job,
  { tenant_id: tenantId, id }: Message,
): Promise<boolean> {
  if (!(await mayAsk(job, tenantId))) {
    return false;
  }

  const state = await readMissingOriginal(job.client, {
    tenantId,
    inboundEmailRowId: id,
  });

  if (state === "away") {
    job.away.add(tenantId);
  }

  const isSettled = state === "settled";
  job.summary.originals += Number(isSettled);

  return isSettled;
}

export async function recoverReceivedMail({
  client,
  handOver = dispatchInboundMessage,
  wait = sleep,
}: ReceivedMailRecoveryPorts): Promise<ReceivedMailRecovery> {
  const job: Job = {
    client,
    handOver,
    wait,
    endsAt: Date.now() + STARTS_WORK_FOR_MS,
    nextAskAt: new Map(),
    away: new Set(),
    summary: {
      resumed: 0,
      found: 0,
      originals: 0,
      lookups: 0,
      failed: 0,
      complete: true,
    },
  };

  const { summary } = job;

  const due = answerOf(
    dueSchema,
    await client.rpc("mail_receiving_due", {
      p_environment: receivingEnvironment(),
      p_limit: MOST_AT_A_TIME,
    }),
  );

  const lookups = isReceivingOn() ? due.lookups : [];
  summary.complete = lookups.length === due.lookups.length;

  await Promise.all([
    workThrough(
      job,
      due.read_again,
      "A waiting message was not handed to its worker",
      async (message) => {
        const isOn = await handOn(job, message);
        summary.resumed += Number(isOn);

        return true;
      },
    ),
    workThrough(
      job,
      due.originals,
      "The original of a message could not be read again",
      async (message) => await readOriginalAgain(job, message),
    ),
    workThrough(
      job,
      lookups,
      "A look-up of received mail stopped",
      async (lookup) => await lookUp(job, lookup, due.asked_at),
    ),
  ]);

  return summary;
}

export const reportReceivedMailFailure = (
  capture?: typeof captureError,
): void => {
  reportFailureCode("received-mail", "recovery_failed", capture);
};
