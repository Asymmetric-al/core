import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  dumpDatabase,
  restoreIntoNewServer,
} from "../../../../scripts/verify/backup-restore-proof.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  OUR_REPLY,
  deliver,
  fixture,
  insertFixture,
  run,
  seedConversation,
} from "../issue-2677/support-handover-fixture";
import type {
  FixtureIds,
  Person,
} from "../issue-2677/support-handover-fixture";
import { rowsOf } from "../issue-2685/al813-skip-harness";
import {
  committed,
  connected,
  newGift,
  openJournalBench,
  stateOf,
  stop,
} from "./outside-journal-bench";
import type { JournalBench } from "./outside-journal-bench";

const LONG = 240_000;
const KIND = "support_transferred";
const FIRST = "records/000000000001.json";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

async function command(
  db: Client,
  ids: FixtureIds,
  who: Person,
  fn: string,
  args: unknown[],
) {
  const answer = await run(db, ids, who, fn, args);
  expect(answer.code, answer.message).toBeNull();

  return answer.r;
}

async function ordinary(db: Client, ids: FixtureIds) {
  return await committed(db, async () => {
    await insertFixture(db, ids);

    for (const who of ["CARER", "SECOND"] as const) {
      await command(db, ids, who, "set_sealed_care_receiver", [ids[who], true]);
    }

    const thread = await seedConversation(db, ids.TA);
    await db.query(
      `insert into public.support_conversations (tenant_id,id,inbox_id,subject,external_contact_email)
      values ($1,$2,'inbox','Neighbour','neighbour@example.test')`,
      [ids.TB, thread.conversation],
    );

    return thread;
  });
}

async function transfer(db: Client, ids: FixtureIds, conversation: string) {
  await expect(
    command(db, ids, "AGENT", "transfer_support_conversation", [conversation]),
  ).resolves.toEqual({ transferred: true });

  const intakes = await command(db, ids, "CARER", "sealed_care_intakes", [
    false,
    null,
    null,
  ]);

  return z
    .object({ items: z.tuple([z.object({ id: z.uuid() })]) })
    .parse(intakes).items[0].id;
}

const visible = (db: Client, conversation: string) =>
  rowsOf(
    db,
    `select tenant_id,subject from public.support_conversations where id=$1 order by subject`,
    [conversation],
  );

async function withCopy(
  dump: ReturnType<typeof dumpDatabase>,
  check: (db: Client, url: string) => Promise<void>,
) {
  const restored = await restoreIntoNewServer(dump);

  try {
    const db = await connected(restored.url);

    try {
      await check(db, restored.url);
    } finally {
      await db.end();
    }
  } finally {
    restored.stop();
  }
}

