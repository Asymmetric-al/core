import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { dumpDatabase } from "../../../../scripts/verify/backup-restore-proof.mjs";
import { readRows, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migrationBody,
} from "../issue-2674/harness";
import {
  OUR_REPLY,
  actAs,
  deliver,
  fixture,
  run,
  work,
} from "../issue-2677/support-handover-fixture";
import type { FixtureIds } from "../issue-2677/support-handover-fixture";
import { rowsOf } from "../issue-2685/al813-skip-harness";
import {
  committed,
  connected,
  newGift,
  openJournalBench,
  stateOf,
  stop,
} from "./outside-journal-bench";
import type { Command, JournalBench } from "./outside-journal-bench";
import {
  FIRST,
  KIND,
  LONG,
  command,
  linkCase,
  ordinary,
  startThread,
  transfer,
  withCopy,
} from "./outside-journal-handover-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const visible = (db: Client, conversation: string) =>
  rowsOf(
    db,
    `select tenant_id,subject from public.support_conversations where id=$1 order by subject`,
    [conversation],
  );

async function reportInputs(db: Client, ids: FixtureIds) {
  return await committed(db, async () => {
    await actAs(db, ids, "COLLEAGUE");

    const { rows } = await db.query(
      `select
        current_user as reader,
        (select count(*)::int from public.support_conversations where tenant_id=$1) as volume,
        (select count(*)::int from public.support_conversations where tenant_id=$1 and subject ilike '%Quokka%') as matches,
        (select count(*)::int from public.support_messages where tenant_id=$1 and type='email' and not is_private) as messages`,
      [ids.TA],
    );

    return readRows(rows);
  });
}

