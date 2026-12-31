import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { assignConversation } from "../../../../packages/api/src/admin/support-hub/assignment";
import type { recordSupportRequestSchema } from "../../../../packages/api/src/admin/support-hub/schemas";
import {
  sealedCareIntakeSchema,
  sealedCareIntakesSchema,
} from "../../../../packages/database/sealed-care";
import { readRow, readRows, readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { supportDesks } from "./support-desk-harness";
import type { Desk, Person } from "./support-desk-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const FORWARD =
  "supabase/migrations/20270357366799_al1835_recorded_requests.sql";

const VALIDATE =
  "supabase/migrations/20270357366800_al1835_validate_request_checks.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366799_al1835_recorded_requests.sql";

type RequestInput = z.output<typeof recordSupportRequestSchema>;

const ACCOUNT = "Quokka <b>called</b> & asked\nfor a receipt.";

async function supportHub(requests: "true" | "false") {
  vi.resetModules();
  vi.stubEnv("SUPPORT_REQUESTS_ENABLED", requests);

  const cover =
    await import("../../../../packages/api/src/admin/support-hub/cover");

  const requested =
    await import("../../../../packages/api/src/admin/support-hub/recorded-request");

  return {
    createSupportInbox: cover.createSupportInbox,
    readSupportCover: cover.readSupportCover,
    recordSupportRequest: requested.recordSupportRequest,
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1835 a request made by phone or in person",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const desks = supportDesks(db);
    const { tenants, users, person, newDesk, holding } = desks;
    let hub: Awaited<ReturnType<typeof supportHub>>;
    let desk: Desk;
    let ana: string;

    const rowsOf = async (sql: string, args: unknown[] = []) =>
      readRows((await db.query(sql, args)).rows);

    const inputOf = (change: Partial<RequestInput> = {}): RequestInput => ({
      requestId: randomUUID(),
      inboxId: desk.inbox,
      channel: "phone",
      title: "A receipt for last year",
      account: ACCOUNT,
      personName: "Jo Writer",
      callback: "+1 555 0100, evenings",
      receivedAt: null,
      receivedOn: null,
      ...change,
    });

    const record = async (
      who: Person,
      change: Partial<RequestInput> = {},
    ): Promise<string> => {
      const { conversationId } = await hub.recordSupportRequest(
        who.ports,
        inputOf(change),
      );

      return conversationId;
    };

    const conversationOf = async (id: string) =>
      readRow(
        (
          await rowsOf(
            "SELECT * FROM public.support_conversations WHERE id = $1",
            [id],
          )
        )[0],
      );

    const messagesOf = (id: string) =>
      rowsOf(
        `SELECT id, type, is_private, author ->> 'name' AS author, body ->> 'text' AS text, body ->> 'html' AS html
           FROM public.support_messages WHERE conversation_id = $1 ORDER BY posted_at, id`,
        [id],
      );

    const historyOf = (id: string) =>
      rowsOf(
        `SELECT id::text, verb, actor_profile_id, actor_agent_id, metadata
           FROM public.support_audit_log WHERE conversation_id = $1 ORDER BY created_at, id`,
        [id],
      );

    const requestsOf = (tenant = desk.tenant) =>
      rowsOf(
        "SELECT id FROM public.support_conversations WHERE tenant_id = $1 AND channel <> 'email'",
        [tenant],
      );

    const addInbox = (
      who: Person,
      name: string,
      people: Person[],
      requestId = randomUUID(),
    ) =>
      hub.createSupportInbox(who.ports, {
        requestId,
        name,
        userIds: people.map(({ login }) => login),
      });

    const inboxNames = async (who = desk.ana) =>
      (await hub.readSupportCover(who.ports)).inboxes.map(
        ({ name, people }) => [name, ...people.map((each) => each.name)],
      );

    async function ask(
      who: Person,
      fn: string,
      args: Record<string, string | string[] | null>,
    ) {
      const { data, error } = await who.call(
        fn,
        fn.startsWith("support_")
          ? { p_tenant_id: desk.tenant, ...args }
          : args,
      );

      if (error) {
        throw Object.assign(new Error(error.message), { code: error.code });
      }

      return data;
    }

    async function outcomeOf(work: Promise<unknown>) {
      try {
        await work;

        return "done";
      } catch (error) {
        return z.object({ code: z.string() }).parse(error).code;
      }
    }

    async function handToCare(id: string) {
      const carer = await person(desk.tenant, "Cam", {
        staffRole: "member_care",
      });

      await ask(carer, "set_sealed_care_receiver", {
        p_user_id: carer.login,
        p_receives: "true",
      });
      await ask(desk.ana, "transfer_support_conversation", {
        p_conversation_id: id,
      });

      return carer;
    }

    beforeAll(async () => {
      await db.connect();
      hub = await supportHub("true");
    });

    beforeEach(async () => {
      desk = await newDesk("A");
      ana = await desks.agent(desk.ana, desk.tenant);
      await desks.covers(desk.ana, desk);
    });

    afterAll(async () => {
      vi.unstubAllEnvs();

      try {
        await removeTenantsAndLogins(db, { tenants, users });
      } finally {
        await db.end();
      }
    }, 300_000);

    it("becomes an open conversation nobody has, with what staff wrote as its first internal note", async () => {
      const requestId = randomUUID();
      const receivedAt = "2026-04-15T12:30:00+07:00";
      const id = await record(desk.ana, { requestId, receivedAt });

      expect(id).toBe(`request-${requestId}`);
      await expect(conversationOf(id)).resolves.toMatchObject({
        tenant_id: desk.tenant,
        inbox_id: desk.inbox,
        subject: "A receipt for last year",
        status: "open",
        assignee_agent_id: null,
        channel: "phone",
        external_contact_name: "Jo Writer",
        external_contact_email: null,
        request_callback: "+1 555 0100, evenings",
        request_received_at: new Date(receivedAt),
        request_received_on: null,
        message_count: 0,
        unread_count: 0,
        first_message_at: null,
        last_message_at: null,
        last_message_direction: null,
        first_response_due_at: null,
      });
      await expect(messagesOf(id)).resolves.toStrictEqual([
        {
          id: `msg-${id}`,
          type: "note",
          is_private: true,
          author: "Ana",
          text: ACCOUNT,
          html: "<p>Quokka &lt;b&gt;called&lt;/b&gt; &amp; asked<br>for a receipt.</p>",
        },
      ]);
      await expect(historyOf(id)).resolves.toStrictEqual([
        {
          id: requestId,
          verb: "request_recorded",
          actor_profile_id: desk.ana.login,
          actor_agent_id: ana,
          metadata: { messageId: `msg-${id}`, inboxId: desk.inbox },
        },
      ]);
    });

    it("sends nothing and receives nothing, and is an internal line of the history", async () => {
      const id = await record(desk.ana);

      await expect(
        rowsOf(
          `SELECT (SELECT count(*)::int FROM public.email_send_logs WHERE tenant_id = $1) AS sent,
                  (SELECT count(*)::int FROM public.email_inbound_messages WHERE tenant_id = $1) AS received`,
          [desk.tenant],
        ),
      ).resolves.toStrictEqual([{ sent: 0, received: 0 }]);
      await expect(
        rowsOf(
          `SELECT support_message_id, direction, channel, status, actor_kind, actor_user_id, email_send_log_id
             FROM public.communication_events WHERE tenant_id = $1`,
          [desk.tenant],
        ),
      ).resolves.toStrictEqual([
        {
          support_message_id: `msg-${id}`,
          direction: "internal",
          channel: "support",
          status: "recorded",
          actor_kind: "staff",
          actor_user_id: desk.ana.login,
          email_send_log_id: null,
        },
      ]);
    });

    it("may leave out who asked, how to reach them, and when", async () => {
      const bare = await record(desk.ana, {
        channel: "in_person",
        personName: " ",
        callback: null,
      });

      const dated = await record(desk.ana, { receivedOn: "2026-04-15" });

      await expect(conversationOf(bare)).resolves.toMatchObject({
        channel: "in_person",
        external_contact_name: null,
        request_callback: null,
        request_received_at: null,
        request_received_on: null,
      });
      await expect(
        rowsOf(
          "SELECT request_received_on::text AS day FROM public.support_conversations WHERE id = $1",
          [dated],
        ),
      ).resolves.toStrictEqual([{ day: "2026-04-15" }]);
    });

    it("is recorded once when the same request arrives again, or twice at once", async () => {
      const requestId = randomUUID();
      const again = () => record(desk.ana, { requestId });
      const [first, second] = await Promise.all([again(), again()]);
      expect(second).toBe(first);

      await assignConversation(desk.ana.ports, {
        requestId: randomUUID(),
        conversationId: first,
        assigneeAgentId: ana,
        expectedAssigneeAgentId: null,
        reason: "manual",
      });
      await expect(again()).resolves.toBe(first);

      await expect(requestsOf()).resolves.toStrictEqual([{ id: first }]);
      await expect(messagesOf(first)).resolves.toHaveLength(1);
      await expect(conversationOf(first)).resolves.toMatchObject({
        assignee_agent_id: ana,
      });
      await expect(
        rowsOf(
          "SELECT id FROM public.support_audit_log WHERE conversation_id = $1 AND verb = 'request_recorded'",
          [first],
        ),
      ).resolves.toHaveLength(1);
    });

    it.each<[string, Partial<RequestInput>]>([
      ["what it is about", { title: "Something else" }],
      ["what they asked for", { account: "Something else" }],
      ["how they asked", { channel: "in_person" }],
      ["who asked", { personName: null }],
      ["how to reach them", { callback: "+1 555 0199" }],
      ["when they asked", { receivedOn: "2026-04-15" }],
    ])(
      "keeps the first one when %s differs the second time",
      async (_, change) => {
        const requestId = randomUUID();
        const id = await record(desk.ana, { requestId });
        const before = await conversationOf(id);

        await expect(
          record(desk.ana, { requestId, ...change }),
        ).rejects.toMatchObject({ code: "request_changed" });
        await expect(conversationOf(id)).resolves.toStrictEqual(before);
        await expect(messagesOf(id)).resolves.toMatchObject([
          { text: ACCOUNT },
        ]);
      },
    );

    it("is refused from the future and for an inbox that isn't there", async () => {
      const other = await newDesk("B");

      for (const [change, code] of [
        [
          { receivedAt: new Date(Date.now() + 3_600_000).toISOString() },
          "request_future",
        ],
        [
          {
            receivedOn: new Date(Date.now() + 3 * 86_400_000)
              .toISOString()
              .slice(0, 10),
          },
          "request_future",
        ],
        [{ inboxId: "inbox-unknown" }, "request_inbox_gone"],
        [{ inboxId: other.inbox }, "request_inbox_gone"],
      ] as const) {
        await expect(record(desk.ana, change)).rejects.toMatchObject({ code });
      }

      await expect(requestsOf()).resolves.toStrictEqual([]);
    });

    it("is recorded only by an active Support agent of this organization", async () => {
      const missionary = await person(desk.tenant, "Max", {
        role: "missionary",
      });

      await desks.agent(missionary, desk.tenant);
      const idle = await person(desk.tenant, "Ida");

      await db.query(
        "UPDATE public.support_agents SET is_active = false WHERE id = $1",
        [await desks.agent(idle, desk.tenant)],
      );

      const gone = await person(desk.tenant, "Gus");
      await desks.agent(gone, desk.tenant);
      await desks.leaves(gone);

      for (const who of [desk.ben, desk.admin, missionary, idle, gone]) {
        await expect(record(who)).rejects.toMatchObject({ code: "42501" });
      }

      const other = await newDesk("B");
      await desks.agent(other.ana, other.tenant);

      await expect(
        hub.recordSupportRequest(
          { ...other.ana.ports, tenantId: desk.tenant },
          inputOf(),
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(requestsOf()).resolves.toStrictEqual([]);
      await expect(requestsOf(other.tenant)).resolves.toStrictEqual([]);
    });

    it("is refused to somebody who is leaving at the same moment, and so is a new inbox", async () => {
      await desks.agent(desk.ben, desk.tenant);

      const whileLeaving = async (who: Person, work: () => Promise<string>) => {
        await holding(async (holder, waitedFor) => {
          await holder.query(
            "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
            [who.login],
          );

          const outcome = work();
          await waitedFor();
          await holder.query("COMMIT");
          await expect(outcome).resolves.toBe("42501");
        });
      };

      await whileLeaving(desk.ben, () => outcomeOf(record(desk.ben)));
      await whileLeaving(desk.admin, () =>
        outcomeOf(addInbox(desk.admin, "Phone", [desk.ana])),
      );
      await expect(requestsOf()).resolves.toStrictEqual([]);
      await expect(inboxNames()).resolves.toStrictEqual([["Help", "Ana"]]);
    });

    it("is refused when it is empty, too long or unclear, also past the page", async () => {
      const request = {
        p_tenant_id: desk.tenant,
        p_request_id: randomUUID(),
        p_inbox_id: desk.inbox,
        p_channel: "phone",
        p_title: "A receipt",
        p_details: ACCOUNT,
        p_person_name: null,
        p_callback: null,
        p_received_at: null,
        p_received_on: null,
      };

      for (const change of [
        { p_request_id: null },
        { p_channel: "email" },
        { p_title: " " },
        { p_title: "a".repeat(201) },
        { p_details: " " },
        { p_details: "a".repeat(5001) },
        { p_person_name: "a".repeat(201) },
        { p_callback: "a".repeat(201) },
        {
          p_received_at: "2026-04-15T10:00:00Z",
          p_received_on: "2026-04-15",
        },
        { p_received_on: "-infinity" },
      ]) {
        await expect(
          ask(desk.ana, "record_support_request", { ...request, ...change }),
        ).rejects.toMatchObject({
          code: "22023",
          message: "support_request_invalid",
        });
      }

      for (const change of [
        { p_name: " " },
        { p_name: "a".repeat(81) },
        { p_request_id: null },
      ]) {
        await expect(
          ask(desk.admin, "create_support_inbox", {
            p_tenant_id: desk.tenant,
            p_request_id: randomUUID(),
            p_name: "Phone",
            p_user_ids: [desk.ana.login],
            ...change,
          }),
        ).rejects.toMatchObject({
          code: "22023",
          message: "support_inbox_invalid",
        });
      }

      await expect(requestsOf()).resolves.toStrictEqual([]);
    });

    it("names a protected field worker as their public page does, and stores no address of theirs", async () => {
      await db.query(
        "UPDATE public.support_agents SET avatar_url = 'https://pictures.example.test/ana.png' WHERE id = $1",
        [ana],
      );

      const authorOf = (id: string) =>
        rowsOf(
          "SELECT author FROM public.support_messages WHERE conversation_id = $1",
          [id],
        );

      await expect(authorOf(await record(desk.ana))).resolves.toStrictEqual([
        {
          author: {
            id: ana,
            role: "agent",
            name: "Ana",
            email: desk.ana.email,
            avatarUrl: "https://pictures.example.test/ana.png",
          },
        },
      ]);

      await desks.restrict(desk.ana, desk.tenant);
      await expect(authorOf(await record(desk.ana))).resolves.toStrictEqual([
        {
          author: {
            id: ana,
            role: "agent",
            name: "Friend L",
            email: null,
            avatarUrl: null,
          },
        },
      ]);
    });

    it("is not recorded by somebody who stops being an agent at the same moment", async () => {
      await holding(async (holder, waitedFor) => {
        await holder.query(
          "UPDATE public.support_agents SET is_active = false WHERE id = $1",
          [ana],
        );

        const outcome = outcomeOf(record(desk.ana));
        await waitedFor();
        await holder.query("COMMIT");
        await expect(outcome).resolves.toBe("42501");
      });
      await expect(requestsOf()).resolves.toStrictEqual([]);
    });

    it("keeps its agent until it is recorded", async () => {
      await desks.agent(desk.admin, desk.tenant);
      await holding(async (holder, waitedFor) => {
        await holder.query(
          "SELECT tenant_guard.lock_support_handover($1, true)",
          [desk.tenant],
        );

        const recorded = record(desk.ana);
        await waitedFor();

        const switchedOff = outcomeOf(
          ask(desk.admin, "set_support_agent", {
            p_tenant_id: desk.tenant,
            p_request_id: randomUUID(),
            p_user_id: desk.ana.login,
            p_active: "false",
          }),
        );

        await expect(
          Promise.race([
            switchedOff,
            db.query("SELECT pg_sleep(1)").then(() => "waits"),
          ]),
        ).resolves.toBe("waits");
        await holder.query("COMMIT");
        await expect(recorded).resolves.toMatch(/^request-/);
        await expect(switchedOff).resolves.toBe("done");
      });
    });

    it("needs an inbox that somebody covers now", async () => {
      const requestId = randomUUID();
      const id = await record(desk.ana, { requestId });
      const lone = await desks.newInbox(desk.tenant, "Alone");

      await expect(record(desk.ana, { inboxId: lone })).rejects.toMatchObject({
        code: "request_inbox_uncovered",
      });

      await desks.agent(desk.ben, desk.tenant);
      await desks.leaves(desk.ana);
      await expect(record(desk.ben)).rejects.toMatchObject({
        code: "request_inbox_uncovered",
      });
      await expect(record(desk.ben, { requestId })).resolves.toBe(id);
      await expect(requestsOf()).resolves.toStrictEqual([{ id }]);
    });

    it("leaves no way for email into an inbox without an address", async () => {
      await addInbox(desk.admin, "Phone", [desk.ana]);

      const { id: phone } = readRow(
        (
          await rowsOf(
            "SELECT id FROM public.support_inboxes WHERE tenant_id = $1 AND name = 'Phone'",
            [desk.tenant],
          )
        )[0],
      );

      const { id: route } = readRow(
        (
          await rowsOf(
            `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id)
             VALUES ($1, 'alias', 'help@alias.example.test', $2) RETURNING id`,
            [desk.tenant, desk.inbox],
          )
        )[0],
      );

      await expect(
        ask(desk.admin, "support_update_inbound_route", {
          p_route_id: readText(route),
          p_inbox_id: readText(phone),
          p_is_active: null,
        }),
      ).rejects.toMatchObject({
        code: "22023",
        message: "support_inbox_has_no_address",
      });
      await expect(
        rowsOf(
          "SELECT inbox_id FROM public.support_inbound_routes WHERE id = $1",
          [route],
        ),
      ).resolves.toStrictEqual([{ inbox_id: desk.inbox }]);
      await expect(
        db.query(
          `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id)
           VALUES ($1, 'alias', 'other@alias.example.test', $2)`,
          [desk.tenant, phone],
        ),
      ).rejects.toMatchObject({ code: "22023" });
    });

    it("can't be recorded, and no inbox added, while it isn't turned on", async () => {
      await expect(hub.readSupportCover(desk.ana.ports)).resolves.toMatchObject(
        {
          takesRequests: true,
        },
      );
      const off = await supportHub("false");

      await expect(off.readSupportCover(desk.ana.ports)).resolves.toMatchObject(
        { takesRequests: false },
      );
      await expect(
        off.recordSupportRequest(desk.ana.ports, inputOf()),
      ).rejects.toMatchObject({ code: "requests_off" });
      await expect(
        off.createSupportInbox(desk.admin.ports, {
          requestId: randomUUID(),
          name: "Phone",
          userIds: [desk.ana.login],
        }),
      ).rejects.toMatchObject({ code: "requests_off" });
      await expect(requestsOf()).resolves.toStrictEqual([]);
    });

    it("takes internal notes, also from a macro, and they don't count as messages", async () => {
      const id = await record(desk.ana);

      await ask(desk.ana, "support_add_private_note", {
        p_conversation_id: id,
        p_body_text: "Called back, no answer.",
        p_body_html: "<p>Called back, no answer.</p>",
      });
      await db.query(
        `INSERT INTO public.support_macros (tenant_id, id, name, actions)
         VALUES ($1::uuid, 'macro-' || $1::text, 'Note', '[{"kind":"add_private_note","bodyText":"From a macro."},{"kind":"set_status","status":"pending"}]')`,
        [desk.tenant],
      );
      await ask(desk.ana, "support_run_macro", {
        p_conversation_id: id,
        p_macro_id: `macro-${desk.tenant}`,
      });

      expect((await messagesOf(id)).map(({ text }) => text)).toStrictEqual([
        ACCOUNT,
        "Called back, no answer.",
        "From a macro.",
      ]);
      await expect(conversationOf(id)).resolves.toMatchObject({
        status: "pending",
        message_count: 0,
        last_message_at: null,
      });
    });

    it("never gets an email in it, and has no reply to prepare", async () => {
      const id = await record(desk.ana);

      await expect(
        ask(desk.ana, "support_send_reply", {
          p_conversation_id: id,
          p_mode: "send",
          p_body_json: "{}",
          p_body_html: "<p>Hello</p>",
          p_body_text: "Hello",
          p_attachments: "[]",
        }),
      ).rejects.toMatchObject({
        code: "55000",
        message: "support_request_has_no_email",
      });
      await expect(
        ask(desk.ana, "support_reply_desk", { p_conversation_id: id }),
      ).resolves.toHaveProperty("target.to", null);
      await expect(messagesOf(id)).resolves.toHaveLength(1);
    });

    it("moves to another inbox like any conversation, and is still the same request", async () => {
      const requestId = randomUUID();
      const id = await record(desk.ana, { requestId });
      await desks.agent(desk.ben, desk.tenant);
      await addInbox(desk.admin, "Phone", [desk.ben]);

      const [phone] = await rowsOf(
        "SELECT id FROM public.support_inboxes WHERE tenant_id = $1 AND name = 'Phone'",
        [desk.tenant],
      );

      await ask(desk.ana, "support_move_conversation", {
        p_conversation_id: id,
        p_destination_inbox_id: readText(phone?.id),
        p_reason: "They look after phone calls.",
      });
      await expect(conversationOf(id)).resolves.toMatchObject({
        inbox_id: phone?.id,
      });
      await expect(record(desk.ana, { requestId })).resolves.toBe(id);
    });

    it("goes to Member Care with what was recorded, and doesn't come back when it arrives again", async () => {
      const requestId = randomUUID();

      const id = await record(desk.ana, {
        requestId,
        receivedOn: "2026-04-15",
      });

      const carer = await handToCare(id);

      const { items } = sealedCareIntakesSchema.parse(
        await ask(carer, "sealed_care_intakes", {
          p_closed: "false",
          p_before: null,
          p_before_id: null,
        }),
      );

      expect(items).toMatchObject([
        { sender_name: "Jo Writer", sender_email: null },
      ]);
      expect(
        sealedCareIntakeSchema.parse(
          await ask(carer, "sealed_care_intake", {
            p_intake_id: readText(items[0]?.id),
            p_before_no: null,
          }),
        ),
      ).toMatchObject({
        sender_email: null,
        request: {
          channel: "phone",
          callback: "+1 555 0100, evenings",
          received_at: null,
          received_on: "2026-04-15",
        },
        messages: [{ kind: "note", author_name: "Ana", text: ACCOUNT }],
      });

      await expect(record(desk.ana, { requestId })).rejects.toMatchObject({
        code: "P0002",
      });
      await expect(requestsOf()).resolves.toStrictEqual([]);
      await expect(messagesOf(id)).resolves.toStrictEqual([]);
    });

    it("doesn't slip past a handover that is under way", async () => {
      const requestId = randomUUID();
      const id = await record(desk.ana, { requestId });

      await holding(async (holder, waitedFor) => {
        await holder.query(
          "SELECT tenant_guard.lock_support_handover($1, true)",
          [desk.tenant],
        );

        const again = record(desk.ana, { requestId });
        await waitedFor();
        await holder.query("COMMIT");
        await expect(again).resolves.toBe(id);
      });
    });

    describe("the inbox it needs", () => {
      it("is added by an administrator, with the people who cover it and no address", async () => {
        const requestId = randomUUID();

        const saved = await addInbox(
          desk.admin,
          "  Phone  ",
          [desk.ana],
          requestId,
        );

        expect(saved.inboxes).toMatchObject([
          { name: "Help" },
          {
            id: `inbox-${requestId}`,
            name: "Phone",
            people: [{ id: desk.ana.login, name: "Ana" }],
          },
        ]);
        await expect(
          rowsOf(
            `SELECT inbound_address, from_address, from_name, reply_to_address, is_default
               FROM public.support_inboxes WHERE id = $1`,
            [`inbox-${requestId}`],
          ),
        ).resolves.toStrictEqual([
          {
            inbound_address: null,
            from_address: null,
            from_name: null,
            reply_to_address: null,
            is_default: false,
          },
        ]);
        await expect(
          rowsOf(
            "SELECT actor_profile_id, metadata FROM public.support_audit_log WHERE tenant_id = $1 AND verb = 'inbox_created'",
            [desk.tenant],
          ),
        ).resolves.toStrictEqual([
          {
            actor_profile_id: desk.admin.login,
            metadata: {
              inboxId: `inbox-${requestId}`,
              after: [desk.ana.login],
            },
          },
        ]);
        await expect(
          record(desk.ana, { inboxId: `inbox-${requestId}` }),
        ).resolves.toMatch(/^request-/);
      });

      it("is added once when the same request arrives again, and one name has one inbox", async () => {
        const requestId = randomUUID();

        const again = () =>
          addInbox(desk.admin, "Phone", [desk.ana], requestId);

        await Promise.all([again(), again()]);

        await expect(
          outcomeOf(addInbox(desk.admin, "phone", [desk.ana])),
        ).resolves.toBe("inbox_name_taken");

        const race = await Promise.all(
          ["Visits", "VISITS"].map((name) =>
            outcomeOf(addInbox(desk.admin, name, [desk.ana])),
          ),
        );

        expect(race.toSorted()).toStrictEqual(["done", "inbox_name_taken"]);
        await expect(inboxNames()).resolves.toHaveLength(3);
      });

      it("is refused to everybody but an administrator, and for people who can't cover it", async () => {
        const other = await newDesk("B");
        await desks.agent(other.ana, other.tenant);

        for (const who of [desk.ana, desk.ben]) {
          await expect(
            addInbox(who, "Phone", [desk.ana]),
          ).rejects.toMatchObject({ code: "42501" });
        }

        await expect(addInbox(desk.admin, "Phone", [])).rejects.toMatchObject({
          code: "inbox_empty",
        });

        for (const who of [desk.ben, other.ana]) {
          await expect(
            addInbox(desk.admin, "Phone", [desk.ana, who]),
          ).rejects.toMatchObject({ code: "inbox_unavailable" });
        }

        await expect(
          hub.createSupportInbox(
            { ...other.admin.ports, tenantId: desk.tenant },
            {
              requestId: randomUUID(),
              name: "Phone",
              userIds: [desk.ana.login],
            },
          ),
        ).rejects.toMatchObject({ code: "42501" });
        await expect(inboxNames()).resolves.toStrictEqual([["Help", "Ana"]]);
      });
    });

    it("is what the tables themselves hold a conversation to", async () => {
      const id = await record(desk.ana);
      const mail = await desks.conversation(desk);

      for (const [target, change] of [
        [id, "external_contact_email = 'jo@writer.example.test'"],
        [id, "last_message_direction = 'inbound'"],
        [id, "channel = 'email'"],
        [id, "first_response_due_at = now()"],
        [mail, "channel = 'phone'"],
        [mail, "external_contact_email = NULL"],
        [mail, "request_callback = '+1 555 0100'"],
      ] as const) {
        await expect(
          db.query(
            `UPDATE public.support_conversations SET ${change} WHERE id = $1`,
            [target],
          ),
          change,
        ).rejects.toMatchObject({
          code: "23514",
          constraint: "support_conversations_origin_chk",
        });
      }

      await expect(
        db.query(
          "UPDATE public.support_inboxes SET from_address = NULL WHERE id = $1",
          [desk.inbox],
        ),
      ).rejects.toMatchObject({
        constraint: "support_inboxes_addresses_together_chk",
      });
    });

    it("goes down only when no request, here or with Member Care, and no inbox without an address is left, and up again", async () => {
      await handToCare(await record(desk.ana));

      const id = await record(desk.ana);
      await addInbox(desk.admin, "Phone", [desk.ana]);
      const mail = await desks.conversation(desk);

      const definitions = () =>
        rowsOf(
          `SELECT 'function ' || p.oid::regprocedure AS name, md5(pg_get_functiondef(p.oid)) AS is
             FROM pg_catalog.pg_proc AS p
            WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace, 'tenant_guard'::regnamespace)
              AND p.proname ~ 'support|sealed_care|recorded_request|request_without' AND p.prokind = 'f'
           UNION ALL
           SELECT 'column ' || attrelid::regclass || '.' || attname, attnotnull::text
             FROM pg_catalog.pg_attribute
            WHERE attrelid IN ('public.support_conversations'::regclass, 'public.support_inboxes'::regclass, 'private.sealed_care_intakes'::regclass)
              AND attnum > 0 AND NOT attisdropped
           UNION ALL
           SELECT 'check ' || conname, pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
            WHERE conrelid IN ('public.support_conversations'::regclass, 'public.support_inboxes'::regclass)
            ORDER BY 1`,
        );

      await db.query("BEGIN; SET LOCAL search_path = ''");
      const before = await definitions();

      const refused = async () => {
        await db.query("SAVEPOINT kept");
        await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject({
          code: "55000",
          message: "support_requests_still_exist",
        });
        await db.query("ROLLBACK TO kept");
      };

      try {
        await refused();
        await db.query(
          `DELETE FROM public.communication_events
            WHERE recipient_conversation_id IN (SELECT id FROM public.support_conversations WHERE channel <> 'email')`,
        );
        await db.query(
          "DELETE FROM public.support_conversations WHERE channel <> 'email'",
        );
        await refused();
        await db.query("DELETE FROM private.support_inbox_cover");
        await db.query(
          "DELETE FROM public.support_inboxes WHERE inbound_address IS NULL",
        );
        await refused();
        await db.query("DELETE FROM private.sealed_care_intake_messages");
        await db.query("DELETE FROM private.sealed_care_log");
        await db.query("DELETE FROM private.sealed_care_intakes");
        await db.query(migrationBody(ROLLBACK));

        const older = await definitions();
        expect(older.length).toBeLessThan(before.length);
        expect(older).toContainEqual({
          name: "column public.support_conversations.external_contact_email",
          is: "true",
        });
        await expect(
          rowsOf(
            "SELECT id FROM public.support_conversations WHERE tenant_id = $1",
            [desk.tenant],
          ),
        ).resolves.toStrictEqual([{ id: mail }]);

        await db.query(migrationBody(FORWARD));
        await db.query(migrationBody(VALIDATE));
        await expect(definitions()).resolves.toStrictEqual(before);
      } finally {
        await db.query("ROLLBACK");
      }

      await expect(conversationOf(id)).resolves.toMatchObject({ id });
    });
  },
);
