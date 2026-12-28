import { readMembershipIds } from "../issue-2676/membership-ids";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { Outcome } from "../issue-2675/harness";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { supportMessageSchema } from "../../../../packages/database/collections/support-hub.schema";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { fixtureSessionId } from "../shared/provider-session";
import { resolvedMoveFailure } from "../../../fixtures/support-inbox-move";
import {
  readBlockingPids,
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires TENANT_GUARD_IT_ADMIN_DATABASE_URL in the migrate job",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2677 WP4b PR 2: Support Hub server lanes, P12 authorship, routing authority, locks, and worker commands (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = readMembershipIds(fixtureIds());

    const extra = {
      UMOB: randomUUID(),
      mMob: randomUUID(),
      UHR: randomUUID(),
      mHr: randomUUID(),
      UMISS: randomUUID(),
      mMiss: randomUUID(),
      UINACT: randomUUID(),
      mInact: randomUUID(),
      UNOAG: randomUUID(),
      mNoAg: randomUUID(),
      inboundA1: randomUUID(),
      inboundA2: randomUUID(),
      inboundB1: randomUUID(),
      reviewA1: randomUUID(),
      reviewB1: randomUUID(),
      routeA1: randomUUID(),
      routeB1: randomUUID(),
      contactA1: randomUUID(),
      contactB1: randomUUID(),
      batchA1: randomUUID(),
      batchB1: randomUUID(),
      ticketA1: randomUUID(),
      ticketB1: randomUUID(),
    };

    const allIds: typeof id & typeof extra = { ...id, ...extra };
    const as = asRole(db, allIds);

    const asKeep = async (
      role: string,
      caller: { sub?: string | null; headers?: Record<string, string> },
      sql: string,
    ): Promise<Outcome> => {
      await db.query("savepoint keep_cmd");

      try {
        const sessionId = await fixtureSessionId(
          db,
          role,
          caller.sub ? allIds[caller.sub] : null,
          caller.headers?.["x-asym-tenant"],
        );

        await db.query(`set local role ${role}`);
        const sub = caller.sub ? allIds[caller.sub] : "";

        const claims = caller.sub
          ? JSON.stringify({ session_id: sessionId, sub, role })
          : "";

        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', $2, true),
                  set_config('request.headers', $3, true)`,
          [claims, sub, JSON.stringify(caller.headers ?? {})],
        );
        const res = await db.query<Outcome["rows"][number]>(sql);
        await db.query("reset role");
        await db.query(
          `select set_config('request.jwt.claims', '', true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', '{}', true)`,
        );
        await db.query("release savepoint keep_cmd");

        return {
          rows: res.rows,
          code: null,
          message: "",
        };
      } catch (error) {
        await db.query("rollback to savepoint keep_cmd");
        await db.query("release savepoint keep_cmd");

        if (!isRecord(error)) {
          throw error;
        }

        return {
          rows: [],
          code: readText(error.code ?? "ERROR"),
          message: readText(error.message ?? ""),
        };
      }
    };

    const scope = (tenantKey: "TA" | "TB", assignmentKey: string) => ({
      "x-asym-tenant": allIds[tenantKey],
      "x-asym-assignment": readText(allIds[assignmentKey]),
    });

    const INBOX_A1 = "inbox-a1";
    const INBOX_A2 = "inbox-a2";
    const INBOX_B1 = "inbox-b1";
    const CONV_A1 = "conv-a1";
    const CONV_A2 = "conv-a2";
    const CONV_B1 = "conv-b1";
    const AGENT_ADM = "agent-a-adm";
    const AGENT_DEV = "agent-a-dev";
    const AGENT_FIN = "agent-a-fin";
    const AGENT_MOB = "agent-a-mob";
    const AGENT_HR = "agent-a-hr";
    const AGENT_INACT = "agent-a-inact";
    const AGENT_B = "agent-b-1";
    const MACRO_A1 = "macro-a1";
    const LABEL_A1 = "label-a1";

    async function seedSupportFixture(client: Client) {
      const q = (key: string) => `'${allIds[key]}'`;
      const extraUsers = ["UMOB", "UHR", "UMISS", "UINACT", "UNOAG"];
      await client.query(fixtureSql(allIds));
      await client.query(
        `insert into auth.users (id) select unnest(array[${extraUsers.map(q).join(", ")}]::uuid[]);
         delete from authz.memberships where user_id = any(array[${extraUsers.map(q).join(", ")}]::uuid[]);
         update public.profiles set first_name = 'Emery', last_name = 'Revoked' where user_id = ${q("UREV")};
         update public.profiles set first_name = 'Finley', last_name = 'Bravo' where user_id = ${q("UB")};
         update public.profiles set first_name = 'Blair', last_name = 'Admin' where user_id = ${q("UADM")};
         update public.profiles set first_name = 'Casey', last_name = 'Dev' where user_id = ${q("UDEV")};
         insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values
           (${q("mMob")}, ${q("UMOB")}, ${q("TA")}, 'staff', 'mobilizer', false, true),
           (${q("mHr")}, ${q("UHR")}, ${q("TA")}, 'staff', 'hr', false, true),
           (${q("mMiss")}, ${q("UMISS")}, ${q("TA")}, 'missionary', null, false, true),
           (${q("mInact")}, ${q("UINACT")}, ${q("TA")}, 'staff', 'development', false, true),
           (${q("mNoAg")}, ${q("UNOAG")}, ${q("TA")}, 'staff', 'finance', false, true);`,
      );
      await client.query(
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default) values
           (${q("TA")}, '${INBOX_A1}', 'Care A1', 'care-a1@example.org', 'care-a1@example.org', 'Care A1', true),
           (${q("TA")}, '${INBOX_A2}', 'Finance A2', 'fin-a2@example.org', 'fin-a2@example.org', 'Finance A2', false),
           (${q("TB")}, '${INBOX_B1}', 'Care B1', 'care-b1@example.org', 'care-b1@example.org', 'Care B1', true);
         insert into public.support_agents (tenant_id, id, user_id, name, email, is_active) values
           (${q("TA")}, '${AGENT_ADM}', ${q("UADM")}, 'Blair Admin', 'admin-a@example.org', true),
           (${q("TA")}, '${AGENT_DEV}', ${q("UDEV")}, 'Casey Dev', 'dev-a@example.org', true),
           (${q("TA")}, '${AGENT_FIN}', ${q("UFC")}, 'Avery Fin', 'fin-a@example.org', true),
           (${q("TA")}, '${AGENT_MOB}', ${q("UMOB")}, 'Morgan Mob', 'mob-a@example.org', true),
           (${q("TA")}, '${AGENT_HR}', ${q("UHR")}, 'Harper Hr', 'hr-a@example.org', true),
           (${q("TA")}, '${AGENT_INACT}', ${q("UINACT")}, 'Inactive Agent', 'inactive-a@example.org', false),
           (${q("TB")}, '${AGENT_B}', ${q("UB")}, 'Finley Bravo', 'b@example.org', true);
         insert into public.support_labels (tenant_id, id, name, slug, tone) values
           (${q("TA")}, '${LABEL_A1}', 'Receipts', 'receipts', 'blue');
         insert into public.support_macros (tenant_id, id, owner_agent_id, name, actions) values
           (${q("TA")}, '${MACRO_A1}', null, 'Close with note',
             '[{"kind":"set_status","status":"pending"},{"kind":"add_private_note","bodyText":"Macro note body"}]'::jsonb);
         insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, priority, external_contact_email, external_contact_name, assignee_agent_id) values
           (${q("TA")}, '${CONV_A1}', '${INBOX_A1}', 'Donor receipt help', 'open', 'normal', 'donor-a@example.org', 'Donor A', '${AGENT_DEV}'),
           (${q("TA")}, '${CONV_A2}', '${INBOX_A1}', 'Resolved item', 'resolved', 'high', 'donor-a2@example.org', 'Donor A2', '${AGENT_INACT}'),
           (${q("TB")}, '${CONV_B1}', '${INBOX_B1}', 'Tenant B conversation', 'open', 'normal', 'donor-b@example.org', 'Donor B', '${AGENT_B}');
         insert into public.support_saved_views (tenant_id, id, owner_agent_id, name, slug, scope, filter) values
           (${q("TA")}, 'view-a-ws', null, 'Workspace View', 'workspace-view', 'workspace', '{"view":"all","layout":"list","status":"all","q":"","labelSlugs":[],"assignee":"all"}'::jsonb),
           (${q("TA")}, 'view-a-adm', '${AGENT_ADM}', 'Admin Personal', 'admin-personal', 'personal', '{"view":"mine","layout":"list","status":"open","q":"","labelSlugs":[],"assignee":"all"}'::jsonb),
           (${q("TA")}, 'view-a-dev', '${AGENT_DEV}', 'Dev Personal', 'dev-personal', 'personal', '{"view":"mine","layout":"list","status":"open","q":"","labelSlugs":[],"assignee":"all"}'::jsonb),
           (${q("TA")}, 'view-a-fin', '${AGENT_FIN}', 'Fin Personal', 'fin-personal', 'personal', '{"view":"mine","layout":"list","status":"open","q":"","labelSlugs":[],"assignee":"all"}'::jsonb),
           (${q("TA")}, 'view-a-mob', '${AGENT_MOB}', 'Mob Personal', 'mob-personal', 'personal', '{"view":"mine","layout":"list","status":"open","q":"","labelSlugs":[],"assignee":"all"}'::jsonb),
           (${q("TA")}, 'view-a-hr', '${AGENT_HR}', 'Hr Personal', 'hr-personal', 'personal', '{"view":"mine","layout":"list","status":"open","q":"","labelSlugs":[],"assignee":"all"}'::jsonb),
           (${q("TB")}, 'view-b-ws', null, 'Tenant B View', 'b-view', 'workspace', '{"view":"all","layout":"list","status":"all","q":"","labelSlugs":[],"assignee":"all"}'::jsonb);
         insert into public.support_notification_preferences (tenant_id, id, agent_id) values
           (${q("TA")}, 'pref-a-adm', '${AGENT_ADM}'),
           (${q("TA")}, 'pref-a-dev', '${AGENT_DEV}'),
           (${q("TA")}, 'pref-a-fin', '${AGENT_FIN}'),
           (${q("TA")}, 'pref-a-mob', '${AGENT_MOB}'),
           (${q("TA")}, 'pref-a-hr', '${AGENT_HR}'),
           (${q("TB")}, 'pref-b-1', '${AGENT_B}');
         insert into public.email_inbound_messages (id, tenant_id, resend_email_id, event_type, from_email, subject, to_recipients, payload, body_retrieval_status, body_retrieval_attempts, attachment_retrieval_status, conversation_id) values
           (${q("inboundA1")}, ${q("TA")}, 're_a1_' || ${q("inboundA1")}, 'email.received', 'donor-a@example.org', 'Inbound A1', array['care-a1@example.org'], '{"raw":"secret"}'::jsonb, 'failed', 2, 'failed', '${CONV_A1}'),
           (${q("inboundA2")}, ${q("TA")}, 're_a2_' || ${q("inboundA2")}, 'email.received', 'donor-a2@example.org', 'Inbound A2', array['unknown-a@example.org'], '{"raw":"secret2"}'::jsonb, 'available', 1, 'none', null),
           (${q("inboundB1")}, ${q("TB")}, 're_b1_' || ${q("inboundB1")}, 'email.received', 'donor-b@example.org', 'Inbound B1', array['care-b1@example.org'], '{"raw":"secretB"}'::jsonb, 'failed', 1, 'failed', '${CONV_B1}');
         insert into public.support_inbound_routes (id, tenant_id, scope, match_value, inbox_id, is_active) values
           (${q("routeA1")}, ${q("TA")}, 'recipient', 'help-a@example.org', '${INBOX_A1}', true),
           (${q("routeB1")}, ${q("TB")}, 'recipient', 'help-b@example.org', '${INBOX_B1}', true);
         insert into public.support_inbound_routing_reviews (id, tenant_id, inbound_email_id, status, reason, candidate_inbox_ids) values
           (${q("reviewA1")}, ${q("TA")}, ${q("inboundA2")}, 'pending', 'no_route', '{}'::text[]),
           (${q("reviewB1")}, ${q("TB")}, ${q("inboundB1")}, 'pending', 'no_route', '{}'::text[]);
         insert into public.support_bulk_move_operations (id, tenant_id, destination_inbox_id, reason, items, status) values
           (${q("batchA1")}, ${q("TA")}, '${INBOX_A2}', 'Initial cleanup move', '[{"conversationId":"${CONV_A1}","status":"failed","code":"move_failed"}]'::jsonb, 'partial'),
           (${q("batchB1")}, ${q("TB")}, '${INBOX_B1}', 'Tenant B batch move', '[{"conversationId":"${CONV_B1}","status":"failed","code":"move_failed"}]'::jsonb, 'partial');
         insert into public.support_contacts (id, tenant_id, name, email, relationship) values
           (${q("contactA1")}, ${q("TA")}, 'Grace Contact', 'grace-a@example.org', 'donor'),
           (${q("contactB1")}, ${q("TB")}, 'Bravo Contact', 'bravo-b@example.org', 'donor');
         insert into public.support_tickets (id, tenant_id, public_id, created_by, assigned_to_profile_id, queue_id, status, priority, channel, subject, summary)
         select ${q("ticketA1")}, ${q("TA")}, 'SUP-A-1', ${q("UADM")}, p.id, 'donor_care', 'open', 'normal', 'form', 'Ticket A1', 'Assigned to revoked member'
           from public.profiles p where p.user_id = ${q("UREV")} limit 1;
         insert into public.support_tickets (id, tenant_id, public_id, created_by, assigned_to_profile_id, queue_id, status, priority, channel, subject, summary)
         select ${q("ticketB1")}, ${q("TB")}, 'SUP-B-1', ${q("UB")}, p.id, 'donor_care', 'open', 'normal', 'form', 'Ticket B1', 'Tenant B ticket'
           from public.profiles p where p.user_id = ${q("UB")} limit 1;`,
      );
    }

    const inTx = async (fn: () => Promise<void>) => {
      await db.query("BEGIN");

      try {
        await seedSupportFixture(db);
        await fn();
      } finally {
        await db.query("ROLLBACK");
      }
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("isolates conversations across organizations and refuses missionary/donor reply commands with 42501", () =>
      inTx(async () => {
        const own = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select id from public.support_conversations order by id`,
        );

        expect(own.code).toBeNull();
        expect(own.rows.map((r) => r.id)).toEqual([CONV_A1, CONV_A2]);

        const wrongTenantHeader = await as(
          "authenticated",
          {
            sub: "UDEV",
            headers: {
              "x-asym-tenant": allIds.TB,
              "x-asym-assignment": allIds.mDev,
            },
          },
          `select id from public.support_conversations`,
        );

        expect(wrongTenantHeader.rows).toEqual([]);

        const foreignId = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select id from public.support_conversations where id = '${CONV_B1}'`,
        );

        expect(foreignId.rows).toEqual([]);

        for (const [sub, assignment] of [
          ["UMISS", "mMiss"],
          ["UDON", "mDonA"],
        ] as const) {
          const denied = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select public.support_send_reply('${allIds.TA}'::uuid, '${CONV_A1}', 'send', null, '<p>hi</p>', 'hi', '[]'::jsonb)`,
          );

          expect(denied.code).toBe("42501");
        }

        const msgCount = await db.query(
          `select count(*)::int as n from public.support_messages where tenant_id = $1`,
          [allIds.TA],
        );

        expect(readInteger(readColumn(msgCount.rows[0], "n"))).toBe(0);

        for (const [sub, tenantKey, assignment] of [
          ["UMISS", "TA", "mMiss"],
          ["UDON", "TA", "mDonA"],
          ["UB", "TB", "mB"],
        ] as const) {
          const inboxWrite = await as(
            "authenticated",
            { sub, headers: scope(tenantKey, assignment) },
            `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default) values ('${allIds.TA}'::uuid, 'inbox-forged', 'Forged', 'forged@example.org', 'forged@example.org', 'Forged', false)`,
          );

          expect(inboxWrite.code, `${sub} support_inboxes`).toBe("42501");

          const assignmentWrite = await as(
            "authenticated",
            { sub, headers: scope(tenantKey, assignment) },
            `insert into public.support_assignments (tenant_id, conversation_id, assignee_agent_id, team_id, reason) values ('${allIds.TA}'::uuid, '${CONV_A1}', '${AGENT_DEV}', null, 'manual')`,
          );

          expect(assignmentWrite.code, `${sub} support_assignments`).toBe(
            "42501",
          );

          const savedViewWrite = await as(
            "authenticated",
            { sub, headers: scope(tenantKey, assignment) },
            `insert into public.support_saved_views (tenant_id, id, owner_agent_id, name, slug, scope, filter) values ('${allIds.TA}'::uuid, 'view-forged', '${AGENT_DEV}', 'Forged', 'forged', 'personal', '{}'::jsonb)`,
          );

          expect(savedViewWrite.code, `${sub} support_saved_views`).toBe(
            "42501",
          );
        }

        const forgedAssigner = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `insert into public.support_assignments (tenant_id, conversation_id, assignee_agent_id, team_id, reason, assigned_by_profile_id) values ('${allIds.TA}'::uuid, '${CONV_A1}', '${AGENT_DEV}', null, 'manual', '${randomUUID()}'::uuid)`,
        );

        expect(forgedAssigner.code).toBe("42501");
      }));

    it("saving a draft or recording a local reply leaves the customer waiting and preserves a snooze", () =>
      inTx(async () => {
        const snooze = new Date("2030-02-15T12:00:00Z");
        await db.query(
          `update public.support_conversations
              set status = 'snoozed', snoozed_until = $3,
                  last_customer_message_at = first_message_at, message_count = 1
            where tenant_id = $1 and id = $2`,
          [allIds.TA, CONV_A1, snooze],
        );

        for (const mode of ["draft", "send"]) {
          const reply = await asKeep(
            "authenticated",
            { sub: "UDEV", headers: scope("TA", "mDev") },
            `select public.support_send_reply('${allIds.TA}'::uuid, '${CONV_A1}', '${mode}', null, '<p>Local</p>', 'Local', '[]'::jsonb) as res`,
          );

          expect(reply.code, reply.message).toBeNull();
          expect(readColumn(reply.rows[0], "res", "message")).toMatchObject({
            delivery_state: mode === "draft" ? "draft" : "queued",
            outbound_send_log_id: null,
          });

          const conversation = await db.query(
            `select status, snoozed_until, first_responded_at, last_message_direction, message_count
               from public.support_conversations where tenant_id = $1 and id = $2`,
            [allIds.TA, CONV_A1],
          );

          expect(conversation.rows).toEqual([
            {
              status: "snoozed",
              snoozed_until: snooze,
              first_responded_at: null,
              last_message_direction: "inbound",
              message_count: mode === "draft" ? 1 : 2,
            },
          ]);
        }
      }));

    it("enforces P12 active support agent authorship on reply, private note, and macro; refuses non-active callers with 42501 and writes nothing", () =>
      inTx(async () => {
        const reply = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_send_reply('${allIds.TA}'::uuid, '${CONV_A1}', 'send', null, '<p>Hello donor</p>', 'Hello donor', '[]'::jsonb) as res`,
        );

        expect(reply.code, reply.message).toBeNull();

        const replyMessage = readRow(
          readColumn(reply.rows[0], "res", "message"),
        );

        expect(replyMessage.author).toMatchObject({
          id: AGENT_DEV,
          role: "agent",
        });
        expect(replyMessage.type).toBe("email");
        expect(replyMessage.is_private).toBe(false);
        expect(
          replyMessage.delivery_state,
          "AL-2671 lane A4 fix round (N4): the writer keeps writing queued until the release-12 contract set, so the previous build never meets stored",
        ).toBe("queued");

        const draft = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_send_reply('${allIds.TA}'::uuid, '${CONV_A1}', 'draft', null, '<p>Draft</p>', 'Draft', '[]'::jsonb) as res`,
        );

        expect(draft.code, draft.message).toBeNull();
        expect(
          readColumn(draft.rows[0], "res", "message", "delivery_state"),
        ).toBe("draft");

        const note = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_add_private_note('${allIds.TA}'::uuid, '${CONV_A1}', 'Internal check', '<p>Internal check</p>') as res`,
        );

        expect(note.code, note.message).toBeNull();

        const noteMessage = readColumn(note.rows[0], "res", "message");

        const author: unknown = expect.objectContaining({
          id: AGENT_DEV,
          role: "agent",
        });

        expect(noteMessage).toMatchObject({
          type: "note",
          is_private: true,
          delivery_state: "delivered",
          author,
        });

        for (const [sub, assignment] of [
          ["UINACT", "mInact"],
          ["UNOAG", "mNoAg"],
        ] as const) {
          const rDenied = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select public.support_send_reply('${allIds.TA}'::uuid, '${CONV_A1}', 'send', null, '<p>x</p>', 'x', '[]'::jsonb)`,
          );

          expect(rDenied.code).toBe("42501");

          const nDenied = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select public.support_add_private_note('${allIds.TA}'::uuid, '${CONV_A1}', 'No agent note', null)`,
          );

          expect(nDenied.code).toBe("42501");

          const mDenied = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select public.support_run_macro('${allIds.TA}'::uuid, '${CONV_A1}', '${MACRO_A1}')`,
          );

          expect(mDenied.code).toBe("42501");
        }

        const macroOk = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_run_macro('${allIds.TA}'::uuid, '${CONV_A1}', '${MACRO_A1}') as res`,
        );

        expect(macroOk.code, macroOk.message).toBeNull();

        const convAfter = await db.query(
          `select status from public.support_conversations where tenant_id = $1 and id = $2`,
          [allIds.TA, CONV_A1],
        );

        expect(readColumn(convAfter.rows[0], "status")).toBe("pending");

        const macroNote = await db.query(
          `select author, body->>'text' as body_text from public.support_messages
            where tenant_id = $1 and conversation_id = $2 and type = 'note' and body->>'text' = 'Macro note body'`,
          [allIds.TA, CONV_A1],
        );

        expect(macroNote.rows).toHaveLength(1);
        expect(readColumn(macroNote.rows[0], "author")).toMatchObject({
          id: AGENT_DEV,
          role: "agent",
        });

        const directAudit = await as(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `insert into public.support_audit_log (tenant_id, verb, body, metadata) values ('${allIds.TA}'::uuid, 'x', 'y', '{}'::jsonb)`,
        );

        expect(directAudit.code).toBe("42501");

        const directMsg = await as(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `insert into public.support_messages (tenant_id, id, conversation_id, type, direction, is_private, delivery_state, author, body) values ('${allIds.TA}'::uuid, 'm-direct', '${CONV_A1}', 'email', 'outbound', false, 'queued', '{}'::jsonb, '{}'::jsonb)`,
        );

        expect(directMsg.code).toBe("42501");

        const directInboxMove = await as(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `update public.support_conversations set inbox_id = '${INBOX_A2}' where tenant_id = '${allIds.TA}'::uuid and id = '${CONV_A1}'`,
        );

        expect(directInboxMove.code).toBe("42501");
      }));

    it("ensures tenant admin and all five staff sub-roles keep entitled reads including revoked assignee names and email_inbound_messages", () =>
      inTx(async () => {
        const revokedProfileId = readRowId(
          (
            await db.query(
              `select id from public.profiles where user_id = $1 limit 1`,
              [allIds.UREV],
            )
          ).rows[0],
        );

        const foreignProfileId = readRowId(
          (
            await db.query(
              `select id from public.profiles where user_id = $1 limit 1`,
              [allIds.UB],
            )
          ).rows[0],
        );

        const staffRoles: [string, string, string][] = [
          ["UADM", "mAdm", AGENT_ADM],
          ["UFC", "mFin", AGENT_FIN],
          ["UFC", "mCare", AGENT_FIN],
          ["UDEV", "mDev", AGENT_DEV],
          ["UMOB", "mMob", AGENT_MOB],
          ["UHR", "mHr", AGENT_HR],
        ];

        for (const [sub, assignment, agentId] of staffRoles) {
          const views = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select id from public.support_saved_views order by id`,
          );

          expect(views.code, `${sub}/${assignment} views`).toBeNull();
          const viewIds = views.rows.map((r) => r.id);
          expect(viewIds).toContain("view-a-ws");
          expect(viewIds).not.toContain("view-b-ws");

          const prefs = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select agent_id from public.support_notification_preferences order by agent_id`,
          );

          expect(prefs.code, `${sub}/${assignment} prefs`).toBeNull();
          expect(prefs.rows.map((r) => r.agent_id)).toContain(agentId);
          expect(prefs.rows.map((r) => r.agent_id)).not.toContain(AGENT_B);

          const memberNames = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select profile_id, first_name, last_name from public.support_member_names('${allIds.TA}'::uuid, array['${revokedProfileId}'::uuid, '${foreignProfileId}'::uuid])`,
          );

          expect(memberNames.code, `${sub}/${assignment} names`).toBeNull();
          expect(memberNames.rows).toEqual([
            {
              profile_id: revokedProfileId,
              first_name: "Emery",
              last_name: "Revoked",
            },
          ]);

          const inbound = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select id, attachment_retrieval_status, conversation_id from public.email_inbound_messages order by id`,
          );

          expect(inbound.code, `${sub}/${assignment} inbound`).toBeNull();
          expect(inbound.rows.map((r) => r.id)).toEqual(
            [allIds.inboundA1, allIds.inboundA2].sort(),
          );
        }
      }));

    it("enforces routing authority: tenant admin manages routes; non-admin staff cannot read, update, or delete routes but can save-and-resume", () =>
      inTx(async () => {
        const nonAdminList = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select id from public.support_inbound_routes`,
        );

        expect(nonAdminList.code).toBeNull();
        expect(nonAdminList.rows).toEqual([]);

        const nonAdminUpdate = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_update_inbound_route('${allIds.TA}'::uuid, '${allIds.routeA1}'::uuid, '${INBOX_A2}', true)`,
        );

        expect(nonAdminUpdate.code).toBe("42501");

        const nonAdminDelete = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_delete_inbound_route('${allIds.TA}'::uuid, '${allIds.routeA1}'::uuid)`,
        );

        expect(nonAdminDelete.code).toBe("42501");

        const adminList = await as(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `select id from public.support_inbound_routes`,
        );

        expect(adminList.code).toBeNull();
        expect(adminList.rows).toEqual([{ id: allIds.routeA1 }]);

        const adminUpdate = await as(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `select public.support_update_inbound_route('${allIds.TA}'::uuid, '${allIds.routeA1}'::uuid, '${INBOX_A2}', false) as res`,
        );

        expect(adminUpdate.code, adminUpdate.message).toBeNull();

        const adminDelete = await as(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `select public.support_delete_inbound_route('${allIds.TA}'::uuid, '${allIds.routeA1}'::uuid) as res`,
        );

        expect(adminDelete.code, adminDelete.message).toBeNull();

        const staffSave = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_save_inbound_route_and_resume('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A1}', 'recipient', 'unknown-a@example.org', false) as res`,
        );

        expect(staffSave.code, staffSave.message).toBeNull();
        expect(readText(readColumn(staffSave.rows[0]?.res, "status"))).toBe(
          "saved",
        );

        const crossRetry = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_request_inbound_retry('${allIds.TA}'::uuid, '${allIds.inboundB1}'::uuid, 'body') as res`,
        );

        expect(crossRetry.code, crossRetry.message).toBeNull();
        expect(readText(readColumn(crossRetry.rows[0]?.res, "status"))).toBe(
          "not_found",
        );
      }));

    it("a saved-route listing cannot take the attempt claimed by staff after routing", () =>
      inTx(async () => {
        const { TA, inboundA2 } = allIds;
        const staff = { sub: "UDEV", headers: scope("TA", "mDev") };

        const worker = async (sql: string) => {
          const reply = await asKeep(
            "service_role",
            {},
            `select public.${sql} as res`,
          );

          expect(reply.code, reply.message).toBeNull();

          return readRow(reply.rows[0]?.res);
        };

        const record = (status: string, attempts: number) =>
          worker(
            `inbound_email_record_attachments('${TA}', '${inboundA2}', '${status}', ${attempts}, null, 'inbound_attachments_provider_error')`,
          );

        await expect(record("failed", 1)).resolves.toMatchObject({
          updated: true,
        });

        const saved = await asKeep(
          "authenticated",
          staff,
          `select public.support_save_inbound_route_and_resume('${TA}', '${inboundA2}', '${INBOX_A1}', 'recipient', 'unknown-a@example.org', false) as res`,
        );

        expect(saved.code, saved.message).toBeNull();
        expect(readColumn(saved.rows[0]?.res, "status")).toBe("saved");

        const routed = await worker(
          `inbound_email_route_to_support_hub('${TA}', '${inboundA2}', '${INBOX_A1}', 'donor-a2@example.org', null, array['unknown-a@example.org'], '{}', '{}', 'Test', null, null, '{}', 'Body', null, now())`,
        );

        expect(routed.outcome).toBe("routed");
        await expect(
          worker(
            `inbound_email_link_support_message('${TA}', '${inboundA2}', '${readText(routed.conversation_id)}', '${readText(routed.message_id)}')`,
          ),
        ).resolves.toMatchObject({ linked: true });

        const retry = await asKeep(
          "authenticated",
          staff,
          `select public.support_request_inbound_retry('${TA}', '${inboundA2}', 'attachments') as res`,
        );

        expect(retry.code, retry.message).toBeNull();
        expect(retry.rows[0]?.res).toMatchObject({
          status: "retry_dispatched",
          request: {
            idempotency_key: `inbound-email-retry/${inboundA2}/attachments/attempt-1`,
          },
        });

        for (const status of ["failed", "none", "available"]) {
          await expect(
            record(`unless_retrying:${status}`, 2),
          ).resolves.toMatchObject({ updated: false });
        }

        await expect(record("failed", 2)).resolves.toMatchObject({
          updated: true,
        });
      }));

    it("only the next attachment attempt can record a result, even after a lost acknowledgement", () =>
      inTx(async () => {
        const { TA, TB, inboundA2 } = allIds;

        const record = async (
          status: "failed" | "none" | "available",
          attempt: number | null,
          count: number | null,
        ) => {
          const result = await asKeep(
            "service_role",
            {},
            `select public.inbound_email_record_attachments('${TA}', '${inboundA2}', '${status}', ${attempt}, ${count}, null) as res`,
          );

          expect(result.code, result.message).toBeNull();

          return result.rows[0]?.res;
        };

        const mismatched = await asKeep(
          "service_role",
          {},
          `select public.inbound_email_record_attachments('${TB}', '${inboundA2}', 'none', 1, 0, null)`,
        );

        expect(mismatched.code).toBe("42501");

        await expect(record("failed", 1, null)).resolves.toEqual({
          status: "failed",
          updated: true,
        });
        await expect(record("available", 2, 3)).resolves.toEqual({
          status: "available",
          updated: true,
        });

        for (const reply of [
          await record("failed", 1, null),
          await record("none", 2, 0),
          await record("failed", null, null),
          await record("none", 4, 0),
        ]) {
          expect(reply).toMatchObject({ updated: false });
        }

        const row = await db.query(
          `select attachment_retrieval_status, attachment_retrieval_attempts, attachment_count
             from public.email_inbound_messages where tenant_id = $1 and id = $2`,
          [TA, inboundA2],
        );

        expect(row.rows).toEqual([
          {
            attachment_retrieval_status: "available",
            attachment_retrieval_attempts: 2,
            attachment_count: 3,
          },
        ]);
      }));

    it("confirms domain defaults, redirects an active route on conflict, and keeps route audit history after delete", () =>
      inTx(async () => {
        const auditFor = (verb: string) =>
          db.query(
            `select metadata from public.support_audit_log where tenant_id = $1 and verb = $2 order by created_at asc`,
            [allIds.TA, verb],
          );

        const unconfirmed = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_save_inbound_route_and_resume('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A1}', 'domain_default', ' Example.ORG ', false) as res`,
        );

        expect(unconfirmed.code, unconfirmed.message).toBeNull();
        expect(unconfirmed.rows[0]?.res).toMatchObject({
          status: "confirmation_required",
          route_id: null,
          resumed_pending_reviews: 0,
        });

        const refusedRoutes = await db.query(
          `select id from public.support_inbound_routes where tenant_id = $1 and scope = 'domain_default'`,
          [allIds.TA],
        );

        expect(refusedRoutes.rows).toEqual([]);
        expect(
          (await auditFor("inbound_route_confirmation_required")).rows,
        ).toEqual([
          {
            metadata: {
              savedScope: "domain_default",
              savedValue: "example.org",
              domainDefaultConfirmationAccepted: false,
              inboundEmailId: allIds.inboundA2,
            },
          },
        ]);

        const stillPending = await db.query(
          `select status from public.support_inbound_routing_reviews where id = $1`,
          [allIds.reviewA1],
        );

        expect(readColumn(stillPending.rows[0], "status")).toBe("pending");

        const confirmed = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_save_inbound_route_and_resume('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A1}', 'domain_default', ' Example.ORG ', true) as res`,
        );

        expect(confirmed.code, confirmed.message).toBeNull();
        expect(confirmed.rows[0]?.res).toMatchObject({ status: "saved" });

        const domainRouteId = readText(
          readColumn(confirmed.rows[0]?.res, "route_id"),
        );

        const domainRoute = await db.query(
          `select scope, match_value, inbox_id, is_active from public.support_inbound_routes where id = $1`,
          [domainRouteId],
        );

        expect(domainRoute.rows).toEqual([
          {
            scope: "domain_default",
            match_value: "example.org",
            inbox_id: INBOX_A1,
            is_active: true,
          },
        ]);
        expect((await auditFor("inbound_route_saved")).rows).toEqual([
          {
            metadata: {
              savedScope: "domain_default",
              savedValue: "example.org",
              savedInboxId: INBOX_A1,
              domainDefaultConfirmationAccepted: true,
              inboundEmailId: allIds.inboundA2,
              routeId: domainRouteId,
            },
          },
        ]);

        const resolvedReview = await db.query(
          `select status, resolved_route_id from public.support_inbound_routing_reviews where id = $1`,
          [allIds.reviewA1],
        );

        expect(resolvedReview.rows).toEqual([
          { status: "resolved", resolved_route_id: domainRouteId },
        ]);

        const resumeDispatch = await db.query(
          `select workflow_name, subject_id, context from public.workflow_dispatch_requests where tenant_id = $1 and idempotency_key = $2`,
          [
            allIds.TA,
            `inbound-email-route-resume/${allIds.inboundA2}/route-${domainRouteId}`,
          ],
        );

        expect(resumeDispatch.rows).toEqual([
          {
            workflow_name: "email/inbound-email.process.requested",
            subject_id: allIds.inboundA2,
            context: { resumedByRouteId: domainRouteId },
          },
        ]);

        const redirected = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_save_inbound_route_and_resume('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A2}', 'recipient', 'HELP-A@example.org', false) as res`,
        );

        expect(redirected.code, redirected.message).toBeNull();
        expect(redirected.rows[0]?.res).toMatchObject({
          status: "saved",
          route_id: allIds.routeA1,
        });

        const activeHelpRoutes = await db.query(
          `select id, inbox_id from public.support_inbound_routes where tenant_id = $1 and scope = 'recipient' and match_value = 'help-a@example.org' and is_active`,
          [allIds.TA],
        );

        expect(activeHelpRoutes.rows).toEqual([
          { id: allIds.routeA1, inbox_id: INBOX_A2 },
        ]);

        const deleted = await asKeep(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `select public.support_delete_inbound_route('${allIds.TA}'::uuid, '${allIds.routeA1}'::uuid) as res`,
        );

        expect(deleted.code, deleted.message).toBeNull();

        const remainingRoute = await db.query(
          `select id from public.support_inbound_routes where id = $1`,
          [allIds.routeA1],
        );

        expect(remainingRoute.rows).toEqual([]);
        expect(
          (await auditFor("inbound_route_saved")).rows
            .map((row) => readText(readColumn(row, "metadata", "routeId")))
            .toSorted(),
        ).toEqual([domainRouteId, readText(allIds.routeA1)].toSorted());
        expect((await auditFor("inbound_route_deleted")).rows).toEqual([
          { metadata: { routeId: allIds.routeA1 } },
        ]);
      }));

    it("worker commands write only in anchor tenant, refuse mismatched anchors, reject authenticated/anon, and deduplicate routing under row lock", () =>
      inTx(async () => {
        const bodyOk = await asKeep(
          "service_role",
          { sub: null },
          `select public.inbound_email_record_body('${allIds.TA}'::uuid, '${allIds.inboundA1}'::uuid, 'available', 3, 'Recovered body', '<p>Recovered body</p>', '<m-1@example.org>', null, array[]::text[], null) as res`,
        );

        expect(bodyOk.code, bodyOk.message).toBeNull();

        const persisted = await db.query(
          `select parsed_text, parsed_html, body_retrieval_status, body_retrieval_attempts, body_retrieval_error
             from public.email_inbound_messages where tenant_id = $1 and id = $2`,
          [allIds.TA, allIds.inboundA1],
        );

        expect(persisted.rows[0]).toEqual({
          parsed_text: "Recovered body",
          parsed_html: "<p>Recovered body</p>",
          body_retrieval_status: "available",
          body_retrieval_attempts: 3,
          body_retrieval_error: null,
        });

        const firstRoute = await asKeep(
          "service_role",
          { sub: null },
          `select public.inbound_email_route_to_support_hub('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A1}', 'donor-a2@example.org', 'Donor A2', array['unknown-a@example.org']::text[], array[]::text[], array[]::text[], 'Dedupe subject', '<dedupe-1@example.org>', null, array[]::text[], 'Hello dedupe', '<p>Hello dedupe</p>', now()) as res`,
        );

        expect(firstRoute.code, firstRoute.message).toBeNull();

        const firstPayload = readRow(readColumn(firstRoute.rows[0], "res"));

        expect(firstPayload.outcome).toBe("routed");
        expect(firstPayload.created).toBe(true);

        const secondRoute = await asKeep(
          "service_role",
          { sub: null },
          `select public.inbound_email_route_to_support_hub('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A1}', 'donor-a2@example.org', 'Donor A2', array['unknown-a@example.org']::text[], array[]::text[], array[]::text[], 'Dedupe subject', '<dedupe-1@example.org>', null, array[]::text[], 'Hello dedupe', '<p>Hello dedupe</p>', now()) as res`,
        );

        expect(secondRoute.code, secondRoute.message).toBeNull();
        expect(secondRoute.rows[0]?.res).toEqual({
          outcome: "routed",
          conversation_id: firstPayload.conversation_id,
          message_id: firstPayload.message_id,
          created: false,
        });

        const routedCount = await db.query(
          `select count(*)::int as n from public.support_messages where tenant_id = $1 and inbound_email_id = $2`,
          [allIds.TA, allIds.inboundA2],
        );

        expect(readInteger(readColumn(routedCount.rows[0], "n"))).toBe(1);

        const mismatched = await as(
          "service_role",
          { sub: null },
          `select public.inbound_email_record_body('${allIds.TB}'::uuid, '${allIds.inboundA1}'::uuid, 'available', 4, 'Cross', null, null, null, array[]::text[], null)`,
        );

        expect(mismatched.code).toBe("42501");

        const missing = await as(
          "service_role",
          { sub: null },
          `select public.inbound_email_record_body('${allIds.TA}'::uuid, '${randomUUID()}'::uuid, 'available', 4, 'Missing', null, null, null, array[]::text[], null)`,
        );

        expect(missing.code).toBe("42501");

        for (const role of ["authenticated", "anon"] as const) {
          const viaWrapper = await as(
            role,
            role === "authenticated"
              ? { sub: "UADM", headers: scope("TA", "mAdm") }
              : { sub: null },
            `select public.inbound_email_record_body('${allIds.TA}'::uuid, '${allIds.inboundA1}'::uuid, 'failed', 4, null, null, null, null, null, null)`,
          );

          expect(viaWrapper.code).toBe("42501");

          const direct = await as(
            role,
            role === "authenticated"
              ? { sub: "UADM", headers: scope("TA", "mAdm") }
              : { sub: null },
            `select tenant_guard.inbound_email_record_body('${allIds.TA}'::uuid, '${allIds.inboundA1}'::uuid, 'failed', 4, null, null, null, null, null, null)`,
          );

          expect(direct.code).toBe("42501");
        }
      }));

    it.each(["pending", "snoozed"])(
      "opens a %s thread once for a new inbound reply and preserves a later snooze on replay",
      (status) =>
        inTx(async () => {
          await db.query(
            `update public.support_conversations
                set status = $3, snoozed_until = case when $3 = 'snoozed' then now() + interval '2 hours' end
              where tenant_id = $1 and id = $2`,
            [allIds.TA, CONV_A2, status],
          );

          const route = () =>
            asKeep(
              "service_role",
              { sub: null },
              `select public.inbound_email_route_to_support_hub(
                '${allIds.TA}', '${allIds.inboundA2}', '${INBOX_A1}', 'donor-a2@example.org', 'Donor A2',
                array['care-a1@example.org'], '{}', '{}', 'Re: Resolved item', '<reply@example.org>',
                '<first@example.org>', '{}', 'Reply', null, now() - interval '1 day') as res`,
            );

          const state = async () => {
            const result = await db.query(
              `select status, snoozed_until, unread_count, message_count
                 from public.support_conversations where tenant_id = $1 and id = $2`,
              [allIds.TA, CONV_A2],
            );

            return readRow(result.rows[0]);
          };

          await db.query(
            `insert into public.support_messages
               (tenant_id, id, conversation_id, type, direction, author, body, email_headers, delivery_state)
             values ($1, 'first', $2, 'email', 'inbound', '{}', '{"text":"First"}',
                     '{"messageId":"<first@example.org>"}', 'delivered')`,
            [allIds.TA, CONV_A2],
          );

          const first = await route();

          expect(first.code, first.message).toBeNull();
          expect(first.rows[0]?.res).toMatchObject({
            conversation_id: CONV_A2,
            created: false,
          });
          await expect(state()).resolves.toEqual({
            status: "open",
            snoozed_until: null,
            unread_count: 1,
            message_count: 1,
          });

          await db.query(
            `update public.support_conversations
                set status = 'snoozed', snoozed_until = now() + interval '1 day'
              where tenant_id = $1 and id = $2`,
            [allIds.TA, CONV_A2],
          );
          const rescheduled = await state();
          const replay = await route();

          expect(replay.code, replay.message).toBeNull();
          await expect(state()).resolves.toEqual(rescheduled);
        }),
    );

    it.each(["null", "'infinity'", "now() - interval '1 hour'"])(
      "refuses a staff snooze with deadline %s",
      (deadline) =>
        inTx(async () => {
          const write = await asKeep(
            "authenticated",
            { sub: "UDEV", headers: scope("TA", "mDev") },
            `update public.support_conversations set status = 'snoozed', snoozed_until = ${deadline}
              where tenant_id = '${allIds.TA}' and id = '${CONV_A1}'`,
          );

          expect(write.code, write.message).toBe("23514");
        }),
    );

    it("enforces dispatch custody, dead-letter honesty, bulk-move bounds, route guards, macro snooze protection, and atomic support_audit_log entries", () =>
      inTx(async () => {
        const replyOk = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_send_reply('${allIds.TA}'::uuid, '${CONV_A1}', 'send', null, '<p>Audited</p>', 'Audited', '[]'::jsonb) as res`,
        );

        expect(replyOk.code, replyOk.message).toBeNull();

        const storedReplyId = readText(
          readColumn(replyOk.rows[0]?.res, "message", "id"),
        );

        const storedReply = await db.query(
          `select m.delivery_state, a.metadata ->> 'deliveryState' as audited
             from public.support_messages m
             join public.support_audit_log a
               on a.tenant_id = m.tenant_id and a.verb = 'reply_recorded'
              and a.metadata ->> 'messageId' = m.id
            where m.tenant_id = $1 and m.id = $2`,
          [allIds.TA, storedReplyId],
        );

        expect(storedReply.rows).toEqual([
          { delivery_state: "queued", audited: "queued" },
        ]);

        const admitted = await db.query<{ delivery_state: string }>(
          `update public.support_messages set delivery_state = 'stored'
            where tenant_id = $1 and id = $2
            returning delivery_state`,
          [allIds.TA, storedReplyId],
        );

        expect(
          admitted.rows.map((row) =>
            supportMessageSchema.shape.deliveryState.parse(row.delivery_state),
          ),
          "AL-2671 lane A4 fix round (N4): the table and the current reader already accept a stored reply",
        ).toEqual(["stored"]);

        const noteOk = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_add_private_note('${allIds.TA}'::uuid, '${CONV_A1}', 'Audited note', null) as res`,
        );

        expect(noteOk.code, noteOk.message).toBeNull();

        const ticketOk = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_create_ticket('${allIds.TA}'::uuid, 'SUP-AUD-1', null, 'Donor', 'donor@example.org', 'normal', 'donor_care', 'Audit check', 'Summary') as res`,
        );

        expect(ticketOk.code, ticketOk.message).toBeNull();

        await db.query(
          `update public.support_conversations
              set status = 'snoozed', snoozed_until = now() + interval '2 hours'
            where tenant_id = $1 and id = $2`,
          [allIds.TA, CONV_A1],
        );
        await db.query(
          `insert into public.support_macros (tenant_id, id, owner_agent_id, name, actions)
           values ($1, 'macro-snooze-status', null, 'Set snoozed status', '[{"kind":"set_status","status":"snoozed"},{"kind":"set_priority","priority":"high"}]'::jsonb)`,
          [allIds.TA],
        );

        const macroSnooze = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_run_macro('${allIds.TA}'::uuid, '${CONV_A1}', 'macro-snooze-status') as res`,
        );

        expect(macroSnooze.code, macroSnooze.message).toBeNull();

        expect(macroSnooze.rows[0]?.res).toMatchObject({
          ok: false,
          outcomes: [{ status: "failed" }, { status: "ok" }],
        });

        const snoozeCheck = await db.query(
          `select status, priority, snoozed_until = now() + interval '2 hours' as kept_deadline
             from public.support_conversations where tenant_id = $1 and id = $2`,
          [allIds.TA, CONV_A1],
        );

        expect(snoozeCheck.rows[0]).toEqual({
          status: "snoozed",
          priority: "high",
          kept_deadline: true,
        });

        const retryOk = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_request_inbound_retry('${allIds.TA}'::uuid, '${allIds.inboundA1}'::uuid, 'body') as res`,
        );

        expect(retryOk.code, retryOk.message).toBeNull();

        const retryPayload = readRow(readColumn(retryOk.rows[0], "res"));
        const claimId = readText(retryPayload.claim_id);
        const requestId = readRowId(retryPayload.request);

        expect(retryPayload.status).toBe("retry_dispatched");
        expect(readColumn(retryPayload.request, "status")).toBe("pending");

        const wrongUserRelease = await asKeep(
          "authenticated",
          { sub: "UADM", headers: scope("TA", "mAdm") },
          `select public.support_finish_inbound_dispatch('${allIds.TA}'::uuid, null, '${claimId}'::uuid, '${allIds.inboundA1}'::uuid, 'body', null, null) as res`,
        );

        expect(wrongUserRelease.code, wrongUserRelease.message).toBeNull();
        expect(wrongUserRelease.rows[0]?.res).toEqual({
          outcome: "released_only",
          claim_released: false,
        });

        const wrongKindRelease = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_finish_inbound_dispatch('${allIds.TA}'::uuid, null, '${claimId}'::uuid, '${allIds.inboundA1}'::uuid, 'attachments', null, null) as res`,
        );

        expect(wrongKindRelease.code, wrongKindRelease.message).toBeNull();
        expect(wrongKindRelease.rows[0]?.res).toEqual({
          outcome: "released_only",
          claim_released: false,
        });

        const ownRelease = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_finish_inbound_dispatch('${allIds.TA}'::uuid, null, '${claimId}'::uuid, '${allIds.inboundA1}'::uuid, 'body', null, null) as res`,
        );

        expect(ownRelease.code, ownRelease.message).toBeNull();
        expect(ownRelease.rows[0]?.res).toEqual({
          outcome: "released_only",
          claim_released: true,
        });

        const pendingAfterRelease = await db.query(
          `select status from public.workflow_dispatch_requests where id = $1`,
          [requestId],
        );

        expect(readColumn(pendingAfterRelease.rows[0], "status")).toBe(
          "pending",
        );

        const recordFailure = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_finish_inbound_dispatch('${allIds.TA}'::uuid, '${requestId}'::uuid, null, '${allIds.inboundA1}'::uuid, 'body', 'workflow_dispatch_failed', 'network down') as res`,
        );

        expect(recordFailure.code, recordFailure.message).toBeNull();
        expect(readText(readColumn(recordFailure.rows[0]?.res, "status"))).toBe(
          "failed",
        );

        await db.query(
          `update public.workflow_dispatch_requests
              set status = 'dead_letter', dead_letter_at = now()
            where id = $1`,
          [requestId],
        );
        await db.query(
          `update public.email_inbound_messages
              set body_retrieval_status = 'failed'
            where tenant_id = $1 and id = $2`,
          [allIds.TA, allIds.inboundA1],
        );

        const finishDeadLetter = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_finish_inbound_dispatch('${allIds.TA}'::uuid, '${requestId}'::uuid, null, '${allIds.inboundA1}'::uuid, 'body', 'workflow_dispatch_failed', 'should not alter') as res`,
        );

        expect(finishDeadLetter.code, finishDeadLetter.message).toBeNull();
        expect(finishDeadLetter.rows[0]?.res).toMatchObject({
          outcome: "unchanged",
          status: "dead_letter",
        });

        const retryDeadLetter = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_request_inbound_retry('${allIds.TA}'::uuid, '${allIds.inboundA1}'::uuid, 'body') as res`,
        );

        expect(retryDeadLetter.code, retryDeadLetter.message).toBeNull();
        expect(retryDeadLetter.rows[0]?.res).toMatchObject({
          status: "dead_letter",
          claim_id: null,
          reused: true,
        });

        const stillFailedBody = await db.query(
          `select body_retrieval_status from public.email_inbound_messages where id = $1`,
          [allIds.inboundA1],
        );

        expect(
          readColumn(stillFailedBody.rows[0], "body_retrieval_status"),
        ).toBe("failed");

        const auditVerbs = await db.query(
          `select verb from public.support_audit_log where tenant_id = $1 order by created_at asc`,
          [allIds.TA],
        );

        const verbs = auditVerbs.rows.map((r) => readColumn(r, "verb"));
        expect(verbs).toEqual(
          expect.arrayContaining([
            "reply_recorded",
            "private_note_added",
            "ticket_created",
            "macro_executed",
            "inbound_retry_requested",
            "inbound_retry_dead_letter",
          ]),
        );

        const emptyBulk = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_bulk_move_conversations('${allIds.TA}'::uuid, array[]::text[], '${INBOX_A2}', 'Valid reason here', false)`,
        );

        expect(emptyBulk.code).toBe("22023");

        const over100 = Array.from({ length: 101 }, (_, i) => `'c-${i}'`).join(
          ",",
        );

        const oversizedBulk = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_bulk_move_conversations('${allIds.TA}'::uuid, array[${over100}]::text[], '${INBOX_A2}', 'Valid reason here', false)`,
        );

        expect(oversizedBulk.code).toBe("22023");

        const tabReasonMove = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_move_conversation('${allIds.TA}'::uuid, '${CONV_A1}', '${INBOX_A2}', E'\\t\\nabc\\n\\t', false) as res`,
        );

        expect(tabReasonMove.code).toBeNull();
        expect(tabReasonMove.rows[0]?.res).toMatchObject({
          status: "failed",
          code: "reason_invalid",
        });

        const missingInboxBulk = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_bulk_move_conversations('${allIds.TA}'::uuid, array['${CONV_A1}']::text[], 'inbox-does-not-exist', 'Valid move reason', false) as res`,
        );

        expect(missingInboxBulk.code, missingInboxBulk.message).toBeNull();
        expect(missingInboxBulk.rows[0]?.res).toMatchObject({
          batchOperationId: null,
          status: "partial",
          moved: 0,
          failed: 1,
        });

        for (const [sub, assignment] of [
          ["UINACT", "mInact"],
          ["UNOAG", "mNoAg"],
        ] as const) {
          const deniedRoute = await as(
            "authenticated",
            { sub, headers: scope("TA", assignment) },
            `select public.support_save_inbound_route_and_resume('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A1}', 'recipient', 'unknown-a@example.org', false)`,
          );

          expect(deniedRoute.code).toBe("42501");
        }

        const missingInboundRoute = await as(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_save_inbound_route_and_resume('${allIds.TA}'::uuid, '${randomUUID()}'::uuid, '${INBOX_A1}', 'recipient', 'missing-email@example.org', false)`,
        );

        expect(missingInboundRoute.code).toBe("P0002");

        for (let idx = 0; idx < 52; idx += 1) {
          const fillerInbound = randomUUID();
          await db.query(
            `insert into public.email_inbound_messages (id, tenant_id, resend_email_id, event_type, from_email, subject, to_recipients, payload, body_retrieval_status)
             values ($1, $2, $3, 'email.received', 'sender@example.org', 'Filler', array['"Fake <target-route@example.org>" <other-' || $4 || '@example.org>']::text[], '{}'::jsonb, 'available')`,
            [
              fillerInbound,
              allIds.TA,
              `re_filler_${fillerInbound}`,
              String(idx),
            ],
          );
          await db.query(
            `insert into public.support_inbound_routing_reviews (tenant_id, inbound_email_id, status, reason, candidate_inbox_ids, created_at)
             values ($1, $2, 'pending', 'no_route', '{}'::text[], now() - interval '2 hours' + ($3 || ' seconds')::interval)`,
            [allIds.TA, fillerInbound, String(idx)],
          );
        }

        const matchingInbound = randomUUID();
        await db.query(
          `insert into public.email_inbound_messages (id, tenant_id, resend_email_id, event_type, from_email, subject, to_recipients, payload, body_retrieval_status)
           values ($1, $2, $3, 'email.received', 'sender@example.org', 'Match', array['"Display <ignore@evil.example>" <target-route@example.org>']::text[], '{}'::jsonb, 'available')`,
          [matchingInbound, allIds.TA, `re_match_${matchingInbound}`],
        );
        await db.query(
          `insert into public.support_inbound_routing_reviews (tenant_id, inbound_email_id, status, reason, candidate_inbox_ids, created_at)
           values ($1, $2, 'pending', 'no_route', '{}'::text[], now())`,
          [allIds.TA, matchingInbound],
        );

        const routeResume = await asKeep(
          "authenticated",
          { sub: "UDEV", headers: scope("TA", "mDev") },
          `select public.support_save_inbound_route_and_resume('${allIds.TA}'::uuid, '${allIds.inboundA2}'::uuid, '${INBOX_A1}', 'recipient', 'target-route@example.org', false) as res`,
        );

        expect(routeResume.code, routeResume.message).toBeNull();
        expect(routeResume.rows[0]?.res).toMatchObject({
          status: "saved",
          resumed_pending_reviews: 1,
        });

        const matchReviewStatus = await db.query(
          `select status from public.support_inbound_routing_reviews where tenant_id = $1 and inbound_email_id = $2`,
          [allIds.TA, matchingInbound],
        );

        expect(readColumn(matchReviewStatus.rows[0], "status")).toBe(
          "resolved",
        );

        const resumeRouteId = readText(
          readColumn(routeResume.rows[0]?.res, "route_id"),
        );

        const resumedRequest = {
          tenant_id: allIds.TA,
          workflow_name: "email/inbound-email.process.requested",
          subject_type: "email_inbound_message",
          subject_id: matchingInbound,
          context: { resumedByRouteId: resumeRouteId },
        };

        expect(
          readColumn(routeResume.rows[0]?.res, "resumed_requests"),
        ).toEqual([expect.objectContaining(resumedRequest)]);

        const queuedResume = await db.query(
          `select tenant_id, workflow_name, subject_type, subject_id, context from public.workflow_dispatch_requests where tenant_id = $1 and idempotency_key = $2`,
          [
            allIds.TA,
            `inbound-email-route-resume/${matchingInbound}/route-${resumeRouteId}`,
          ],
        );

        expect(queuedResume.rows).toEqual([resumedRequest]);
      }));

    const runMove = async (call: string) => {
      const reply = await asKeep(
        "authenticated",
        { sub: "UDEV", headers: scope("TA", "mDev") },
        `select public.${call} as res`,
      );

      expect(reply.code, reply.message).toBeNull();

      return readRow(reply.rows[0]?.res);
    };

    const inboxOf = async (conversationId: string) => {
      const row = await db.query(
        `select inbox_id from public.support_conversations where tenant_id = $1 and id = $2`,
        [allIds.TA, conversationId],
      );

      return readColumn(row.rows[0], "inbox_id");
    };

    it("requires a valid reviewed source and still checks authority and resolved status before moving", () =>
      inTx(async () => {
        const call = (source: string, confirmed: boolean) =>
          `support_move_conversation('${allIds.TA}', '${CONV_A2}', '${INBOX_A2}', 'Reviewed handoff', ${confirmed}, ${source})`;

        const source = `'${INBOX_A1}'`;

        const forbidden = await as(
          "authenticated",
          { sub: "UDON", headers: scope("TA", "mDonA") },
          `select public.${call(source, true)}`,
        );

        expect(forbidden.code).toBe("42501");

        for (const invalid of ["null", "'   '"]) {
          const refusal = await as(
            "authenticated",
            { sub: "UDEV", headers: scope("TA", "mDev") },
            `select public.${call(invalid, true)}`,
          );

          expect(refusal.code).toBe("22023");
        }

        await expect(runMove(call(source, false))).resolves.toMatchObject(
          resolvedMoveFailure,
        );
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A1);
        await expect(runMove(call(source, true))).resolves.toEqual({
          status: "moved",
          conversationId: CONV_A2,
          sourceInboxId: INBOX_A1,
          destinationInboxId: INBOX_A2,
          assigneeCleared: true,
        });
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A2);
      }));

    it("a resolved conversation needs confirmation before a single move, a bulk move or a retry moves it", () =>
      inTx(async () => {
        const single = (inbox: string, confirmed: boolean) =>
          runMove(
            `support_move_conversation('${allIds.TA}', '${CONV_A2}', '${inbox}', 'Valid move reason', ${confirmed})`,
          );

        const bulk = (inbox: string, confirmed: boolean) =>
          runMove(
            `support_bulk_move_conversations('${allIds.TA}', array['${CONV_A2}'], '${inbox}', 'Valid move reason', ${confirmed})`,
          );

        const retry = (batchId: string, confirmed: boolean) =>
          runMove(
            `support_retry_bulk_move('${allIds.TA}', '${batchId}', ${confirmed})`,
          );

        const loggedMoves = async () => {
          const log = await db.query(
            `select verb from public.support_audit_log where tenant_id = $1 and conversation_id = $2 and verb in ('conversation_moved', 'conversation_moved_out')`,
            [allIds.TA, CONV_A2],
          );

          return log.rows.length;
        };

        const refusal = {
          status: "failed",
          code: "resolved_confirmation_required",
        };

        const refusedItem = { moved: 0, failed: 1, items: [refusal] };

        await expect(single(INBOX_A2, false)).resolves.toMatchObject(refusal);
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A1);

        const unconfirmed = await bulk(INBOX_A2, false);
        const batchId = readText(unconfirmed.batchOperationId);

        expect(unconfirmed).toMatchObject(refusedItem);
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A1);

        await expect(retry(batchId, false)).resolves.toMatchObject(refusedItem);
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A1);

        await expect(retry(batchId, true)).resolves.toMatchObject({ moved: 1 });
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A2);
        await expect(loggedMoves()).resolves.toBe(2);

        await expect(single(INBOX_A1, true)).resolves.toMatchObject({
          status: "moved",
        });
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A1);
        await expect(loggedMoves()).resolves.toBe(4);

        await expect(bulk(INBOX_A2, true)).resolves.toMatchObject({ moved: 1 });
        await expect(inboxOf(CONV_A2)).resolves.toBe(INBOX_A2);
        await expect(loggedMoves()).resolves.toBe(6);
      }));

    it("a bulk move retry leaves an already moved conversation where staff have put it since", () =>
      inTx(async () => {
        const batch = await runMove(
          `support_bulk_move_conversations('${allIds.TA}', array['${CONV_A1}', '${CONV_A2}', 'conv-missing'], '${INBOX_A2}', 'Valid move reason', false)`,
        );

        expect(batch).toMatchObject({ moved: 1, failed: 2 });
        await expect(inboxOf(CONV_A1)).resolves.toBe(INBOX_A2);

        for (const moved of [CONV_A1, CONV_A2]) {
          await expect(
            runMove(
              `support_move_conversation('${allIds.TA}', '${moved}', '${INBOX_A1}', 'Moved on by staff', true)`,
            ),
          ).resolves.toMatchObject({ status: "moved" });

          await expect(
            runMove(
              `support_retry_bulk_move('${allIds.TA}', '${readText(batch.batchOperationId)}', true)`,
            ),
          ).resolves.toMatchObject({
            status: "retried",
            moved: 2,
            failed: 1,
            items: [
              { conversationId: CONV_A1, status: "moved" },
              { conversationId: CONV_A2, status: "moved" },
              { conversationId: "conv-missing", status: "failed" },
            ],
          });
          await expect(inboxOf(moved)).resolves.toBe(INBOX_A1);
        }
      }));

    it("a move finds no inbox, conversation or batch of another organization", () =>
      inTx(async () => {
        const reason = "Valid move reason";

        const moves: [string, object][] = [
          [
            `support_move_conversation('${allIds.TA}', '${CONV_A1}', '${INBOX_B1}', '${reason}', true)`,
            { status: "failed", code: "destination_not_found" },
          ],
          [
            `support_bulk_move_conversations('${allIds.TA}', array['${CONV_A1}'], '${INBOX_B1}', '${reason}', true)`,
            {
              batchOperationId: null,
              moved: 0,
              failed: 1,
              items: [{ status: "failed", code: "destination_not_found" }],
            },
          ],
          [
            `support_move_conversation('${allIds.TA}', '${CONV_B1}', '${INBOX_A2}', '${reason}', true)`,
            { status: "failed", code: "conversation_not_found" },
          ],
          [
            `support_bulk_move_conversations('${allIds.TA}', array['${CONV_B1}'], '${INBOX_A2}', '${reason}', true)`,
            {
              moved: 0,
              failed: 1,
              items: [{ status: "failed", code: "conversation_not_found" }],
            },
          ],
          [
            `support_retry_bulk_move('${allIds.TA}', '${allIds.batchB1}', true)`,
            { status: "nothing_to_retry" },
          ],
        ];

        for (const [call, answer] of moves) {
          await expect(runMove(call), call).resolves.toMatchObject(answer);
        }

        const conversations = await db.query(
          `select id, inbox_id from public.support_conversations where id = any($1) order by id`,
          [[CONV_A1, CONV_B1]],
        );

        expect(conversations.rows).toEqual([
          { id: CONV_A1, inbox_id: INBOX_A1 },
          { id: CONV_B1, inbox_id: INBOX_B1 },
        ]);
      }));

    const MOVE_REASON = "Valid move reason";

    const moveBothOneByOne = async () => {
      const answers = [];

      for (const conversation of [CONV_A1, CONV_A2]) {
        answers.push(
          await runMove(
            `support_move_conversation('${allIds.TA}', '${conversation}', '${INBOX_A2}', '  ${MOVE_REASON} ', true)`,
          ),
        );
      }

      return { answers, batchOperationId: null };
    };

    const moveBothInBulk = async () => {
      const batch = await runMove(
        `support_bulk_move_conversations('${allIds.TA}', array['${CONV_A1}', '${CONV_A2}'], '${INBOX_A2}', '  ${MOVE_REASON} ', true)`,
      );

      return {
        answers: [batch],
        batchOperationId: readText(batch.batchOperationId),
      };
    };

    const retryBothTwice = async () => {
      const batchOperationId = randomUUID();

      await db.query(
        `insert into public.support_bulk_move_operations (id, tenant_id, destination_inbox_id, reason, items, status)
         values ($1, $2, $3, $4, $5, 'partial')`,
        [
          batchOperationId,
          allIds.TA,
          INBOX_A2,
          MOVE_REASON,
          JSON.stringify(
            [CONV_A1, CONV_A2].map((conversationId) => ({
              conversationId,
              status: "failed",
              code: "move_failed",
            })),
          ),
        ],
      );

      const retry = `support_retry_bulk_move('${allIds.TA}', '${batchOperationId}', true)`;

      return {
        answers: [await runMove(retry), await runMove(retry)],
        batchOperationId,
      };
    };

    it.each([
      {
        kind: "guarded move",
        move: async () => {
          const answer = await runMove(
            `support_move_conversation('${allIds.TA}', '${CONV_A1}', '${INBOX_A2}', '${MOVE_REASON}', false, '${INBOX_A1}')`,
          );

          expect(answer).toMatchObject({
            status: "moved",
            assigneeCleared: true,
          });
        },
      },
      { kind: "single move", move: moveBothOneByOne },
      { kind: "bulk move", move: moveBothInBulk },
      { kind: "bulk retry", move: retryBothTwice },
    ])(
      "a $kind clears an active agent whose last staff assignment was revoked",
      ({ move }) =>
        inTx(async () => {
          await db.query(
            "update public.support_conversations set assignee_agent_id = $1 where tenant_id = $2 and id = $3",
            [AGENT_MOB, allIds.TA, CONV_A1],
          );

          const revoked = await asKeep(
            "authenticated",
            { sub: "UADM", headers: scope("TA", "mAdm") },
            `select public.revoke_membership('${allIds.TA}', '${allIds.mMob}', 'No longer on staff')`,
          );

          expect(revoked.code, revoked.message).toBeNull();

          const access = await db.query(
            `select a.is_active as agent_active, m.is_active as member_active, m.revoked_at is not null as revoked
               from public.support_agents a
               join authz.memberships m on m.tenant_id = a.tenant_id and m.user_id = a.user_id
              where a.tenant_id = $1 and a.id = $2 and m.role = 'staff'`,
            [allIds.TA, AGENT_MOB],
          );

          expect(access.rows).toEqual([
            { agent_active: true, member_active: false, revoked: true },
          ]);
          await move();

          const after = await db.query(
            "select inbox_id, assignee_agent_id from public.support_conversations where tenant_id = $1 and id = $2",
            [allIds.TA, CONV_A1],
          );

          expect(after.rows).toEqual([
            { inbox_id: INBOX_A2, assignee_agent_id: null },
          ]);

          const history = await db.query(
            `select verb, metadata->'assigneeCleared' as cleared, metadata->>'previousAssigneeId' as previous
               from public.support_audit_log
              where tenant_id = $1 and conversation_id = $2
                and verb in ('conversation_moved', 'conversation_moved_out')
              order by verb`,
            [allIds.TA, CONV_A1],
          );

          expect(history.rows).toEqual([
            { verb: "conversation_moved", cleared: true, previous: AGENT_MOB },
            {
              verb: "conversation_moved_out",
              cleared: true,
              previous: AGENT_MOB,
            },
          ]);
        }),
    );

    it.each([
      {
        kind: "single move",
        move: moveBothOneByOne,
        expected: [
          { status: "moved", assigneeCleared: false },
          { status: "moved", assigneeCleared: true },
        ],
        isRetry: false,
      },
      {
        kind: "bulk move",
        move: moveBothInBulk,
        expected: [
          {
            status: "completed",
            moved: 2,
            failed: 0,
          },
        ],
        isRetry: false,
      },
      {
        kind: "bulk move retry",
        move: retryBothTwice,
        expected: [
          { status: "retried", moved: 2, failed: 0 },
          { status: "nothing_to_retry" },
        ],
        isRetry: true,
      },
    ])(
      "a $kind keeps an active assignee, clears an inactive one and records both sides in the audit log",
      ({ move, expected, isRetry }) =>
        inTx(async () => {
          const { answers, batchOperationId } = await move();

          expect(answers).toMatchObject(expected);

          const conversations = await db.query(
            `select id, inbox_id, assignee_agent_id, status, priority
               from public.support_conversations
              where tenant_id = $1 and id = any($2) order by id`,
            [allIds.TA, [CONV_A1, CONV_A2]],
          );

          expect(conversations.rows).toEqual([
            {
              id: CONV_A1,
              inbox_id: INBOX_A2,
              assignee_agent_id: AGENT_DEV,
              status: "open",
              priority: "normal",
            },
            {
              id: CONV_A2,
              inbox_id: INBOX_A2,
              assignee_agent_id: null,
              status: "resolved",
              priority: "high",
            },
          ]);

          const log = await db.query(
            `select conversation_id, verb, metadata
               from public.support_audit_log
              where tenant_id = $1 and conversation_id = any($2)
                and verb in ('conversation_moved', 'conversation_moved_out')
              order by conversation_id, verb`,
            [allIds.TA, [CONV_A1, CONV_A2]],
          );

          const shared = {
            sourceInboxId: INBOX_A1,
            destinationInboxId: INBOX_A2,
            reason: MOVE_REASON,
            batchOperationId,
            isRetry,
          };

          const kept = {
            ...shared,
            assigneeCleared: false,
            previousAssigneeId: null,
            retained: { status: "open", priority: "normal" },
          };

          const cleared = {
            ...shared,
            assigneeCleared: true,
            previousAssigneeId: AGENT_INACT,
            retained: { status: "resolved", priority: "high" },
          };

          expect(log.rows).toMatchObject([
            {
              conversation_id: CONV_A1,
              verb: "conversation_moved",
              metadata: { ...kept, marker: "moved_from" },
            },
            {
              conversation_id: CONV_A1,
              verb: "conversation_moved_out",
              metadata: { ...kept, marker: "moved_to" },
            },
            {
              conversation_id: CONV_A2,
              verb: "conversation_moved",
              metadata: { ...cleared, marker: "moved_from" },
            },
            {
              conversation_id: CONV_A2,
              verb: "conversation_moved_out",
              metadata: { ...cleared, marker: "moved_to" },
            },
          ]);
        }),
    );

    it("a bulk move retry counts a conversation that is already in the inbox as moved and logs nothing more", () =>
      inTx(async () => {
        await expect(
          runMove(
            `support_move_conversation('${allIds.TA}', '${CONV_A1}', '${INBOX_A2}', 'Moved by staff', false)`,
          ),
        ).resolves.toMatchObject({ status: "moved" });

        await expect(
          runMove(
            `support_retry_bulk_move('${allIds.TA}', '${allIds.batchA1}', false)`,
          ),
        ).resolves.toMatchObject({
          status: "retried",
          moved: 1,
          failed: 0,
          items: [{ conversationId: CONV_A1, status: "moved" }],
        });

        const log = await db.query(
          `select metadata ->> 'reason' as reason from public.support_audit_log
            where tenant_id = $1 and conversation_id = $2
              and verb in ('conversation_moved', 'conversation_moved_out')`,
          [allIds.TA, CONV_A1],
        );

        expect(log.rows).toEqual([
          { reason: "Moved by staff" },
          { reason: "Moved by staff" },
        ]);
      }));

    describe("two concurrent committed sessions", () => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      const tA = randomUUID();
      const tB = randomUUID();
      const uDev = randomUUID();
      const uAdm = randomUUID();
      const mDev = randomUUID();
      const mAdm = randomUUID();
      const routeId = randomUUID();
      const inboxId = `inbox-conc-${tA.slice(0, 8)}`;
      const inboxId2 = `inbox-conc2-${tA.slice(0, 8)}`;
      const inboxId3 = `inbox-conc3-${tA.slice(0, 8)}`;
      const convId = `conv-conc-${tA.slice(0, 8)}`;
      const agentDev = `agent-conc-dev-${tA.slice(0, 8)}`;
      const agentAdm = `agent-conc-adm-${tA.slice(0, 8)}`;

      beforeAll(async () => {
        await s1.connect();
        await s2.connect();
        await s1.query(
          `insert into public.tenants (id, name, slug) values ($1::uuid, 'Conc A', $3), ($2::uuid, 'Conc B', $4)`,
          [tA, tB, `conc-a-${tA}`, `conc-b-${tB}`],
        );
        await s1.query(`insert into auth.users (id) values ($1), ($2)`, [
          uDev,
          uAdm,
        ]);
        await s1.query(
          `delete from authz.memberships where user_id = any($1::uuid[])`,
          [[uDev, uAdm]],
        );
        await s1.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values
             ($1, $2, $3, 'staff', 'development', false, true),
             ($4, $5, $3, 'staff', 'development', true, true)`,
          [mDev, uDev, tA, mAdm, uAdm],
        );
        await s1.query(
          `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default) values
             ($1, $2, 'Main', 'main@conc.example', 'main@conc.example', 'Main', true),
             ($1, $3, 'Second', 'second@conc.example', 'second@conc.example', 'Second', false),
             ($1, $4, 'Third', 'third@conc.example', 'third@conc.example', 'Third', false)`,
          [tA, inboxId, inboxId2, inboxId3],
        );
        await s1.query(
          `insert into public.support_agents (tenant_id, id, user_id, name, email, is_active) values
             ($1, $2, $3, 'Dev Conc', 'dev@conc.example', true),
             ($1, $4, $5, 'Adm Conc', 'adm@conc.example', true)`,
          [tA, agentDev, uDev, agentAdm, uAdm],
        );
        await s1.query(
          `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, priority, external_contact_email) values
             ($1, $2, $3, 'Concurrent thread', 'open', 'normal', 'donor@conc.example')`,
          [tA, convId, inboxId],
        );
        await s1.query(
          `insert into public.support_inbound_routes (id, tenant_id, scope, match_value, inbox_id, is_active) values
             ($1, $2, 'recipient', 'conc@conc.example', $3, true)`,
          [routeId, tA, inboxId],
        );
      });

      afterAll(async () => {
        try {
          await s1.query("ROLLBACK").catch(() => undefined);
          await s2.query("ROLLBACK").catch(() => undefined);
          await s1.query(
            `delete from public.support_audit_log where tenant_id = $1`,
            [tA],
          );
          await s1.query(
            `delete from public.support_inbound_routes where tenant_id = $1`,
            [tA],
          );
          await s1.query(
            `delete from public.support_messages where tenant_id = $1`,
            [tA],
          );
          await s1.query(
            `delete from public.support_conversations where tenant_id = $1`,
            [tA],
          );
          await s1.query(
            `delete from public.support_agents where tenant_id = $1`,
            [tA],
          );
          await s1.query(
            `delete from public.support_inboxes where tenant_id = $1`,
            [tA],
          );
          await s1.query(
            `delete from authz.memberships where user_id = any($1::uuid[])`,
            [[uDev, uAdm]],
          );
          await s1.query(
            `delete from public.profiles where user_id = any($1::uuid[])`,
            [[uDev, uAdm]],
          );
          await s1.query(`delete from auth.users where id = any($1::uuid[])`, [
            [uDev, uAdm],
          ]);
          await s1.query(
            `delete from public.tenants where id = any($1::uuid[])`,
            [[tA, tB]],
          );
        } finally {
          await s1.end();
          await s2.end();
        }
      });

      async function runAsUser(
        client: Client,
        userId: string,
        assignmentId: string,
        sql: string,
        commit: "now" | "later" = "now",
      ) {
        const sessionId = await fixtureSessionId(
          client,
          "authenticated",
          userId,
          tA,
        );

        await client.query("BEGIN");

        try {
          await client.query("SET LOCAL ROLE authenticated");
          await client.query(
            `select set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', $2, true),
                    set_config('request.headers', $3, true)`,
            [
              JSON.stringify({
                session_id: sessionId,
                sub: userId,
                role: "authenticated",
              }),
              userId,
              JSON.stringify({
                "x-asym-tenant": tA,
                "x-asym-assignment": assignmentId,
              }),
            ],
          );
          const res = await client.query<Outcome["rows"][number]>(sql);

          if (commit === "now") {
            await client.query("COMMIT");
          }

          return { code: null, rows: res.rows };
        } catch (error) {
          await client.query("ROLLBACK");

          if (!isRecord(error)) {
            throw error;
          }

          return { code: readText(error.code ?? "ERROR"), rows: [] };
        }
      }

      it("refuses a stale handoff after waiting for another agent's move and leaves the assignee and audit intact", async () => {
        const waiter = readInteger(
          readColumn(
            (await s2.query("select pg_backend_pid() as pid")).rows[0],
            "pid",
          ),
        );

        await s1.query(
          "update public.support_conversations set assignee_agent_id = $3 where tenant_id = $1 and id = $2",
          [tA, convId, agentAdm],
        );

        try {
          const first = await runAsUser(
            s1,
            uAdm,
            mAdm,
            `select public.support_move_conversation('${tA}', '${convId}', '${inboxId2}', 'First handoff', false) as result`,
            "later",
          );

          expect(first.rows[0]?.result).toMatchObject({
            status: "moved",
            sourceInboxId: inboxId,
            destinationInboxId: inboxId2,
            assigneeCleared: false,
          });

          await db.query(
            "update public.support_agents set is_active = false where tenant_id = $1 and id = $2",
            [tA, agentAdm],
          );

          const pending = runAsUser(
            s2,
            uDev,
            mDev,
            `select public.support_move_conversation('${tA}', '${convId}', '${inboxId3}', 'Stale handoff', false, '${inboxId}') as result`,
          );

          await expect
            .poll(
              async () => {
                const { rows } = await s1.query(
                  "select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked",
                  [waiter],
                );

                return readColumn(rows[0], "blocked");
              },
              { timeout: 5000 },
            )
            .toBe(true);
          await s1.query("COMMIT");
          const second = await pending;

          expect.soft(second.rows[0]?.result).toMatchObject({
            status: "failed",
            code: "source_inbox_changed",
            conversationId: convId,
          });

          const current = await db.query(
            "select inbox_id, assignee_agent_id from public.support_conversations where tenant_id = $1 and id = $2",
            [tA, convId],
          );

          expect
            .soft(current.rows)
            .toEqual([{ inbox_id: inboxId2, assignee_agent_id: agentAdm }]);

          const audit = await db.query(
            `select verb, metadata ->> 'reason' as reason from public.support_audit_log
              where tenant_id = $1 and conversation_id = $2 and verb in ('conversation_moved', 'conversation_moved_out')
              order by verb`,
            [tA, convId],
          );

          expect(audit.rows).toEqual([
            { verb: "conversation_moved", reason: "First handoff" },
            { verb: "conversation_moved_out", reason: "First handoff" },
          ]);
        } finally {
          await s1.query("ROLLBACK");
          await db.query(
            "update public.support_agents set is_active = true where tenant_id = $1 and id = $2",
            [tA, agentAdm],
          );
        }
      });

      it("refuses reply and export policy read after session 1 revokes staff and commits", async () => {
        const beforePolicies = await runAsUser(
          s2,
          uDev,
          mDev,
          `select field_key from public.field_policies where record_type = 'support_hub_report_buckets' and surface = 'mission_control' order by field_key`,
        );

        expect(beforePolicies.code).toBeNull();
        expect(beforePolicies.rows.map((r) => r.field_key)).toEqual([
          "id",
          "key",
          "label",
          "secondary",
          "tenant_id",
          "value",
        ]);

        await s1.query(
          `update authz.memberships set is_active = false, revoked_at = now() where id = $1`,
          [mDev],
        );

        const reply = await runAsUser(
          s2,
          uDev,
          mDev,
          `select public.support_send_reply('${tA}'::uuid, '${convId}', 'send', null, '<p>after revoke</p>', 'after revoke', '[]'::jsonb)`,
        );

        expect(reply.code).toBe("42501");

        const policies = await runAsUser(
          s2,
          uDev,
          mDev,
          `select field_key from public.field_policies where record_type = 'support_hub_report_buckets' and surface = 'mission_control'`,
        );

        expect(policies.code).toBeNull();
        expect(policies.rows).toEqual([]);

        await s1.query(
          `update authz.memberships set is_active = true, revoked_at = null where id = $1`,
          [mDev],
        );
      });

      it("refuses routing change after session 1 removes is_tenant_admin and commits", async () => {
        await s1.query(
          `update authz.memberships set is_tenant_admin = false where id = $1`,
          [mAdm],
        );

        const update = await runAsUser(
          s2,
          uAdm,
          mAdm,
          `select public.support_update_inbound_route('${tA}'::uuid, '${routeId}'::uuid, '${inboxId2}', false)`,
        );

        expect(update.code).toBe("42501");

        const routeStillActive = await s1.query(
          `select is_active, inbox_id from public.support_inbound_routes where id = $1`,
          [routeId],
        );

        expect(routeStillActive.rows[0]).toEqual({
          is_active: true,
          inbox_id: inboxId,
        });

        await s1.query(
          `update authz.memberships set is_tenant_admin = true where id = $1`,
          [mAdm],
        );
      });

      it("refuses reply after waiting on the tenant lock when session 1 suspends A and commits", async () => {
        const s2Pid = readInteger(
          readColumn(
            (await s2.query("select pg_backend_pid() as pid")).rows[0],
            "pid",
          ),
        );

        await s1.query("BEGIN");
        await s1.query(
          `update public.tenants set status = 'suspended' where id = $1`,
          [tA],
        );

        const pending = runAsUser(
          s2,
          uDev,
          mDev,
          `select public.support_send_reply('${tA}'::uuid, '${convId}', 'send', null, '<p>during suspend</p>', 'during suspend', '[]'::jsonb)`,
        );

        let waited = false;

        for (let i = 0; i < 120; i += 1) {
          const blockers = readBlockingPids(
            readColumn(
              (await db.query("select pg_blocking_pids($1) as pids", [s2Pid]))
                .rows[0],
              "pids",
            ),
          );

          if (blockers.length > 0) {
            waited = true;
            break;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        }

        expect(waited).toBe(true);

        await s1.query("COMMIT");
        const result = await pending;
        expect(result.code).toBe("42501");

        const written = await s1.query(
          `select count(*)::int as n from public.support_messages where tenant_id = $1`,
          [tA],
        );

        expect(readInteger(readColumn(written.rows[0], "n"))).toBe(0);

        await s1.query(
          `update public.tenants set status = 'active' where id = $1`,
          [tA],
        );
      });
    });
  },
);
