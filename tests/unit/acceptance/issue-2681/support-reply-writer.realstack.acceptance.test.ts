import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { QueryResult } from "pg";
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  readReplyDesk,
  saveReplyDraft,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import type { ReplyMailPorts } from "../../../../packages/api/src/admin/support-hub/reply-mail";
import { readRow, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";
import { WRITER, words } from "./support-reply-fixture";
import type { Desk } from "./support-reply-fixture";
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
      blockedBy,
      holding,
      worker,
      deliver,
      person,
      newDesk,
      receive,
      shown,
      draft,
      reviewed,
      beforeTaking,
      queued,
      receiptOf,
      stateOf,
      conversationOf,
      logOf,
      recordOf,
      leftNothing,
      protect,
      routeOf,
      openDesk,
    } = supportReplyStack();

    let desk: Desk;

    beforeEach(async () => {
      desk = await openDesk();
    });

    describe("who may write", () => {
      it("keeps a draft from everyone but its writer", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await expect(
          readReplyDesk(desk.second.ports, conversation),
        ).resolves.toMatchObject({ draft: null });
        await expect(
          sendPreparedReply(desk.second.ports, conversation, request),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await expect(
          draft(desk.second, conversation, { draftId: request.draftId }),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await leftNothing(desk);
      });

      it("leaves the draft with its writer when the conversation goes to a colleague", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          "UPDATE public.support_conversations SET assignee_agent_id = $2 WHERE id = $1",
          [conversation, desk.second.agent],
        );

        await expect(
          readReplyDesk(desk.second.ports, conversation),
        ).resolves.toMatchObject({ draft: null });
        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(calls).toHaveLength(1);
        await expect(conversationOf(conversation)).resolves.toMatchObject({
          assignee_agent_id: desk.second.agent,
        });
        await expect(
          sendPreparedReply(desk.second.ports, conversation, request),
        ).rejects.toMatchObject({ code: "draft_sent" });
        expect(calls).toHaveLength(1);
      });

      it("keeps organizations apart", async () => {
        const other = await newDesk("ReplyB");
        const { conversation, inbound } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const { fingerprint } = await shown(desk.first, conversation);

        const input = {
          draftId: randomUUID(),
          revision: 0,
          answersMessageId: null,
          messagesSeen: 0,
          fingerprint,
          to: null,
          body: words("Hello"),
          withSignature: false,
        };

        const strangers: [ReplyMailPorts, string][] = [
          [other.first.ports, "P0002"],
          [{ ...other.first.ports, tenantId: desk.tenant }, "42501"],
        ];

        for (const [ports, code] of strangers) {
          for (const attempt of [
            () => readReplyDesk(ports, conversation),
            () => saveReplyDraft(ports, conversation, input),
            () => sendPreparedReply(ports, conversation, request),
          ]) {
            await expect(attempt()).rejects.toMatchObject({ code });
          }
        }

        await expect(
          worker.rpc("inbound_email_record_reply_to", {
            p_expected_tenant_id: other.tenant,
            p_inbound_email_id: inbound,
            p_reply_to: ["thief@example.test"],
          }),
        ).resolves.toMatchObject({ error: { code: "42501" } });
        await expect(
          worker.rpc("inbound_email_answered_inbox", {
            p_expected_tenant_id: other.tenant,
            p_inbound_email_id: inbound,
          }),
        ).resolves.toMatchObject({ error: { code: "42501" } });
        await leftNothing(desk);
      });

      it.each([
        ["staff who are not agents", { agent: false }],
        ["a worker", { role: "missionary", agent: false }],
        ["a donor", { role: "donor", agent: false }],
      ])("refuses %s", async (_who, kind) => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const { fingerprint } = await shown(desk.first, conversation);
        const outsider = await person(desk.tenant, "Cora", kind);

        await expect(
          sendPreparedReply(outsider.ports, conversation, request),
        ).rejects.toMatchObject({ code: "42501" });
        await expect(
          saveReplyDraft(outsider.ports, conversation, {
            draftId: randomUUID(),
            revision: 0,
            answersMessageId: null,
            messagesSeen: 0,
            fingerprint,
            to: null,
            body: words("Hello"),
            withSignature: false,
          }),
        ).rejects.toMatchObject({ code: "42501" });
        await leftNothing(desk);
      });

      it("refuses an agent who was switched off", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          "UPDATE public.support_agents SET is_active = false WHERE id = $1",
          [desk.first.agent],
        );

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "42501" });
        await leftNothing(desk);
      });

      it("refuses an agent who is switched off while the taking waits", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        await holding(async (holder, pid) => {
          const ports = beforeTaking(desk.first, () =>
            holder.query(
              "UPDATE public.support_agents SET is_active = false WHERE id = $1",
              [desk.first.agent],
            ),
          );

          const switchOff = async () => {
            await blockedBy(pid);
            await holder.query("COMMIT");
          };

          await expect(
            Promise.allSettled([
              sendPreparedReply(ports, conversation, request),
              switchOff(),
            ]),
          ).resolves.toMatchObject([
            { status: "rejected", reason: { code: "42501" } },
            { status: "fulfilled" },
          ]);
        });

        await leftNothing(desk);
      });

      it("lets its writer be switched off only after the reply is taken, and then sends nothing", async () => {
        const { conversation, message } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const changer = new Client({ connectionString: ADMIN_URL });
        await changer.connect();

        try {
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

            const switching = changer.query(
              "UPDATE public.support_agents SET is_active = false WHERE id = $1",
              [desk.first.agent],
            );

            await blockedBy(taking);
            await holder.query("ROLLBACK");
            await switching;
            switchedOff.resolve(undefined);
            const { id } = await sending;
            await expect(stateOf(id)).resolves.toBe("not_sent");
          });
        } finally {
          await changer.end();
        }

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "author_inactive",
        });
        expect(calls).toStrictEqual([]);
      });

      it.each(["authenticated", "service_role", "anon"])(
        "gives %s no way to the tables",
        async (role) => {
          for (const table of ["support_reply_drafts", "support_reply_sends"]) {
            await db.query("BEGIN");
            await db.query(`SET LOCAL ROLE ${role}`);
            await expect(
              db.query(`SELECT FROM private.${table}`),
            ).rejects.toMatchObject({ code: "42501" });
            await db.query("ROLLBACK");
          }
        },
      );
    });

    describe("who may still write when the mail service is called", () => {
      const suspend = (on: Client, status = "suspended") =>
        on.query("UPDATE public.tenants SET status = $2 WHERE id = $1", [
          desk.tenant,
          status,
        ]);

      const changes: [string, string, (on: Client) => Promise<QueryResult>][] =
        [
          ["the organization is suspended", "organization_inactive", suspend],
          [
            "the membership is revoked",
            "author_inactive",
            (on) =>
              on.query(
                "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
                [desk.first.assignment],
              ),
          ],
          [
            "the agent is switched off",
            "author_inactive",
            (on) =>
              on.query(
                "UPDATE public.support_agents SET is_active = false WHERE id = $1",
                [desk.first.agent],
              ),
          ],
          [
            "the public name changes",
            "profile_changed",
            (on) =>
              on.query(
                "UPDATE public.parties SET public_alias = 'Brother Mark' WHERE tenant_id = $1",
                [desk.tenant],
              ),
          ],
        ];

      it("sends nothing once the organization is suspended", async () => {
        await queued(desk);
        await suspend(db);
        await deliver(await recordOf());

        expect(calls).toStrictEqual([]);
        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "not_sent",
          error_code: "organization_inactive",
        });
      });

      it("still says that nobody knows when a call may have left before the suspension", async () => {
        await queued(desk);
        const record = await recordOf();
        vi.stubGlobal("fetch", async () => {
          throw new TypeError("fetch failed");
        });
        await deliver(record);
        await db.query(
          "UPDATE public.email_send_logs SET claimed_at = claimed_at - INTERVAL '11 minutes' WHERE tenant_id = $1",
          [desk.tenant],
        );
        await suspend(db);
        await deliver(record);

        await expect(logOf(desk.tenant)).resolves.toMatchObject({
          status: "unknown",
        });
      });

      it.each(changes)(
        "waits for the change and sends nothing when %s first",
        async (_name, code, change) => {
          await protect(desk);
          await queued(desk);
          const record = await recordOf();

          await holding(async (holder, pid) => {
            await change(holder);
            const delivering = deliver(record);
            await blockedBy(pid);
            await holder.query("COMMIT");
            await delivering;
          });

          expect(calls).toStrictEqual([]);
          await expect(logOf(desk.tenant)).resolves.toMatchObject({
            status: "not_sent",
            error_code: code,
          });
        },
      );

      it.each(changes)(
        "makes the change wait for a call that was allowed before %s",
        async (_name, _code, change) => {
          await protect(desk);
          await queued(desk);
          const record = await recordOf();
          const changer = new Client({ connectionString: ADMIN_URL });
          await changer.connect();

          try {
            await holding(async (holder, pid) => {
              await holder.query(
                "SELECT id FROM public.email_send_logs WHERE id = $1 FOR UPDATE",
                [record.recordId],
              );
              const delivering = deliver(record);
              const claiming = await blockedBy(pid);
              const changing = change(changer);
              await blockedBy(claiming);
              await holder.query("ROLLBACK");
              await delivering;
              await changing;
            });
          } finally {
            await changer.end();
          }

          expect(calls).toHaveLength(1);
        },
      );
    });

    describe("through the route", () => {
      it("takes a reply from the first word to the mail service", async () => {
        const { conversation, message } = await receive(desk);
        const ask = await routeOf(desk.first, desk.tenant);
        const draftId = randomUUID();

        const opened = await ask("GET", conversation);

        expect(opened).toMatchObject({
          status: 200,
          body: { enabled: true, target: { to: WRITER, messageId: message } },
        });

        const saved = await ask("PATCH", conversation, {
          draftId,
          revision: 0,
          answersMessageId: message,
          messagesSeen: 1,
          fingerprint: readText(readRow(opened.body.target).fingerprint),
          to: WRITER,
          body: words("It did, {{donor.name}}."),
          withSignature: false,
        });

        expect(saved).toMatchObject({
          status: 200,
          body: { review: { ready: true, hasFields: true } },
        });

        const { digest } = readRow(saved.body.review);

        const request = {
          draftId,
          revision: 1,
          digest: readText(digest),
          to: WRITER,
        };

        const taken = await ask("POST", conversation, request);

        expect(taken).toStrictEqual(receiptOf(conversation, request));
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ to: WRITER });
        expect(calls[0]?.text).toContain("It did, Jane.");
        await expect(stateOf(`msg-reply-${draftId}`)).resolves.toBe("sent");

        await expect(ask("POST", conversation, request)).resolves.toStrictEqual(
          taken,
        );
        expect(calls).toHaveLength(1);
        await expect(ask("GET", conversation)).resolves.toMatchObject({
          body: { draft: null },
        });
      });

      it("says no more than that the reply was taken when its writer loses their place meanwhile", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const ask = await routeOf(desk.first, desk.tenant);
        const answer = Promise.withResolvers<Response>();
        steps.push(answer.promise);

        const asking = ask("POST", conversation, request);
        await callBegun();
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [desk.first.assignment],
        );
        answer.resolve(accepted());

        await expect(asking).resolves.toStrictEqual(
          receiptOf(conversation, request),
        );
      });

      it("answers a stranger's draft and an unknown conversation without a word about them", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        const ask = await routeOf(desk.second, desk.tenant);

        await expect(ask("POST", conversation, request)).resolves.toMatchObject(
          { status: 409, body: { code: "draft_changed" } },
        );
        await expect(ask("GET", randomUUID())).resolves.toMatchObject({
          status: 404,
        });
        expect(calls).toStrictEqual([]);
      });
    });
  },
);
