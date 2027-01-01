import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Json, JsonObject } from "@asym/database/types";
import { RESEND_ERROR_CODES } from "@asym/email/constants";
import {
  arrivedMailOf,
  eventMoment,
  parseResendWebhookEnvelope,
  storableText,
  verifyResendWebhookSignature,
} from "@asym/email/resend";
import type {
  ResendWebhookEnvelope,
  ResendWebhookHeaders,
} from "@asym/email/types";
import { z } from "zod";

import { arrivalMessage, storedArrival } from "./arrivals";
import { answerOf, CommandError, reportCause } from "./commands";
import type { CommandResult } from "./commands";
import { openStoredSecret, storedSecretSchema } from "./sealing";
import type { StoredSecret } from "./sealing";
import { isReceivingOn, receivingEnvironment } from "./switch";
import { isText } from "../../shared/json-coerce";
import type { InboundDispatchResult } from "../inbound-delivery";
import { deliveryEventOf, isRecordMarked } from "../webhooks/mail-event";

export interface SignedCall {
  addressId: string;
  eventId: string;
  headers: ResendWebhookHeaders;
  body: string;
}

type Taken =
  | "stored"
  | "applied"
  | "held"
  | "ignored"
  | "left_to_the_shared_address";

export type SignedAnswer =
  | { outcome: "refused" }
  | { outcome: "taken"; result: Taken }
  | {
      outcome: "unavailable";
      code:
        | "receiving_off"
        | "receiving_secret_unopened"
        | "receiving_failed"
        | "mail_record_not_found"
        | "workflow_dispatch_unrecorded";
    };

export interface ReceivingIngressPorts {
  client: () => AdminSupabaseClient;
  handOver: (
    client: AdminSupabaseClient,
    tenantId: string,
    rowId: string,
    emailId: string,
  ) => Promise<InboundDispatchResult>;
}

export interface ReceivingIngress {
  take: (call: SignedCall) => Promise<SignedAnswer>;
}

const KEY_FOR_SIGNATURES_ONLY = "signature-check";
const RECORD_CAN_STILL_COME_MS = 12 * 60 * 60 * 1000;
const CANNOT_BE_KEPT = /^2[23]/u;

const doorSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("open"),
    tenant_id: z.guid(),
    secrets: z.array(storedSecretSchema).min(1),
  }),
  z.object({ outcome: z.literal("closed") }),
]);

const appliedSchema = z.union([
  z.object({ outcome: z.literal("closed") }),
  z.object({ attached: z.literal(true), suppression: z.string().nullish() }),
  z.object({ attached: z.literal(false), held: z.boolean() }),
]);

type OpenDoor = Extract<z.infer<typeof doorSchema>, { outcome: "open" }>;

interface SignedEvent {
  database: AdminSupabaseClient;
  handOver: ReceivingIngressPorts["handOver"];
  tenantId: string;
  secretId: string;
  environment: string;
  eventId: string;
  event: ResendWebhookEnvelope;
}

const REFUSED: SignedAnswer = { outcome: "refused" };

const taken = (result: Taken): SignedAnswer => ({ outcome: "taken", result });

const readEvent = (body: string) =>
  parseResendWebhookEnvelope(
    z
      .json()
      .parse(
        JSON.parse(body, (_key, value: Json) =>
          isText(value) ? storableText(value) : value,
        ),
      ),
  );

function opened(secret: StoredSecret, tenantId: string, environment: string) {
  try {
    return openStoredSecret(secret, {
      tenantId,
      environment,
      purpose: "signing_secret",
    });
  } catch (error) {
    reportCause("A stored signing secret cannot be read", error);

    return null;
  }
}

function signatureOf(
  { tenant_id: tenantId, secrets }: OpenDoor,
  { headers, body }: SignedCall,
  environment: string,
):
  | { state: "good"; secretId: string; event: ResendWebhookEnvelope | null }
  | { state: "wrong" | "unknown" } {
  let state: "wrong" | "unknown" = "wrong";

  for (const secret of secrets) {
    const plain = opened(secret, tenantId, environment);

    if (plain === null) {
      state = "unknown";
      continue;
    }

    const { success, errorCode } = verifyResendWebhookSignature({
      payload: body,
      headers,
      secret: plain,
      apiKey: KEY_FOR_SIGNATURES_ONLY,
    });

    if (success || errorCode === RESEND_ERROR_CODES.VALIDATION_ERROR) {
      return {
        state: "good",
        secretId: secret.id,
        event: success ? readEvent(body) : null,
      };
    }
  }

  return { state };
}

const placeOf = ({ tenantId, secretId, environment }: SignedEvent) => ({
  p_expected_tenant_id: tenantId,
  p_secret_id: secretId,
  p_environment: environment,
});

