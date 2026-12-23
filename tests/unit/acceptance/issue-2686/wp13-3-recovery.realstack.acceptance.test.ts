import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { assert, describe, expect, it, test } from "vitest";

import type { Tick } from "@asym/database/types";

import {
  isInteger,
  readRequiredRow,
  readRows,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  callAsActor,
  demoteAssignment,
  readImportBatchRpc,
  resetRole,
  resumeImportRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
} from "./wp13-0-harness";
import type { ImportActor, ImportWorld } from "./wp13-0-harness";
import {
  applyUntilSettled,
  batchRow,
  claimFor,
  commitSealed,
  fileTotals,
  fixtureId,
  giftRow,
  ok,
  sealGiftFile,
  seedDonor,
  seedForeignDonorBatch,
  setupPostingSuite,
  staleOf,
} from "./wp13-3-harness";
import type { SealedBatch } from "./wp13-3-harness";

const SOURCE = "legacy_crm";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2686 WP13 lane 3: import recovery, locking and reversal",
  () => {
    const { db, fresh, importFile, giftTotals, outcomes, summary } =
      setupPostingSuite();

    async function expireLease(batchId: string) {
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET lease_until = now() - interval '1 second',
                next_at = now() - interval '1 second'
          WHERE id = $1`,
        [batchId],
      );
    }

    it("resumes after a worker dies holding a lease and after one is killed mid-transaction, and the totals still match", async () => {
      const { w, targets } = await fresh();

      const rows = Array.from({ length: 12 }, (_, i) =>
        giftRow(SOURCE, `g-${i + 1}`, targets, {
          lines: [{ kind: "fund", amount: String(1000 + i) }],
        }),
      );

      const total = fileTotals(rows, w.A.entity)[`${w.A.entity}/usd`];
      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, rows);
      ok(await commitSealed(db, w.A.admin, sealed));

      const first = await claimFor(db, "apply", sealed.batchId);
      expect(
        ok(
          await applyImportChunkRpc(db, {
            p_batch_id: sealed.batchId,
            p_attempt: first.attempt,
          }),
        ),
      ).toEqual({ state: "committing", cursor: 5, problem: null });

      const lost = await claimFor(db, "apply", sealed.batchId);
      await expireLease(sealed.batchId);
      const retaken = await claimFor(db, "apply", sealed.batchId);
      expect([retaken.attempt, retaken.cursor]).toEqual([lost.attempt + 1, 5]);

      const late = await applyImportChunkRpc(db, {
        p_batch_id: sealed.batchId,
        p_attempt: lost.attempt,
      });

      expect(late.ok ? "applied" : late.code).toBe("40001");

      const killed = new Client({ connectionString: ADMIN_URL });
      killed.on("error", () => undefined);

      try {
        await killed.connect();

        const pid = await killed.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );

        await killed.query("BEGIN");
        await killed.query("SET LOCAL ROLE service_role");

        const applied = await killed.query<{ tick: Tick }>(
          "SELECT public.apply_import_chunk($1, $2) AS tick",
          [sealed.batchId, retaken.attempt],
        );

        expect(readRequiredRow(applied.rows[0]).tick).toEqual({
          state: "committing",
          cursor: 10,
          problem: null,
        });
        await resetRole(killed);

        const inside = await killed.query<{ gifts: number }>(
          "SELECT count(*)::int AS gifts FROM public.posted_gifts WHERE tenant_id = $1 AND import_batch_id = $2",
          [w.A.tenant, sealed.batchId],
        );

        expect(inside.rows).toEqual([{ gifts: 10 }]);
        expect((await giftTotals(w.A.tenant)).gifts).toBe(5);

        const termination = await db.query<{ terminated: boolean }>(
          "SELECT pg_terminate_backend($1, 5000) AS terminated",
          [readRequiredRow(pid.rows[0]).pid],
        );

        expect(termination.rows).toEqual([{ terminated: true }]);
      } finally {
        await killed.end();
      }

      expect((await batchRow(db, sealed.batchId)).cursor).toBe("5");
      expect((await giftTotals(w.A.tenant)).gifts).toBe(5);
      await expireLease(sealed.batchId);

      const run = await applyUntilSettled(db, sealed.batchId);

      expect(run.ticks.map(ok)).toEqual([
        { state: "committing", cursor: 10, problem: null },
        { state: "committed", cursor: 12, problem: null },
      ]);

      const settled = await batchRow(db, sealed.batchId);
      expect(settled.state).toBe("committed");
      expect(settled.actual).toEqual(summary(rows, w.A.entity, 12));
      await expect(giftTotals(w.A.tenant)).resolves.toEqual({
        gifts: 12,
        keys: 12,
        amount: total,
        lines: total,
      });
      expect(
        (await outcomes(w.A.tenant, sealed.batchId)).map((o) => o.row_no),
      ).toEqual(rows.map((_, i) => i + 1));
    });

    async function expectPausedAtSecondRow(
      tenant: string,
      sealed: SealedBatch,
      problem: string,
    ) {
      const run = await applyUntilSettled(db, sealed.batchId);
      expect(
        run.ticks.map((t) =>
          t.ok ? [t.value.state, t.value.problem] : t.message,
        ),
      ).toEqual([["paused", problem]]);
      const paused = await batchRow(db, sealed.batchId);
      expect([
        paused.state,
        paused.phase,
        Number(paused.cursor),
        paused.problem,
      ]).toEqual(["paused", "apply", 1, problem]);
      expect(paused.actual?.counts.gift).toBe(1);

      return (
        await db.query<{ source_occurrence_key: string }>(
          "SELECT source_occurrence_key FROM public.posted_gifts WHERE tenant_id = $1 AND posting_kind = 'import' ORDER BY 1",
          [tenant],
        )
      ).rows.map((r) => r.source_occurrence_key);
    }

    it("rejects another organization's donor during the posting fixture's dry run", async () => {
      const { w, targets, targetsB } = await fresh();

      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [
        giftRow(SOURCE, "foreign", targets, { donor: targetsB.donor }),
      ]);

      expect(sealed.status).toMatchObject({
        state: "rejected",
        rejected: 1,
        errors: [{ row_no: 1, code: "target_unavailable" }],
      });
    });

    it("pauses without posting a gift whose donor belongs to another organization", async () => {
      const { w, targets, targetsB } = await fresh();

      const sealed = await seedForeignDonorBatch(
        db,
        w.A,
        SOURCE,
        targets,
        targetsB.donor,
      );

      ok(await commitSealed(db, w.A.admin, sealed));

      await expect(
        expectPausedAtSecondRow(w.A.tenant, sealed, "gift_target_unavailable"),
      ).resolves.toEqual([`${SOURCE}:g-1`]);
      expect((await giftTotals(w.B.tenant)).gifts).toBe(0);
    });

    it("pauses without posting a gift whose worker was archived after the dry run", async () => {
      const { w, targets } = await fresh();

      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [
        giftRow(SOURCE, "g-1", targets),
        giftRow(SOURCE, "g-2", targets, {
          lines: [{ kind: "worker", amount: "900" }],
        }),
      ]);

      ok(await commitSealed(db, w.A.admin, sealed));
      await resetRole(db);
      await db.query(
        "UPDATE public.parties SET import_archived_at = now() WHERE id = (SELECT party_id FROM public.missionaries WHERE id = $1)",
        [targets.worker],
      );

      await expect(
        expectPausedAtSecondRow(w.A.tenant, sealed, "gift_target_unavailable"),
      ).resolves.toEqual([`${SOURCE}:g-1`]);
    });

    it("pauses without overwriting when the row's external identifier was bound to another gift after the dry run", async () => {
      const { w, targets } = await fresh();

      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [
        giftRow(SOURCE, "g-1", targets),
        giftRow(SOURCE, "g-2", targets),
      ]);

      ok(await commitSealed(db, w.A.admin, sealed));

      const other = randomUUID();
      await resetRole(db);
      await db.query("BEGIN");

      try {
        await db.query(
          `INSERT INTO public.posted_gifts (id, tenant_id, source_occurrence_key, posting_kind, donor_id,
                                            legal_entity_id, amount, currency, gift_date, receipt_eligibility, posted_by_mode)
           VALUES ($1::uuid, $2, $5, 'manual', $3, $4, 700, 'usd', '2024-01-01', 'eligible', 'human')`,
          [other, w.A.tenant, targets.donor, w.A.entity, `manual:${other}`],
        );
        await db.query(
          `INSERT INTO public.posted_gift_lines (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
           VALUES ($1, $2, $3, 'usd', 1, $4, 700)`,
          [w.A.tenant, other, w.A.entity, targets.fund],
        );
        await db.query(
          `INSERT INTO private.import_bindings (tenant_id, source, external_id, kind, row_hash, batch_id, row_no, target_id)
           VALUES ($1, $2, 'g-2', 'gift', repeat('ab', 32), $3, 99, $4)`,
          [w.A.tenant, SOURCE, sealed.batchId, other],
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }

      await expect(
        expectPausedAtSecondRow(w.A.tenant, sealed, "gift_binding_conflict"),
      ).resolves.toEqual([`${SOURCE}:g-1`]);
      expect(
        (
          await db.query(
            `SELECT ib.target_id, ib.row_hash, g.amount::text AS amount
               FROM private.import_bindings AS ib
               JOIN public.posted_gifts AS g ON g.tenant_id = ib.tenant_id AND g.id = ib.target_id
              WHERE ib.tenant_id = $1 AND ib.source = $2 AND ib.external_id = 'g-2'`,
            [w.A.tenant, SOURCE],
          )
        ).rows,
      ).toEqual([
        { target_id: other, row_hash: "ab".repeat(32), amount: "700" },
      ]);
    });

    it("corrects a wrong gift import forward by void postings, with approval where the policy needs it, never changing a posted row, and a replay never reactivates a void", async () => {
      const { w, targets } = await fresh();
      const rows = [1, 2, 3].map((n) => giftRow(SOURCE, `g-${n}`, targets));
      const sealed = await importFile(w.A.admin, SOURCE, rows);

      const ids = (await outcomes(w.A.tenant, sealed.batchId)).map(
        (o) => o.target_id,
      );

      expect(ids).toHaveLength(3);
      const g1 = fixtureId(ids[0]);
      const g2 = fixtureId(ids[1]);
      const g3 = fixtureId(ids[2]);

      const facts = async () => {
        await resetRole(db);

        const result = await db.query(
          `SELECT to_jsonb(g) AS gift,
                    (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_number)
                       FROM public.posted_gift_lines AS l
                      WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id) AS lines
               FROM public.posted_gifts AS g
              WHERE g.tenant_id = $1
              ORDER BY g.source_occurrence_key`,
          [w.A.tenant],
        );

        return readRows(result.rows);
      };

      const before = await facts();

      const requested = await callAsActor<{
        r: { id: string; status: string };
      }>(
        db,
        w.A.admin,
        "SELECT public.request_contribution_change($1, 'imported_void', $2::jsonb, $3, true, $4, false) AS r",
        [
          g1,
          JSON.stringify({ reviewedRevision: 0 }),
          "Imported twice by mistake",
          randomUUID(),
        ],
      );

      expect(requested.ok, requested.ok ? "" : requested.message).toBe(true);

      const request = requested.ok
        ? readRequiredRow(requested.rows[0]).r
        : null;

      expect(request?.status).toBe("pending");
      assert.isNotNull(request);

      const decide = (who: ImportActor, id: string | undefined) =>
        callAsActor<{ r: { status: string } }>(
          db,
          who,
          "SELECT public.decide_contribution_change_request($1, 'approve', $2, true) AS r",
          [id, "Checked against the old system"],
        );

      const self = await decide(w.A.admin, request.id);
      expect(self.ok ? "approved" : self.code).toBe("42501");
      const approved = await decide(w.A.secondAdmin, request.id);
      expect(
        approved.ok
          ? readRequiredRow(approved.rows[0]).r.status
          : approved.message,
      ).toBe("approved");

      const item = (gift: string) =>
        callAsActor<{ r: { id?: string; status: string } }>(
          db,
          w.A.admin,
          "SELECT public.apply_posted_gift_item($1, $2, 'imported_void', '{}'::jsonb, 0, $3, true) AS r",
          [gift, randomUUID(), "Wrong donor in the old system"],
        );

      const choosePolicy = (mode: string) =>
        callAsActor(
          db,
          w.A.admin,
          "SELECT public.set_contribution_approval_policy($1, '{}', '{}', $2, true) AS r",
          [mode, "Policy for imported history"],
        );

      const strict = await choosePolicy("separation_of_duties");
      expect(strict.ok, strict.ok ? "" : strict.message).toBe(true);

      const pending = await item(g2);
      expect(
        pending.ok
          ? readRequiredRow(pending.rows[0]).r.status
          : pending.message,
      ).toBe("pending");

      const second = await decide(
        w.A.secondAdmin,
        pending.ok ? readRequiredRow(pending.rows[0]).r.id : "",
      );

      expect(
        second.ok ? readRequiredRow(second.rows[0]).r.status : second.message,
      ).toBe("approved");

      const policy = await choosePolicy("one_approver");
      expect(policy.ok, policy.ok ? "" : policy.message).toBe(true);
      const direct = await item(g3);
      expect(
        direct.ok ? readRequiredRow(direct.rows[0]).r.status : direct.message,
      ).toBe("applied");

      await resetRole(db);
      expect(
        (
          await db.query(
            `SELECT s.posted_gift_id, s.action, r.is_void
               FROM public.posted_gift_successors AS s
               JOIN private.posted_gift_revision_state AS r
                 ON r.tenant_id = s.tenant_id AND r.posted_gift_id = s.posted_gift_id
              WHERE s.tenant_id = $1
              ORDER BY s.created_at`,
            [w.A.tenant],
          )
        ).rows,
      ).toEqual([
        { posted_gift_id: g1, action: "imported_void", is_void: true },
        { posted_gift_id: g2, action: "imported_void", is_void: true },
        { posted_gift_id: g3, action: "imported_void", is_void: true },
      ]);
      await expect(facts()).resolves.toEqual(before);

      const replay = await importFile(w.A.admin, SOURCE, rows);
      expect((await batchRow(db, replay.batchId)).actual).toEqual(
        summary(rows, w.A.entity, 0),
      );
      await expect(facts()).resolves.toEqual(before);
      expect(
        (
          await db.query(
            "SELECT bool_and(is_void) AS void, count(*)::int AS n FROM private.posted_gift_revision_state WHERE tenant_id = $1",
            [w.A.tenant],
          )
        ).rows[0],
      ).toEqual({ void: true, n: 3 });
    });

    async function reverseUntilSettled(batchId: string): Promise<string> {
      for (let i = 0; i < 20; i += 1) {
        const row = await batchRow(db, batchId);

        if (row.state !== "reversing") {
          return row.state;
        }

        const claim = await claimFor(db, "reverse", batchId);
        ok(
          await reverseImportChunkRpc(db, {
            p_batch_id: batchId,
            p_attempt: claim.attempt,
          }),
        );
      }

      throw new Error(`batch ${batchId} did not settle its reversal`);
    }

    async function closableFund(side: ImportWorld["A"]): Promise<string> {
      await resetRole(db);

      return fixtureId(
        (
          await db.query<{ id: unknown }>(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, public_visibility)
           VALUES ($1, $2, $3, 'usd', 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, `WP13 fund ${randomUUID().slice(0, 8)}`],
          )
        ).rows[0]?.id,
      );
    }

    it("refuses with dry_run_stale a dry run of any source sealed before another batch of the organization started or finished its reversal", async () => {
      const { w, targets } = await fresh();

      const reversed = await importFile(w.A.admin, SOURCE, [
        giftRow(SOURCE, "g-1", targets),
      ]);

      const before = await sealGiftFile(db, w.A.admin, "second_system", [
        giftRow("second_system", "g-1", targets),
      ]);

      ok(
        await reverseImportRpc(db, w.A.admin, {
          p_batch_id: reversed.batchId,
          p_action: "reverse",
          p_reason: "Wrong file",
        }),
      );

      const during = await sealGiftFile(db, w.A.admin, "third_system", [
        giftRow("third_system", "g-1", targets),
      ]);

      await expect(reverseUntilSettled(reversed.batchId)).resolves.toBe(
        "reversed",
      );

      const after = await sealGiftFile(db, w.A.admin, "fourth_system", [
        giftRow("fourth_system", "g-1", targets),
      ]);

      for (const sealed of [before, during]) {
        expect(staleOf(await commitSealed(db, w.A.admin, sealed))).toEqual([
          "55000",
          "dry_run_stale",
        ]);
        expect((await batchRow(db, sealed.batchId)).state).toBe("ready");
      }

      ok(await commitSealed(db, w.A.admin, after));
      await applyUntilSettled(db, after.batchId);
      expect((await batchRow(db, after.batchId)).state).toBe("committed");
    });

    it("refuses with dry_run_stale a commit that waited on another batch's final apply of the same file", async () => {
      const { w, targets } = await fresh();
      const rows = [giftRow(SOURCE, "g-1", targets)];
      const first = await sealGiftFile(db, w.A.admin, SOURCE, rows);
      const twin = await sealGiftFile(db, w.A.admin, SOURCE, rows);
      ok(await commitSealed(db, w.A.admin, first));
      const claim = await claimFor(db, "apply", first.batchId);

      const holder = new Client({ connectionString: ADMIN_URL });
      const committer = new Client({ connectionString: ADMIN_URL });
      let settled: Promise<unknown> | undefined;

      try {
        await holder.connect();
        await committer.connect();

        const { rows: processRows } = await committer.query<{ pid: unknown }>(
          "SELECT pg_backend_pid() AS pid",
        );

        const pid = processRows[0]?.pid;

        if (!isInteger(pid) || !Number.isSafeInteger(pid) || pid <= 0) {
          throw new Error("Missing committer process ID");
        }

        await holder.query("BEGIN");
        await holder.query("SET LOCAL ROLE service_role");
        await holder.query("SELECT public.apply_import_chunk($1, $2)", [
          first.batchId,
          claim.attempt,
        ]);

        const pending = commitSealed(committer, w.A.admin, twin);
        settled = Promise.allSettled([pending]);
        let waiting = false;

        for (let i = 0; i < 100 && !waiting; i += 1) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 50);
          });
          waiting =
            (
              await db.query(
                "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
                [pid],
              )
            ).rowCount === 1;
        }

        expect(waiting).toBe(true);
        await holder.query("COMMIT");

        expect(staleOf(await pending)).toEqual(["55000", "dry_run_stale"]);
      } finally {
        try {
          await holder.end();
          await settled;
        } finally {
          await committer.end();
        }
      }

      expect((await batchRow(db, first.batchId)).state).toBe("committed");
      expect((await batchRow(db, twin.batchId)).state).toBe("ready");
    });

    it("pauses without posting a gift whose fund was closed or whose donor left active status between the dry run and the commit", async () => {
      for (const change of ["fund", "donor"] as const) {
        const { w, targets } = await fresh();
        const fund = await closableFund(w.A);
        const donor = await seedDonor(db, w.A, "WP13 lapsing donor");

        const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [
          giftRow(SOURCE, "g-1", targets),
          giftRow(SOURCE, "g-2", { ...targets, fund }, { donor }),
        ]);

        expect(sealed.status.state).toBe("ready");
        await resetRole(db);
        await db.query(
          change === "fund"
            ? "UPDATE public.funds SET is_active = false WHERE id = $1"
            : "UPDATE public.donors SET status = 'inactive' WHERE id = $1",
          [change === "fund" ? fund : donor],
        );

        ok(await commitSealed(db, w.A.admin, sealed));

        await expect(
          expectPausedAtSecondRow(
            w.A.tenant,
            sealed,
            "gift_target_unavailable",
          ),
        ).resolves.toEqual([`${SOURCE}:g-1`]);
      }
    });

    it("pauses without posting when a concurrent fund closure commits while apply waits", async () => {
      const { w, targets } = await fresh();
      const funds = [targets.fund, await closableFund(w.A)].sort();

      const gift = giftRow(SOURCE, "g-1", targets, {
        lines: [
          { kind: "fund", amount: "500" },
          { kind: "worker", amount: "1000" },
          { kind: "fund", amount: "300" },
        ],
      });

      const [firstLine, , lastLine] = gift.lines;
      assert.isDefined(firstLine);
      firstLine.target_ref = `core:${funds[1]}`;
      assert.isDefined(lastLine);
      lastLine.target_ref = `core:${funds[0]}`;
      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [gift]);
      ok(await commitSealed(db, w.A.admin, sealed));
      const claim = await claimFor(db, "apply", sealed.batchId);

      const { rows } = await db.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );

      const closer = new Client({ connectionString: ADMIN_URL });
      let settled: Promise<unknown> | undefined;

      try {
        await closer.connect();
        await closer.query("BEGIN");
        const fund = [w.A.tenant, funds[1]];
        await closer.query(
          "SELECT id FROM public.funds WHERE tenant_id = $1 AND id = $2 FOR UPDATE",
          fund,
        );

        const closed = await closer.query(
          "UPDATE public.funds SET is_active = false WHERE tenant_id = $1 AND id = $2",
          fund,
        );

        expect(closed.rowCount).toBe(1);

        const applying = applyImportChunkRpc(db, {
          p_batch_id: sealed.batchId,
          p_attempt: claim.attempt,
        });

        settled = Promise.allSettled([applying]);

        await expect
          .poll(
            async () => {
              const locks = await closer.query<{ waiting: boolean }>(
                "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting",
                [readRequiredRow(rows[0]).pid],
              );

              return readRequiredRow(locks.rows[0]).waiting;
            },
            { timeout: 5000 },
          )
          .toBe(true);

        const earlierFund = await closer.query(
          "SELECT id FROM public.funds WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE SKIP LOCKED",
          [w.A.tenant, funds[0]],
        );

        await closer.query("COMMIT");

        expect(ok(await applying)).toEqual({
          state: "paused",
          cursor: 0,
          problem: "gift_target_unavailable",
        });
        expect(earlierFund.rowCount, "funds lock in UUID order").toBe(0);
      } finally {
        await closer.end();
        await settled;
      }

      await expect(batchRow(db, sealed.batchId)).resolves.toMatchObject({
        state: "paused",
        phase: "apply",
        cursor: "0",
        problem: "gift_target_unavailable",
        actual: { counts: { gift: 0 } },
      });
      await expect(giftTotals(w.A.tenant)).resolves.toEqual({
        gifts: 0,
        keys: 0,
        amount: "0",
        lines: "0",
      });
      await expect(outcomes(w.A.tenant, sealed.batchId)).resolves.toEqual([]);

      const bindings = await db.query(
        "SELECT 1 FROM private.import_bindings WHERE tenant_id = $1 AND batch_id = $2",
        [w.A.tenant, sealed.batchId],
      );

      expect(bindings.rowCount).toBe(0);
    });

    it("holds the donor, parties, entity and split targets through the posting transaction", async () => {
      const { w, targets } = await fresh();

      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [
        giftRow(SOURCE, "g-1", targets, {
          lines: [
            { kind: "worker", amount: "1000" },
            { kind: "fund", amount: "500" },
            { kind: "worker", amount: "300" },
          ],
        }),
      ]);

      ok(await commitSealed(db, w.A.admin, sealed));
      const claim = await claimFor(db, "apply", sealed.batchId);

      const parties = await db.query<{ donor: string; worker: string }>(
        `SELECT d.party_id AS donor, m.party_id AS worker
           FROM public.donors d JOIN public.missionaries m ON m.tenant_id = d.tenant_id
          WHERE d.tenant_id = $1 AND d.id = $2 AND m.id = $3`,
        [w.A.tenant, targets.donor, targets.worker],
      );

      const poster = new Client({ connectionString: ADMIN_URL });

      try {
        await poster.connect();
        await poster.query("BEGIN");
        await poster.query("SET LOCAL ROLE service_role");

        const posted = await poster.query<{ tick: Tick }>(
          "SELECT public.apply_import_chunk($1, $2) AS tick",
          [sealed.batchId, claim.attempt],
        );

        expect(readRequiredRow(posted.rows[0]).tick.state).toBe("committed");

        const party = readRequiredRow(parties.rows[0]);

        for (const [table, id] of [
          ["donors", targets.donor],
          ["parties", party.donor],
          ["legal_entities", w.A.entity],
          ["funds", targets.fund],
          ["missionaries", targets.worker],
          ["parties", party.worker],
        ]) {
          await expect(
            db.query(
              `SELECT id FROM public.${table} WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE NOWAIT`,
              [w.A.tenant, id],
            ),
            table,
          ).rejects.toMatchObject({ code: "55P03" });
        }

        await poster.query("COMMIT");
      } finally {
        await poster.end();
      }

      await expect(giftTotals(w.A.tenant)).resolves.toEqual({
        gifts: 1,
        keys: 1,
        amount: "1800",
        lines: "1800",
      });
    });

    it.each(["apply", "reverse"] as const)(
      "lets another administrator find the batch holding the slot after a pause in %s",
      async (phase) => {
        const { w, targets } = await fresh();
        const rows = [giftRow(SOURCE, "g-1", targets)];
        const first = await sealGiftFile(db, w.A.admin, SOURCE, rows);

        const waiting = await sealGiftFile(db, w.A.secondAdmin, "other", [
          giftRow("other", "g-2", targets),
        ]);

        ok(await commitSealed(db, w.A.admin, first));

        if (phase === "reverse") {
          await applyUntilSettled(db, first.batchId);
          ok(
            await reverseImportRpc(db, w.A.admin, {
              p_batch_id: first.batchId,
              p_action: "reverse",
              p_reason: "Wrong file",
            }),
          );
        }

        const claim = await claimFor(db, phase, first.batchId);
        await demoteAssignment(db, w.A.admin.assignment);

        const run =
          phase === "apply" ? applyImportChunkRpc : reverseImportChunkRpc;

        const paused = ok(
          await run(db, {
            p_batch_id: first.batchId,
            p_attempt: claim.attempt,
          }),
        );

        expect(paused).toMatchObject({
          state: "paused",
          problem: "authority_revoked",
        });
        await expect(
          commitSealed(db, w.A.secondAdmin, waiting),
        ).resolves.toMatchObject({
          ok: false,
          code: "23505",
        });

        const lookup = "SELECT public.read_active_import() AS active";
        const find = (actor: ImportActor) => callAsActor(db, actor, lookup);
        await expect(find(w.A.secondAdmin)).resolves.toEqual({
          ok: true,
          rows: [{ active: { batch_id: first.batchId } }],
        });
        await expect(find(w.B.admin)).resolves.toEqual({
          ok: true,
          rows: [{ active: { batch_id: null } }],
        });

        for (const actor of [w.A.admin, w.A.finance, w.A.donor]) {
          await expect(find(actor)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        await expect(
          callAsActor(db, w.A.secondAdmin, lookup, [], {
            "x-asym-tenant": w.A.tenant,
          }),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        ok(
          await resumeImportRpc(db, w.A.secondAdmin, {
            p_batch_id: first.batchId,
            p_phase: phase,
            p_reason: "Finish the interrupted work",
          }),
        );
        await expect(find(w.A.secondAdmin)).resolves.toEqual({
          ok: true,
          rows: [{ active: { batch_id: first.batchId } }],
        });
        await (phase === "apply"
          ? applyUntilSettled(db, first.batchId)
          : reverseUntilSettled(first.batchId));
        await expect(find(w.A.secondAdmin)).resolves.toEqual({
          ok: true,
          rows: [{ active: { batch_id: null } }],
        });
      },
    );

    it("stops a batch paused in apply for good: the stop reverses it, frees the organization's slot, and the batch can never resume or commit", async () => {
      const { w, targets } = await fresh();
      const fund = await closableFund(w.A);

      const stuck = await sealGiftFile(db, w.A.admin, SOURCE, [
        giftRow(SOURCE, "g-1", targets),
        giftRow(SOURCE, "g-2", { ...targets, fund }),
      ]);

      const waiting = await sealGiftFile(db, w.A.admin, "second_system", [
        giftRow("second_system", "g-1", targets),
      ]);

      ok(await commitSealed(db, w.A.admin, stuck));
      await resetRole(db);
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [fund],
      );

      await expect(
        expectPausedAtSecondRow(w.A.tenant, stuck, "gift_target_unavailable"),
      ).resolves.toEqual([`${SOURCE}:g-1`]);

      const original = await outcomes(w.A.tenant, stuck.batchId);
      expect(original).toHaveLength(1);
      const firstId = fixtureId(original[0]?.target_id);

      const held = await commitSealed(db, w.A.admin, waiting);
      expect(held.ok ? "committed" : held.code).toBe("23505");

      const stopping = ok(
        await reverseImportRpc(db, w.A.admin, {
          p_batch_id: stuck.batchId,
          p_action: "stop",
          p_reason: "The fund was closed",
        }),
      );

      expect([stopping.state, stopping.phase]).toEqual([
        "reversing",
        "reverse",
      ]);
      await expect(reverseUntilSettled(stuck.batchId)).resolves.toBe("stopped");

      const stopped = ok(
        await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: stuck.batchId,
          p_after: 0,
        }),
      );

      expect([stopped.state, stopped.phase]).toEqual(["stopped", null]);

      const again = [
        await resumeImportRpc(db, w.A.admin, {
          p_batch_id: stuck.batchId,
          p_phase: "apply",
          p_reason: "Try again",
        }),
        await commitSealed(db, w.A.admin, stuck),
        await reverseImportRpc(db, w.A.admin, {
          p_batch_id: stuck.batchId,
          p_action: "stop",
          p_reason: "Again",
        }),
      ];

      expect(again.map((r) => (r.ok ? r.value.state : r.code))).toEqual([
        "55000",
        "55000",
        "55000",
      ]);
      expect(staleOf(await commitSealed(db, w.A.admin, waiting))).toEqual([
        "55000",
        "dry_run_stale",
      ]);

      const next = await importFile(w.A.admin, "second_system", [
        giftRow("second_system", "g-1", targets),
      ]);

      expect((await batchRow(db, next.batchId)).state).toBe("committed");
      expect((await giftTotals(w.A.tenant)).gifts).toBe(2);
      await expect(outcomes(w.A.tenant, stuck.batchId)).resolves.toEqual(
        original,
      );

      const remaining = await db.query<{
        id: string;
        source_occurrence_key: string;
        is_void: boolean;
      }>(
        `SELECT g.id, g.source_occurrence_key, r.is_void
           FROM public.posted_gifts g
           JOIN private.posted_gift_revision_state r
             ON r.tenant_id = g.tenant_id AND r.posted_gift_id = g.id
          WHERE g.tenant_id = $1 AND g.import_batch_id = $2`,
        [w.A.tenant, stuck.batchId],
      );

      expect(remaining.rows).toEqual([
        { id: firstId, source_occurrence_key: `${SOURCE}:g-1`, is_void: false },
      ]);
    });
  },
);
