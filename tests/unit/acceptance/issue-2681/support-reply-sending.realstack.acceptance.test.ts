import type { Json } from "@asym/database/types";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  readReplyDesk,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import type { ReplyMailPorts } from "../../../../packages/api/src/admin/support-hub/reply-mail";
import { retryFrozenMail } from "../../../../packages/api/src/email/frozen-mail-schedule";
import { dispatchInboundMessage } from "../../../../packages/api/src/email/inbound-delivery";
import {
  retrieveInboundBody,
  routeReadyInboundEmail,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readText } from "../../../fixtures/pg-results";
import { dispatchTransport } from "./wp8b-3-inbound-transport";
import { ADMIN_URL, IN_MIGRATE_JOB, serviceClient } from "./wp8b-3-p3-harness";
import {
  API_KEY,
  WRITER,
  ANSWERS,
  SUBJECT,
  OURS,
} from "./support-reply-fixture";
import type { Desk, Incoming } from "./support-reply-fixture";
import { supportReplyStack } from "./support-reply-harness";

const OTHER_DIGEST = "0".repeat(64);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1743 one prepared Support reply",
  { timeout: 120_000 },
  () => {
    const {
      db,
      calls,
      rowOf,
      countOf,
      worker,
      mail,
      store,
      receive,
      workerNow,
      arrive,
      shown,
      reviewed,
      beforeTaking,
      sent,
      queued,
      stateOf,
      conversationOf,
      logOf,
      leftNothing,
      moveAway,
      providerSays,
      openDesk,
    } = supportReplyStack();

    let desk: Desk;

    beforeEach(async () => {
      desk = await openDesk();
    });

    function workerAhead() {
      const dispatch = dispatchTransport(() => serviceClient(ADMIN_URL));

      return createFakeSupabaseClient(async (input, init) =>
        postgrestRequestUrl(input).pathname.endsWith("_answered_inbox")
          ? Response.json(
              { code: "PGRST202", message: "Could not find the function" },
              { status: 404 },
            )
          : await dispatch(input, init),
      );
    }

    describe("sending", () => {
      it("answers where the message asked, once, and leaves the conversation as it was", async () => {
        const earlier = "<first@writer.example.test>";

        const { conversation, header, message } = await receive(desk, {
          answersTo: [`Jane <${ANSWERS}>`],
          cc: ["Husband <john@writer.example.test>"],
          thread: earlier,
        });

        await db.query(
          `UPDATE public.support_conversations
              SET assignee_agent_id = $2, snoozed_until = now() + INTERVAL '1 day', status = 'pending'
            WHERE id = $1`,
          [conversation, desk.second.agent],
        );
        const before = await conversationOf(conversation);

        const seen = await readReplyDesk(desk.first.ports, conversation);

        expect(seen).toMatchObject({
          enabled: true,
          draft: null,
          target: {
            messageId: message,
            to: ANSWERS,
            from: WRITER,
            others: 1,
            subject: `Re: ${SUBJECT}`,
            senderEmail: `office@${desk.domain}`,
            problem: null,
          },
        });

        const reply = await sendPreparedReply(
          desk.first.ports,
          conversation,
          await reviewed(desk.first, conversation, { withSignature: true }),
        );

        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
          from: `Hope Mission <office@${desk.domain}>`,
          to: ANSWERS,
          reply_to: `help@${desk.domain}`,
          subject: `Re: ${SUBJECT}`,
          headers: {
            "In-Reply-To": header,
            References: `${earlier} ${header}`,
          },
          tags: [{ name: "asym_record", value: "1" }],
        });
        expect(calls[0]?.text).toMatch(
          /^It did\. Thank you!\n\nAna\nDonor care/,
        );
        expect(calls[0]).not.toHaveProperty("cc");

        await expect(stateOf(reply.id)).resolves.toBe("sent");
        await expect(conversationOf(conversation)).resolves.toStrictEqual({
          ...before,
          message_count: 2,
        });
        await expect(
          rowOf(
            `SELECT status, actor_kind, actor_user_id, direction, kind, recipient_conversation_id
               FROM public.communication_events WHERE tenant_id = $1 AND direction = 'outbound'`,
            [desk.tenant],
          ),
        ).resolves.toStrictEqual({
          status: "sent",
          actor_kind: "staff",
          actor_user_id: desk.first.login,
          direction: "outbound",
          kind: "support_message",
          recipient_conversation_id: conversation,
        });
        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: null });
      });

      it("is queued until the mail service takes it", async () => {
        const { conversation, message, request } = await queued(desk);

        expect(message).toStrictEqual({
          id: `msg-reply-${request.draftId}`,
          conversationId: conversation,
        });
        await expect(
          rowOf(
            "SELECT delivery_state, direction, outbound_send_log_id FROM public.support_messages WHERE id = $1",
            [message.id],
          ),
        ).resolves.toStrictEqual({
          delivery_state: "queued",
          direction: "outbound",
          outbound_send_log_id: (await logOf(desk.tenant)).id,
        });
        expect(calls).toStrictEqual([]);

        await db.query(
          "UPDATE public.email_send_logs SET requested_at = requested_at - INTERVAL '1 hour' WHERE tenant_id = $1",
          [desk.tenant],
        );

        const run = await retryFrozenMail(worker, "support_reply", mail);

        expect(run.sent).toBeGreaterThanOrEqual(1);
        await expect(stateOf(message.id)).resolves.toBe("sent");
      });

      it("answers a repeat with the same reply and calls nobody", async () => {
        const { conversation, message, request } = await sent(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).resolves.toStrictEqual(message);
        expect(calls).toHaveLength(1);
      });

      it("hands a reply to the mail service on a repeat when nobody did before", async () => {
        const { conversation, message, request } = await queued(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).resolves.toStrictEqual(message);
        expect(calls).toHaveLength(1);
        await expect(stateOf(message.id)).resolves.toBe("sent");
      });

      it("refuses a repeat that was reviewed as another email", async () => {
        const { conversation, request } = await sent(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, {
            ...request,
            digest: OTHER_DIGEST,
          }),
        ).rejects.toMatchObject({ code: "draft_sent" });
        expect(calls).toHaveLength(1);
      });

      it("takes one of two emails when both were reviewed and arrive together", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const both = Promise.withResolvers<{ waiting: number }>();
        let waiting = 0;

        const together = async () => {
          waiting += 1;

          if (waiting === 2) {
            both.resolve({ waiting });
          }

          return await both.promise;
        };

        const requests: Record<string, Json>[] = [
          {},
          { p_reviewed_sha256: OTHER_DIGEST },
        ];

        const outcomes = await Promise.allSettled(
          requests.map((asked) =>
            sendPreparedReply(
              beforeTaking(desk.first, together, asked),
              conversation,
              request,
            ),
          ),
        );

        expect(
          outcomes.filter(({ status }) => status === "rejected"),
        ).toMatchObject([{ reason: { code: "draft_sent" } }]);
        expect(calls).toHaveLength(1);
      });

      it("takes a draft once when two clicks arrive together", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        const answers = await Promise.all(
          [1, 2, 3].map(() =>
            sendPreparedReply(desk.first.ports, conversation, request),
          ),
        );

        expect(new Set(answers.map(({ id }) => id)).size).toBe(1);
        expect(calls).toHaveLength(1);
        await expect(
          countOf(
            "public.support_messages WHERE tenant_id = $1 AND direction = 'outbound'",
            [desk.tenant],
          ),
        ).resolves.toBe(1);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          message_count: 2,
        });
      });

      it("brings the answer to our reply back into the same conversation", async () => {
        const { conversation } = await sent(desk);
        const references = readText(calls[0]?.headers.References);

        await expect(
          receive(desk, { thread: references, subject: "Something else" }),
        ).resolves.toMatchObject({ conversation });
      });

      it("knows an answer that names nothing but our reply", async () => {
        const { conversation } = await sent(desk);
        await providerSays(desk, "email.sent", 0, OURS);

        await expect(
          receive(desk, { thread: OURS, subject: "Something else" }),
        ).resolves.toMatchObject({ conversation });
      });

      it("recovers a dispatched answer in the moved conversation once after losing the routing response", async () => {
        const { conversation, request, message } = await sent(desk);
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).resolves.toStrictEqual(message);
        await providerSays(desk, "email.sent", 0, OURS);
        await moveAway(desk);
        const { inbound } = await store(desk, { answersTo: null });

        const row = await rowOf(
          "SELECT resend_email_id FROM public.email_inbound_messages WHERE id = $1",
          [inbound],
        );

        const client = workerNow();

        const queuedAnswer = await dispatchInboundMessage(
          client,
          desk.tenant,
          inbound,
          readText(row.resend_email_id),
          async () => ({
            dispatched: true,
            eventIds: ["received"],
            error: null,
          }),
        );

        if (queuedAnswer.outcome !== "dispatched") {
          throw new Error("Expected the inbound answer to be dispatched");
        }

        const run = {
          tenantId: desk.tenant,
          inboundEmailRowId: inbound,
          dispatchRequestId: queuedAnswer.request.id,
        };

        await expect(
          retrieveInboundBody(
            client,
            {
              apiKey: API_KEY,
              fetchReceivedEmail: async () => ({
                success: true,
                data: {
                  headers: { "In-Reply-To": OURS },
                  reply_to: [ANSWERS],
                  text: "Thank you for checking.",
                },
              }),
              fetchAttachments: vi.fn(),
            },
            run,
          ),
        ).resolves.toMatchObject({ status: "available" });
        const transport = dispatchTransport(() => serviceClient(ADMIN_URL));

        const interrupted = createFakeSupabaseClient(async (input, init) => {
          const response = await transport(input, init);

          if (
            response.ok &&
            postgrestRequestUrl(input).pathname.endsWith(
              "/inbound_email_route_dispatch",
            )
          ) {
            return Response.json({ message: "lost response" }, { status: 502 });
          }

          return response;
        });

        await expect(routeReadyInboundEmail(interrupted, run)).rejects.toThrow(
          "inbound_route_to_support_hub_failed: lost response",
        );
        const recovered = await routeReadyInboundEmail(client, run);
        expect(recovered).toMatchObject({
          status: "already_routed",
          conversationId: conversation,
        });
        expect(recovered.messageId).toBeTypeOf("string");
        await expect(
          routeReadyInboundEmail(client, run),
        ).resolves.toMatchObject({
          status: "already_routed",
          conversationId: conversation,
          messageId: recovered.messageId,
        });
        await expect(shown(desk.first, conversation)).resolves.toMatchObject({
          messageId: recovered.messageId,
          to: ANSWERS,
        });
        await expect(
          countOf("public.support_messages WHERE inbound_email_id = $1", [
            inbound,
          ]),
        ).resolves.toBe(1);
        await expect(
          countOf(
            "public.support_audit_log WHERE verb = 'inbound_routing_settled' AND metadata ->> 'dispatchRequestId' = $1",
            [run.dispatchRequestId],
          ),
        ).resolves.toBe(1);
        expect(calls).toHaveLength(1);
      });

      it.each(["help", "helpdesk"])(
        "finds the conversation in the inbox it moved to when our %s address is answered",
        async (name) => {
          const { conversation } = await sent(desk);
          await providerSays(desk, "email.sent", 0, OURS);
          await moveAway(desk);

          await expect(
            arrive(desk, { thread: OURS, to: [`${name}@${desk.domain}`] }),
          ).resolves.toMatchObject({
            status: "routed",
            conversationId: conversation,
          });
        },
      );

      it.each([
        ["names it", workerNow],
        ["cannot name it yet", workerAhead],
      ])(
        "finds the inbox a conversation moved to by the writer's own email when the database %s",
        async (_when, connect) => {
          const { conversationId, header } = await arrive(desk);
          await moveAway(desk);

          await expect(
            arrive(desk, { thread: header }, connect),
          ).resolves.toMatchObject({ status: "routed", conversationId });
        },
      );

      it.each<[string, (other: string) => Incoming, Incoming?]>([
        ["at once", (other) => ({ thread: `${OURS} ${other}` })],
        [
          "and our reply came earlier in its thread",
          (other) => ({ thread: other, earlier: [OURS] }),
        ],
        [
          "by the one Message-ID that both hold",
          (other) => ({ thread: other }),
          { header: "<question-1@writer.example.test>" },
        ],
      ])(
        "starts a conversation of its own where it was sent when an answer names two, %s",
        async (_where, naming, first = {}) => {
          const { conversation } = await sent(desk, first);
          await providerSays(desk, "email.sent", 0, OURS);
          const other = await arrive(desk, first);
          await moveAway(desk);

          const answer = await arrive(desk, naming(other.header));

          expect(answer.status).toBe("routed");
          expect([conversation, other.conversationId]).not.toContain(
            answer.conversationId,
          );
          await expect(
            countOf(
              "public.support_conversations WHERE tenant_id = $1 AND inbox_id = $2",
              [desk.tenant, desk.inbox],
            ),
          ).resolves.toBe(1);
        },
      );

      it("never reads a private note", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          `INSERT INTO public.support_messages
             (tenant_id, id, conversation_id, type, direction, is_private, delivery_state, author, body, posted_at)
           VALUES ($1, 'note-' || $2, $2, 'note', 'outbound', true, 'stored', '{}',
             '{"text": "Secret note", "html": "<p>Secret note</p>"}', now())`,
          [desk.tenant, conversation],
        );

        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(JSON.stringify(calls)).not.toContain("Secret note");
        expect(calls).toHaveLength(1);
      });
    });

    describe("which message it answers", () => {
      const DAEMON = "mailer-daemon@writer.example.test";

      it("is the newest one that a person wrote", async () => {
        const { conversation, header, message } = await receive(desk);
        await receive(desk, { thread: header, kind: "automatic" });
        await receive(desk, {
          thread: header,
          kind: "delivery_report",
          from: DAEMON,
        });

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({
          target: { messageId: message, to: WRITER, problem: null },
        });
        await sendPreparedReply(
          desk.first.ports,
          conversation,
          await reviewed(desk.first, conversation),
        );

        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
          to: WRITER,
          headers: { "In-Reply-To": header },
        });
      });

      it.each(["automatic", "delivery_report"] as const)(
        "waits for a look when mail that is %s came after the review",
        async (kind) => {
          const { conversation, header } = await receive(desk);
          const request = await reviewed(desk.first, conversation);
          await receive(desk, { thread: header, kind });

          await expect(
            sendPreparedReply(desk.first.ports, conversation, request),
          ).rejects.toMatchObject({ code: "newer_message" });
          await leftNothing(desk);
        },
      );

      it("is an automatic one when nobody wrote", async () => {
        const { conversation, message } = await receive(desk, {
          kind: "automatic",
        });

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({
          target: { messageId: message, to: WRITER, problem: null },
        });
      });

      it("is never a delivery report", async () => {
        const { conversation } = await receive(desk, {
          kind: "delivery_report",
          from: DAEMON,
        });

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({
          target: {
            messageId: null,
            to: null,
            problem: { code: "no_email_to_answer" },
          },
        });
      });
    });

    it("says nothing about replies while the switch is off", async () => {
      const { conversation } = await receive(desk);

      const off: ReplyMailPorts = {
        ...desk.first.ports,
        isEnabled: () => false,
      };

      await expect(readReplyDesk(off, conversation)).resolves.toStrictEqual({
        enabled: false,
      });

      const request = await reviewed(desk.first, conversation);

      await expect(
        sendPreparedReply(off, conversation, request),
      ).rejects.toMatchObject({ code: "sending_off" });
      await leftNothing(desk);
    });
  },
);
