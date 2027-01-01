import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";

import type { ReplyRoute } from "../../../../packages/api/src/email/reply-destination-answers";
import { readText } from "../../../fixtures/pg-results";
import type { Arrival } from "./reply-destination-harness";
import { TEST_SUBJECT, useReplyRoutes } from "./reply-route-harness";
import type { Evidence, Route } from "./reply-route-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const DAY = 24 * 60;

const AUTOMATIC =
  "The last message looked automatic. Send one that you write yourself.";

const LATE = "The last message came after the test had ended.";

const NO_EVIDENCE =
  "A message came, but Asym couldn’t confirm which address it reached.";

const OTHER_SETUP =
  "The last message came over a different setup than the one you test.";

const EARLIER_TEST =
  "The last message belongs to an earlier test. Use the newest one.";

const ELSEWHERE = "The last message didn’t go to the address that you test.";

const partOf = ({ arrivedAt, problem }: ReplyRoute["reply"]) =>
  arrivedAt === null ? problem : "arrived";

const tomorrow = () => new Date(Date.now() + 25 * 60 * 60 * 1000);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 which messages count for the check of a route",
  { timeout: 120_000 },
  () => {
    const routes = useReplyRoutes("Match");

    const {
      changeSetup,
      checkOf,
      comes,
      db,
      mailOf,
      matchOf,
      named,
      newHome,
      newRoute,
      passes,
      readRoute,
      replies,
      rowOf,
      started,
      startRoute,
      writes,
    } = routes;

    const senderOf = ({ home: { domain } }: Route) =>
      `Hope Mission <office@${domain}>`;

    async function shown(route: Route) {
      const check = await readRoute(route);

      return (
        check && {
          newMessage: partOf(check.newMessage),
          reply: partOf(check.reply),
          otherSender: check.otherSenderAt !== null,
        }
      );
    }

    async function sentRoute() {
      const route = await newRoute();

      return { route, ...(await started(route)) };
    }

    async function unnamedRoute() {
      const route = await newRoute();
      const checkId = randomUUID();
      await startRoute(route, { requestId: checkId });

      return { route, checkId, mailId: await mailOf(route, checkId) };
    }

    const answers = (header: string): Partial<Arrival> => ({
      subject: `Re: ${TEST_SUBJECT}`,
      headers: { "In-Reply-To": header },
    });

    describe("a new message", () => {
      it.each<[string, (reference: string) => string]>([
        ["is the reference", (reference) => reference],
        [
          "is the reference in small letters",
          (reference) => ` ${reference.toLowerCase()} `,
        ],
        ["ends with a full stop", (reference) => `“${reference}”.`],
        [
          "has the mark of a mail system before it",
          (reference) => `[EXTERNAL] ${reference}`,
        ],
        [
          "has two such marks before it",
          (reference) => `*** Extern *** (Spam?) ${reference}`,
        ],
      ])("counts when its subject %s", async (_name, subject) => {
        const { route, reference } = await sentRoute();

        const { id, outcome } = await writes(route, subject(reference));

        expect(outcome).toBe("new_message: counted");
        await expect(checkOf(route)).resolves.toMatchObject({
          new_message_id: id,
          new_message_problem: null,
          reply_id: null,
        });
        await expect(shown(route)).resolves.toStrictEqual({
          newMessage: "arrived",
          reply: null,
          otherSender: false,
        });
      });

      it.each<[string, (route: Route) => Partial<Arrival>]>([
        [
          "with another letter case",
          ({ publicAddress }) => ({ to: publicAddress.toUpperCase() }),
        ],
        [
          "with a name before it",
          ({ publicAddress }) => ({ to: `"Help, please" <${publicAddress}>` }),
        ],
        [
          "as a copy",
          ({ publicAddress }) => ({
            to: "bo@outside.example.test",
            cc: ["eve@outside.example.test", publicAddress],
          }),
        ],
      ])("counts when it names the address %s", async (_name, message) => {
        const { route, reference } = await sentRoute();

        await expect(
          writes(route, reference, message(route)),
        ).resolves.toMatchObject({ outcome: "new_message: counted" });
      });

      it.each<(reference: string) => string>([
        (reference) => `Re: ${reference}`,
        (reference) => `[EXTERNAL] Fw: ${reference}`,
        (reference) => `The well in Kisumu ${reference}`,
      ])(
        "counts and still goes to the team when its subject says more",
        async (subject) => {
          const { route, reference } = await sentRoute();

          const { id, outcome } = await writes(route, subject(reference));

          expect(outcome).toBeNull();
          await expect(checkOf(route)).resolves.toMatchObject({
            new_message_id: id,
          });
        },
      );

      it.each<[string, (reference: string) => Partial<Arrival>]>([
        [
          "the reference is only in its text",
          (reference) => ({ subject: "Hello", text: `My test: ${reference}` }),
        ],
        ["a part of the reference is missing", () => ({ subject: "TEST-" })],
        ["the subject is empty", () => ({ subject: "" })],
      ])("is an ordinary message when %s", async (_name, message) => {
        const { route, reference } = await sentRoute();

        await expect(comes(route, message(reference))).resolves.toMatchObject({
          outcome: null,
        });
        await expect(shown(route)).resolves.toStrictEqual({
          newMessage: null,
          reply: null,
          otherSender: false,
        });
      });

      it("is an ordinary message from everybody else, and the person is told", async () => {
        const { route, reference } = await sentRoute();

        await expect(
          writes(route, reference, { from: "Bo <bo@outside.example.test>" }),
        ).resolves.toMatchObject({ outcome: null });
        await expect(shown(route)).resolves.toStrictEqual({
          newMessage: null,
          reply: null,
          otherSender: true,
        });
      });

      it.each<
        [string, string, string, Partial<Arrival>, Evidence | null | undefined]
      >([
        [
          "came in another way than through the receiving connection",
          "wrong_address",
          ELSEWHERE,
          {},
          null,
        ],
        [
          "came to another receiving address",
          "wrong_address",
          ELSEWHERE,
          {},
          { address: "in-another@in.example.test" },
        ],
        [
          "names another address",
          "wrong_address",
          ELSEWHERE,
          { to: "office@public.example.test" },
          undefined,
        ],
        [
          "has a sender without evidence",
          "no_evidence",
          NO_EVIDENCE,
          {},
          { reason: "source_unqualified" },
        ],
        [
          "came through no server that is known",
          "no_evidence",
          NO_EVIDENCE,
          {},
          { reason: "no_trusted_hop", address: null },
        ],
        [
          "came to several addresses at once",
          "no_evidence",
          NO_EVIDENCE,
          {},
          { reason: "several_addresses", address: null },
        ],
        [
          "came over an account that the organization connected since",
          "older_generation",
          OTHER_SETUP,
          {},
          { revision: 2 },
        ],
        [
          "came over the account that the organization had before",
          "older_generation",
          OTHER_SETUP,
          {},
          { reason: "connection_changed", address: null },
        ],
        [
          "came over another connection",
          "older_generation",
          OTHER_SETUP,
          {},
          { connection: randomUUID() },
        ],
        [
          "came after the test ran out",
          "late",
          LATE,
          {},
          { receivedAt: tomorrow() },
        ],
        [
          "is an absence note",
          "automatic",
          AUTOMATIC,
          { headers: { "Auto-Submitted": "auto-replied" } },
          undefined,
        ],
        [
          "is written by a machine",
          "automatic",
          AUTOMATIC,
          { headers: { "Auto-Submitted": "auto-generated" } },
          undefined,
        ],
      ])(
        "does not count when it %s",
        async (_name, outcome, problem, message, evidence) => {
          const { route, reference } = await sentRoute();

          await expect(
            writes(route, reference, message, evidence),
          ).resolves.toMatchObject({ outcome: `new_message: ${outcome}` });
          await expect(shown(route)).resolves.toStrictEqual({
            newMessage: problem,
            reply: null,
            otherSender: false,
          });

          await expect(writes(route, reference)).resolves.toMatchObject({
            outcome: "new_message: counted",
          });
          await expect(shown(route)).resolves.toMatchObject({
            newMessage: "arrived",
          });
        },
      );

      it("does not count for a setup that went on in the meantime", async () => {
        const { route, reference } = await sentRoute();
        await changeSetup(route, "generation = 2");

        await expect(writes(route, reference)).resolves.toMatchObject({
          outcome: "new_message: older_generation",
        });
        await expect(checkOf(route)).resolves.toMatchObject({
          new_message_id: null,
        });
      });

      it("counts once, and the first one stays", async () => {
        const { route, reference } = await sentRoute();
        const first = await writes(route, reference);

        await expect(writes(route, reference)).resolves.toMatchObject({
          outcome: "new_message: already_counted",
        });
        await expect(matchOf(route.home.tenant, first.id)).resolves.toBe(
          "new_message: counted",
        );
        await expect(checkOf(route)).resolves.toMatchObject({
          new_message_id: first.id,
          new_message_problem: null,
        });
      });

      it("counts once when two come together", async () => {
        const { route, reference } = await sentRoute();
        const { tenant } = route.home;

        const waiting = [
          await writes(route, reference, {}, { reason: "not_read" }),
          await writes(route, reference, {}, { reason: "not_read" }),
        ];

        await db.query(
          "UPDATE reply_route_doubles.evidence SET reason = NULL WHERE tenant_id = $1",
          [tenant],
        );

        await routes.holding(async (holder, waited) => {
          await holder.query("SET LOCAL ROLE tenant_guard");
          await holder.query("SELECT tenant_guard.enter($1)", [tenant]);
          await holder.query(
            "SELECT * FROM private.mail_reply_check_match($1, $2)",
            [tenant, waiting[0]?.id],
          );

          const second = matchOf(tenant, readText(waiting[1]?.id));
          await waited();
          await holder.query("COMMIT");

          await expect(second).resolves.toBe("new_message: already_counted");
        });
        await expect(checkOf(route)).resolves.toMatchObject({
          new_message_id: waiting[0]?.id,
        });
      });
    });

    describe("a reply", () => {
      it.each<[string, (canary: string) => Partial<Arrival>]>([
        [
          "names the test message",
          (canary) => ({ headers: { "In-Reply-To": canary } }),
        ],
        [
          "names it among others",
          (canary) => ({
            headers: { References: `<a@b.example.test> ${canary}` },
          }),
        ],
        [
          "has a subject of its own",
          (canary) => ({ subject: "", headers: { "In-Reply-To": canary } }),
        ],
      ])("counts when it %s", async (_name, message) => {
        const { route, canary } = await sentRoute();

        const { id, outcome } = await replies(route, canary, message(canary));

        expect(outcome).toBe("ordinary_reply: counted");
        await expect(checkOf(route)).resolves.toMatchObject({
          reply_id: id,
          new_message_id: null,
        });
      });

      it("is an ordinary message when it names no message or another one", async () => {
        const { route } = await sentRoute();

        for (const message of [
          {},
          { headers: { "In-Reply-To": "<a@b.example.test>" } },
        ]) {
          await expect(
            comes(route, { subject: `Re: ${TEST_SUBJECT}`, ...message }),
          ).resolves.toMatchObject({ outcome: null });
        }

        await expect(shown(route)).resolves.toStrictEqual({
          newMessage: null,
          reply: null,
          otherSender: false,
        });
      });

      it("is an ordinary message when the test message belongs to another organization", async () => {
        const { canary } = await sentRoute();
        const away = await newRoute(await newHome("Away"));
        await started(away);

        await expect(replies(away, canary)).resolves.toMatchObject({
          outcome: null,
        });
      });

      it("is an ordinary message from everybody else, and the person is told", async () => {
        const { route, canary } = await sentRoute();

        await expect(
          replies(route, canary, { from: "bo@outside.example.test" }),
        ).resolves.toMatchObject({ outcome: null });
        await expect(shown(route)).resolves.toStrictEqual({
          newMessage: null,
          reply: null,
          otherSender: true,
        });
      });

      it.each<
        [
          string,
          string,
          string,
          (canary: string) => Partial<Arrival>,
          Evidence | null | undefined,
        ]
      >([
        [
          "is an absence note",
          "automatic",
          AUTOMATIC,
          (canary) => ({
            headers: {
              "In-Reply-To": canary,
              "Auto-Submitted": "auto-replied",
            },
          }),
          undefined,
        ],
        [
          "went to the address that sent the test message",
          "wrong_address",
          ELSEWHERE,
          () => ({ to: "office@home.example.test" }),
          null,
        ],
        [
          "came through no server that is known",
          "no_evidence",
          NO_EVIDENCE,
          () => ({}),
          { reason: "no_trusted_hop", address: null },
        ],
      ])(
        "does not count when it %s",
        async (_name, outcome, problem, message, evidence) => {
          const { route, canary } = await sentRoute();

          await expect(
            replies(route, canary, message(canary), evidence),
          ).resolves.toMatchObject({ outcome: `ordinary_reply: ${outcome}` });
          await expect(shown(route)).resolves.toStrictEqual({
            newMessage: null,
            reply: problem,
            otherSender: false,
          });
        },
      );
    });

    describe("a message whose original is not read yet", () => {
      const NOT_READ = { reason: "not_read", address: null };

      const isRead = ({ home: { tenant }, receivingAddress }: Route) =>
        db.query(
          `UPDATE reply_route_doubles.evidence SET reason = NULL, receiving_address = $2
            WHERE tenant_id = $1`,
          [tenant, receivingAddress],
        );

      it("waits, and counts afterwards", async () => {
        const { route, reference, canary } = await sentRoute();
        const { tenant } = route.home;
        const written = await writes(route, reference, {}, NOT_READ);
        const answered = await replies(route, canary, {}, NOT_READ);

        expect(written.outcome).toBe("new_message: waiting");
        expect(answered.outcome).toBe("ordinary_reply: waiting");
        await expect(shown(route)).resolves.toStrictEqual({
          newMessage: null,
          reply: null,
          otherSender: false,
        });

        await isRead(route);

        await expect(matchOf(tenant, written.id)).resolves.toBe(
          "new_message: counted",
        );
        await expect(matchOf(tenant, answered.id)).resolves.toBe(
          "ordinary_reply: counted",
        );
      });

      it("counts afterwards and goes to the team when its subject says more", async () => {
        const { route, reference } = await sentRoute();
        const subject = `The well in Kisumu ${reference}`;
        const { id, outcome } = await writes(route, subject, {}, NOT_READ);

        expect(outcome).toBeNull();
        await expect(checkOf(route)).resolves.toMatchObject({
          new_message_id: null,
          new_message_problem: null,
        });

        await isRead(route);

        await expect(matchOf(route.home.tenant, id)).resolves.toBeNull();
        await expect(checkOf(route)).resolves.toMatchObject({
          new_message_id: id,
        });
      });

      it("waits no longer than the test lasts", async () => {
        const { route, reference } = await sentRoute();
        const { id } = await writes(route, reference, {}, NOT_READ);
        await passes(route, DAY);

        await expect(matchOf(route.home.tenant, id)).resolves.toBe(
          "new_message: no_evidence",
        );
      });
    });

    describe("a message for an earlier test", () => {
      it("does not count for the newest one", async () => {
        const first = await sentRoute();
        const { route } = first;
        await passes(route, 1);
        await started(route);

        await expect(writes(route, first.reference)).resolves.toMatchObject({
          outcome: "new_message: late",
        });
        await expect(replies(route, first.canary)).resolves.toMatchObject({
          outcome: "ordinary_reply: late",
        });
        await expect(shown(route)).resolves.toStrictEqual({
          newMessage: EARLIER_TEST,
          reply: EARLIER_TEST,
          otherSender: false,
        });
      });

      it("is an ordinary message after seven days", async () => {
        const { route, reference, canary } = await sentRoute();
        await passes(route, 7 * DAY);

        await expect(writes(route, reference)).resolves.toMatchObject({
          outcome: null,
        });
        await expect(replies(route, canary)).resolves.toMatchObject({
          outcome: null,
        });
      });
    });

    describe("as long as nobody knows the Message-ID of the test message", () => {
      it("a reply from the mailbox waits, and counts afterwards", async () => {
        const { route, mailId } = await unnamedRoute();
        const canary = `<${randomUUID()}@mail.example.test>`;

        const { id, outcome } = await comes(route, answers(canary));

        expect(outcome).toBe("ordinary_reply: waiting");
        await expect(shown(route)).resolves.toMatchObject({ reply: null });

        await named(mailId, canary);

        await expect(matchOf(route.home.tenant, id)).resolves.toBe(
          "ordinary_reply: counted",
        );
      });

      it("a reply to something else waits too, and is an ordinary message afterwards", async () => {
        const { route, mailId } = await unnamedRoute();

        const { id, outcome } = await comes(
          route,
          answers("<a@b.example.test>"),
        );

        expect(outcome).toBe("ordinary_reply: waiting");
        await named(mailId);

        await expect(matchOf(route.home.tenant, id)).resolves.toBeNull();
      });

      it.each<[string, (route: Route) => Promise<Partial<Arrival>>]>([
        ["is a new message", async () => ({ subject: "Hello" })],
        [
          "comes from somebody else",
          async () => ({
            ...answers("<a@b.example.test>"),
            from: "bo@outside.example.test",
          }),
        ],
        [
          "comes a day later",
          async (route) => {
            await db.query(
              "UPDATE public.email_send_logs SET requested_at = now() - interval '1 day' WHERE tenant_id = $1 AND purpose = 'reply_route_check'",
              [route.home.tenant],
            );

            return answers("<a@b.example.test>");
          },
        ],
        [
          "comes after the test ran out",
          async (route) => {
            await passes(route, DAY);

            return answers("<a@b.example.test>");
          },
        ],
      ])("no message waits that %s", async (_name, message) => {
        const { route } = await unnamedRoute();

        await expect(comes(route, await message(route))).resolves.toMatchObject(
          { outcome: null },
        );
      });
    });

    describe("a copy of the test message itself", () => {
      const copyOf = (route: Route): Partial<Arrival> => ({
        from: senderOf(route),
        subject: TEST_SUBJECT,
        headers: { "Auto-Submitted": "auto-generated" },
      });

      it("waits until its Message-ID is known, and is closed then", async () => {
        const { route, mailId } = await unnamedRoute();
        const canary = `<${randomUUID()}@mail.example.test>`;

        const { id, outcome } = await comes(route, copyOf(route), {}, canary);

        expect(outcome).toBe("own_message: waiting");
        await named(mailId, canary);
        await expect(matchOf(route.home.tenant, id)).resolves.toBe(
          "own_message: withheld",
        );
        await expect(checkOf(route)).resolves.toMatchObject({
          reply_id: null,
          reply_problem: null,
          new_message_id: null,
          new_message_problem: null,
        });
      });

      it("is closed at once when its Message-ID is known, also after the test", async () => {
        const { route, canary } = await sentRoute();
        await passes(route, 8 * DAY);

        await expect(
          comes(route, copyOf(route), null, canary),
        ).resolves.toMatchObject({ outcome: "own_message: withheld" });
      });

      it("is not what a person at the organization wrote", async () => {
        const { route } = await unnamedRoute();

        await expect(
          comes(route, { from: senderOf(route), subject: "Our newsletter" }),
        ).resolves.toMatchObject({ outcome: null });
      });
    });

    it("leaves every other message alone", async () => {
      const { route } = await sentRoute();
      const before = await checkOf(route);

      await expect(comes(route, {})).resolves.toMatchObject({ outcome: null });
      await expect(checkOf(route)).resolves.toStrictEqual(before);
      await expect(
        matchOf(route.home.tenant, randomUUID()),
      ).resolves.toBeNull();
    });

    it("counts nothing while Receiving has no evidence to give", async () => {
      const { route, reference } = await sentRoute();

      await routes.without(
        "private.mail_receiving_evidence(uuid, uuid)",
        async () => {
          await expect(writes(route, reference)).resolves.toMatchObject({
            outcome: "new_message: no_evidence",
          });
        },
      );
      await expect(checkOf(route)).resolves.toMatchObject({
        new_message_id: null,
      });
    });

    it.each([
      ["open brackets", "[".repeat(100_000)],
      ["marks", "[a]".repeat(30_000)],
      ["spaces", " ".repeat(100_000)],
      ["marks that never end", `${"[a".repeat(50_000)}]`],
    ])("reads a subject of many %s in no time", async (_name, subject) => {
      const { route, reference } = await sentRoute();
      const { id } = await comes(route, { subject: `${subject}${reference}` });

      const { took } = await rowOf(
        `WITH s AS MATERIALIZED (SELECT clock_timestamp() AS at),
              m AS MATERIALIZED (SELECT s.at, i.subject FROM s, public.email_inbound_messages AS i WHERE i.id = $1),
              r AS MATERIALIZED (
                SELECT m.at, regexp_replace(upper(m.subject), '^([[:space:]]*[[({<*]+[^])}>*]{1,40}[])}>*]+)+', '')
                  FROM m)
         SELECT extract(epoch FROM clock_timestamp() - r.at) * 1000 AS took FROM r`,
        [id],
      );

      expect(Number(took)).toBeLessThan(1000);
    });
  },
);