describe.skipIf(!ADMIN_URL)(
  "AL-2683: confidential handover after a restore",
  { timeout: LONG },
  () => {
    let bench: JournalBench;

    const journal = (commandLine: Command) => bench.run(commandLine);

    beforeEach(async () => {
      bench = await openJournalBench();
    }, LONG);
    afterEach(() => bench?.close(), LONG);

    it("keeps a stale bulk move out of the handed-over conversation's history", async () => {
      const { ids, conversation } = await startThread(bench);
      const { db, url } = bench;

      const neighbour = await committed(db, async () => {
        await db.query(
          `insert into public.support_inboxes
             (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
           values ($1, 'billing', 'Billing', 'billing@org.example.test', 'billing@org.example.test', 'Billing', false)`,
          [ids.TA],
        );

        const invoice = await deliver(db, readText(ids.TA), {
          messageId: "<invoice@field.example.test>",
          subject: "An invoice",
        });

        return readText(invoice.conversation);
      });

      await committed(db, () => transfer(db, ids, conversation));

      const move = (selection: string[], destination = "billing") =>
        committed(db, () =>
          command(db, ids, "COLLEAGUE", "support_bulk_move_conversations", [
            ids.TA,
            selection,
            destination,
            "Filing bills",
            false,
          ]),
        );

      const missing = {
        conversationId: conversation,
        status: "failed",
        code: "conversation_not_found",
      };

      const moved = { conversationId: neighbour, status: "moved" };
      const unknown = { ...missing, conversationId: "unknown" };
      const stale = await move([conversation]);
      const shared = await move([conversation, neighbour, "unknown"]);

      expect(shared).toMatchObject({
        status: "partial",
        moved: 1,
        failed: 2,
        items: [missing, moved, unknown],
      });

      const { batchOperationId } = z
        .object({ batchOperationId: z.uuid() })
        .parse(shared);

      const retried = await committed(db, () =>
        command(db, ids, "COLLEAGUE", "support_retry_bulk_move", [
          ids.TA,
          batchOperationId,
          false,
        ]),
      );

      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      expect(stale).toMatchObject({
        batchOperationId: null,
        status: "partial",
        moved: 0,
        failed: 1,
        items: [missing],
      });
      expect(retried).toMatchObject({
        status: "retried",
        moved: 1,
        failed: 1,
        items: [moved, unknown],
      });
      await expect(
        rowsOf(
          db,
          "select id, items, status from public.support_bulk_move_operations where tenant_id = $1",
          [ids.TA],
        ),
      ).resolves.toMatchObject([
        { id: batchOperationId, items: [moved, unknown], status: "partial" },
      ]);
      await expect(
        move([neighbour, conversation], "inbox"),
      ).resolves.toMatchObject({
        status: "partial",
        items: [moved, missing],
      });
      await expect(
        rowsOf(
          db,
          `select items, status from public.support_bulk_move_operations
             where tenant_id = $1 and destination_inbox_id = 'inbox'`,
          [ids.TA],
        ),
      ).resolves.toMatchObject([{ items: [moved], status: "completed" }]);

      const target = await bench.copy();
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(
        journal([target, "replay", "--apply"]),
      ).resolves.toMatchObject({ status: 0 });
      await expect(
        journal([target, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: 0 });
    });

    it("matches the withdrawn provider ID before replay and again before takeover", async () => {
      const { ids, conversation, inbound } = await startThread(bench);
      const { db, url, store } = bench;
      await committed(db, () => transfer(db, ids, conversation));

      const reply = await committed(db, () =>
        deliver(db, readText(ids.TA), { answers: OUR_REPLY }),
      );

      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const target = await bench.copy();
      const copy = await connected(target);

      try {
        await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
          status: 0,
        });

        const [held] = await rowsOf(
          copy,
          "select resend_email_id from public.email_inbound_messages where tenant_id=$1 and id=$2",
          [ids.TA, inbound],
        );

        const provider = readText(held?.resend_email_id);

        const changeProvider = (connection: Client, message: string) =>
          connection.query(
            "update public.email_inbound_messages set resend_email_id=gen_random_uuid()::text where tenant_id=$1 and id=$2",
            [ids.TA, message],
          );

        await changeProvider(copy, inbound);

        const replay = await journal([target, "replay", "--apply"]);
        const takeover = await journal([target, "write", "--take-over"]);
        expect([replay.status, takeover.status]).toEqual([1, "refused"]);
        expect(
          replay.output + takeover.output + JSON.stringify([...store.held]),
        ).not.toContain(provider);

        await expect(
          journal([url, "replay", "--apply"]),
        ).resolves.toMatchObject({ status: 0 });
        await committed(bench.db, async () => {
          await expect(
            work(bench.db, "mail_inbound_store", [
              {
                tenant_id: ids.TA,
                resend_email_id: provider,
                event_id: randomUUID(),
              },
            ]),
          ).resolves.toMatchObject({
            code: null,
            r: { created: false, id: inbound },
          });
        });
        await changeProvider(bench.db, reply.inbound);
        await expect(journal([url, "replay"])).resolves.toMatchObject({
          status: 1,
        });
        await expect(
          journal([url, "write", "--take-over"]),
        ).resolves.toMatchObject({ status: "refused" });
      } finally {
        await copy.end();
      }
    });

    it("records only a committed human transfer and never reuses the source key", async () => {
      const { db, url, store } = bench;
      const first = fixture();
      const early = await ordinary(db, first);
      await committed(db, () => transfer(db, first, early.conversation));
      await expect(
        rowsOf(db, "SELECT kind FROM private.outside_journal_records"),
      ).resolves.toEqual([]);
      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });

      const ids = fixture();
      const { conversation } = await ordinary(db, ids);

      const sources = () =>
        rowsOf(
          db,
          "select source_id from private.outside_journal_sources where tenant_id=$1 and conversation_id=$2",
          [ids.TB, conversation],
        );

      const original = await sources();
      expect(original).toHaveLength(1);
      await db.query(
        "delete from public.support_conversations where tenant_id=$1 and id=$2",
        [ids.TB, conversation],
      );
      await db.query(
        "insert into public.support_conversations (tenant_id,id,inbox_id,subject,external_contact_email) values ($1,$2,'inbox','Different','other@example.test')",
        [ids.TB, conversation],
      );
      await expect(sources()).resolves.toHaveLength(1);
      await expect(sources()).resolves.not.toEqual(original);
      await db.query("begin");

      try {
        await transfer(db, ids, conversation);
        await expect(
          rowsOf(db, "select kind from private.outside_journal_records"),
        ).resolves.toEqual([{ kind: KIND }]);
      } finally {
        await db.query("rollback");
      }

      await db.query(
        "insert into private.sealed_care_intakes (tenant_id,source,subject,sender_email,support_record) values ($1,'email','Separate','mail@example.test','{}')",
        [ids.TB],
      );
      await expect(
        rowsOf(db, "select kind from private.outside_journal_records"),
      ).resolves.toEqual([]);

      const second = await connected(url);

      try {
        await Promise.all(
          [db, second].map(async (client) => {
            await committed(client, async () => {
              await expect(
                command(client, ids, "AGENT", "transfer_support_conversation", [
                  conversation,
                ]),
              ).resolves.toEqual({ transferred: true });
            });
          }),
        );
      } finally {
        await second.end();
      }

      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      expect(bench.head().last).toBe(1);
      const outside = JSON.stringify([...store.held]);

      for (const word of [
        conversation,
        ids.CARER,
        ids.AGENT,
        "Quokka",
        "wren@",
        "Lantern",
        "case_id",
        "intake_id",
      ]) {
        expect(outside).not.toContain(word);
      }
    });

    it("will not bless a missing, disguised or changed handover, even in a closed organization", async () => {
      const { db, url, store } = bench;
      const ids = fixture();
      const { conversation } = await ordinary(db, ids);
      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      const intake = await committed(db, () => transfer(db, ids, conversation));
      await db.query("update public.tenants set status='closed' where id=$1", [
        ids.TA,
      ]);
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const file = store.held.get(FIRST) ?? "";
      const head = store.held.get("head.json") ?? "";
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });

      const check = async () => {
        const replay = await journal([url, "replay", "--apply"]);
        expect(replay.status, replay.output).toBe(1);
        expect(replay.output).not.toContain(KIND);
        await expect(journal([url, "resume-original"])).resolves.toMatchObject({
          status: "refused",
        });
        await expect(
          journal([url, "write", "--take-over"]),
        ).resolves.toMatchObject({ status: "refused" });
      };

      for (const wrong of [
        file.replace(readText(ids.TA), readText(ids.TB)),
        file.replace(/"subject":"[^"]+"/, `"subject":"${randomUUID()}"`),
      ]) {
        store.held.set(FIRST, wrong);
        await check();
      }

      store.held.set(FIRST, file);
      store.held.set(
        "head.json",
        head.replace(/"checkpoint":"[^"]+"/, `"checkpoint":"${randomUUID()}"`),
      );
      await check();
      store.held.set("head.json", head);

      await db.query(
        "delete from private.outside_journal_records where kind=$1",
        [KIND],
      );
      await check();
      await db.query(
        "delete from private.outside_journal_kinds where kind=$1",
        [KIND],
      );
      await expect(
        journal([url, "replay", "--apply", "--older-backup"]),
      ).resolves.toMatchObject({ status: "refused" });
      await expect(
        journal([url, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: "refused" });
      await expect(
        rowsOf(db, "select id from private.sealed_care_intakes where id=$1", [
          intake,
        ]),
      ).resolves.toEqual([{ id: intake }]);
    });

    it("holds back a transfer that arrived during replay or after clearance", async () => {
      const { url, db, store } = bench;
      const ids = fixture();
      const { conversation } = await ordinary(db, ids);
      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      store.onceBefore(`GET ${FIRST}`, async () => {
        await committed(db, () => transfer(db, ids, conversation));
      });
      await expect(journal([url, "replay", "--apply"])).resolves.toMatchObject({
        status: 1,
      });
      await expect(
        journal([url, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: "refused" });
      await expect(
        rowsOf(
          db,
          "select kind from private.outside_journal_records where position is null",
        ),
      ).resolves.toEqual([{ kind: KIND }]);
    });

    it("will not take over a cleared copy after a change to its recipients or messages", async () => {
      const { url, db } = bench;
      const ids = fixture();
      const { conversation } = await ordinary(db, ids);
      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      await committed(db, () => transfer(db, ids, conversation));
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "replay", "--apply"])).resolves.toMatchObject({
        status: 0,
      });
      await committed(db, () =>
        command(db, ids, "SECOND", "set_sealed_care_receiver", [
          ids.SECOND,
          false,
        ]),
      );
      await expect(
        journal([url, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: "refused" });
      await expect(journal([url, "replay"])).resolves.toMatchObject({
        status: 1,
      });
      await committed(db, () =>
        command(db, ids, "SECOND", "set_sealed_care_receiver", [
          ids.SECOND,
          true,
        ]),
      );
      await committed(db, () =>
        deliver(db, readText(ids.TA), { answers: OUR_REPLY }),
      );
      await expect(
        journal([url, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: "refused" });
    });

    it("refuses replay and takeover when a handover survives a gap after the last checkpoint", async () => {
      const ids = fixture();
      const { url, store } = bench;
      const { conversation } = await ordinary(bench.db, ids);
      const gift = await newGift(bench.db);
      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      const backup = await bench.copy();
      await stop(bench.db, gift);
      await committed(bench.db, () => transfer(bench.db, ids, conversation));
      store.refuseOnce("PUT head.json");
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: "refused",
      });
      expect(bench.head().last).toBe(0);
      expect(store.held.get(FIRST)).toContain(gift.group);
      const second = "records/000000000002.json";
      const handover = store.held.get(second) ?? "";
      expect(handover).toContain(KIND);
      store.held.delete(FIRST);
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      const replay = await journal([backup, "replay", "--apply"]);
      expect(replay.status).toBe("refused");
      expect(replay.output).toContain(FIRST);
      store.held.delete(second);
      await expect(
        journal([backup, "replay", "--apply"]),
      ).resolves.toMatchObject({
        status: 0,
      });
      store.held.set(second, handover);
      const takeover = await journal([backup, "write", "--take-over"]);
      expect(takeover.status).toBe("refused");
      expect(takeover.output).toContain(FIRST);
    });

    it("requires the verified target and refuses a record beyond the last checkpoint", async () => {
      const ids = fixture();
      const { url, store } = bench;
      const { conversation } = await ordinary(bench.db, ids);
      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      await committed(bench.db, () => transfer(bench.db, ids, conversation));
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const twin = await bench.copy();
      await expect(
        journal([twin, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: "refused" });
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      const head = store.held.get("head.json") ?? "";
      store.held.set("head.json", head.replace('"last":1', '"last":0'));
      await expect(journal([twin, "replay", "--apply"])).resolves.toMatchObject(
        { status: 1 },
      );
      await expect(
        journal([twin, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: "refused" });
      store.held.set("head.json", head);
      await expect(journal([twin, "replay", "--apply"])).resolves.toMatchObject(
        { status: 0 },
      );
      await expect(
        journal([twin, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: 0 });
    });

    it("rechecks the original when positions expire and mail becomes visible again", async () => {
      const { db, url, store } = bench;
      const ids = fixture();
      const { conversation, inbound } = await ordinary(db, ids);
      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      await committed(db, () => transfer(db, ids, conversation));
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const head = store.held.get("head.json") ?? "";
      store.held.set("head.json", head.replace('"first":1', '"first":2'));
      store.held.delete(FIRST);
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "replay"])).resolves.toMatchObject({
        status: 0,
      });
      await db.query(
        "update public.email_inbound_messages set parsed_text='Restored by mistake' where id=$1",
        [inbound],
      );
      await expect(journal([url, "replay", "--apply"])).resolves.toMatchObject({
        status: 1,
      });
      await expect(journal([url, "resume-original"])).resolves.toMatchObject({
        status: "refused",
      });
      await expect(
        journal([url, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: "refused" });
    });

    it.each([
      { label: "a transfer", withStop: false, uploaded: 0 },
      { label: "a stop before a transfer", withStop: true, uploaded: 0 },
      {
        label: "a transfer after an uploaded stop",
        withStop: true,
        uploaded: 1,
      },
    ])(
      "resumes the original after numbering but failing to upload $label",
      async ({ withStop, uploaded }) => {
        const { db, url, store } = bench;
        const { ids, conversation } = await startThread(bench);
        const gift = withStop ? await newGift(db) : null;

        if (gift) {
          await stop(db, gift);
        }

        const intake = await committed(db, () =>
          transfer(db, ids, conversation),
        );

        const second = "records/000000000002.json";
        store.refuseOnce(`PUT ${uploaded ? second : FIRST}`);
        expect((await journal([url, "write"])).status).toBe("refused");
        expect(bench.head().last).toBe(0);
        expect(store.held.has(FIRST)).toBe(uploaded === 1);
        expect(store.held.has(second)).toBe(false);
        const prefix = store.held.get(FIRST);
        expect((await journal([url, "expect-restore"])).status).toBe(0);
        expect((await journal([url, "replay", "--apply"])).status).toBe(1);
        expect((await journal([url, "write"])).status).toBe("refused");
        const resumed = await journal([url, "resume-original"]);
        expect(resumed.status, resumed.output).toBe(0);
        expect(bench.head().last).toBe(withStop ? 2 : 1);
        expect(store.held.get(withStop ? second : FIRST)).toContain(KIND);
        expect(store.held.get(withStop ? second : FIRST)).not.toContain(intake);

        const firstDecision = store.held.get(FIRST);
        expect(firstDecision).toContain(gift?.group ?? KIND);
        expect(uploaded === 1 ? firstDecision : undefined).toBe(prefix);

        expect((await journal([url, "replay"])).status).toBe(0);
      },
    );

    it("refuses a changed gift stop before replay can replace the original evidence", async () => {
      const { db, url, store } = bench;
      const { ids, conversation } = await startThread(bench);
      const gift = await newGift(db);
      await stop(db, gift);
      await committed(db, () => transfer(db, ids, conversation));
      store.refuseOnce("PUT records/000000000002.json");
      expect((await journal([url, "write"])).status).toBe("refused");
      const prefix = store.held.get(FIRST) ?? "";

      const changed = prefix.replace(
        /"recordedAt":"[^"]+"/,
        '"recordedAt":"2023-01-10T00:00:00.000000Z"',
      );

      expect(changed).not.toBe(prefix);
      store.held.set(FIRST, changed);
      expect((await journal([url, "expect-restore"])).status).toBe(0);
      expect((await journal([url, "replay", "--apply"])).status).toBe(
        "refused",
      );
      expect((await journal([url, "resume-original"])).status).toBe("refused");
      store.held.set(FIRST, prefix);
      expect((await journal([url, "replay", "--apply"])).status).toBe(1);
      expect((await journal([url, "resume-original"])).status).toBe(0);
      expect(store.held.get(FIRST)).toBe(prefix);
    });

    it.each(["upload", "verification"])(
      "resumes the original after a failed checkpoint %s",
      async (failure) => {
        const { db, url, store } = bench;
        const { ids, conversation } = await startThread(bench);
        await committed(db, () => transfer(db, ids, conversation));
        expect((await journal([url, "write"])).status).toBe(0);
        const prefix = store.held.get(FIRST);
        const head = store.held.get("head.json");
        await committed(db, () =>
          command(db, ids, "SECOND", "set_sealed_care_receiver", [
            ids.CARER,
            false,
          ]),
        );

        if (failure === "upload") {
          store.refuseOnce("PUT head.json");
        } else {
          store.onceBefore("PUT head.json", () => {
            store.refuseOnce("GET head.json");
          });
        }

        expect((await journal([url, "write"])).status).toBe("refused");
        expect(store.held.get("head.json") === head).toBe(failure === "upload");

        if (failure === "verification") {
          await committed(db, () =>
            command(db, ids, "SECOND", "set_sealed_care_receiver", [
              ids.SECOND,
              false,
            ]),
          );
        }

        expect((await journal([url, "expect-restore"])).status).toBe(0);
        expect((await journal([url, "replay", "--apply"])).status).toBe(1);
        const resumed = await journal([url, "resume-original"]);
        expect(resumed.status, resumed.output).toBe(0);
        expect(store.held.get(FIRST)).toBe(prefix);
        expect(store.held.get("head.json")).not.toBe(head);
        expect((await journal([url, "replay"])).status).toBe(0);
      },
    );

    it("refuses a different uploaded transfer past the last checkpoint", async () => {
      const { db, url, store } = bench;
      const { ids, conversation } = await startThread(bench);
      await committed(db, () => transfer(db, ids, conversation));
      store.refuseOnce("PUT head.json");
      expect((await journal([url, "write"])).status).toBe("refused");
      const transferFile = store.held.get(FIRST) ?? "";

      const other = transferFile.replace(
        /"subject":"[^"]+"/,
        `"subject":"${randomUUID()}"`,
      );

      expect(other).not.toBe(transferFile);
      store.held.set(FIRST, other);
      expect((await journal([url, "expect-restore"])).status).toBe(0);
      expect((await journal([url, "replay", "--apply"])).status).toBe(1);
      const before = new Map(store.held);
      expect((await journal([url, "resume-original"])).status).toBe("refused");
      expect(store.held).toEqual(before);
      store.held.set(FIRST, transferFile);
      const resumed = await journal([url, "resume-original"]);
      expect(resumed.status, resumed.output).toBe(0);
      expect(store.held.get(FIRST)).toBe(transferFile);
      expect((await journal([url, "replay"])).status).toBe(0);
    });

    it("cannot resume with a lost checkpoint for an earlier transfer", async () => {
      const { db, url, store } = bench;
      const ids = fixture();
      const { conversation } = await ordinary(db, ids);
      expect((await journal([url, "start"])).status).toBe(0);
      await committed(db, () => transfer(db, ids, conversation));
      expect((await journal([url, "write"])).status).toBe(0);
      const head = store.held.get("head.json") ?? "";
      store.held.set(
        "head.json",
        head.replace(/"checkpoint":"[^"]+"/, '"checkpoint":null'),
      );
      await db.query(
        "update private.outside_journal_kinds set handover_cut=null, handover_state=null where kind=$1",
        [KIND],
      );
      expect((await journal([url, "expect-restore"])).status).toBe(0);
      expect((await journal([url, "replay", "--apply"])).status).toBe(1);
      const held = new Map(store.held);
      expect((await journal([url, "resume-original"])).status).toBe("refused");
      expect(store.held).toEqual(held);
    });

    it("rolls back and reapplies an unused installation, refusing to discard active evidence", async () => {
      const { db, url } = bench;
      const migration = "20270357366701_al2683_journal_handover.sql";
      const down = migrationBody(`supabase/migrations/rollback_${migration}`);

      await db.query("begin");

      try {
        await db.query(down);
        await expect(
          rowsOf(
            db,
            "select to_regclass('private.outside_journal_sources') as sources",
          ),
        ).resolves.toEqual([{ sources: null }]);
        await db.query(migrationBody(`supabase/migrations/${migration}`));
        await expect(
          rowsOf(
            db,
            "select private.outside_journal_handover_state() = ''::bytea as empty",
          ),
        ).resolves.toEqual([{ empty: true }]);
      } finally {
        await db.query("rollback");
      }

      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });
      await db.query("begin");

      try {
        await expect(db.query(down)).rejects.toMatchObject({ code: "55000" });
      } finally {
        await db.query("rollback");
      }
    });

    it("refuses the public and the old receiver copies, then reconciles the final confidential backup without the old writer", async ({
      onTestFinished,
    }) => {
      const { db, url, store } = bench;
      const ids = fixture();
      const { conversation, inbound } = await ordinary(db, ids);
      await expect(reportInputs(db, ids)).resolves.toEqual([
        { reader: "authenticated", volume: 1, matches: 1, messages: 3 },
      ]);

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
        const id = await linkCase(db, ids, intake);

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
          organization: z.literal(readText(ids.TA)),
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
          await expect(journal([target, "replay"])).resolves.toMatchObject({
            status: 0,
          });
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
              const missing = await run(copy, ids, who, "sealed_care_intake", [
                randomUUID(),
                null,
              ]);

              expect(missing.r).toBeNull();
              await expect(
                run(copy, ids, who, "sealed_care_intake", [intake, null]),
              ).resolves.toEqual(missing);
            }

            await deliver(copy, readText(ids.TA), { answers: OUR_REPLY });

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
          await expect(reportInputs(copy, ids)).resolves.toEqual([
            { reader: "authenticated", volume: 0, matches: 0, messages: 0 },
          ]);
        });
      }
    });
  },
);
