import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  OUR_REPLY,
  deliver,
  fixture,
} from "../issue-2677/support-handover-fixture";
import { rowsOf } from "../issue-2685/al813-skip-harness";
import {
  committed,
  newGift,
  openJournalBench,
  stop,
} from "./outside-journal-bench";
import type { Command, JournalBench } from "./outside-journal-bench";
import {
  FIRST,
  KIND,
  LONG,
  command,
  ordinary,
  startThread,
  transfer,
} from "./outside-journal-handover-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: checkpoint and recovery for confidential handovers",
  { timeout: LONG },
  () => {
    let bench: JournalBench;

    const journal = (commandLine: Command) => bench.run(commandLine);

    beforeEach(async () => {
      bench = await openJournalBench();
    }, LONG);
    afterEach(() => bench?.close(), LONG);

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

    async function clearedCopy() {
      const { url, db } = bench;
      const ids = fixture();
      const { conversation } = await ordinary(db, ids);

      await expect(journal([url, "start"])).resolves.toMatchObject({
        status: 0,
      });

      const intake = await committed(db, () => transfer(db, ids, conversation));

      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "replay", "--apply"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(journal([url, "replay"])).resolves.toMatchObject({
        status: 0,
      });

      return { db, ids, intake };
    }

    async function takeoverAndReplay() {
      const takeover = await journal([bench.url, "write", "--take-over"]);
      const replay = await journal([bench.url, "replay"]);

      return { takeover: takeover.status, replay: replay.status };
    }

    it.each(["removed", "restored"])(
      "will not take over a cleared copy after a receiver is %s",
      async (change) => {
        const { db, ids } = await clearedCopy();

        const designate = (active: boolean) =>
          committed(db, () =>
            command(db, ids, "SECOND", "set_sealed_care_receiver", [
              ids.SECOND,
              active,
            ]),
          );

        await designate(false);

        if (change === "restored") {
          await designate(true);
        }

        await expect(takeoverAndReplay()).resolves.toEqual({
          takeover: "refused",
          replay: 1,
        });
      },
    );

    it("will not take over a cleared copy after a new message alone", async () => {
      const { db, ids, intake } = await clearedCopy();

      const reply = await committed(db, () =>
        deliver(db, readText(ids.TA), { answers: OUR_REPLY }),
      );

      await expect(
        rowsOf(
          db,
          `select intake_id from private.sealed_care_intake_messages
            where tenant_id = $1 and inbound_email_id = $2`,
          [ids.TA, reply.inbound],
        ),
      ).resolves.toEqual([{ intake_id: intake }]);

      await expect(takeoverAndReplay()).resolves.toEqual({
        takeover: "refused",
        replay: 1,
      });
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
      const started = await journal([url, "start"]);
      expect(started.status, started.output).toBe(0);
      const startedHead = store.held.get("head.json") ?? "";
      await committed(bench.db, () => transfer(bench.db, ids, conversation));
      const earlier = await bench.copy();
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
      store.held.set("head.json", startedHead);

      for (const [database, status] of [
        [earlier, 1],
        [twin, "refused"],
      ] as const) {
        await expect(
          journal([
            database,
            "replay",
            "--apply",
            "--receipt",
            started.receipt,
          ]),
        ).resolves.toMatchObject({ status });
        await expect(
          journal([database, "write", "--take-over"]),
        ).resolves.toMatchObject({ status: "refused" });
      }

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

      const head = z
        .looseObject({ digest: z.string() })
        .parse(JSON.parse(store.held.get("head.json") ?? "null"));

      store.held.set(
        "head.json",
        JSON.stringify({ ...head, first: 2, base: head.digest }),
      );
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
  },
);
