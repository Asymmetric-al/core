import { createHmac, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import { receivingIngressOperations } from "../../../../packages/api/src/email/receiving/ingress";
import type { ReceivingIngressPorts } from "../../../../packages/api/src/email/receiving/ingress";
import { sealReceivingSecret } from "../../../../packages/api/src/email/receiving/sealing";
import type { ReceivingSecretPlace } from "../../../../packages/api/src/email/receiving/sealing";
import { takeSignedCall } from "../../../../packages/api/src/email/webhooks/resend-connection";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readColumn, readRow, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL } from "../issue-2674/harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  checkReceiving,
  connectSender,
  domainOf,
  ENVIRONMENT,
  insertPeople,
  keyOf,
  MAIL_SERVER,
  saveKey,
  sendMail,
} from "./receiving-harness";
import type { Ids, Person } from "./receiving-harness";
import { dispatchTransport } from "./wp8b-3-inbound-transport";
import { serviceClient } from "./wp8b-3-p3-harness";

const RECEIVING_COMMAND = /^\/rest\/v1\/rpc\/(mail_receiving_\w+)$/u;

const commandArguments = z.record(z.string(), z.json());

export const databaseTransport: typeof fetch = async (input, init) => {
  const server = serviceClient(ADMIN_URL);
  const { pathname } = postgrestRequestUrl(input);
  const command = RECEIVING_COMMAND.exec(pathname)?.[1];

  if (!command) {
    return await dispatchTransport(() => server)(input, init);
  }

  const { data, error } = await server.rpc(
    command,
    await parsePostgrestJsonBody(init, commandArguments),
  );

  return error ? Response.json(error, { status: 400 }) : Response.json(data);
};

export const newMessage = () => `mail_${randomUUID()}`;

export const arrivalOf = (
  message: string,
  to: string[],
  changes: JsonObject = {},
) => ({
  type: "email.received",
  created_at: new Date().toISOString(),
  data: {
    email_id: message,
    created_at: "2026-12-29T12:00:00.000Z",
    from: "ana@person.example",
    to,
    cc: ["bo@person.example"],
    bcc: [],
    received_for: to,
    message_id: `<${message}@person.example>`,
    subject: "A question",
    attachments: [],
    ...changes,
  },
});

export async function committed<Value>(db: Client, body: () => Promise<Value>) {
  await db.query("begin");

  try {
    const value = await body();
    await db.query("commit");

    return value;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

const tenantOf = (id: Ids, who: Person) => (who === "BRAVO" ? id.TB : id.TA);

const sealedFor = (
  tenant: unknown,
  purpose: ReceivingSecretPlace["purpose"],
  plain: string,
) => {
  const key = keyOf(plain);

  const { sealed, keyId } = sealReceivingSecret(plain, {
    tenantId: readText(tenant),
    environment: ENVIRONMENT,
    purpose,
    id: key.id,
  });

  return { ...key, sealed, key_id: keyId };
};

export async function checkWithSigningKey(
  db: Client,
  id: Ids,
  key: string,
  who: Person = "ADMIN",
) {
  const plain = `whsec_${btoa(key)}`;

  await expect(
    checkReceiving(
      db,
      id,
      {
        signing: plain,
        address: {
          secret: sealedFor(tenantOf(id, who), "signing_secret", plain),
        },
      },
      who,
    ),
  ).resolves.toEqual({ outcome: "recorded", state: "ready" });
}

export async function saveReceivingKey(
  db: Client,
  id: Ids,
  plain: string,
  who: Person = "ADMIN",
) {
  await saveKey(
    db,
    id,
    plain,
    who,
    sealedFor(tenantOf(id, who), "receiving_key", plain),
  );
}

export async function openReceivingFor(
  db: Client,
  id: Ids,
  who: Person,
  signingKey: string,
) {
  const tenant = tenantOf(id, who);
  await connectSender(db, tenant, `sending-${who}`, domainOf(tenant));
  await sendMail(db, tenant);
  await saveReceivingKey(db, id, `receiving-${who}`, who);
  await checkWithSigningKey(db, id, signingKey, who);
}

export async function openReceiving(
  db: Client,
  id: Ids,
  signingKeys: Partial<Record<Person, string>>,
) {
  await insertPeople(db, id);

  for (const who of ["ADMIN", "BRAVO"] as const) {
    const signingKey = signingKeys[who];

    if (signingKey) {
      await openReceivingFor(db, id, who, signingKey);
    }
  }
}

export async function callSignedAddress(
  db: Client,
  tenant: unknown,
  event: JsonObject,
  {
    key,
    eventId = `msg_${randomUUID()}`,
    handOver,
  }: {
    key: string;
    eventId?: string;
    handOver: ReceivingIngressPorts["handOver"];
  },
) {
  const { rows } = await db.query(
    "select route_id from private.tenant_resend_receiving where tenant_id = $1",
    [tenant],
  );

  const address = readText(readColumn(rows[0], "route_id"));
  const body = JSON.stringify(event);
  const timestamp = String(Math.floor(Date.now() / 1000));

  const signature = createHmac("sha256", key)
    .update(`${eventId}.${timestamp}.${body}`)
    .digest("base64");

  const response = await takeSignedCall(
    new NextRequest(
      `https://admin.example.test/api/email/webhooks/resend/connection?id=${address}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "svix-id": eventId,
          "svix-timestamp": timestamp,
          "svix-signature": `v1,${signature}`,
        },
        body,
      },
    ),
    receivingIngressOperations({
      client: () => createFakeSupabaseClient(databaseTransport),
      handOver,
    }),
  );

  return { status: response.status, body: readRow(await response.json()) };
}

export async function removeReceiving(db: Client, organizations: Ids[]) {
  const tenants = organizations.flatMap(({ TA, TB }) => [TA, TB].map(readText));

  const { rows } = await db.query(
    "select array_agg(user_id) as users from authz.memberships where tenant_id = any($1::uuid[])",
    [tenants],
  );

  await db.query(
    "delete from private.mail_receiving_sources where mail_server = $1",
    [MAIL_SERVER],
  );
  await db.query(
    `delete from private.mail_event_holds where provider_event_id like any (
       select 'receiving/' || s.id::text || '/%' from public.tenant_email_settings as s
        where s.tenant_id = any($1::uuid[]))`,
    [tenants],
  );
  await removeTenantsAndLogins(db, {
    tenants,
    users: [readColumn(rows[0], "users")].flat().map(readText),
  });
}