const applyEvent = async (signed: SignedEvent, said: JsonObject) =>
  await signed.database.rpc("mail_receiving_apply_event", {
    ...placeOf(signed),
    p_event: {
      ...said,
      type: signed.event.type,
      event_id: signed.eventId,
      occurred_at: eventMoment(signed.event),
    },
  });

function applied(result: CommandResult): SignedAnswer {
  const answer = answerOf(appliedSchema, result);

  if ("outcome" in answer) {
    return REFUSED;
  }

  if (!answer.attached) {
    return taken(answer.held ? "held" : "ignored");
  }

  if (answer.suppression === "skipped_recipients") {
    console.warn(
      "Resend suppression skipped: the record or the event does not name exactly one recipient",
    );
  }

  return taken("applied");
}

async function keepWithoutItsWords(signed: SignedEvent): Promise<SignedAnswer> {
  const { type, data } = signed.event;

  console.warn("Resend event kept on hold: what it says cannot be stored", {
    eventType: type,
  });

  return applied(
    await applyEvent(signed, isRecordMarked(data) ? { marked: true } : {}),
  );
}

async function takeArrival(signed: SignedEvent): Promise<SignedAnswer> {
  const mail = arrivedMailOf(signed.event);

  if (!mail) {
    return await keepWithoutItsWords(signed);
  }

  const result = await signed.database.rpc("mail_receiving_store", {
    ...placeOf(signed),
    p_message: {
      ...arrivalMessage(mail),
      event_id: signed.eventId,
      payload: { received_for: mail.receivedFor },
    },
  });

  if (result.error && CANNOT_BE_KEPT.test(result.error.code)) {
    reportCause(
      "A received message was refused by the database",
      new CommandError(result.error.code),
    );

    return await keepWithoutItsWords(signed);
  }

  const stored = answerOf(storedArrival, result);

  if (stored.outcome === "closed") {
    return REFUSED;
  }

  if (stored.outcome !== "stored") {
    return taken(
      stored.outcome === "held" ? "held" : "left_to_the_shared_address",
    );
  }

  try {
    await signed.handOver(signed.database, signed.tenantId, stored.id, mail.id);
  } catch (error) {
    reportCause("The work for a received message was not recorded", error);

    return { outcome: "unavailable", code: "workflow_dispatch_unrecorded" };
  }

  return taken("stored");
}

async function takeDelivery(signed: SignedEvent): Promise<SignedAnswer> {
  const { event } = signed;
  const said = deliveryEventOf(event);
  const marked = isRecordMarked(event.data);
  const result = await applyEvent(signed, { ...said, marked });

  if (result.error && CANNOT_BE_KEPT.test(result.error.code)) {
    reportCause(
      "A delivery event was refused by the database",
      new CommandError(result.error.code),
    );

    return await keepWithoutItsWords(signed);
  }

  const answer = applied(result);
  const age = Date.now() - Date.parse(eventMoment(event));

  return answer.outcome === "taken" &&
    answer.result === "held" &&
    said.message_id !== null &&
    age < RECORD_CAN_STILL_COME_MS
    ? { outcome: "unavailable", code: "mail_record_not_found" }
    : answer;
}

async function takeAt(
  database: AdminSupabaseClient,
  call: SignedCall,
  handOver: ReceivingIngressPorts["handOver"],
): Promise<SignedAnswer> {
  const environment = receivingEnvironment();

  const address = {
    p_route_id: call.addressId,
    p_environment: environment,
  };

  const door = answerOf(
    doorSchema,
    await database.rpc("mail_receiving_door", address),
  );

  if (door.outcome === "closed") {
    return REFUSED;
  }

  const signature = signatureOf(door, call, environment);

  if (signature.state !== "good") {
    if (signature.state === "unknown") {
      return { outcome: "unavailable", code: "receiving_secret_unopened" };
    }

    const { error } = await database.rpc("mail_receiving_refused", address);

    if (error) {
      reportCause("A refused call was not noted", new CommandError(error.code));
    }

    return REFUSED;
  }

  const { secretId, event } = signature;

  if (!event?.type.startsWith("email.")) {
    return taken("ignored");
  }

  const signed = {
    database,
    handOver,
    tenantId: door.tenant_id,
    secretId,
    environment,
    eventId: call.eventId,
    event,
  };

  return event.type === "email.received"
    ? await takeArrival(signed)
    : await takeDelivery(signed);
}

export function receivingIngressOperations({
  client,
  handOver,
}: ReceivingIngressPorts): ReceivingIngress {
  return {
    async take(call) {
      if (!isReceivingOn()) {
        return { outcome: "unavailable", code: "receiving_off" };
      }

      try {
        return await takeAt(client(), call, handOver);
      } catch (error) {
        reportCause("A signed call could not be taken", error);

        return { outcome: "unavailable", code: "receiving_failed" };
      }
    },
  };
}
