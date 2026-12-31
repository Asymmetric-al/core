import { randomUUID } from "node:crypto";
import {
  sealedCareIntakeSchema,
  sealedCareIntakesSchema,
} from "@asym/database/sealed-care";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  saveReplyDraft,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import { retryFrozenMail } from "../../../../packages/api/src/email/frozen-mail-schedule";
import { readRowId, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";
import { WRITER, ANSWERS, SUBJECT, OURS, words } from "./support-reply-fixture";
import type { Person, Desk } from "./support-reply-fixture";
import { supportReplyStack } from "./support-reply-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1743 one prepared Support reply",
  { timeout: 120_000 },
  () => {
    const {
      db,
      steps,
      calls,
      accepted,
      callBegun,
      rowOf,
      countOf,
      blockedBy,
      holding,
      worker,
      mail,
      deliver,
      person,
      newDesk,
      receive,
      shown,
      draft,
      reviewed,
      queueOnly,
      sent,
      queued,
      receiptOf,
      stateOf,
      logOf,
      recordOf,
      providerSays,
      routeOf,
      openDesk,
    } = supportReplyStack();

    let desk: Desk;

    beforeEach(async () => {
      desk = await openDesk();
    });

    describe("handing the conversation to Member Care", () => {
      const WORDS = "Quokka sends you a hug";
      const UNSENT = "Numbat would add this";
      let carer: Person;

      const transfer = async (conversation: string) =>
        await desk.first.ports.session.rpc("transfer_support_conversation", {
          p_conversation_id: conversation,
        });

      async function handOver(conversation: string) {
        await expect(transfer(conversation)).resolves.toMatchObject({
          error: null,
          data: { transferred: true },
        });
      }

      async function sealed() {
        const list = await carer.ports.session.rpc("sealed_care_intakes", {
          p_closed: false,
          p_before: null,
          p_before_id: null,
        });

        const { items } = sealedCareIntakesSchema.parse(list.data);
        expect(items).toHaveLength(1);

        const intake = await carer.ports.session.rpc("sealed_care_intake", {
          p_intake_id: readText(items[0]?.id),
          p_before_no: null,
        });

        return sealedCareIntakeSchema.parse(intake.data).messages;
      }

      const replyReached = async () =>
        (await sealed()).find(({ kind }) => kind === "reply")?.was_sent;

      const age = () =>
        db.query(
          "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
          [desk.tenant],
        );

      beforeEach(async () => {
        carer = await person(desk.tenant, "Cam", {
          staffRole: "member_care",
          agent: false,
        });

        const { error } = await carer.ports.session.rpc(
          "set_sealed_care_receiver",
          { p_user_id: carer.login, p_receives: true },
        );

        if (error) {
          throw new Error(error.message);
        }
      });

      it("ends a reply that waits, and leaves none of it outside the sealed copy", async () => {
        const { conversation, inbound } = await queued(
          desk,
          { answersTo: [ANSWERS] },
          WORDS,
        );

        await draft(desk.second, conversation, { text: UNSENT });
        await handOver(conversation);

        await expect(
          worker.rpc("inbound_email_record_reply_to", {
            p_expected_tenant_id: desk.tenant,
            p_inbound_email_id: inbound,
            p_reply_to: [ANSWERS],
          }),
        ).resolves.toMatchObject({ error: null, data: { updated: false } });
        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "conversation_transferred",
          resend_message_id: null,
        });
        await deliver(await recordOf());
        await retryFrozenMail(worker, "support_reply", mail);
        expect(calls).toStrictEqual([]);

        await expect(
          rowOf(
            "SELECT sealed, calls, purged_at IS NOT NULL AS purged FROM private.mail_frozen_messages WHERE tenant_id = $1",
            [desk.tenant],
          ),
        ).resolves.toStrictEqual({ sealed: null, calls: 0, purged: true });

        for (const table of [
          "public.support_conversations",
          "public.support_messages",
          "public.support_audit_log",
          "public.communication_events",
          "private.support_reply_drafts",
          "private.support_reply_sends",
        ]) {
          await expect(
            countOf(`${table} WHERE tenant_id = $1`, [desk.tenant]),
            table,
          ).resolves.toBe(0);
        }

        for (const table of [
          "public.email_inbound_messages",
          "public.email_send_logs",
          "private.mail_frozen_messages",
        ]) {
          await expect(
            countOf(
              `${table} AS t WHERE t.tenant_id = $1 AND to_jsonb(t)::text ~ $2`,
              [
                desk.tenant,
                [WORDS, UNSENT, WRITER, ANSWERS, SUBJECT].join("|"),
              ],
            ),
            table,
          ).resolves.toBe(0);
        }

        await expect(sealed()).resolves.toMatchObject([
          { kind: "received", was_sent: null },
          { kind: "reply", was_sent: false, text: WORDS },
        ]);
        await expect(
          countOf(
            "private.sealed_care_intakes WHERE tenant_id = $1 AND support_record -> 'reply_drafts' @? '$[*].body' AND (support_record -> 'reply_drafts')::text ~ $2",
            [desk.tenant, UNSENT],
          ),
        ).resolves.toBe(1);
      });

      it.each<[string, () => Response, string, boolean]>([
        ["accepts it", accepted, "sent", true],
        [
          "refuses it",
          () =>
            Response.json(
              {
                name: "missing_required_field",
                message: "No",
                statusCode: 422,
              },
              { status: 422 },
            ),
          "unknown",
          false,
        ],
        [
          "returns an ambiguous validation error",
          () =>
            Response.json(
              { name: "validation_error", message: "No", statusCode: 422 },
              { status: 422 },
            ),
          "unknown",
          false,
        ],
        [
          "never answers",
          () => {
            throw new TypeError("fetch failed");
          },
          "unknown",
          false,
        ],
      ])(
        "says what became of a call that had begun when the provider %s, and calls no more",
        async (_name, answer, status, reached) => {
          const { conversation } = await queued(desk);
          const record = await recordOf();
          const begun = Promise.withResolvers<undefined>();
          const answered = Promise.withResolvers<undefined>();
          let called = 0;

          vi.stubGlobal("fetch", async () => {
            called += 1;
            begun.resolve(undefined);
            await answered.promise;

            return answer();
          });
          const sending = deliver(record);
          await begun.promise;
          await handOver(conversation);
          await expect(logOf(desk.tenant)).resolves.toMatchObject({
            status: "unknown",
          });
          await expect(
            countOf(
              "private.mail_frozen_messages WHERE tenant_id = $1 AND sealed IS NOT NULL",
              [desk.tenant],
            ),
          ).resolves.toBe(0);
          await expect(replyReached()).resolves.toBe(false);

          answered.resolve(undefined);
          await sending;
          await expect(logOf(desk.tenant)).resolves.toMatchObject({ status });
          await expect(replyReached()).resolves.toBe(reached);

          await age();
          await deliver(record);
          await retryFrozenMail(worker, "support_reply", mail);
          expect(called).toBe(1);
        },
      );

      it("says no more than that the reply was taken to whoever still waits for the mail service", async () => {
        const { conversation } = await receive(desk, { answersTo: [ANSWERS] });

        const request = await reviewed(desk.first, conversation, {
          text: WORDS,
        });

        const ask = await routeOf(desk.first, desk.tenant);
        const answer = Promise.withResolvers<Response>();
        steps.push(answer.promise);

        const asking = ask("POST", conversation, request);
        await callBegun();
        await handOver(conversation);
        answer.resolve(accepted());

        await expect(asking).resolves.toStrictEqual(
          receiptOf(conversation, request),
        );
        await expect(ask("POST", conversation, request)).resolves.toMatchObject(
          { status: 404 },
        );
        await expect(replyReached()).resolves.toBe(true);
      });

      it("ends the replies of the entered organization only", async () => {
        const other = await newDesk("ReplyB");
        const { conversation } = await queued(desk);
        await db.query("BEGIN");

        try {
          await db.query("SET LOCAL ROLE tenant_guard");
          await db.query("SELECT tenant_guard.enter($1)", [other.tenant]);
          await expect(
            db.query("SELECT private.end_replies_before_handover($1, $2)", [
              desk.tenant,
              conversation,
            ]),
          ).rejects.toMatchObject({ code: "42501" });
        } finally {
          await db.query("ROLLBACK");
        }

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "pending",
        });
      });

      type Report = [type: string, minute: number];

      const delivered: Report = ["email.delivered", 1];
      const failed: Report = ["email.failed", 2];
      const bounced: Report = ["email.bounced", 3];
      const opened: Report = ["email.opened", 3];

      it.each<[string, Report[], string, Report[], boolean]>([
        ["was delivered", [delivered], "delivered", [], true],
        [
          "failed before it was delivered",
          [
            ["email.failed", 1],
            ["email.delivered", 2],
          ],
          "delivered",
          [],
          true,
        ],
        [
          "was delivered then reported failed before handover",
          [delivered, failed],
          "delivered",
          [],
          true,
        ],
        [
          "was delivered before handover and reported failed afterwards",
          [delivered],
          "delivered",
          [failed],
          true,
        ],
        [
          "was delivered then reported failed after handover",
          [],
          "sent",
          [delivered, failed],
          true,
        ],
        [
          "had both reports arrive out of order before handover",
          [failed, delivered],
          "delivered",
          [],
          true,
        ],
        [
          "had its earlier delivery reported after handover",
          [failed],
          "failed",
          [delivered],
          true,
        ],
        [
          "had both reports arrive out of order after handover",
          [],
          "sent",
          [failed, delivered],
          true,
        ],
        [
          "had three conflicting reports before handover",
          [delivered, failed, bounced],
          "delivered",
          [],
          true,
        ],
        [
          "already had a delivery conflict when handed over",
          [delivered, failed],
          "delivered",
          [bounced],
          true,
        ],
        [
          "had its first conflict after handover",
          [delivered],
          "delivered",
          [failed, bounced],
          true,
        ],
        ["failed after handover", [], "sent", [failed], false],
        ["was opened after a failure", [failed], "failed", [opened], false],
        ["is delayed", [["email.delivery_delayed", 1]], "delayed", [], true],
        ["came back before", [bounced], "bounced", [], false],
        ["came back afterwards", [], "sent", [bounced], false],
        [
          "came back after delivery",
          [delivered],
          "delivered",
          [bounced],
          false,
        ],
        ["was reported as spam", [], "sent", [["email.complained", 1]], true],
      ])(
        "tells Member Care about a sent reply that %s",
        async (_name, before, liveState, after, reached) => {
          const { conversation, message } = await sent(desk);

          for (const [type, minute] of before) {
            await providerSays(desk, type, minute);
          }

          await expect(stateOf(message.id)).resolves.toBe(liveState);
          await handOver(conversation);

          for (const [type, minute] of after) {
            await providerSays(desk, type, minute);
          }

          await expect(replyReached()).resolves.toBe(reached);
        },
      );

      it("waits for what the provider is just reporting, and neither blocks the other", async () => {
        const { conversation } = await sent(desk);
        const { id, resend_message_id: message } = await logOf(desk.tenant);
        await db.query(
          "UPDATE public.support_conversations SET status = 'resolved', resolved_at = now() WHERE id = $1",
          [conversation],
        );

        await holding(async (holder, pid) => {
          await holder.query(
            "SELECT id FROM public.email_send_logs WHERE id = $1 FOR UPDATE",
            [id],
          );
          await holder.query(
            "SELECT id FROM public.communication_events WHERE email_send_log_id = $1 FOR NO KEY UPDATE",
            [id],
          );
          const handing = handOver(conversation);
          await blockedBy(pid);
          await holder.query("SELECT public.mail_delivery_apply_event($1)", [
            {
              event_id: randomUUID(),
              type: "email.bounced",
              message_id: message,
              occurred_at: new Date().toISOString(),
              recipients: [],
            },
          ]);
          await holder.query("COMMIT");
          await handing;
        });

        await expect(replyReached()).resolves.toBe(false);
      });

      it("also ends a reply that is being taken at the same moment", async () => {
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
          const handing = handOver(conversation);
          await blockedBy(taking);
          await holder.query("ROLLBACK");
          await expect(sending).resolves.toMatchObject({
            conversationId: conversation,
          });
          await handing;
        });

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "conversation_transferred",
        });
        await expect(replyReached()).resolves.toBe(false);
      });

      it("leaves the answer to an ordinary reply in Support", async () => {
        const other = await receive(desk, { subject: "Something private" });
        await handOver(other.conversation);

        const { conversation } = await sent(desk);
        await providerSays(desk, "email.sent", 0, OURS);
        const earlier = readText(calls[0]?.headers.References);

        await expect(
          receive(desk, { kind: "human", thread: `${earlier} ${OURS}` }),
        ).resolves.toMatchObject({ conversation });
        await expect(sealed()).resolves.toHaveLength(1);
      });

      it.each(["before", "after"])(
        "keeps an answer from another address with the sealed copy when our reply is reported %s the handover",
        async (moment) => {
          const { conversation } = await sent(desk);
          const report = () => providerSays(desk, "email.delivered", 1, OURS);

          if (moment === "before") {
            await report();
          }

          await handOver(conversation);

          if (moment === "after") {
            await report();
          }

          await expect(
            receive(desk, {
              kind: "human",
              from: "john@writer.example.test",
              thread: OURS,
              subject: "Something else",
            }),
          ).resolves.toMatchObject({ conversation: "withdrawn" });
          await expect(sealed()).resolves.toMatchObject([
            { kind: "received" },
            { kind: "reply" },
            { kind: "received" },
          ]);
        },
      );

      it.each<[string, (intake: string) => Promise<object | undefined>]>([
        ["while Member Care works on it", async () => undefined],
        [
          "after Member Care closed it",
          (intake) =>
            db.query(
              "UPDATE private.sealed_care_intakes SET closed_at = now(), closed_by = $2 WHERE id = $1",
              [intake, carer.login],
            ),
        ],
      ])(
        "keeps an answer from where we wrote with Member Care %s, when nobody reported our reply yet",
        async (_when, change) => {
          const { conversation } = await sent(desk, { answersTo: [ANSWERS] });
          await handOver(conversation);

          await change(
            readRowId(
              await rowOf(
                "SELECT id FROM private.sealed_care_intakes WHERE tenant_id = $1",
                [desk.tenant],
              ),
            ),
          );

          await expect(
            receive(desk, {
              kind: "human",
              from: `Jane <${ANSWERS.toUpperCase()}>`,
              thread: OURS,
              subject: "Something else",
            }),
          ).resolves.toMatchObject({ conversation: "withdrawn" });
          await expect(
            countOf("public.support_conversations WHERE tenant_id = $1", [
              desk.tenant,
            ]),
          ).resolves.toBe(0);
          await expect(
            countOf(
              "public.email_inbound_messages AS m WHERE m.tenant_id = $1 AND to_jsonb(m)::text ~* $2",
              [desk.tenant, ANSWERS],
            ),
          ).resolves.toBe(0);
        },
      );

      it("leaves mail with Support from an address our reply never reached", async () => {
        const { conversation } = await queued(desk, { answersTo: [ANSWERS] });
        await handOver(conversation);

        const later = await receive(desk, {
          kind: "human",
          from: ANSWERS,
          thread: OURS,
          subject: "Something else",
        });

        expect(later.conversation).toMatch(/^conv-/u);
      });

      it("takes no draft and no reply for a conversation that has left", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const { fingerprint } = await shown(desk.second, conversation);
        await handOver(conversation);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "P0002" });
        await expect(
          saveReplyDraft(desk.second.ports, conversation, {
            draftId: randomUUID(),
            revision: 0,
            answersMessageId: null,
            messagesSeen: 1,
            fingerprint,
            to: null,
            body: words(WORDS),
            withSignature: false,
          }),
        ).rejects.toMatchObject({ code: "P0002" });
        expect(calls).toStrictEqual([]);
      });
    });
  },
);