describe.skipIf(!ADMIN_URL)(
  "AL-2683: confidential handover after a restore",
  { timeout: LONG },
  () => {
    let bench: JournalBench;
    beforeEach(async () => {
      bench = await openJournalBench();
    }, LONG);
    afterEach(() => bench?.close(), LONG);

    it("refuses the public and the old receiver copies, then reconciles the final confidential backup without the old writer", async ({
      onTestFinished,
    }) => {
      const { db, url, store, run: journal } = bench;
      const ids = fixture();
      const { conversation, inbound } = await ordinary(db, ids);
      const gift = await newGift(db);

      const backup = () => {
        const dump = dumpDatabase(url);
        onTestFinished(() => dump.remove());

        return dump;
      };

      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      const before = backup();
      const intake = await committed(db, () => transfer(db, ids, conversation));
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const waiting = backup();

      const caseId = await committed(db, async () => {
        const result = await command(
          db,
          ids,
          "CARER",
          "start_sealed_care_case_from_intake",
          [intake, ids.WORKER, randomUUID(), "Private reason"],
        );

        const { id } = z.object({ id: z.uuid() }).parse(result);

        for (const role of ["counselor", null]) {
          await command(db, ids, "CARER", "set_sealed_care_participant", [
            id,
            ids.OUTSIDE,
            role,
          ]);
        }

        return id;
      });

      await stop(db, gift);
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const final = backup();
      await db.end();
      const neighbour = [{ tenant_id: ids.TB, subject: "Neighbour" }];

      for (const dump of [before, waiting]) {
        await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
          status: 0,
        });
        await withCopy(dump, async (copy, target) => {
          const old = await visible(copy, conversation);
          expect(old).toHaveLength(dump === before ? 2 : 1);

          for (const flags of [[], ["--apply"]]) {
            const result = await journal([target, "replay", ...flags]);
            expect(result.status, result.output).toBe(1);
            expect(result.output).toContain("Not complete.");

            for (const value of [
              KIND,
              conversation,
              inbound,
              intake,
              caseId,
              ids.TA,
              "Quokka",
            ]) {
              expect(result.output).not.toContain(value);
            }

            await expect(visible(copy, conversation)).resolves.toEqual(old);
            await expect(stateOf(copy, gift)).resolves.toMatchObject({
              gift: flags.length ? "stop_pending" : "active",
            });
          }

          await expect(
            journal([target, "replay", "--apply", "--leave-out", "1"]),
          ).resolves.toMatchObject({ status: "refused" });
          await expect(
            journal([target, "write", "--take-over"]),
          ).resolves.toMatchObject({ status: "refused" });
        });
      }

      const entry = z
        .strictObject({
          version: z.literal(1),
          position: z.literal(1),
          kind: z.literal(KIND),
          subject: z.uuid(),
          organization: z.literal(ids.TA),
          recordedAt: z.iso.datetime(),
        })
        .parse(JSON.parse(store.held.get(FIRST) ?? "null"));

      expect([conversation, intake, caseId, ids.WORKER, inbound]).not.toContain(
        entry.subject,
      );

      for (const dump of [final, final]) {
        await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
          status: 0,
        });
        await withCopy(dump, async (copy, target) => {
          const result = await journal([target, "replay", "--apply"]);
          expect(result.status, result.output).toBe(0);
          await expect(
            journal([target, "replay", "--apply"]),
          ).resolves.toMatchObject({ status: "refused" });
          await expect(
            journal([target, "write", "--take-over"]),
          ).resolves.toMatchObject({ status: 0 });
          await expect(visible(copy, conversation)).resolves.toEqual(neighbour);
          await expect(
            rowsOf(
              copy,
              "select id from public.support_messages where tenant_id=$1",
              [ids.TA],
            ),
          ).resolves.toEqual([]);
          await expect(
            rowsOf(
              copy,
              "select id from public.email_inbound_messages where id=$1 and withdrawn_at is not null and parsed_text is null",
              [inbound],
            ),
          ).resolves.toEqual([{ id: inbound }]);
          await expect(
            rowsOf(
              copy,
              "select action from private.sealed_care_log where intake_id=$1 and action='intake_transferred'",
              [intake],
            ),
          ).resolves.toEqual([{ action: "intake_transferred" }]);
          await committed(copy, async () => {
            await expect(
              command(
                copy,
                ids,
                "AGENT",
                "support_conversation_was_transferred",
                [conversation],
              ),
            ).resolves.toBe(true);

            for (const who of [
              "SECOND",
              "OUTSIDE",
              "ADMIN",
              "BRAVO",
            ] as const) {
              await expect(
                run(copy, ids, who, "sealed_care_intake", [intake, null]),
              ).resolves.toMatchObject({ r: null });
            }

            await deliver(copy, ids.TA, { answers: OUR_REPLY });

            const opened = await command(
              copy,
              ids,
              "CARER",
              "sealed_care_intake",
              [intake, null],
            );

            expect(opened).toMatchObject({
              case: { id: caseId },
              standing: "lead",
            });
            expect(
              z.object({ messages: z.array(z.unknown()) }).parse(opened)
                .messages,
            ).toHaveLength(4);
          });
          await expect(visible(copy, conversation)).resolves.toEqual(neighbour);
        });
      }
    });
  },
);
