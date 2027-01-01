import { randomUUID } from "node:crypto";

import { describe, expect, it, test } from "vitest";

import {
  andThen,
  answersLost,
  newMailbox,
  unreachable,
} from "./reply-destination-harness";
import { useReplyRoutes } from "./reply-route-harness";
import type { Route } from "./reply-route-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";

const PURPOSE = "reply_route_check";
const LATE = { deliver: async () => undefined };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1806 the test message for a public address",
  { timeout: 120_000 },
  () => {
    const routes = useReplyRoutes("Letter");

    const {
      accept,
      calls,
      changeConnection,
      changeSetup,
      comesBack,
      countOf,
      db,
      forgetMail,
      later,
      mailRow,
      newHome,
      newRoute,
      newTenant,
      passes,
      person,
      provedMailbox,
      readRoute,
      rowOf,
      rowsOf,
      schedule,
      server,
      serverOver,
      startRoute,
      stateOf,
      steps,
      tested,
      warned,
    } = routes;

    const mailOf = ({ home: { tenant } }: Route) => mailRow(tenant, PURPOSE);

    const stored = ({ home: { tenant } }: Route) =>
      countOf(
        "public.email_send_logs WHERE tenant_id = $1 AND purpose = 'reply_route_check'",
        [tenant],
      );

    const changeSettings = async (
      { home: { tenant } }: Route,
      change: string,
    ) => {
      await db.query(
        `UPDATE public.tenant_email_settings SET ${change} WHERE tenant_id = $1`,
        [tenant],
      );
    };

    const loseRight = async ({ home: { ada } }: Route) => {
      await db.query(
        "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
        [ada.assignment],
      );
    };

    it("writes to the records of the check and the gateway only", async () => {
      const route = await newRoute();
      const checkId = randomUUID();

      await expect(
        routes.tablesThatGrow(async () => {
          await startRoute(route, { requestId: checkId });
        }),
      ).resolves.toStrictEqual([
        "private.mail_frozen_messages",
        "private.reply_destinations",
        "private.reply_route_checks",
        "public.audit_logs",
        "public.email_send_logs",
      ]);
    });

    it("leaves the acceptance in the records of the proof only", async () => {
      const route = await newRoute();
      const { checkId } = await tested(route);

      await expect(
        routes.tablesThatGrow(async () => {
          await accept(route, checkId);
        }),
      ).resolves.toStrictEqual([
        "private.reply_destination_revisions",
        "public.audit_logs",
      ]);
    });

    describe("does not leave", () => {
      it.each<
        [
          string,
          string,
          string,
          { state: string; reason: string },
          (route: Route) => Promise<void>,
        ]
      >([
        [
          "after the person lost the right to manage replies",
          "starter_inactive",
          "The person who asked for it no longer manages replies.",
          { state: "refused", reason: "mail_not_sent" },
          loseRight,
        ],
        [
          "after somebody else confirmed the mailbox",
          "mailbox_not_proved",
          "The mailbox has to be confirmed again.",
          { state: "refused", reason: "mail_not_sent" },
          async ({ home: { tenant }, mailbox }) => {
            await later(tenant, 1);
            await provedMailbox(await person(tenant), mailbox);
            forgetMail();
          },
        ],
        [
          "once mail to the mailbox arrives in Asym",
          "mailbox_not_proved",
          "The mailbox has to be confirmed again.",
          { state: "refused", reason: "mail_not_sent" },
          ({ home: { tenant }, mailbox }) => routes.receiveAt(tenant, mailbox),
        ],
        [
          "once the mail with the code of the mailbox came back",
          "mailbox_not_proved",
          "The mailbox has to be confirmed again.",
          { state: "refused", reason: "mail_not_sent" },
          ({ home: { tenant } }) => comesBack(tenant, "reply_mailbox_check"),
        ],
        [
          "after the setup went on",
          "setup_changed",
          "The address was changed in the meantime.",
          { state: "expired", reason: "setup_changed" },
          (route) => changeSetup(route, "generation = 2"),
        ],
        [
          "after the connection was replaced",
          "connection_changed",
          "The receiving connection was changed in the meantime.",
          { state: "expired", reason: "connection_changed" },
          (route) => changeConnection(route, "revision = 2"),
        ],
        [
          "while the connection is paused",
          "receiving_not_ready",
          "Asym couldn’t receive mail at the address.",
          { state: "expired", reason: "receiving_not_ready" },
          (route) => changeConnection(route, "state = 'paused'"),
        ],
        [
          "after the organization changed its email connection",
          "sender_changed",
          "Your organization’s email settings changed.",
          { state: "refused", reason: "mail_not_sent" },
          (route) =>
            changeSettings(route, "resend_api_key_encrypted = 'v1:other'"),
        ],
      ])("%s", async (_name, code, reason, state, change) => {
        const route = await newRoute();
        const { tenant } = route.home;
        const bob = await person(tenant);
        await startRoute(route, { ports: LATE });
        await change(route);

        await schedule(PURPOSE);

        expect(calls).toStrictEqual([]);
        await expect(mailOf(route)).resolves.toMatchObject({
          status: "not_sent",
          error_code: code,
          sealed: false,
        });
        await expect(readRoute(route, bob)).resolves.toMatchObject({
          mail: "not_sent",
          reason,
        });
        await expect(stateOf(route)).resolves.toMatchObject(state);
      });

      it.each<[string, string, (route: Route) => Promise<void>]>([
        [
          "while the organization is suspended",
          "organization_inactive",
          async ({ home: { tenant } }) => {
            await db.query(
              "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
              [tenant],
            );
          },
        ],
        [
          "after its test has ended",
          "check_ended",
          async ({ home: { tenant } }) => {
            await db.query(
              "UPDATE private.reply_route_checks SET ended_at = now(), ended_reason = 'replaced' WHERE tenant_id = $1",
              [tenant],
            );
          },
        ],
      ])("%s", async (_name, code, change) => {
        const route = await newRoute();
        await startRoute(route, { ports: LATE });
        await change(route);

        await schedule(PURPOSE);

        expect(calls).toStrictEqual([]);
        await expect(mailOf(route)).resolves.toMatchObject({
          status: "not_sent",
          error_code: code,
          sealed: false,
        });
      });

      it("later than one hour after it was asked for", async () => {
        const route = await newRoute();
        await startRoute(route, { ports: LATE });

        const { minutes } = await rowOf(
          `SELECT extract(epoch FROM f.expires_at - l.requested_at) / 60 AS minutes
             FROM public.email_send_logs AS l
             JOIN private.mail_frozen_messages AS f ON f.send_log_id = l.id
            WHERE l.tenant_id = $1 AND l.purpose = 'reply_route_check'`,
          [route.home.tenant],
        );

        expect(Number(minutes)).toBeCloseTo(60, 0);
        await db.query(
          `UPDATE private.mail_frozen_messages SET expires_at = now()
            WHERE tenant_id = $1 AND sealed IS NOT NULL`,
          [route.home.tenant],
        );

        await schedule(PURPOSE);

        expect(calls).toStrictEqual([]);
        await expect(readRoute(route)).resolves.toMatchObject({
          mail: "not_sent",
          reason: "It took too long to send.",
        });
      });

      it("to a mailbox that the organization no longer writes to", async () => {
        const route = await newRoute();
        await db.query(
          `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
           VALUES ($1, public.mail_suppression_key($2), 'bounce', 'resend_event')`,
          [route.home.tenant, route.mailbox],
        );

        await startRoute(route);

        expect(calls).toStrictEqual([]);
        await expect(readRoute(route)).resolves.toMatchObject({
          mail: "not_sent",
          reason: "Your organization doesn’t write to this address.",
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "refused",
          reason: "mail_not_sent",
        });
      });
    });

    describe("is not written when the ground is gone right after the request", () => {
      it.each<[string, string, (route: Route) => Promise<void>]>([
        ["the person lost the right", "ended", loseRight],
        [
          "the setup went on",
          "ended",
          (route) => changeSetup(route, "generation = 2"),
        ],
        [
          "the organization changed its email settings",
          "sender_changed",
          (route) => changeSettings(route, "default_from_name = 'Hope'"),
        ],
      ])("%s", async (_name, code, change) => {
        const route = await newRoute();
        const { ada } = route.home;
        const session = andThen(ada.call, () => change(route));

        await expect(
          startRoute(route, { ports: { session } }),
        ).rejects.toMatchObject({ status: 409, code });

        expect(calls).toStrictEqual([]);
        await expect(stored(route)).resolves.toBe(0);
      });

      it("and the same request writes it once the settings stay", async () => {
        const route = await newRoute();
        const { ada } = route.home;
        const requestId = randomUUID();

        const session = andThen(ada.call, () =>
          changeSettings(route, "default_from_name = 'Hope'"),
        );

        await expect(
          startRoute(route, { requestId, ports: { session } }),
        ).rejects.toMatchObject({ code: "sender_changed" });
        await expect(startRoute(route, { requestId })).resolves.toStrictEqual({
          outcome: "started",
          checkId: requestId,
        });

        expect(calls).toMatchObject([
          { from: `Hope <office@${route.home.domain}>` },
        ]);
      });

      it("and a test that was never written ends after a quarter of an hour", async () => {
        const route = await newRoute();
        const requestId = randomUUID();
        await expect(
          startRoute(route, { requestId, ports: serverOver(unreachable) }),
        ).rejects.toMatchObject({ status: 503 });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "checking",
        });

        await passes(route, 15);

        await expect(startRoute(route, { requestId })).rejects.toMatchObject({
          status: 409,
          code: "ended",
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "expired",
          reason: "check_expired",
        });
        expect(calls).toStrictEqual([]);
        await expect(startRoute(route)).resolves.toMatchObject({
          outcome: "started",
        });
      });
    });

    describe("tells what became of it", () => {
      it("when the email service refuses it", async () => {
        const route = await newRoute();
        steps.push(
          Response.json(
            { statusCode: 422, name: "invalid_from_address", message: "No." },
            { status: 422 },
          ),
        );

        await startRoute(route);

        await expect(readRoute(route)).resolves.toMatchObject({
          state: "open",
          mail: "not_sent",
          reason: "The email service didn’t take the email.",
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "refused",
          reason: "mail_not_sent",
        });
        await expect(schedule(PURPOSE)).resolves.toMatchObject({ called: 0 });
      });

      it("when nobody knows whether it left, and then sends only the same mail again", async () => {
        const route = await newRoute();
        steps.push(new TypeError("fetch failed"));

        await startRoute(route);

        await expect(readRoute(route)).resolves.toMatchObject({
          mail: "unknown",
          reason: null,
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "unknown",
          reason: "mail_unknown",
        });
        await passes(route, 1);
        await expect(startRoute(route)).resolves.toMatchObject({
          outcome: "refused",
          reason: "still_sending",
        });

        await schedule(PURPOSE, 11);

        expect(calls).toHaveLength(2);
        expect(calls[1]).toStrictEqual(calls[0]);
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "checking",
          reason: null,
        });
        await expect(startRoute(route)).resolves.toMatchObject({
          outcome: "started",
        });
      });

      it("when nobody ever learns whether it left: it stops, and a new test may start", async () => {
        const route = await newRoute();
        steps.push(
          new TypeError("fetch failed"),
          new TypeError("fetch failed"),
          new TypeError("fetch failed"),
        );
        await startRoute(route);

        await schedule(PURPOSE, 11);
        await schedule(PURPOSE, 11);
        await schedule(PURPOSE, 11);

        expect(calls).toStrictEqual([calls[0], calls[0], calls[0]]);
        await expect(mailOf(route)).resolves.toMatchObject({
          status: "unknown",
          resend_message_id: null,
        });
        await expect(readRoute(route)).resolves.toMatchObject({
          mail: "unknown",
          reason: null,
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "unknown",
          reason: "mail_unknown",
        });

        await passes(route, 1);

        await expect(startRoute(route)).resolves.toMatchObject({
          outcome: "started",
        });
        expect(calls).toHaveLength(4);
      });

      it("when it comes back", async () => {
        const route = await newRoute();
        await startRoute(route);
        await comesBack(route.home.tenant, PURPOSE);

        await expect(readRoute(route)).resolves.toMatchObject({
          mail: "returned",
          reason: "The mailbox didn’t accept the email.",
        });
        await expect(stateOf(route)).resolves.toMatchObject({
          state: "refused",
          reason: "mail_returned",
        });
      });
    });

    it("holds back a second one while the first waits, but not longer than an hour", async () => {
      const route = await newRoute();
      await startRoute(route, { ports: LATE });
      await passes(route, 59);

      await expect(startRoute(route)).resolves.toMatchObject({
        outcome: "refused",
        reason: "still_sending",
      });

      await passes(route, 1);

      await expect(startRoute(route)).resolves.toMatchObject({
        outcome: "started",
      });
      expect(calls).toHaveLength(1);
    });

    it.each([
      [
        "the answer to the request was lost",
        ({ home: { ada } }: Route) => ({ session: answersLost(ada.call) }),
      ],
      [
        "the answer of the server was lost",
        () => serverOver(answersLost(server.rpc)),
      ],
      ["the server could not be reached", () => serverOver(unreachable)],
    ])(
      "is written once when the same request comes again after %s",
      async (_name, portsOf) => {
        const route = await newRoute();
        const requestId = randomUUID();

        await expect(
          startRoute(route, { requestId, ports: portsOf(route) }),
        ).rejects.toMatchObject({ safeOutcome: { code: "unconfirmed" } });
        expect(calls).toStrictEqual([]);

        await expect(startRoute(route, { requestId })).resolves.toStrictEqual({
          outcome: "started",
          checkId: requestId,
        });
        expect(calls).toHaveLength(1);
        await expect(stored(route)).resolves.toBe(1);
      },
    );

    describe("the limits", () => {
      const earlier = async (
        tenant: string,
        login: string,
        mailboxes: string[],
        minutes: number,
      ) => {
        await db.query(
          `WITH boxes AS (
             INSERT INTO private.reply_destinations (tenant_id, method, address, created_by)
             SELECT $1, 'external_mailbox', a, $2 FROM unnest($3::text[]) AS a RETURNING id),
           proofs AS (
             INSERT INTO private.reply_destination_revisions (
               tenant_id, destination_id, revision, check_id, proved_by, proved_at)
             SELECT $1, b.id, 1, gen_random_uuid(), $2, now() FROM boxes AS b RETURNING id, destination_id)
           INSERT INTO private.reply_route_checks (
             id, tenant_id, destination_id, setup_id, generation, inbox_id, receiving_address, connection_id,
             connection_revision, environment, mailbox_id, mailbox_proof_id, reference, started_by, assignment_id,
             started_at, expires_at, ended_at, ended_reason)
           SELECT gen_random_uuid(), $1, p.destination_id, gen_random_uuid(), 1, 'support', 'in@in.example.test',
                  gen_random_uuid(), 1, 'test', p.destination_id, p.id,
                  'TEST-' || upper(left(gen_random_uuid()::text, 8)), $2, gen_random_uuid(),
                  now() - make_interval(mins => $4), now() - make_interval(mins => $4) + interval '24 hours', now(),
                  'replaced'
             FROM proofs AS p`,
          [tenant, login, mailboxes, minutes],
        );
      };

      const many = (count: number) => Array.from({ length: count }, newMailbox);

      const tagged = (mailbox: string, count: number) =>
        Array.from({ length: count }, (_, index) =>
          mailbox.toLowerCase().replace("@", `+${index}@`),
        );

      const HELD = {
        answer: { outcome: "wait", until: null },
        sent: 0,
        notes: [{ details: {} }],
        heard: ["held_back"],
      };

      const asked = async (route: Route) => ({
        answer: await startRoute(route),
        sent: calls.length,
        notes: await rowsOf(
          `SELECT details - 'assignment_id' AS details FROM public.audit_logs
            WHERE tenant_id = $1 AND action = 'reply_route.held_back'`,
          [route.home.tenant],
        ),
        heard: warned,
      });

      it("hold one person back after five in a quarter of an hour", async () => {
        const route = await newRoute();
        const { ada, tenant } = route.home;
        const bob = await person(tenant);
        const { mailboxId } = await provedMailbox(bob);
        forgetMail();
        await earlier(tenant, ada.login, many(5), 14);

        await expect(asked(route)).resolves.toStrictEqual(HELD);
        await expect(
          startRoute(route, { by: bob, testMailboxId: mailboxId }),
        ).resolves.toMatchObject({ outcome: "started" });
      });

      it("hold one organization back after twenty in an hour", async () => {
        const route = await newRoute();
        await earlier(route.home.tenant, randomUUID(), many(20), 59);

        await expect(asked(route)).resolves.toStrictEqual(HELD);
      });

      it.each([
        ["four in a quarter of an hour", 4, 14],
        ["twelve in a day", 12, 23 * 60],
      ])(
        "hold one mailbox back after %s, wherever they were asked for",
        async (_name, count, minutes) => {
          const route = await newRoute();
          const { tenant } = await newTenant("Elsewhere");
          const addresses = tagged(route.mailbox, count);
          await earlier(tenant, randomUUID(), addresses, minutes);

          await expect(asked(route)).resolves.toStrictEqual(HELD);
        },
      );

      const afterAllAsked = async (
        count: number,
        work: () => Promise<void>,
      ) => {
        const busy = await newHome("Busy");

        const before = await countOf(
          "private.reply_route_checks WHERE started_at > now() - interval '15 minutes'",
        );

        await earlier(busy.tenant, randomUUID(), many(count - before), 14);

        try {
          await work();
        } finally {
          await passes({ home: busy }, 60);
        }
      };

      it("hold everybody back after a hundred in a quarter of an hour", async () => {
        const route = await newRoute();

        await afterAllAsked(100, async () => {
          await expect(asked(route)).resolves.toStrictEqual(HELD);
        });
      });

      it("let the last one through that is still within them", async () => {
        const route = await newRoute();
        const { ada, tenant } = route.home;
        const elsewhere = await newTenant("Elsewhere");
        const addresses = tagged(route.mailbox, 3);
        await earlier(tenant, ada.login, many(4), 14);
        await earlier(tenant, randomUUID(), many(15), 59);
        await earlier(elsewhere.tenant, randomUUID(), addresses, 14);

        await afterAllAsked(99, async () => {
          await expect(startRoute(route)).resolves.toMatchObject({
            outcome: "started",
          });
        });
        expect(warned).toStrictEqual([]);
      });
    });

    it("is written only for the organization of its test", async () => {
      const route = await newRoute();
      const away = await newHome("Away");
      const requestId = randomUUID();
      await expect(
        startRoute(route, { requestId, ports: serverOver(unreachable) }),
      ).rejects.toMatchObject({ status: 503 });

      await expect(
        server.rpc("issue_reply_route_check", {
          p_expected_tenant_id: away.tenant,
          p_check_id: requestId,
          p_frozen: {},
        }),
      ).resolves.toMatchObject({ error: null, data: { outcome: "ended" } });
      await expect(stored(route)).resolves.toBe(0);
    });
  },
);
