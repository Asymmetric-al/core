import type { JsonObject } from "@asym/database/types";
import type {
  ReceivingAccountAnswer,
  ReceivingAccountQuestion,
  ReceivingDomain,
  SignedAddress,
} from "@asym/email/resend";
import { z } from "zod";

import { RECEIVING_EVENTS } from "./answers";
import { openSecretHere } from "./keys";
import { sealNewSecret, storedSecretSchema } from "./sealing";
import type { NewSecret } from "./sealing";
import { signedAddresses } from "./signed-address";
import { receivingEnvironment } from "./switch";
import { fingerprintOf } from "../crypto";

const signingSecretSchema = storedSecretSchema.extend({
  fingerprint: z.string(),
});

type SigningSecret = z.infer<typeof signingSecretSchema>;

const readyContextSchema = z.object({
  outcome: z.literal("ready"),
  asked_at: z.string(),
  route_id: z.guid().nullable(),
  revision: z.int(),
  key: storedSecretSchema,
  signing: signingSecretSchema.nullable(),
  key_proved: z.boolean(),
  sending_key: z.string(),
  sending_verified_at: z.string(),
  proved_sending_fingerprint: z.string().nullable(),
  known_webhook: z.string().nullable(),
  known_message: z.string().nullable(),
  sent: z.array(z.object({ id: z.string(), sent_at: z.string() })),
});

export const accountContextSchema = z.discriminatedUnion("outcome", [
  readyContextSchema,
  z.object({ outcome: z.enum(["no_key", "other_environment", "wait"]) }),
]);

type AccountContext = z.infer<typeof readyContextSchema>;

export const accountQuestion = (
  context: AccountContext,
  sendingKey: string,
): ReceivingAccountQuestion => ({
  addresses: signedAddresses(context.route_id),
  events: RECEIVING_EVENTS,
  sent: context.sent.map(({ id, sent_at: sentAt }) => ({ id, sentAt })),
  knownWebhook: context.known_webhook,
  knownMessage: context.known_message,
  isSameSender:
    context.proved_sending_fingerprint === fingerprintOf(sendingKey),
  isKeyProved: context.key_proved,
});

export const foundDomain = (domain: ReceivingDomain): JsonObject => ({
  name: domain.name,
  state: domain.state,
  server: domain.server,
  records: domain.records.map(({ type, name, value, priority, status }) => ({
    record_type: type,
    name,
    value,
    priority,
    status,
  })),
});

function secretToStore(
  secret: string,
  held: SigningSecret | null,
  tenantId: string,
): NewSecret | null {
  const place = { tenantId, purpose: "signing_secret" } as const;
  const here = { ...place, environment: receivingEnvironment() };

  if (held?.fingerprint !== fingerprintOf(secret)) {
    return sealNewSecret(secret, here);
  }

  return openSecretHere(held, place) === null
    ? sealNewSecret(secret, here, held.id)
    : null;
}

function foundAddress(
  { outcome, webhookId, createdAt, missingEvents, secret }: SignedAddress,
  held: SigningSecret | null,
  tenantId: string,
): JsonObject {
  const kept = secret === null ? null : secretToStore(secret, held, tenantId);

  return {
    outcome,
    webhook_id: webhookId,
    created_at: createdAt,
    missing_events: missingEvents,
    secret: kept && { ...kept },
  };
}

export function accountCheck(
  context: AccountContext,
  tenantId: string,
  sendingKey: string,
  answer: ReceivingAccountAnswer | { outcome: "same_key" },
): JsonObject {
  const same = answer.outcome === "same" ? answer : null;

  return {
    key_id: context.key.id,
    asked_at: context.asked_at,
    account: {
      outcome: answer.outcome,
      message_id: same?.messageId ?? null,
      webhook_id: same?.webhookId ?? null,
      known_account: same?.isKnownAccount ?? null,
      sending_fingerprint: fingerprintOf(sendingKey),
      sending_verified_at: context.sending_verified_at,
    },
    other_webhooks: same?.webhookIds ?? [],
    domains_held: same?.verifiedDomains ?? [],
    address: same?.address
      ? foundAddress(same.address, context.signing, tenantId)
      : null,
    domains: same && {
      outcome: "read",
      complete: same.domains.isComplete,
      items: same.domains.domains.map(foundDomain),
    },
  };
}
