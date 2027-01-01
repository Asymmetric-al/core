import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, test } from "vitest";
import { readRows, readText } from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8b-3-p3-harness";
import type { Desk } from "./support-reply-fixture";
import { RECEIVING_NEWEST_FIRST } from "./support-address-migrations";
import { supportReplyStack } from "./support-reply-harness";

const ROLLBACK =
  "supabase/migrations/rollback_20270357366781_al1743_support_reply.sql";

const FORWARD = [
  "supabase/migrations/20270357366781_al1743_support_reply.sql",
  "supabase/migrations/20270357366782_al1743_validate_support_reply_checks.sql",
];

const RETRIES = "supabase/migrations/20270357366658_al897_frozen_retries.sql";

const UNDO_RETRIES =
  "supabase/migrations/rollback_20270357366658_al897_frozen_retries.sql";

const EARLIER_ROLLBACKS = [
  "supabase/migrations/rollback_20270357366577_al2899_support_handover.sql",
  "supabase/migrations/rollback_20270357366583_al2671_support_reply_plans.sql",
];

const undoLater = async (query: (sql: string) => Promise<object>) => {
  for (const file of RECEIVING_NEWEST_FIRST) {
    await query(migrationBody(`supabase/migrations/rollback_${file}`));
  }
};

const EARLIER = new Set<unknown>([
  "private.frozen_mail_state",
  "private.mail_open_frozen",
  "tenant_guard.mail_frozen_claim",
]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1743 one prepared Support reply",
  { timeout: 120_000 },
  () => {
    const { db, steps, rowOf, deliver, queued, stateOf, recordOf, openDesk } =
      supportReplyStack();

    let desk: Desk;

    beforeEach(async () => {
      desk = await openDesk();
    });

    describe("rolling back", () => {
      const functions = async () =>
        readRows(
          (
            await db.query(
              `SELECT n.nspname || '.' || p.proname AS name, p.prosrc
                 FROM pg_catalog.pg_proc AS p
                 JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                WHERE p.prosrc ~ 'support_reply|sealed_reply|reply_to_addresses|before_handover|written_to|IN .''sent'', ''delayed'', ''delivered'''
                ORDER BY 1`,
            )
          ).rows,
        );

      const endLiveReplies = () =>
        db.query(
          "UPDATE public.email_send_logs SET status = 'not_sent' WHERE status IN ('pending', 'submitting') AND purpose = 'support_reply'",
        );

      it("waits for a live reply, then goes down and up again", async () => {
        const { message } = await queued(desk);
        await db.query("BEGIN");

        try {
          await db.query("SAVEPOINT later");
          await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject(
            {
              code: "55000",
              message: "al1743: roll back 20270357366830 first",
            },
          );
          await db.query("ROLLBACK TO SAVEPOINT later");
          await undoLater((sql) => db.query(sql));
          await db.query("SAVEPOINT live");
          await expect(db.query(migrationBody(ROLLBACK))).rejects.toMatchObject(
            { code: "55000", message: "support_reply_still_live" },
          );
          await db.query("ROLLBACK TO SAVEPOINT live");

          const newestFirst: unknown = expect.stringMatching(
            /roll back 20270357366781 first$/,
          );

          for (const file of EARLIER_ROLLBACKS) {
            await expect(db.query(migrationBody(file))).rejects.toMatchObject({
              code: "55000",
              message: newestFirst,
            });
            await db.query("ROLLBACK TO SAVEPOINT live");
          }

          await endLiveReplies();
          const before = await functions();
          await db.query(migrationBody(ROLLBACK));

          await expect(functions()).resolves.toStrictEqual(
            before.filter(({ name }) => EARLIER.has(name)),
          );
          await expect(stateOf(message.id)).resolves.toBe("not_sent");

          for (const file of FORWARD) {
            await db.query(migrationBody(file));
          }

          await expect(functions()).resolves.toStrictEqual(before);
        } finally {
          await db.query("ROLLBACK");
        }
      });

      it.each([
        {
          order:
            "goes down before the shared retry rules, and up again after them",
          files: [ROLLBACK, UNDO_RETRIES, RETRIES, ...FORWARD],
        },
        {
          order: "stays while the shared retry rules go down and up again",
          files: [UNDO_RETRIES, RETRIES],
        },
      ])("$order", async ({ files }) => {
        const { message } = await queued(desk);
        steps.push(
          Response.json(
            { name: "internal_server_error", message: "No", statusCode: 500 },
            { status: 500 },
          ),
        );
        await deliver(await recordOf());
        await db.query("BEGIN");

        try {
          await undoLater((sql) => db.query(sql));
          await db.query("SAVEPOINT live");

          for (const [file, refusal] of [
            [ROLLBACK, "support_reply_still_live"],
            [UNDO_RETRIES, "frozen_mail_calls_still_live"],
          ] as const) {
            await expect(db.query(migrationBody(file))).rejects.toMatchObject({
              code: "55000",
              message: refusal,
            });
            await db.query("ROLLBACK TO SAVEPOINT live");
          }

          await db.query(
            "UPDATE public.email_send_logs SET status = 'unknown' WHERE status IN ('pending', 'submitting') AND purpose = 'support_reply'",
          );
          await expect(stateOf(message.id)).resolves.toBe("unknown");
          const before = await functions();

          for (const file of files) {
            await db.query(migrationBody(file));
          }

          await expect(functions()).resolves.toStrictEqual(before);
          await expect(stateOf(message.id)).resolves.toBe("unknown");
        } finally {
          await db.query("ROLLBACK");
        }
      });

      it("counts the replies that the release before cannot read", async () => {
        const [, query = ""] =
          /^-- Count begins$([\s\S]*?)^-- Count ends$/mu.exec(
            readFileSync(ROLLBACK, "utf-8"),
          ) ?? [];

        const { conversation, message } = await queued(desk);

        const count = async () =>
          readRows((await db.query(query.replaceAll(/^-- /gmu, ""))).rows).at(
            0,
          );

        await db.query("BEGIN");

        try {
          await db.query(
            "DELETE FROM public.support_messages WHERE delivery_state IN ('delayed', 'not_sent', 'unknown', 'suppressed')",
          );

          for (const [state, hidden] of [
            ["queued", 0],
            ["sending", 0],
            ["sent", 0],
            ["delivered", 0],
            ["bounced", 0],
            ["failed", 0],
            ["delayed", 1],
            ["not_sent", 1],
            ["unknown", 1],
            ["suppressed", 1],
          ] as const) {
            await db.query(
              "UPDATE public.support_messages SET delivery_state = $2 WHERE id = $1 AND conversation_id = $3",
              [message.id, state, conversation],
            );
            await expect(count()).resolves.toEqual({
              messages: String(hidden),
              conversations: String(hidden),
            });
          }
        } finally {
          await db.query("ROLLBACK");
        }
      });

      it("adds its reason to the history and keeps what other mail added", async () => {
        const reasons = async () =>
          readText(
            (
              await rowOf(
                "SELECT pg_catalog.pg_get_constraintdef(oid) AS allowed FROM pg_catalog.pg_constraint WHERE conname = 'communication_events_reason_check'",
              )
            ).allowed,
          );

        await db.query("BEGIN");

        try {
          await undoLater((sql) => db.query(sql));
          await endLiveReplies();
          await db.query(migrationBody(ROLLBACK));

          const others = (await reasons()).replace(
            "'support_reply'",
            "'another_mail'",
          );

          await db.query(
            `ALTER TABLE public.communication_events
               DROP CONSTRAINT communication_events_reason_check,
               ADD CONSTRAINT communication_events_reason_check ${others} NOT VALID`,
          );

          for (const file of FORWARD) {
            await db.query(migrationBody(file));
          }

          await expect(reasons()).resolves.toBe(
            others.replace(
              "'another_mail'::text",
              "'another_mail'::text, 'support_reply'::text",
            ),
          );
        } finally {
          await db.query("ROLLBACK");
        }
      });
    });
  },
);
