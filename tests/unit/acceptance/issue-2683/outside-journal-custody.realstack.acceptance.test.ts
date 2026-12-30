import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { dumpDatabase } from "../../../../scripts/verify/backup-restore-proof.mjs";
import { readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  OUR_REPLY,
  deliver,
  run,
} from "../issue-2677/support-handover-fixture";
import { rowsOf } from "../issue-2685/al813-skip-harness";
import {
  committed,
  connected,
  openJournalBench,
} from "./outside-journal-bench";
import type { Command, JournalBench } from "./outside-journal-bench";
import {
  FIRST,
  KIND,
  LONG,
  command,
  linkCase,
  startThread,
  transfer,
  withCopy,
} from "./outside-journal-handover-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: sealed care custody and emergency review after a restore",
  { timeout: LONG },
  () => {
    let bench: JournalBench;

    const journal = (commandLine: Command) => bench.run(commandLine);

    beforeEach(async () => {
      bench = await openJournalBench();
    }, LONG);
    afterEach(() => bench?.close(), LONG);

    async function caseWithEmergency() {
      const { ids, conversation } = await startThread(bench);
      const { db } = bench;

      return await committed(db, async () => {
        const intake = await transfer(db, ids, conversation);
        const id = await linkCase(db, ids, intake);
        await command(db, ids, "CARER", "set_sealed_care_participant", [
          id,
          ids.SECOND,
          "counselor",
        ]);
        await db.query(
          "update authz.memberships set is_active=false where id=$1",
          [ids.mCARER],
        );
        await command(db, ids, "OUTSIDE", "start_sealed_care_emergency", [
          ids.WORKER,
          randomUUID(),
          "The lead cannot be reached and help is needed now.",
        ]);

        return { ids, caseId: id, intake };
      });
    }

    it.each(["SECOND", "OUTSIDE"] as const)(
      "refuses a copy from before %s became linked to the worker",
      async (who) => {
        const { ids, caseId, intake } = await caseWithEmergency();
        const { db, url, store } = bench;
        await committed(db, async () => {
          await command(db, ids, who, "sealed_care_case", [caseId, null]);
        });
        await expect(journal([url, "write"])).resolves.toMatchObject({
          status: 0,
        });
        const previous = await bench.copy();
        await bench.db.query(
          `insert into public.account_links (tenant_id, user_id, party_id, linked_via)
           values ($1, $2, $3, 'account_claim')`,
          [ids.TA, ids[who], ids.WORKER],
        );
        await expect(journal([url, "write"])).resolves.toMatchObject({
          status: 0,
        });
        const linked = await bench.copy();
        await bench.db.end();

        await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
          status: 0,
        });
        const replay = await journal([previous, "replay", "--apply"]);
        const takeover = await journal([previous, "write", "--take-over"]);
        expect([replay.status, takeover.status]).toEqual([1, "refused"]);

        const outside =
          replay.output + takeover.output + JSON.stringify([...store.held]);

        expect(outside).not.toContain(ids[who]);
        expect(outside).not.toContain(ids.WORKER);

        await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
          status: 0,
        });
        await expect(
          journal([linked, "replay", "--apply"]),
        ).resolves.toMatchObject({ status: 0 });
        await expect(
          journal([linked, "write", "--take-over"]),
        ).resolves.toMatchObject({ status: 0 });
        const current = await connected(linked);

        try {
          await committed(current, async () => {
            await expect(
              run(current, ids, who, "sealed_care_case", [caseId, null]),
            ).resolves.toMatchObject({ code: "P0002", r: null });
            await expect(
              run(current, ids, who, "sealed_care_intake", [intake, null]),
            ).resolves.toMatchObject({ code: "P0002", r: null });
          });
        } finally {
          await current.end();
        }
      },
    );

    it("resumes only the original writer after a cancelled restore without reinstating a receiver", async () => {
      const { ids, conversation } = await startThread(bench);
      const { url, store } = bench;

      const intake = await committed(bench.db, () =>
        transfer(bench.db, ids, conversation),
      );

      expect((await journal([url, "write"])).status).toBe(0);
      const candidate = await bench.copy();
      await committed(bench.db, () =>
        command(bench.db, ids, "SECOND", "set_sealed_care_receiver", [
          ids.CARER,
          false,
        ]),
      );
      const changedCopy = await bench.copy();
      expect((await journal([url, "expect-restore"])).status).toBe(0);
      expect((await journal([candidate, "replay", "--apply"])).status).toBe(0);
      expect((await journal([changedCopy, "replay", "--apply"])).status).toBe(
        1,
      );
      const pending = new Map(store.held);
      expect((await journal([changedCopy, "resume-original"])).status).toBe(
        "refused",
      );
      expect((await journal([url, "resume-original"])).status).toBe("refused");
      expect((await journal([url, "replay", "--apply"])).status).toBe(1);
      expect((await journal([url, "write"])).status).toBe("refused");
      expect((await journal([url, "write", "--take-over"])).status).toBe(
        "refused",
      );
      expect(new Map(store.held)).toEqual(pending);

      const resumed = await journal([url, "resume-original"]);
      expect(resumed.status, resumed.output).toBe(0);
      expect(resumed.output).not.toContain(intake);
      expect(store.held.get(FIRST)).toBe(pending.get(FIRST));
      expect(store.held.get("generation.json")).not.toBe(
        pending.get("generation.json"),
      );
      expect((await journal([candidate, "write", "--take-over"])).status).toBe(
        "refused",
      );
      expect(store.held.get("head.json")).not.toBe(pending.get("head.json"));
      expect((await journal([url, "replay"])).status).toBe(0);
      expect((await journal([candidate, "replay", "--apply"])).status).toBe(1);
      expect((await journal([candidate, "write", "--take-over"])).status).toBe(
        "refused",
      );
      expect((await journal([url, "resume-original"])).status).toBe("refused");
      await expect(
        committed(bench.db, () =>
          run(bench.db, ids, "CARER", "sealed_care_intake", [intake, null]),
        ),
      ).resolves.toMatchObject({ code: "P0002", r: null });
    });

    it("retains a new transfer at the original writer after a cancelled restore", async () => {
      const { ids, conversation } = await startThread(bench);
      const { db, url, store } = bench;
      const intake = await committed(db, () => transfer(db, ids, conversation));
      expect((await journal([url, "expect-restore"])).status).toBe(0);
      expect((await journal([url, "replay", "--apply"])).status).toBe(1);
      const resumed = await journal([url, "resume-original"]);
      expect(resumed.status, resumed.output).toBe(0);
      expect(bench.head().last).toBe(1);
      expect(store.held.get(FIRST)).toContain(KIND);
      expect(store.held.get(FIRST)).not.toContain(intake);
      expect((await journal([url, "replay"])).status).toBe(0);
    });

    it("remembers the removal of a receiver whose Member Care duties had already ended", async () => {
      const { ids, conversation } = await startThread(bench);
      const { db, url } = bench;
      const intake = await committed(db, () => transfer(db, ids, conversation));
      await db.query(
        "update authz.memberships set is_active=false where id=$1",
        [ids.mCARER],
      );
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const inactive = await bench.copy();
      await expect(
        committed(bench.db, () =>
          command(bench.db, ids, "SECOND", "set_sealed_care_receiver", [
            ids.CARER,
            false,
          ]),
        ),
      ).resolves.toEqual({ changed: true });
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const removed = await bench.copy();
      await bench.db.end();

      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      const replay = await journal([inactive, "replay", "--apply"]);
      const takeover = await journal([inactive, "write", "--take-over"]);
      expect([replay.status, takeover.status]).toEqual([1, "refused"]);

      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(
        journal([removed, "replay", "--apply"]),
      ).resolves.toMatchObject({ status: 0 });
      await expect(
        journal([removed, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: 0 });
      const restored = await connected(removed);

      try {
        await committed(restored, async () => {
          await restored.query(
            "update authz.memberships set is_active=true where id=$1",
            [ids.mCARER],
          );
          await expect(
            run(restored, ids, "CARER", "sealed_care_intake", [intake, null]),
          ).resolves.toMatchObject({ code: "P0002", r: null });
        });
      } finally {
        await restored.end();
      }
    });

    it("rejects an old permission to take over after the emergency review", async () => {
      const { ids, caseId } = await caseWithEmergency();
      const { url, store } = bench;
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const pending = await bench.copy();
      const reviewNote = "Confirmed privately with the participant.";
      await committed(bench.db, async () => {
        const result = await command(
          bench.db,
          ids,
          "SECOND",
          "sealed_care_reviews",
          [],
        );

        const { reviews } = z
          .object({
            reviews: z.tuple([
              z.object({ id: z.uuid(), case_id: z.literal(caseId) }),
            ]),
          })
          .parse(result);

        await command(bench.db, ids, "SECOND", "review_sealed_care_emergency", [
          reviews[0].id,
          reviewNote,
          false,
        ]);
      });
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const reviewed = await bench.copy();
      await bench.db.end();
      const old = await connected(pending);

      try {
        await committed(old, async () => {
          await expect(
            command(old, ids, "OUTSIDE", "sealed_care_case", [caseId, null]),
          ).resolves.toMatchObject({ can_take_over: true });
        });
        await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
          status: 0,
        });
        const result = await journal([pending, "replay", "--apply"]);
        const takeover = await journal([pending, "write", "--take-over"]);
        expect([result.status, takeover.status]).toEqual([1, "refused"]);
        expect(
          result.output + takeover.output + JSON.stringify([...store.held]),
        ).not.toContain(reviewNote);
      } finally {
        await old.end();
      }

      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      await expect(
        journal([reviewed, "replay", "--apply"]),
      ).resolves.toMatchObject({ status: 0 });
      await expect(
        journal([reviewed, "write", "--take-over"]),
      ).resolves.toMatchObject({ status: 0 });
      const current = await connected(reviewed);

      try {
        await committed(current, async () => {
          await expect(
            run(current, ids, "OUTSIDE", "take_over_sealed_care_case", [
              caseId,
            ]),
          ).resolves.toMatchObject({
            code: "55000",
            hint: "SEALED_CARE_USE_REVIEWED",
          });
        });
      } finally {
        await current.end();
      }
    });

    it("refuses an impossible closure before effects or disclosure", async () => {
      const { ids, conversation } = await startThread(bench);
      const target = await bench.copy();
      const { db, url, store } = bench;
      await committed(db, () => transfer(db, ids, conversation));
      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });

      const record = store.held.get(FIRST) ?? "";

      const { subject } = z
        .object({ subject: z.uuid(), kind: z.literal(KIND) })
        .parse(JSON.parse(record));

      store.held.set(FIRST, record.replace(KIND, "organization_closed"));
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });
      const copy = await connected(target);

      try {
        const dry = await journal([target, "replay"]);
        const applied = await journal([target, "replay", "--apply"]);
        const report = dry.output + applied.output;

        const state = await rowsOf(
          copy,
          `select status, (select count(*)::int from public.audit_logs where tenant_id=$1 and action='tenant_status_changed') as changes from public.tenants where id=$1`,
          [ids.TA],
        );

        expect({
          state,
          dry: dry.status,
          applied: applied.status,
          disclosed:
            report.includes(subject) || report.includes(readText(ids.TA)),
        }).toEqual({
          state: [{ status: "active", changes: 0 }],
          dry: "refused",
          applied: "refused",
          disclosed: false,
        });
        await expect(
          journal([target, "write", "--take-over"]),
        ).resolves.toMatchObject({ status: "refused" });
      } finally {
        await copy.end();
      }
    });

    it("preserves an unread reply through authorized review of a separate restore", async ({
      onTestFinished,
    }) => {
      const { ids, conversation } = await startThread(bench);
      const { db, url } = bench;

      const intake = await committed(db, async () => {
        const id = await transfer(db, ids, conversation);
        await linkCase(db, ids, id);
        await deliver(db, readText(ids.TA), { answers: OUR_REPLY });

        return id;
      });

      await expect(journal([url, "write"])).resolves.toMatchObject({
        status: 0,
      });
      const dump = dumpDatabase(url);
      onTestFinished(() => dump.remove());
      await db.end();
      await expect(journal([url, "expect-restore"])).resolves.toMatchObject({
        status: 0,
      });

      const checkRead = (copy: Client) =>
        rowsOf(
          copy,
          `select reply_waiting_since is not null as unread,
        (select count(*)::int from private.sealed_care_log
          where tenant_id=$1 and intake_id=$2 and actor_user_id=$3 and action='intake_opened') as openings
        from private.sealed_care_intakes where tenant_id=$1 and id=$2`,
          [ids.TA, intake, ids.CARER],
        );

      await withCopy(dump, async (review, address) => {
        await expect(journal([address, "replay"])).resolves.toMatchObject({
          status: 0,
        });
        await expect(checkRead(review)).resolves.toEqual([
          { unread: true, openings: 0 },
        ]);
        await committed(review, async () => {
          await expect(
            run(review, ids, "OUTSIDE", "sealed_care_intake", [intake, null]),
          ).resolves.toMatchObject({ r: null });

          const opened = await command(
            review,
            ids,
            "CARER",
            "sealed_care_intake",
            [intake, null],
          );

          const { messages } = z
            .object({
              standing: z.literal("lead"),
              messages: z.array(z.unknown()),
            })
            .parse(opened);

          expect(messages).toContainEqual(
            expect.objectContaining({
              kind: "received",
              arrived_after: true,
              text: "Quokka again",
            }),
          );
        });
        await expect(checkRead(review)).resolves.toEqual([
          { unread: false, openings: 1 },
        ]);
        await expect(journal([address, "replay"])).resolves.toMatchObject({
          status: 1,
        });
      });

      await withCopy(dump, async (copy, target) => {
        const dry = await journal([target, "replay"]);
        expect(dry.status, dry.output).toBe(0);
        await expect(
          journal([target, "replay", "--apply"]),
        ).resolves.toMatchObject({ status: 0 });
        await expect(journal([target, "replay"])).resolves.toMatchObject({
          status: 0,
        });
        await expect(
          journal([target, "write", "--take-over"]),
        ).resolves.toMatchObject({ status: 0 });
        await expect(checkRead(copy)).resolves.toEqual([
          { unread: true, openings: 0 },
        ]);
        expect(dry.output).toContain(
          "separate isolated copy of the same backup",
        );
      });
    });
  },
);
