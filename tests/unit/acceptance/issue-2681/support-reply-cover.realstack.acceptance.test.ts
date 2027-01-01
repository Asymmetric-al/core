import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, test } from "vitest";
import {
  readReplyDesk,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import { retryFrozenMail } from "../../../../packages/api/src/email/frozen-mail-schedule";
import { readRow, readRowId, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";
import type { Desk, Person } from "./support-reply-fixture";
import { supportReplyStack } from "./support-reply-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1668 one prepared Support reply",
  { timeout: 120_000 },
  () => {
    const {
      db,
      calls,
      rowOf,
      countOf,
      blockedBy,
      holding,
      worker,
      mail,
      person,
      receive,
      reviewed,
      queueOnly,
      beforeTaking,
      queued,
      stateOf,
      conversationOf,
      logOf,
      leftNothing,
      openDesk,
    } = supportReplyStack();

    let desk: Desk;

    beforeEach(async () => {
      desk = await openDesk();
    });

    const problemOf = async (who: Person, conversation: string) => {
      const seen = await readReplyDesk(who.ports, conversation);

      return seen.enabled ? seen.target.problem?.code : "off";
    };

    describe("with the people and the cover of an inbox", () => {
      let boss: Person;

      const own = () =>
        calls.filter(({ reply_to: to }) => to === `help@${desk.domain}`);

      const nextRun = async () => {
        await db.query(
          "UPDATE public.email_send_logs SET requested_at = requested_at - INTERVAL '1 hour' WHERE tenant_id = $1",
          [desk.tenant],
        );
        await retryFrozenMail(worker, "support_reply", mail);
      };

      const assign = async (
        conversation: string,
        assignee: string | null,
        seen: string | null,
      ) => {
        await expect(
          desk.second.ports.session.rpc("assign_support_conversation", {
            p_tenant_id: desk.tenant,
            p_request_id: randomUUID(),
            p_conversation_id: conversation,
            p_assignee_agent_id: assignee,
            p_expected_agent_id: seen,
            p_reason: "manual",
          }),
        ).resolves.toMatchObject({
          error: null,
          data: { outcome: "assigned" },
        });
      };

      const switchWriter = async (active: boolean) => {
        const result = await boss.ports.session.rpc("set_support_agent", {
          p_tenant_id: desk.tenant,
          p_request_id: randomUUID(),
          p_user_id: desk.first.login,
          p_active: active,
        });

        expect(result).toMatchObject({
          error: null,
          data: { outcome: "saved" },
        });

        return result;
      };

      const inboxWithoutAddress = async () => {
        const name = `Walk-ins ${randomUUID().slice(0, 8)}`;

        await expect(
          boss.ports.session.rpc("create_support_inbox", {
            p_tenant_id: desk.tenant,
            p_request_id: randomUUID(),
            p_name: name,
            p_user_ids: [desk.first.login],
          }),
        ).resolves.toMatchObject({ error: null, data: { outcome: "saved" } });

        return readRowId(
          await rowOf(
            "SELECT id FROM public.support_inboxes WHERE tenant_id = $1 AND name = $2 AND inbound_address IS NULL AND from_address IS NULL",
            [desk.tenant, name],
          ),
        );
      };

      const moveTo = async (inbox: string, conversation: string) => {
        await expect(
          desk.first.ports.session.rpc("support_move_conversation", {
            p_tenant_id: desk.tenant,
            p_conversation_id: conversation,
            p_destination_inbox_id: inbox,
            p_reason: "Wrong inbox",
          }),
        ).resolves.toMatchObject({ error: null, data: { status: "moved" } });
      };

      beforeEach(async () => {
        boss = await person(desk.tenant, "Bea", { agent: false });
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = true WHERE id = $1",
          [boss.assignment],
        );
        await db.query(
          `INSERT INTO public.profiles (id, user_id, display_name) VALUES ($1, $1, 'Ana')
           ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name`,
          [desk.first.login],
        );
      });

      it("keeps the draft with its writer when a colleague takes the conversation, and sends it once", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await assign(conversation, desk.second.agent, null);

        await expect(
          readReplyDesk(desk.second.ports, conversation),
        ).resolves.toMatchObject({ draft: null });
        await expect(
          sendPreparedReply(desk.second.ports, conversation, request),
        ).rejects.toMatchObject({ code: "draft_changed" });
        expect(calls).toStrictEqual([]);

        await sendPreparedReply(desk.first.ports, conversation, request);
        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(calls).toHaveLength(1);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          assignee_agent_id: desk.second.agent,
        });
      });

      it("sends a waiting reply once when the conversation is given away and back", async () => {
        const { conversation, message } = await queued(desk);
        await assign(conversation, desk.second.agent, null);
        await assign(conversation, null, desk.second.agent);
        await nextRun();
        await nextRun();

        expect(own()).toHaveLength(1);
        await expect(stateOf(message.id)).resolves.toBe("sent");
      });

      it("lets an assignment wait for a reply that is being taken", async () => {
        const { conversation, message } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await holding(async (holder, pid) => {
          await holder.query(
            "SELECT id FROM public.support_messages WHERE id = $1 FOR UPDATE",
            [message],
          );

          const sending = sendPreparedReply(
            desk.first.ports,
            conversation,
            request,
          );

          const taking = await blockedBy(pid);
          const assigning = assign(conversation, desk.second.agent, null);
          await blockedBy(taking);
          await holder.query("ROLLBACK");
          const { id } = await sending;
          await assigning;
          await expect(stateOf(id)).resolves.toBe("sent");
        });

        expect(calls).toHaveLength(1);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          assignee_agent_id: desk.second.agent,
          message_count: 2,
        });
      });

      it("lets a reply wait for an assignment", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await holding(async (holder, pid) => {
          await holder.query(
            "SELECT id FROM public.support_agents WHERE id = $1 FOR UPDATE",
            [desk.second.agent],
          );

          const assigning = assign(conversation, desk.second.agent, null);
          const giving = await blockedBy(pid);

          const sending = sendPreparedReply(
            desk.first.ports,
            conversation,
            request,
          );

          await blockedBy(giving);
          await holder.query("ROLLBACK");
          await assigning;
          const { id } = await sending;
          await expect(stateOf(id)).resolves.toBe("sent");
        });

        expect(calls).toHaveLength(1);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          assignee_agent_id: desk.second.agent,
          message_count: 2,
        });
      });

      it("lets its writer stop being an agent only after the reply is taken, and then sends nothing", async () => {
        const { conversation, message } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await holding(async (holder, pid) => {
          await holder.query(
            "SELECT id FROM public.support_messages WHERE id = $1 FOR UPDATE",
            [message],
          );

          const switchedOff = Promise.withResolvers<undefined>();

          const sending = sendPreparedReply(
            {
              ...desk.first.ports,
              deliver: async (record) => {
                await switchedOff.promise;
                await desk.first.ports.deliver(record);
              },
            },
            conversation,
            request,
          );

          const taking = await blockedBy(pid);
          const switching = switchWriter(false);
          await blockedBy(taking);
          await holder.query("ROLLBACK");
          await switching;
          switchedOff.resolve(undefined);
          const { id } = await sending;
          await expect(stateOf(id)).resolves.toBe("not_sent");
        });

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "author_inactive",
        });
        expect(calls).toStrictEqual([]);
      });

      it("ends a waiting reply when its writer stops being an agent, and never brings it back", async () => {
        const { conversation, message, request } = await queued(desk);
        await switchWriter(false);
        await nextRun();

        await expect(stateOf(message.id)).resolves.toBe("not_sent");
        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "author_inactive",
        });

        await switchWriter(true);
        await nextRun();

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).resolves.toMatchObject({
          id: message.id,
          conversationId: conversation,
        });
        await expect(stateOf(message.id)).resolves.toBe("not_sent");
        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "author_inactive",
        });
        expect(own()).toStrictEqual([]);
      });

      it("lets a reply finish being taken before switching off its writer, then stops it before delivery", async () => {
        const { conversation, message } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await holding(async (holder, pid) => {
          await holder.query(
            "SELECT id FROM public.support_messages WHERE id = $1 FOR UPDATE",
            [message],
          );

          const sending = sendPreparedReply(
            queueOnly(desk.first),
            conversation,
            request,
          );

          const taking = await blockedBy(pid);
          const switching = switchWriter(false);
          await blockedBy(taking);
          await holder.query("ROLLBACK");
          const { id } = await sending;
          await switching;
          await nextRun();
          await expect(stateOf(id)).resolves.toBe("not_sent");
        });

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "author_inactive",
        });
        expect(calls).toStrictEqual([]);
      });

      it("keeps the draft if the writer is switched off before the reply is taken", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const ports = beforeTaking(desk.first, () => switchWriter(false));

        await expect(
          sendPreparedReply(ports, conversation, request),
        ).rejects.toMatchObject({ code: "42501" });
        await leftNothing(desk);
        await expect(
          countOf("private.support_reply_drafts WHERE tenant_id = $1", [
            desk.tenant,
          ]),
        ).resolves.toBe(1);
      });

      it("has no way back from an inbox without an address, and goes on when the conversation returns", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await moveTo(await inboxWithoutAddress(), conversation);

        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "return_route_missing",
        );
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "return_route_missing" });
        await leftNothing(desk);
        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: { id: request.draftId } });

        await moveTo(desk.inbox, conversation);
        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(own()).toHaveLength(1);
      });

      it("ends a waiting reply when its conversation goes to an inbox without an address", async () => {
        const { conversation, message } = await queued(desk);
        await moveTo(await inboxWithoutAddress(), conversation);
        await nextRun();

        await expect(stateOf(message.id)).resolves.toBe("not_sent");

        await moveTo(desk.inbox, conversation);
        await nextRun();

        await expect(stateOf(message.id)).resolves.toBe("not_sent");
        expect(own()).toStrictEqual([]);
      });

      it.each(["phone", "in_person"])(
        "has no email to answer in a request recorded as %s, also after a move",
        async (channel) => {
          const { data, error } = await desk.first.ports.session.rpc(
            "record_support_request",
            {
              p_tenant_id: desk.tenant,
              p_request_id: randomUUID(),
              p_inbox_id: await inboxWithoutAddress(),
              p_channel: channel,
              p_title: "Call about a gift",
              p_details: "Please call back",
            },
          );

          expect(error).toBeNull();

          const conversation = readText(readRow(data).conversationId);

          await expect(problemOf(desk.first, conversation)).resolves.toBe(
            "no_email_to_answer",
          );
          await moveTo(desk.inbox, conversation);
          await expect(problemOf(desk.first, conversation)).resolves.toBe(
            "no_email_to_answer",
          );
          await leftNothing(desk);
        },
      );
    });
  },
);
