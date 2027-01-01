import { describe, expect, it } from "vitest";

import { readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { newMailbox } from "./reply-destination-harness";
import { useReplyRoutes } from "./reply-route-harness";
import { ADDRESS_SETUP_NEWEST_FIRST } from "./support-address-migrations";
import { ADMIN_URL } from "./wp8b-3-p3-harness";

const MAILBOXES = {
  up: [
    "supabase/migrations/20270357366825_al1806_reply_mailboxes.sql",
    "supabase/migrations/20270357366826_al1806_validate_reply_check_mail.sql",
  ],
  down: "supabase/migrations/rollback_20270357366825_al1806_reply_mailboxes.sql",
};

const ROUTES = {
  up: ["supabase/migrations/20270357366827_al1806_reply_route_checks.sql"],
  down: "supabase/migrations/rollback_20270357366827_al1806_reply_route_checks.sql",
};

const RECEIVING_MAIL_DOWN =
  "supabase/migrations/rollback_20270357366824_al1806_receiving_mail.sql";

const OF_THE_ROUTE =
  /reply_route_(?:checks|setup|is_set_up|receiving|problem|unmet|wait)|mail_reply_(?:check|destination|proof)|reply_check_mail_is|mail_source_reply_route/;

const OWN =
  /reply_mailbox|reply_route_check|reply_destination|reply_check_(?:cop|mail)|keep_reply_check|reply_manager|reply_address_key|reply_address_is|system_messages/;

const LOOKED_UP_BY_OTHERS = /(?!^)private\.mail_reply_\w+/g;

describe.skipIf(!ADMIN_URL)(
  "AL-1806 taking the checks of reply destinations away again",
  { timeout: 180_000 },
  () => {
    const routes = useReplyRoutes("Down");
    const { db, rowOf, rowsOf } = routes;

    const goesUp = async ({ up }: typeof MAILBOXES) => {
      for (const file of up) {
        await db.query(migrationBody(file));
      }
    };

    const goesDown = async ({ down }: typeof MAILBOXES) => {
      await db.query(migrationBody(down));
    };

    const installed = async () =>
      (
        await rowsOf(
          `SELECT p.oid::regprocedure::text || ' ' || p.proowner::regrole::text || ' '
                    || coalesce(p.proacl::text, '') || ' ' || p.prosrc AS line
             FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('authz', 'private', 'public', 'tenant_guard')
            UNION ALL
           SELECT c.oid::regclass::text || ' ' || c.relowner::regrole::text || ' ' || coalesce(c.relacl::text, '')
             FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('authz', 'private', 'public', 'tenant_guard')
            UNION ALL
           SELECT c.conrelid::regclass::text || ' ' || c.conname || ' '
                    || regexp_replace(pg_get_constraintdef(c.oid), '[()]| NOT VALID$', '', 'g')
             FROM pg_constraint AS c WHERE c.conrelid = 'public.email_send_logs'::regclass
            UNION ALL
           SELECT pg_get_triggerdef(t.oid) FROM pg_trigger AS t
            WHERE NOT t.tgisinternal
              AND t.tgrelid IN ('public.email_send_logs'::regclass, 'public.email_inbound_messages'::regclass)
            ORDER BY 1`,
        )
      ).map(({ line }) => readText(line));

    const changes = (from: string[], to: string[]) => ({
      gone: from.filter((line) => !to.includes(line)),
      added: to.filter((line) => !from.includes(line)),
    });

    const forgetRoutes = () =>
      db.query(
        `ALTER TABLE private.reply_route_checks DISABLE TRIGGER reply_route_checks_no_mutate;
         DELETE FROM private.reply_route_checks;
         ALTER TABLE private.reply_route_checks ENABLE ALWAYS TRIGGER reply_route_checks_no_mutate`,
      );

    const forgetMailboxes = () =>
      db.query(
        `ALTER TABLE private.reply_destination_revisions DISABLE TRIGGER reply_destination_revisions_no_mutate;
         DELETE FROM private.reply_destination_revisions;
         ALTER TABLE private.reply_destination_revisions ENABLE ALWAYS TRIGGER reply_destination_revisions_no_mutate;
         DELETE FROM private.reply_mailbox_checks;
         DELETE FROM private.reply_destinations`,
      );

    const forgetMail = () =>
      db.query(
        `DELETE FROM private.mail_frozen_messages AS f USING public.email_send_logs AS l
          WHERE l.id = f.send_log_id AND l.purpose IN ('reply_mailbox_check', 'reply_route_check');
         DELETE FROM public.email_send_logs WHERE purpose IN ('reply_mailbox_check', 'reply_route_check')`,
      );

    const forgetEverything = async () => {
      await forgetRoutes();
      await forgetMailboxes();
      await forgetMail();
    };

    const undone = async (work: () => Promise<void>) => {
      await db.query("BEGIN; SET LOCAL search_path = ''");

      try {
        for (const file of ADDRESS_SETUP_NEWEST_FIRST) {
          await db.query(migrationBody(`supabase/migrations/rollback_${file}`));
        }

        await work();
      } finally {
        await db.query("ROLLBACK");
      }
    };

    it("refuses while an address setup still asks for its proof", async () => {
      await db.query("BEGIN");

      try {
        await expect(goesDown(ROUTES)).rejects.toMatchObject({
          code: "55000",
          message: "reply_route_checks: roll back 20270357366828 first",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("refuses while it would lose the check of a route", async () => {
      await routes.started(await routes.newRoute());

      await undone(async () => {
        await expect(goesDown(ROUTES)).rejects.toMatchObject({
          code: "55000",
          message: "reply_route_checks_still_exist",
        });
      });
    });

    it("refuses while it would lose a proof or the source of a mail", async () => {
      const { ada } = routes.home();
      const { checkId, code } = await routes.codeFor(ada, newMailbox());
      await routes.confirm(ada, checkId, code);

      await undone(async () => {
        await forgetRoutes();
        await goesDown(ROUTES);
        await db.query("SAVEPOINT stored");
        await expect(goesDown(MAILBOXES)).rejects.toMatchObject({
          code: "55000",
          message: "reply_checks_still_exist",
        });
        await db.query("ROLLBACK TO SAVEPOINT stored");
        await forgetMailboxes();
        await expect(goesDown(MAILBOXES)).rejects.toMatchObject({
          code: "55000",
          message: "reply_checks_still_exist",
        });
      });
    });

    it("keeps the receiving mail while the mailboxes are installed", async () => {
      await undone(async () => {
        await expect(
          db.query(migrationBody(RECEIVING_MAIL_DOWN)),
        ).rejects.toMatchObject({
          code: "55000",
          message: "receiving_mail: roll back 20270357366825 first",
        });
      });
    });

    it("refuses while the checks of routes still build on it", async () => {
      await undone(async () => {
        await forgetEverything();
        await expect(goesDown(MAILBOXES)).rejects.toMatchObject({
          code: "55000",
          message: "reply_mailboxes: roll back 20270357366827 first",
        });
      });
    });

    it("goes down to what was there before, and up again", async () => {
      await undone(async () => {
        await forgetEverything();
        const both = await installed();
        await goesDown(ROUTES);
        const mailboxes = await installed();
        await goesDown(MAILBOXES);
        const none = await installed();

        const named = (lines: string[], own: RegExp) =>
          lines.filter((line) =>
            own.test(line.replaceAll(LOOKED_UP_BY_OTHERS, "")),
          ).length;

        expect(named(both, OF_THE_ROUTE)).toBeGreaterThan(20);
        expect(named(mailboxes, OF_THE_ROUTE)).toBe(0);
        expect(named(mailboxes, OWN)).toBeGreaterThan(30);
        expect(named(none, OWN)).toBe(0);

        const same = { gone: [], added: [] };
        await goesUp(MAILBOXES);
        expect(changes(mailboxes, await installed())).toStrictEqual(same);
        await goesUp(ROUTES);
        expect(changes(both, await installed())).toStrictEqual(same);
        await goesDown(ROUTES);
        expect(changes(mailboxes, await installed())).toStrictEqual(same);
        await goesDown(MAILBOXES);
        expect(changes(none, await installed())).toStrictEqual(same);
      });
    });

    it("keeps what other mail added after it", async () => {
      const purposes = async () =>
        readText(
          (
            await rowOf(
              `SELECT pg_get_constraintdef(oid) AS rule FROM pg_constraint
                WHERE conrelid = 'public.email_send_logs'::regclass AND conname = 'email_send_logs_purpose_check'`,
            )
          ).rule,
        );

      await undone(async () => {
        await forgetEverything();

        const wider = (await purposes()).replace(
          "'reply_route_check'::text",
          "'reply_route_check'::text, 'later_mail'::text",
        );

        await db.query(
          `ALTER TABLE public.email_send_logs
             DROP CONSTRAINT email_send_logs_purpose_check,
             ADD CONSTRAINT email_send_logs_purpose_check ${wider}`,
        );
        await goesDown(ROUTES);
        await goesDown(MAILBOXES);
        const kept = await purposes();
        expect(kept).toContain("'support_reply'::text, 'later_mail'::text]");
        expect(kept).not.toContain("reply_route_check");

        await goesUp(MAILBOXES);
        await goesUp(ROUTES);

        await expect(purposes()).resolves.toContain(
          "'later_mail'::text, 'reply_mailbox_check'::text, 'reply_route_check'::text]",
        );
      });
    });
  },
);
