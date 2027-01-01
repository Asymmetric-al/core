import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { readRowId } from "../../../fixtures/pg-results";
import {
  codeIn,
  newMailbox,
  useReplyDestinationHomes,
} from "./reply-destination-harness";
import type { Arrival, Home, SentMail } from "./reply-destination-harness";
import { ADMIN_URL } from "./wp8b-3-p3-harness";

const SUBJECT = "Confirm that you can read this mailbox";
const WRITER = "Jane Doe <jane@outside.example.test>";
const QUESTION = "I didn’t ask for this. What is it?";
const HIDDEN = "[code removed]";

const newHeader = () => `<${randomUUID()}@mail.example.test>`;

const quoted = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

const hyphens = (text: string, mark: string) =>
  text.replaceAll(/(?<=[0-9A-Z]{4})-(?=[0-9A-Z]{4})/g, mark);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 what comes into Asym after a mail that checks an address",
  { timeout: 120_000 },
  () => {
    const homes = useReplyDestinationHomes("Copies");

    const {
      arrives,
      calls,
      codeFor,
      confirm,
      countOf,
      db,
      later,
      named,
      processes,
      rowOf,
      rowsOf,
    } = homes;

    async function mailed({ ada, tenant }: Home) {
      const { checkId } = await codeFor(ada, newMailbox());
      const mail = calls.at(-1);

      if (mail?.subject !== SUBJECT) {
        throw new Error("The mail with the code has another subject");
      }

      const mailId = readRowId(
        await rowOf(
          "SELECT id FROM public.email_send_logs WHERE tenant_id = $1",
          [tenant],
        ),
      );

      return { checkId, mail, mailId };
    }

    const sentAs = async (purpose: string, mailId: string) =>
      readRowId(
        await rowOf(
          `INSERT INTO public.email_send_logs
           SELECT (jsonb_populate_record(l, jsonb_build_object(
                    'id', $2::uuid, 'purpose', $3::text, 'source_kind', $3::text, 'source_id', $2::uuid,
                    'idempotency_key', $3::text || '/' || $2::text, 'resend_message_id', $2::text))).*
             FROM public.email_send_logs AS l WHERE l.id = $1
           RETURNING id`,
          [mailId, randomUUID(), purpose],
        ),
      );

    const letter = (
      { domain }: Home,
      change: Partial<Arrival> = {},
    ): Arrival => ({
      from: WRITER,
      to: `support@${domain}`,
      subject: `Fwd: ${SUBJECT}`,
      ...change,
    });

    const traces = async ({ ada, tenant }: Home, id: string) => ({
      staff: await ada.reads(
        "SELECT id FROM public.email_inbound_messages WHERE id = $1",
        [id],
      ),
      reviews: await countOf(
        "public.support_inbound_routing_reviews WHERE inbound_email_id = $1",
        [id],
      ),
      messages: await countOf("public.support_messages WHERE tenant_id = $1", [
        tenant,
      ]),
      conversations: await countOf(
        "public.support_conversations WHERE tenant_id = $1",
        [tenant],
      ),
      closed: (
        await rowsOf(
          "SELECT purpose FROM private.reply_check_copies WHERE inbound_email_id = $1",
          [id],
        )
      ).map(({ purpose }) => purpose),
    });

    const closedAs = (purpose: string) => ({
      staff: [],
      reviews: 0,
      messages: 0,
      conversations: 0,
      closed: [purpose],
    });

    const conversationWith = (id: string) => ({
      staff: [{ id }],
      reviews: 0,
      messages: 1,
      conversations: 1,
      closed: [],
    });

    const wordsOf = (id: string) =>
      rowOf(
        `SELECT subject, payload->>'subject' AS header, parsed_text AS text, parsed_html AS html
           FROM public.email_inbound_messages WHERE id = $1`,
        [id],
      );

    const everythingIn = async (tenant: string) =>
      JSON.stringify(
        await rowsOf(
          `SELECT to_jsonb(i) AS held FROM public.email_inbound_messages AS i WHERE i.tenant_id = $1
            UNION ALL
           SELECT to_jsonb(m) FROM public.support_messages AS m WHERE m.tenant_id = $1
            UNION ALL
           SELECT to_jsonb(c) FROM public.support_conversations AS c WHERE c.tenant_id = $1`,
          [tenant],
        ),
      );

    describe("that very mail is closed before anyone can read it", () => {
      it.each<[string, (mailId: string) => Promise<string>]>([
        ["reply_mailbox_check", async (mailId) => mailId],
        ["reply_route_check", (mailId) => sentAs("reply_route_check", mailId)],
        [
          "newsletter_reply_check",
          (mailId) => sentAs("newsletter_reply_check", mailId),
        ],
      ])("%s: nobody fetches its text", async (purpose, record) => {
        const home = homes.home();
        const { mail, mailId } = await mailed(home);
        const header = await named(await record(mailId));

        const copy = letter(home, {
          from: "relay@elsewhere.example.test",
          subject: "Anything",
          text: mail.text,
        });

        const arrival = await arrives(home.tenant, copy, header);

        await expect(
          processes(home.tenant, arrival, copy),
        ).resolves.toStrictEqual({ asked: [], status: "already_routed" });
        await expect(traces(home, arrival.id)).resolves.toStrictEqual(
          closedAs(purpose),
        );
        await expect(everythingIn(home.tenant)).resolves.not.toMatch(
          /relay@elsewhere|Anything|ASYM-/,
        );
      });

      it("when the mail service names it only after it came", async () => {
        const home = homes.home();
        const { mail, mailId } = await mailed(home);
        const sent = await sentAs("newsletter_reply_check", mailId);
        const copy = letter(home, { text: mail.text });
        const arrival = await arrives(home.tenant, copy, newHeader());
        await named(sent, arrival.header);

        await expect(
          processes(home.tenant, arrival, copy),
        ).resolves.toMatchObject({ status: "already_routed" });
        await expect(traces(home, arrival.id)).resolves.toStrictEqual(
          closedAs("newsletter_reply_check"),
        );
      });

      it("when the mail service names it only after its text was fetched", async () => {
        const home = homes.home();
        const { mail, mailId } = await mailed(home);
        const sent = await sentAs("newsletter_reply_check", mailId);
        const copy = letter(home, { text: mail.text });
        const arrival = await arrives(home.tenant, copy, newHeader());

        await expect(
          processes(home.tenant, arrival, copy, async () => {
            await named(sent, arrival.header);
          }),
        ).resolves.toStrictEqual({
          asked: ["body", "attachments"],
          status: "already_routed",
        });
        await expect(traces(home, arrival.id)).resolves.toStrictEqual(
          closedAs("newsletter_reply_check"),
        );
      });

      it("but not once a conversation has it", async () => {
        const home = homes.home();
        const { mail, mailId } = await mailed(home);
        const copy = letter(home, { text: mail.text });
        const arrival = await arrives(home.tenant, copy, newHeader());
        await processes(home.tenant, arrival, copy);
        await named(mailId, arrival.header);

        await expect(traces(home, arrival.id)).resolves.toStrictEqual(
          conversationWith(arrival.id),
        );
      });

      it.each<
        [string, (home: Home, checkId: string, code: string) => Promise<void>]
      >([
        [
          "the code was used",
          async ({ ada }, checkId, code) => {
            await confirm(ada, checkId, code);
          },
        ],
        [
          "the code ran out",
          async ({ tenant }) => {
            await later(tenant, 60);
          },
        ],
        [
          "a newer code took its place",
          async ({ tenant }) => {
            await db.query(
              "UPDATE private.reply_mailbox_checks SET ended_at = now(), ended_reason = 'replaced' WHERE tenant_id = $1",
              [tenant],
            );
          },
        ],
      ])("when %s, every time it comes", async (_name, change) => {
        const home = homes.home();
        const { checkId, mail, mailId } = await mailed(home);
        const header = await named(mailId);
        await change(home, checkId, codeIn(mail));

        for (let time = 0; time < 2; time += 1) {
          const copy = letter(home, { text: mail.text });
          const arrival = await arrives(home.tenant, copy, header);
          await processes(home.tenant, arrival, copy);

          await expect(traces(home, arrival.id)).resolves.toStrictEqual(
            closedAs("reply_mailbox_check"),
          );
        }
      });

      it("in each organization for its own mail, also when two mails have one Message-ID", async () => {
        const home = homes.home();
        const away = await homes.newHome("Away");
        const here = await mailed(home);
        const there = await mailed(away);
        const header = await named(here.mailId);
        await named(
          await sentAs("newsletter_reply_check", there.mailId),
          header,
        );

        const copied = async (place: Home, { text }: SentMail) => {
          const copy = letter(place, { text });
          const arrival = await arrives(place.tenant, copy, header);
          await processes(place.tenant, arrival, copy);

          return await traces(place, arrival.id);
        };

        await expect(copied(home, here.mail)).resolves.toStrictEqual(
          closedAs("reply_mailbox_check"),
        );
        await expect(copied(away, there.mail)).resolves.toStrictEqual(
          closedAs("newsletter_reply_check"),
        );
      });

      it("and confirms nothing", async () => {
        const home = homes.home();
        const { mail, mailId } = await mailed(home);
        const header = await named(mailId);
        const copy = letter(home, { text: mail.text });
        const arrival = await arrives(home.tenant, copy, header);
        await processes(home.tenant, arrival, copy);

        await expect(homes.proofs(home.tenant)).resolves.toStrictEqual([]);
        await expect(
          rowsOf(
            "SELECT tries, matched_at, ended_at FROM private.reply_mailbox_checks WHERE tenant_id = $1",
            [home.tenant],
          ),
        ).resolves.toStrictEqual([
          { tries: 0, matched_at: null, ended_at: null },
        ]);
      });
    });

    describe("what a person wrote stays, without the code", () => {
      const answered = ({ text }: SentMail) => ({
        text: `${QUESTION}\n\n${quoted(text)}`,
      });

      const inHtml = ({ html }: SentMail) => ({
        html: `<p>${QUESTION}</p>${html}`,
      });

      it.each<
        [
          string,
          (mail: SentMail) => Partial<Arrival>,
          (mail: SentMail) => Partial<Arrival>,
        ]
      >([
        [
          "typed into a question",
          (mail) => ({ text: `My code is ${codeIn(mail)}. What do I do?` }),
          (mail) => ({ text: `My code is ${codeIn(mail)}. What do I do?` }),
        ],
        ["in the mail that an answer quotes", answered, answered],
        [
          "over two quoted lines",
          (mail) => ({
            text: answered(mail).text.replace(/(ASYM-\w{4}-)/, "$1\n> "),
          }),
          answered,
        ],
        [
          "with hyphens that do not break",
          (mail) => ({ text: hyphens(answered(mail).text, "\u2011") }),
          answered,
        ],
        [
          "with dashes",
          (mail) => ({ text: hyphens(answered(mail).text, "\u2013") }),
          answered,
        ],
        ["in HTML", inHtml, inHtml],
        [
          "in HTML with written-out hyphens",
          (mail) => ({ html: hyphens(inHtml(mail).html, "&#8209;") }),
          inHtml,
        ],
        [
          "in HTML with marks between the groups",
          (mail) => ({ html: hyphens(inHtml(mail).html, "</b>&shy;<b>") }),
          inHtml,
        ],
        [
          "in the subject",
          (mail) => ({ subject: `my code ${codeIn(mail)}`, text: QUESTION }),
          (mail) => ({ subject: `my code ${codeIn(mail)}`, text: QUESTION }),
        ],
      ])("%s", async (_name, wrote, said) => {
        const home = homes.home();
        const { mail } = await mailed(home);
        const code = codeIn(mail);
        const sent = letter(home, wrote(mail));
        const arrival = await arrives(home.tenant, sent);

        await expect(
          processes(home.tenant, arrival, sent),
        ).resolves.toMatchObject({ status: "routed" });
        await expect(traces(home, arrival.id)).resolves.toStrictEqual(
          conversationWith(arrival.id),
        );

        const { subject, text, html } = letter(home, said(mail));

        await expect(wordsOf(arrival.id)).resolves.toStrictEqual({
          subject: subject.replace(code, HIDDEN),
          header: subject.replace(code, HIDDEN),
          text: text?.replace(code, HIDDEN) ?? "",
          html: html?.replace(code, HIDDEN) ?? null,
        });
        await expect(everythingIn(home.tenant)).resolves.not.toContain(
          code.slice(5, 9),
        );
      });
    });

    it("the same Message-ID in another organization is another message there", async () => {
      const home = homes.home();
      const away = await homes.newHome("Away");
      const { mail, mailId } = await mailed(home);
      const { subject, text, html } = mail;
      const header = await named(mailId);
      const own = letter(home, { subject, text, html });
      const other = letter(away, { subject, text, html });
      const closed = await arrives(home.tenant, own, header);
      const kept = await arrives(away.tenant, other, header);
      await processes(home.tenant, closed, own);
      await processes(away.tenant, kept, other);

      await expect(traces(home, closed.id)).resolves.toStrictEqual(
        closedAs("reply_mailbox_check"),
      );
      await expect(traces(away, kept.id)).resolves.toStrictEqual(
        conversationWith(kept.id),
      );
      await expect(wordsOf(kept.id)).resolves.toStrictEqual({
        subject,
        header: subject,
        text: text.trim().replace(codeIn(mail), HIDDEN),
        html: html.trim().replace(codeIn(mail), HIDDEN),
      });
    });

    describe("anything else that a person sends stays as it is", () => {
      it.each<[string, (mail: SentMail) => Partial<Arrival>]>([
        [
          "an answer about our mail",
          () => ({ subject: `Re: ${SUBJECT}`, text: QUESTION }),
        ],
        [
          "our mail as an attachment",
          () => ({
            text: QUESTION,
            attachments: [
              { filename: "mail.eml", content_type: "message/rfc822" },
            ],
          }),
        ],
        [
          "our subject from the address that we send from",
          ({ from }) => ({ from, text: QUESTION }),
        ],
        [
          "a newsletter code in a mail that they forward",
          () => ({ text: `${QUESTION}\n\n> Your code is 482913.` }),
        ],
        [
          "a shorter number",
          () => ({ text: "My order is ASYM-1234-5678-9012." }),
        ],
        [
          "a text full of codes",
          (mail) => ({ text: `${codeIn(mail)} `.repeat(1001).trim() }),
        ],
        [
          "our name between dashes",
          () => ({
            text: "Asym - four five five - is great - truly good - yes sir",
          }),
        ],
      ])("%s", async (_name, wrote) => {
        const home = homes.home();
        const { mail, mailId } = await mailed(home);
        await named(mailId);
        const sent = letter(home, wrote(mail));
        const arrival = await arrives(home.tenant, sent);

        await expect(
          processes(home.tenant, arrival, sent),
        ).resolves.toStrictEqual({
          asked: ["body", "attachments"],
          status: "routed",
        });
        await expect(traces(home, arrival.id)).resolves.toStrictEqual(
          conversationWith(arrival.id),
        );
        await expect(wordsOf(arrival.id)).resolves.toStrictEqual({
          subject: sent.subject,
          header: sent.subject,
          text: sent.text,
          html: null,
        });
      });
    });
  },
);
