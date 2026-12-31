import { beforeEach, describe, expect, it, test, vi } from "vitest";
import { readRow, readText } from "../../../fixtures/pg-results";
import {
  readReplyDesk,
  saveReplyDraft,
  sendPreparedReply,
} from "../../../../packages/api/src/admin/support-hub/reply-mail";
import type { ReplyMailPorts } from "../../../../packages/api/src/admin/support-hub/reply-mail";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";
import { WRITER, ANSWERS, words } from "./support-reply-fixture";
import type { Desk } from "./support-reply-fixture";
import { supportReplyStack } from "./support-reply-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const STRANGER = "stranger@elsewhere.example.test";

describe.skipIf(!ADMIN_URL)(
  "AL-1743 one prepared Support reply",
  { timeout: 120_000 },
  () => {
    const {
      db,
      calls,
      rowOf,
      worker,
      receive,
      shown,
      draft,
      readyReview,
      reviewed,
      beforeTaking,
      sent,
      leftNothing,
      protect,
      moveAway,
      arrive,
      openDesk,
    } = supportReplyStack();

    let desk: Desk;

    beforeEach(async () => {
      desk = await openDesk();
    });

    describe("a writer who goes by another name in public", () => {
      it.each([
        ["their alias when restricted", "restricted", false, "Brother Paul"],
        ["their alias when not published", "standard", true, "Brother Paul"],
        ["the alias they go by in public", "standard", false, "Brother Paul"],
        ["no name when they have none in public", "standard", true, null],
      ])(
        "signs with %s, and never with an address",
        async (_name, level, unpublished, alias) => {
          const { conversation } = await receive(desk);

          const earlier = await reviewed(desk.first, conversation, {
            withSignature: true,
          });

          await protect(desk, level, unpublished, alias);

          await expect(
            sendPreparedReply(desk.first.ports, conversation, earlier),
          ).rejects.toMatchObject({ code: "review_changed" });

          const { id } = await sendPreparedReply(
            desk.first.ports,
            conversation,
            await reviewed(desk.first, conversation, {
              draftId: earlier.draftId,
              revision: earlier.revision,
              withSignature: true,
            }),
          );

          expect(calls).toHaveLength(1);
          expect(calls[0]?.text).toContain(
            alias
              ? "Thank you!\n\nBrother Paul\nDonor care"
              : "Thank you!\n\nDonor care",
          );
          expect(JSON.stringify(calls)).not.toMatch(/Ana|staff\.example/u);
          await expect(
            rowOf("SELECT author FROM public.support_messages WHERE id = $1", [
              id,
            ]),
          ).resolves.toMatchObject({
            author: {
              id: desk.first.agent,
              name: alias ?? "Name withheld",
              email: null,
              avatarUrl: null,
            },
          });
        },
      );

      it.each([
        ["restricted", false],
        ["standard", true],
      ])(
        "fills in their alias where the text names the agent (%s, not published: %s)",
        async (level, unpublished) => {
          await protect(desk, level, unpublished);
          const { conversation } = await receive(desk);

          const saved = await draft(desk.first, conversation, {
            text: "{{agent.name}} read your letter.",
          });

          const { digest, html, target } = readyReview(saved);

          const { id } = await sendPreparedReply(
            desk.first.ports,
            conversation,
            {
              draftId: saved.draft.id,
              revision: saved.draft.revision,
              digest,
              to: target.to,
            },
          );

          const stored = await rowOf(
            "SELECT body ->> 'text' AS text, body ->> 'html' AS html FROM public.support_messages WHERE id = $1",
            [id],
          );

          expect(calls).toHaveLength(1);

          for (const version of [
            html,
            calls[0]?.html,
            calls[0]?.text,
            stored.html,
            stored.text,
          ]) {
            expect(version).toContain("Brother Paul read your letter.");
          }

          expect(JSON.stringify([html, calls, stored])).not.toMatch(
            /Ana|staff\.example/u,
          );
        },
      );

      it("asks for other words where the text names an agent without a public name", async () => {
        await protect(desk, "standard", true, null);
        const { conversation } = await receive(desk);

        const { review } = await draft(desk.first, conversation, {
          text: "{{agent.name}} read your letter.",
        });

        expect(review).toMatchObject({
          ready: false,
          problem: { code: "field_empty" },
        });
        expect(JSON.stringify(review)).not.toMatch(/Ana|staff\.example/u);
      });

      it("signs like any agent when their pages may show who they are", async () => {
        const { conversation } = await receive(desk);
        await protect(desk, "sensitive", false, null);

        await sendPreparedReply(
          desk.first.ports,
          conversation,
          await reviewed(desk.first, conversation, { withSignature: true }),
        );

        expect(calls[0]?.text).toContain("Thank you!\n\nAna\nDonor care\nana-");
      });

      it("goes without a name when the directory holds none", async () => {
        await db.query(
          "UPDATE public.support_agents SET name = ' ' WHERE id = $1",
          [desk.first.agent],
        );
        const { message } = await sent(desk);

        await expect(
          rowOf("SELECT author FROM public.support_messages WHERE id = $1", [
            message.id,
          ]),
        ).resolves.toMatchObject({ author: { name: "Name withheld" } });
      });

      it("looks again when that happens just before the reply is taken", async () => {
        const { conversation } = await receive(desk);

        const request = await reviewed(desk.first, conversation, {
          withSignature: true,
        });

        await expect(
          sendPreparedReply(
            beforeTaking(desk.first, () => protect(desk)),
            conversation,
            request,
          ),
        ).rejects.toMatchObject({ code: "review_changed" });
        await leftNothing(desk);
      });
    });

    describe("what a person reviewed", () => {
      it("stops when a newer message arrived, and goes on after a new look", async () => {
        const { conversation, header } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await receive(desk, { thread: header });

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "newer_message" });
        await leftNothing(desk);

        const again = await reviewed(desk.first, conversation, {
          draftId: request.draftId,
          revision: request.revision,
        });

        await sendPreparedReply(desk.first.ports, conversation, again);

        expect(calls).toHaveLength(1);
      });

      it("stops the second of two colleagues, keeps their draft, and goes on after a new look", async () => {
        const { conversation } = await receive(desk);
        const text = "Ben would say this";
        const first = await reviewed(desk.first, conversation);
        const second = await reviewed(desk.second, conversation, { text });

        await sendPreparedReply(desk.first.ports, conversation, first);
        await expect(
          sendPreparedReply(desk.second.ports, conversation, second),
        ).rejects.toMatchObject({ code: "newer_message" });
        await expect(
          readReplyDesk(desk.second.ports, conversation),
        ).resolves.toMatchObject({
          draft: {
            id: second.draftId,
            revision: second.revision,
            body: words(text),
          },
        });
        expect(calls).toHaveLength(1);

        const again = await reviewed(desk.second, conversation, {
          draftId: second.draftId,
          revision: second.revision,
          text,
        });

        await sendPreparedReply(desk.second.ports, conversation, again);

        expect(calls).toHaveLength(2);
      });

      it("lets one through when two colleagues send at the same moment", async () => {
        const { conversation } = await receive(desk);
        const first = await reviewed(desk.first, conversation);
        const second = await reviewed(desk.second, conversation);

        const outcomes = await Promise.allSettled([
          sendPreparedReply(desk.first.ports, conversation, first),
          sendPreparedReply(desk.second.ports, conversation, second),
        ]);

        const refused = outcomes.filter(({ status }) => status === "rejected");

        expect(refused).toMatchObject([{ reason: { code: "newer_message" } }]);
        expect(calls).toHaveLength(1);
      });

      it("goes on after a colleague's unsent draft", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await db.query(
          `INSERT INTO public.support_messages
             (tenant_id, id, conversation_id, type, direction, is_private, delivery_state, author, body)
           VALUES ($1, 'draft-' || $2, $2, 'email', 'outbound', false, 'draft', '{}', '{"text": "Not yet"}')`,
          [desk.tenant, conversation],
        );

        await sendPreparedReply(desk.first.ports, conversation, request);

        expect(calls).toHaveLength(1);
      });

      it("stops when the email would look different", async () => {
        const { conversation } = await receive(desk);

        const request = await reviewed(desk.first, conversation, {
          withSignature: true,
        });

        await db.query(
          "UPDATE public.support_agents SET title = 'Accounts' WHERE id = $1",
          [desk.first.agent],
        );

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "review_changed" });
        await leftNothing(desk);
      });

      it("stops when the conversation moved to another inbox, and goes on after a new look", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);
        await moveAway(desk);

        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "review_changed" });
        await leftNothing(desk);

        const again = await reviewed(desk.first, conversation, {
          draftId: request.draftId,
          revision: request.revision,
        });

        await sendPreparedReply(desk.first.ports, conversation, again);

        expect(calls).toMatchObject([{ reply_to: `gifts@${desk.domain}` }]);
      });

      it.each<
        [string, (inbound: string) => Promise<object | undefined>, object]
      >([
        [
          "nothing changed",
          async () => undefined,
          { changed: false, target: { to: WRITER } },
        ],
        [
          "the message turned out to want its answers elsewhere",
          async (inbound) =>
            await worker.rpc("inbound_email_record_reply_to", {
              p_expected_tenant_id: desk.tenant,
              p_inbound_email_id: inbound,
              p_reply_to: [ANSWERS],
            }),
          { changed: true, target: { to: ANSWERS, from: WRITER } },
        ],
        [
          "the organization writes under another name",
          () =>
            db.query(
              "UPDATE public.tenant_email_settings SET default_from_name = 'Hope Mission West' WHERE tenant_id = $1",
              [desk.tenant],
            ),
          { changed: true, target: { senderName: "Hope Mission West" } },
        ],
        [
          "the conversation moved to another inbox",
          () => moveAway(desk),
          { changed: true, target: { to: WRITER } },
        ],
        [
          "the writer goes by another name in public",
          () => protect(desk),
          { changed: true, target: { to: WRITER } },
        ],
      ])(
        "says whether the email still goes the way it was shown when %s before the first save",
        async (_name, change, review) => {
          const { conversation, inbound } = await receive(desk);
          const { fingerprint } = await shown(desk.first, conversation);
          await change(inbound);

          const saved = await draft(desk.first, conversation, { fingerprint });
          const { digest, target } = readyReview(saved);

          expect(saved.review).toMatchObject(review);

          await sendPreparedReply(desk.first.ports, conversation, {
            draftId: saved.draft.id,
            revision: saved.draft.revision,
            digest,
            to: target.to,
          });

          expect(calls).toMatchObject([
            {
              from: `${target.senderName} <${target.senderEmail}>`,
              subject: target.subject,
              to: target.to,
            },
          ]);
        },
      );

      it("goes to nobody but the person whom its writer confirmed", async () => {
        const first = await arrive(desk);

        const { id: conversation } = readRow(
          await rowOf(
            "SELECT id FROM public.support_conversations WHERE tenant_id = $1",
            [desk.tenant],
          ),
        );

        const thread = readText(conversation);
        const before = await shown(desk.first, thread);

        expect(before.to).toBe(WRITER);

        await arrive(desk, {
          from: `Stranger <${STRANGER}>`,
          thread: first.header,
        });

        const saved = await draft(desk.first, thread, {
          text: "Private words for Jane",
          to: before.to,
        });

        const { changed, digest, target } = readyReview(saved);

        expect({ changed, to: target.to }).toEqual({
          changed: false,
          to: STRANGER,
        });

        const request = {
          draftId: saved.draft.id,
          revision: saved.draft.revision,
          digest,
        };

        await expect(
          sendPreparedReply(desk.first.ports, thread, {
            ...request,
            to: WRITER,
          }),
        ).rejects.toMatchObject({ code: "review_changed" });
        await leftNothing(desk);
        await expect(
          readReplyDesk(desk.first.ports, thread),
        ).resolves.toMatchObject({
          target: { to: STRANGER },
          draft: { id: saved.draft.id, to: WRITER },
        });

        await sendPreparedReply(desk.first.ports, thread, {
          ...request,
          to: STRANGER,
        });
        expect(calls).toMatchObject([{ to: STRANGER }]);
      });

      it("keeps the address its writer saw through every save", async () => {
        const { conversation } = await receive(desk);
        const saved = await draft(desk.first, conversation, { to: null });

        const later = {
          draftId: saved.draft.id,
          revision: saved.draft.revision,
        };

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: { to: null } });

        const again = await draft(desk.first, conversation, later);

        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: { to: WRITER } });
        await expect(
          saveReplyDraft(desk.first.ports, conversation, again.input),
        ).resolves.toMatchObject({ draft: { revision: 2 } });
        await expect(
          saveReplyDraft(desk.first.ports, conversation, {
            ...again.input,
            to: STRANGER,
          }),
        ).rejects.toMatchObject({ code: "draft_changed" });
      });

      it("stops when the draft was changed in another window", async () => {
        const { conversation } = await receive(desk);
        const request = await reviewed(desk.first, conversation);

        const later = {
          draftId: request.draftId,
          revision: request.revision,
          text: "Changed elsewhere",
        };

        const changed = await draft(desk.first, conversation, later);

        expect(changed.draft.revision).toBe(2);
        await expect(
          sendPreparedReply(desk.first.ports, conversation, request),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await expect(
          draft(desk.first, conversation, { ...later, text: "Older window" }),
        ).rejects.toMatchObject({ code: "draft_changed" });
        await expect(
          saveReplyDraft(desk.first.ports, conversation, changed.input),
        ).resolves.toMatchObject({ draft: { revision: 2 } });
        await leftNothing(desk);
      });

      it("does not bring a sent draft back", async () => {
        const { conversation, request } = await sent(desk);

        await expect(
          draft(desk.first, conversation, {
            draftId: request.draftId,
            revision: request.revision,
          }),
        ).rejects.toMatchObject({ code: "draft_sent" });
        await expect(
          sendPreparedReply(desk.first.ports, conversation, {
            ...request,
            revision: 7,
          }),
        ).rejects.toMatchObject({ code: "draft_sent" });
        expect(calls).toHaveLength(1);
      });

      it("keeps the draft when the email cannot be prepared for another reason", async () => {
        const warned = vi.spyOn(console, "warn").mockReturnValue();
        const { conversation } = await receive(desk);

        const ports: ReplyMailPorts = {
          ...desk.first.ports,
          readSender: async () => {
            throw new Error("no answer for ana@staff.example.test");
          },
        };

        await expect(
          draft({ ...desk.first, ports }, conversation),
        ).resolves.toMatchObject({
          draft: { revision: 1 },
          review: { ready: false, problem: { code: "review_unavailable" } },
        });
        expect(JSON.stringify(warned.mock.calls)).not.toContain("ana@");
        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: { revision: 1 } });
      });

      it("keeps an unready draft and says what is missing", async () => {
        const { conversation } = await receive(desk);
        const saved = await draft(desk.first, conversation, { text: " " });

        expect(saved.review).toMatchObject({
          ready: false,
          problem: { code: "body_missing" },
        });
        await expect(
          readReplyDesk(desk.first.ports, conversation),
        ).resolves.toMatchObject({ draft: { id: saved.draft.id } });
      });
    });
  },
);
