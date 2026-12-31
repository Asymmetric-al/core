import { randomBytes, randomUUID } from "node:crypto";
import type { QueryResult } from "pg";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  readReplyDesk,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import { retryFrozenMail } from "../../../../packages/api/src/email/frozen-mail-schedule";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";
import { WRITER, ANSWERS, sentSchema } from "./support-reply-fixture";
import type { Person, Desk, Incoming } from "./support-reply-fixture";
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
      countOf,
      worker,
      mail,
      deliver,
      newDesk,
      receive,
      reviewed,
      sent,
      queued,
      stateOf,
      conversationOf,
      logOf,
      recordOf,
      leftNothing,
      protect,
      moveAway,
      providerSays,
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

    const suppress = (side: Desk, email: string) =>
      db.query(
        `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
         VALUES ($1, $2, 'bounce', 'resend_event')`,
        [side.tenant, email],
      );

    describe("where a reply may go", () => {
      it.each<[string, string | undefined, Incoming]>([
        ["its sender when it names none", undefined, { answersTo: [] }],
        [
          "nobody when nobody looked",
          "reply_address_unknown",
          { answersTo: null },
        ],
        [
          "nobody when it names two",
          "reply_address_unclear",
          { answersTo: [ANSWERS, WRITER] },
        ],
        [
          "nobody when one line names two",
          "reply_address_unclear",
          {
            answersTo: [
              "Jane <jane@home.example.test>, Office <office@home.example.test>",
            ],
          },
        ],
        [
          "nobody when its sender line names two",
          "reply_address_unclear",
          { from: "jane@home.example.test, Office <office@home.example.test>" },
        ],
        [
          "the one address beside a name that holds a comma and an address",
          undefined,
          { answersTo: [`"Doe, jane@old.example.test" <${ANSWERS}>`] },
        ],
        [
          "nobody when it cannot be read",
          "reply_address_unclear",
          { answersTo: ["not an address"] },
        ],
        [
          "nobody when the sender is not known",
          "reply_address_unclear",
          { from: "unknown@example.invalid" },
        ],
        [
          "nobody when it cannot be compared with the blocked addresses",
          "reply_address_unclear",
          { answersTo: ["\uFB01nance@home.example.test"] },
        ],
        [
          "nobody when its sender cannot be compared with them",
          "reply_address_unclear",
          { from: "Jane <\uFF21lice@writer.example.test>" },
        ],
      ])("answers %s", async (_what, code, incoming) => {
        const { conversation } = await receive(desk, incoming);

        await expect(problemOf(desk.first, conversation)).resolves.toBe(code);
      });

      it.each(["help", "helpdesk", "office"])(
        "never answers our own %s address",
        async (name) => {
          const { conversation } = await receive(desk, {
            answersTo: [`${name.toUpperCase()}@${desk.domain}`],
          });

          await expect(problemOf(desk.first, conversation)).resolves.toBe(
            "reply_address_ours",
          );
        },
      );

      it.each([
        [
          "an inbox gives for its answers",
          "UPDATE public.support_inboxes SET reply_to_address = 'Help <' || $2::text || '>' WHERE tenant_id = $1",
          "reply_address_ours",
        ],
        [
          "the organization gives for its answers",
          "UPDATE public.tenant_email_settings SET reply_to_email = $2::text WHERE tenant_id = $1",
          "reply_address_ours",
        ],
        [
          "a saved route brings here",
          `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id)
           SELECT tenant_id, 'alias', $2::text, id FROM public.support_inboxes WHERE tenant_id = $1`,
          "reply_address_ours",
        ],
        [
          "a route brought here before it was switched off",
          `INSERT INTO public.support_inbound_routes (tenant_id, scope, match_value, inbox_id, is_active)
           SELECT tenant_id, 'recipient', $2::text, id, false FROM public.support_inboxes WHERE tenant_id = $1`,
          undefined,
        ],
      ])("knows an address that %s", async (_which, sql, code) => {
        const ours = `care@${desk.domain}`;
        await db.query(sql, [desk.tenant, ours]);

        const { conversation } = await receive(desk, {
          answersTo: [`Care <${ours.toUpperCase()}>`],
        });

        await expect(problemOf(desk.first, conversation)).resolves.toBe(code);
      });

      it("has no email to answer in a conversation without one", async () => {
        const conversation = `conv-${randomUUID()}`;
        await db.query(
          `INSERT INTO public.support_conversations (tenant_id, id, inbox_id, subject, external_contact_email)
           VALUES ($1, $2, $3, 'By phone', $4)`,
          [desk.tenant, conversation, desk.inbox, WRITER],
        );

        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "no_email_to_answer",
        );
      });

      it("needs a way back that is proved and belongs to one organization", async () => {
        const { conversation } = await receive(desk);
        const other = await newDesk("ReplyB");

        const settings = (sql: string, tenant: string, args: unknown[] = []) =>
          db.query(
            `UPDATE public.tenant_email_settings SET ${sql} WHERE tenant_id = $1`,
            [tenant, ...args],
          );

        await settings(
          "default_from_email = 'office@' || $2::text, inbound_domain_proven = $2",
          other.tenant,
          [desk.domain],
        );
        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "return_route_missing",
        );

        await settings("is_connected = false", other.tenant);
        await expect(
          problemOf(desk.first, conversation),
        ).resolves.toBeUndefined();

        const request = await reviewed(desk.first, conversation);
        await settings("inbound_domain_proven = NULL", desk.tenant);
        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "return_route_missing",
        );
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "return_route_missing" });
        await leftNothing(desk);
      });

      it("does not write to an address that is blocked", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await suppress(desk, WRITER);

        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "suppressed",
        );
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "suppressed" });
        await leftNothing(desk);
      });

      it("does not write to a donor who asked for no contact", async () => {
        const { conversation } = await receive(desk, {
          answersTo: [desk.email],
        });

        await db.query(
          "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
          [desk.donor],
        );

        await expect(problemOf(desk.first, conversation)).resolves.toBe(
          "do_not_contact",
        );
      });
    });

    describe("what became of it", () => {
      const resolve = (conversation: string) =>
        db.query(
          "UPDATE public.support_conversations SET status = 'resolved', resolved_at = now() WHERE id = $1",
          [conversation],
        );

      it("shows the provider's facts and opens a resolved conversation once", async () => {
        const { conversation, message } = await sent(desk);
        await resolve(conversation);

        await providerSays(desk, "email.delivered", 1);
        await expect(stateOf(message.id)).resolves.toBe("delivered");
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "resolved",
        });

        await providerSays(desk, "email.bounced", 2);
        await expect(stateOf(message.id)).resolves.toBe("bounced");
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "open",
          resolved_at: null,
        });
        await expect(
          countOf(
            "public.support_audit_log WHERE conversation_id = $1 AND verb = 'reply_reopened'",
            [conversation],
          ),
        ).resolves.toBe(1);
      });

      it.each([
        ["older failure is reported late", "email.delivered", "email.failed"],
        ["earlier failure was wrong", "email.failed", "email.delivered"],
      ])("says delivered when an %s", async (_name, first, second) => {
        const { message } = await sent(desk);

        for (const type of [first, second]) {
          await providerSays(desk, type, type === "email.failed" ? 1 : 2);
        }

        await expect(stateOf(message.id)).resolves.toBe("delivered");
      });

      it("opens a conversation again only the first time", async () => {
        const { conversation, message } = await sent(desk);

        await resolve(conversation);
        await providerSays(desk, "email.failed", 1);
        await expect(stateOf(message.id)).resolves.toBe("failed");
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "open",
        });
        await resolve(conversation);
        await providerSays(desk, "email.bounced", 2);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "resolved",
        });
      });

      it("may be on its way until the mail service answers", async () => {
        const { message } = await queued(desk);
        const answer = Promise.withResolvers<Response>();
        steps.push(answer.promise);

        const delivering = deliver(await recordOf());
        await callBegun();
        await expect(stateOf(message.id)).resolves.toBe("sending");

        answer.resolve(accepted());
        await delivering;
        await expect(stateOf(message.id)).resolves.toBe("sent");
      });

      it.each([
        ["failed", "missing_required_field"],
        ["unknown", "validation_error"],
      ])(
        "is %s when the mail service answers the first call with %s",
        async (state, name) => {
          steps.push(
            Response.json(
              { name, message: "No", statusCode: 422 },
              { status: 422 },
            ),
          );

          const { message } = await sent(desk);

          await expect(stateOf(message.id)).resolves.toBe(state);
          expect(calls).toHaveLength(1);
        },
      );

      describe("when the mail service does not take it at once", () => {
        const no =
          (statusCode: number, name: string, headers = {}) =>
          () =>
            Response.json(
              { name, message: "No", statusCode },
              { status: statusCode, headers },
            );

        const busy = no(500, "internal_server_error");
        const limit = no(429, "rate_limit_exceeded");

        const wait = () =>
          db.query(
            "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes', requested_at = requested_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
            [desk.tenant],
          );

        const nextRun = () => retryFrozenMail(worker, "support_reply", mail);

        async function replyMeeting(answers: (() => Response)[]) {
          const { message } = await queued(desk);
          let count = 0;

          vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
            const { from } = sentSchema.parse(
              await new Response(init?.body).json(),
            );

            if (!from.includes(desk.domain)) {
              return accepted();
            }

            count += 1;

            return (answers[count - 1] ?? accepted)();
          });

          return { calls: () => count, state: () => stateOf(message.id) };
        }

        it.each<[string, number, string, (() => Response)[]]>([
          ["failed", 1, "a limit", [limit]],
          ["failed", 1, "a used-up quota", [no(429, "monthly_quota_exceeded")]],
          ["unknown", 2, "no answer, then a limit", [busy, limit]],
          ["unknown", 3, "no answer three times", [busy, busy, busy]],
          ["sent", 2, "no answer, then a yes", [busy, accepted]],
        ])(
          "ends as %s with %i of at most three calls after %s",
          async (ending, number, _name, answers) => {
            const reply = await replyMeeting(answers);
            await deliver(await recordOf());

            for (let run = 0; run < 4; run += 1) {
              await wait();
              await nextRun();
            }

            await expect(reply.state()).resolves.toBe(ending);
            expect(reply.calls()).toBe(number);
          },
        );

        it("waits at least as long as the mail service asks", async () => {
          const reply = await replyMeeting([
            no(500, "internal_server_error", { "Retry-After": "900" }),
          ]);

          await deliver(await recordOf());
          await nextRun();
          await wait();
          await nextRun();
          expect(reply.calls()).toBe(1);
          await expect(reply.state()).resolves.toBe("sending");

          await wait();
          await nextRun();
          expect(reply.calls()).toBe(2);
          await expect(reply.state()).resolves.toBe("sent");
        });

        it.each([
          [
            "key",
            "RESEND_ENCRYPTION_KEY",
            randomBytes(32).toString("base64url"),
          ],
          ["environment", "VERCEL_ENV", "preview"],
        ])(
          "waits for a worker of its own %s",
          async (_name, variable, other) => {
            const reply = await replyMeeting([]);
            const own = process.env[variable];
            await wait();
            vi.stubEnv(variable, other);

            try {
              await expect(nextRun()).resolves.toMatchObject({ listed: 0 });
            } finally {
              vi.stubEnv(variable, own);
            }

            expect(reply.calls()).toBe(0);
            await expect(reply.state()).resolves.toBe("queued");

            await nextRun();
            expect(reply.calls()).toBe(1);
            await expect(reply.state()).resolves.toBe("sent");
          },
        );
      });

      it("opens a resolved conversation when nobody can say whether it left", async () => {
        const { conversation, message } = await queued(desk);
        await resolve(conversation);
        vi.stubGlobal("fetch", async () => {
          throw new TypeError("fetch failed");
        });

        for (const state of ["sending", "sending", "unknown"]) {
          await deliver(await recordOf());
          await expect(stateOf(message.id)).resolves.toBe(state);
          await db.query(
            "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
            [desk.tenant],
          );
        }

        await expect(conversationOf(conversation)).resolves.toMatchObject({
          status: "open",
          resolved_at: null,
        });
      });

      it.each<[string, string, (side: Desk) => Promise<QueryResult>]>([
        ["suppressed", "suppressed", (side) => suppress(side, WRITER)],
        [
          "not_sent",
          "author_inactive",
          (side) =>
            db.query(
              "UPDATE public.support_agents SET is_active = false WHERE id = $1",
              [side.first.agent],
            ),
        ],
        [
          "not_sent",
          "author_inactive",
          (side) =>
            db.query(
              "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE user_id = $1",
              [side.first.login],
            ),
        ],
        [
          "not_sent",
          "return_route_missing",
          (side) =>
            db.query(
              "UPDATE public.tenant_email_settings SET inbound_domain_proven = NULL WHERE tenant_id = $1",
              [side.tenant],
            ),
        ],
        ["not_sent", "profile_changed", (side) => protect(side)],
        ["not_sent", "profile_changed", moveAway],
      ])(
        "ends as %s when the check before the call says %s",
        async (state, code, change) => {
          const { conversation, message } = await queued(desk);
          await resolve(conversation);
          await change(desk);
          await deliver(await recordOf());

          expect(calls).toStrictEqual([]);
          await expect(stateOf(message.id)).resolves.toBe(state);
          await expect(logOf(desk.tenant)).resolves.toMatchObject({
            status: state,
            error_code: code,
          });
          await expect(conversationOf(conversation)).resolves.toMatchObject({
            status: "open",
          });
        },
      );
    });
  },
);
