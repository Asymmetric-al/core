import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  retrieveInboundBody,
  routeReadyInboundEmail,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { readRow } from "./postgres-result";
import { dispatchClient } from "./wp8b-3-inbound-transport";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies its local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

const previous = new Date("2026-01-01T08:00:00Z");
const received = new Date("2026-01-02T08:00:00Z");
const human = { "Auto-Submitted": "no" };
const automatic = { "Auto-Submitted": "auto-replied" };

const report = {
  ...automatic,
  "Content-Type":
    'Multipart/Report; boundary="abc"; REPORT-TYPE="delivery-status"',
};

describe.skipIf(!ADMIN_URL)("Support replies on PostgreSQL", () => {
  const tenantId = randomUUID();
  const db = new Client({ connectionString: ADMIN_URL });
  const client = dispatchClient(serviceClient(ADMIN_URL));

  beforeAll(async () => {
    await db.connect();
    await db.query(
      "insert into public.tenants(id,name,slug) values ($1,'Support',$1::uuid::text)",
      [tenantId],
    );
    await db.query(
      `insert into public.support_inboxes(tenant_id,id,name,inbound_address,from_address,from_name)
       values ($1,'help','Support','help@example.org','help@example.org','Support')`,
      [tenantId],
    );
  });

  afterAll(async () => {
    try {
      await removeTenantsAndLogins(db, { tenants: [tenantId], users: [] });
    } finally {
      await db.end();
    }
  });

  it.each([
    { empty: [automatic], final: null, kind: "automatic" },
    { empty: [automatic], final: human, kind: "human" },
    { empty: [human], final: automatic, kind: "human" },
    { empty: [automatic, human], final: null, kind: "human" },
    { empty: [human, automatic], final: null, kind: "human" },
    { empty: [human], final: report, kind: "delivery_report" },
    { empty: [report], final: human, kind: "delivery_report" },
  ])(
    "records $kind after empty bodies with $empty and a reply with $final",
    async ({ empty, final, kind }) => {
      const inboundEmailRowId = randomUUID();
      const target = { tenantId, inboundEmailRowId };

      await db.query(
        `insert into public.email_inbound_messages (tenant_id,id,resend_email_id,from_email)
       values ($1,$2,$2::uuid::text,'person@example.org')`,
        [tenantId, inboundEmailRowId],
      );

      const retrieve = (text: string, headers: typeof automatic | null) =>
        retrieveInboundBody(
          client,
          {
            apiKey: "fixture",
            fetchReceivedEmail: async () => ({
              success: true,
              data: { text, headers },
            }),
            fetchAttachments: async () => ({ success: true, data: [] }),
          },
          target,
        );

      for (const headers of empty) {
        await expect(retrieve("", headers)).rejects.toThrow(
          "provider returned empty body",
        );
      }

      await expect(retrieve("Reply", final)).resolves.toMatchObject({
        status: "available",
      });

      const { rows } = await db.query(
        "select reply_kind, body_retrieval_status from public.email_inbound_messages where id=$1",
        [inboundEmailRowId],
      );

      expect(rows).toEqual([
        { reply_kind: kind, body_retrieval_status: "available" },
      ]);
    },
  );

  it("keeps both routing signatures independent of the reply kind", async () => {
    const { rows } = await db.query(
      `select n.nspname as schema, p.pronargs as arguments
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where p.proname='inbound_email_route_to_support_hub' and n.nspname in ('public','tenant_guard')
        order by n.nspname`,
    );

    expect(rows).toEqual([
      { schema: "public", arguments: 15 },
      { schema: "tenant_guard", arguments: 15 },
    ]);
  });

  it.each([
    { kind: "automatic", headers: automatic, customer: false },
    { kind: "delivery_report", headers: report, customer: false },
    { kind: "human", headers: human, customer: true },
    { kind: null, headers: null, customer: true },
  ])(
    "opens a new conversation for $kind and lets only a customer start the wait",
    async ({ kind, headers, customer }) => {
      const later = new Date("2026-01-03T08:00:00Z");

      const arrive = async (
        at: Date,
        sent: typeof automatic | null,
        parent: string,
      ) => {
        const inboundEmailRowId = randomUUID();
        const target = { tenantId, inboundEmailRowId };
        await db.query(
          `insert into public.email_inbound_messages (tenant_id,id,resend_email_id,from_email,received_at,message_id_header,in_reply_to_header)
         values ($1,$2,$2::uuid::text,'person@example.org',$3,$4,$5)`,
          [
            tenantId,
            inboundEmailRowId,
            at,
            `<${inboundEmailRowId}@example.org>`,
            parent,
          ],
        );
        await retrieveInboundBody(
          client,
          {
            apiKey: "fixture",
            fetchReceivedEmail: async () => ({
              success: true,
              data: { text: "Reply", headers: sent },
            }),
            fetchAttachments: async () => ({ success: true, data: [] }),
          },
          target,
        );

        const { conversationId } = await routeReadyInboundEmail(
          client,
          target,
          undefined,
          async () => ({ kind: "inbox", inboxId: "help", source: "fixture" }),
        );

        const { rows } = await db.query(
          `select c.id,c.status,c.message_count,c.unread_count,c.last_message_at,c.last_customer_message_at,
          c.last_message_direction,i.reply_kind as kind
         from public.support_conversations c join public.support_messages m on m.tenant_id=c.tenant_id and m.conversation_id=c.id
         join public.email_inbound_messages i on i.tenant_id=m.tenant_id and i.id=m.inbound_email_id
         where c.tenant_id=$1 and i.id=$2`,
          [tenantId, inboundEmailRowId],
        );

        expect(rows).toEqual([expect.objectContaining({ id: conversationId })]);

        return {
          state: readRow(rows[0]),
          messageId: `<${inboundEmailRowId}@example.org>`,
        };
      };

      const first = await arrive(
        received,
        headers,
        `<${randomUUID()}@example.org>`,
      );

      expect(first.state).toMatchObject({
        status: "open",
        message_count: 1,
        unread_count: 1,
        last_message_at: received,
        last_customer_message_at: customer ? received : null,
        last_message_direction: customer ? "inbound" : "outbound",
        kind,
      });

      const second = await arrive(later, human, first.messageId);
      expect(second.state).toEqual({
        ...first.state,
        message_count: 2,
        unread_count: 2,
        last_message_at: later,
        last_customer_message_at: later,
        last_message_direction: "inbound",
        kind: "human",
      });
    },
  );

  describe.each(["pending", "snoozed", "resolved"])(
    "%s conversation",
    (status) => {
      it.each([
        { kind: "automatic", headers: automatic, keep: true, customer: false },
        {
          kind: "human",
          headers: human,
          keep: false,
          customer: true,
        },
        { kind: null, headers: null, keep: false, customer: true },
        {
          kind: "delivery_report",
          headers: report,
          keep: false,
          customer: false,
        },
      ])(
        "applies $kind once and keeps a later plan",
        async ({ kind, headers, keep, customer }) => {
          const conversation = randomUUID();
          const parent = `<${conversation}@example.org>`;
          const inboundEmailRowId = randomUUID();
          const target = { tenantId, inboundEmailRowId };

          const wake =
            status === "snoozed" ? new Date(Date.now() + 3_600_000) : null;

          const resolution = status === "resolved" ? previous : null;
          await db.query(
            `insert into public.support_conversations (tenant_id,id,inbox_id,subject,status,priority,external_contact_email,
         snoozed_until,resolved_at,message_count,unread_count,last_customer_message_at,last_message_direction)
         values ($1,$2,'help','Request',$3,'normal','person@example.org',$4,$5,1,0,$6,'outbound')`,
            [tenantId, conversation, status, wake, resolution, previous],
          );
          await db.query(
            `insert into public.support_messages (tenant_id,id,conversation_id,type,direction,author,body,email_headers,delivery_state)
         values ($1,$2,$2,'email','inbound','{}','{"text":"First"}',$3,'delivered')`,
            [tenantId, conversation, { messageId: parent }],
          );
          await db.query(
            `insert into public.email_inbound_messages (tenant_id,id,resend_email_id,from_email,received_at,in_reply_to_header)
         values ($1,$2,$2::uuid::text,'person@example.org',$3,$4)`,
            [tenantId, inboundEmailRowId, received, parent],
          );
          await retrieveInboundBody(
            client,
            {
              apiKey: "fixture",
              fetchReceivedEmail: async () => ({
                success: true,
                data: { text: "Reply", headers },
              }),
              fetchAttachments: async () => ({ success: true, data: [] }),
            },
            target,
          );

          const route = () =>
            routeReadyInboundEmail(client, target, undefined, async () => ({
              kind: "inbox",
              inboxId: "help",
              source: "fixture",
            }));

          const result = await route();
          expect(result).toMatchObject({
            status: "routed",
            conversationId: conversation,
          });

          const state = async () =>
            readRow(
              (
                await db.query(
                  `select c.status,c.snoozed_until,c.resolved_at,c.message_count,c.unread_count,c.last_message_at,
          c.last_customer_message_at,c.last_message_direction,m.body->>'text' as body,m.direction,
          i.reply_kind as kind
         from public.support_conversations c join public.support_messages m on m.tenant_id=c.tenant_id and m.conversation_id=c.id
         join public.email_inbound_messages i on i.tenant_id=m.tenant_id and i.id=m.inbound_email_id
         where c.tenant_id=$1 and c.id=$2 and i.id=$3`,
                  [tenantId, conversation, inboundEmailRowId],
                )
              ).rows[0],
            );

          await expect(state()).resolves.toEqual({
            status: keep ? status : "open",
            snoozed_until: keep ? wake : null,
            resolved_at: keep ? resolution : null,
            last_customer_message_at: customer ? received : previous,
            last_message_direction: customer ? "inbound" : "outbound",
            message_count: 2,
            unread_count: 1,
            last_message_at: received,
            body: "Reply",
            direction: "inbound",
            kind,
          });
          await db.query(
            `update public.support_conversations set status=$3,snoozed_until=$4,resolved_at=$5,unread_count=0 where tenant_id=$1 and id=$2`,
            [tenantId, conversation, status, wake, resolution],
          );
          const later = await state();
          await expect(route()).resolves.toMatchObject({
            status: "already_routed",
            messageId: result.messageId,
          });

          const duplicate = await db.query(
            `select public.inbound_email_route_to_support_hub($1,$2,'help','person@example.org',null,'{}','{}','{}',
         'Automatic','<other@example.org>',$3,'{}','Auto-Submitted: auto-replied',null,now()) as result`,
            [tenantId, inboundEmailRowId, parent],
          );

          expect(duplicate.rows).toEqual([
            {
              result: {
                outcome: "routed",
                conversation_id: conversation,
                message_id: result.messageId,
                created: false,
              },
            },
          ]);
          await expect(state()).resolves.toEqual(later);
        },
      );
    },
  );
});
