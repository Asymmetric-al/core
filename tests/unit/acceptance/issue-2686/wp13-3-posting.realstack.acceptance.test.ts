import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ImportGiftFileRow, Summary, Tick } from "@asym/database/types";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  applyImportChunkRpc,
  callAsActor,
  connectImportSuite,
  deactivateTestBatches,
  readImportBatchRpc,
  resetRole,
  resumeImportRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
} from "./wp13-0-harness";
import type { ImportActor, ImportWorld } from "./wp13-0-harness";
import {
  annualActivity,
  applyUntilSettled,
  batchRow,
  claimFor,
  commitSealed,
  donorViewer,
  fileTotals,
  giftRow,
  ok,
  postPriorGiving,
  sealGiftFile,
  seedDonor,
  seedForeignDonorBatch,
  seedGiftTargets,
} from "./wp13-3-harness";
import type { GiftTargets, SealedBatch } from "./wp13-3-harness";

const SOURCE = "legacy_crm";
const WRITE_BUDGET_MS = 2000;

const NO_EFFECT_TABLES = [
  "public.donations",
  "public.staged_gifts",
  "public.gift_receipt_facts",
  "public.gift_receipt_records",
  "public.gift_receipt_files",
  "public.contribution_receipt_snapshots",
  "public.notification_queue",
  "public.email_send_logs",
  "public.email_events",
  "public.donation_saga_outbox",
  "public.contribution_notification_events",
  "public.eve_notification_records",
  "private.receipt_reissues",
];

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2686 WP13 lane 3: import posting and reconciliation",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const createdTenants: string[] = [];

    beforeAll(() => connectImportSuite(db));

    afterEach(async () => {
      await deactivateTestBatches(db, createdTenants);
      createdTenants.length = 0;
    });

    afterAll(() => db.end());

    async function fresh(): Promise<{
      w: ImportWorld;
      targets: GiftTargets;
      targetsB: GiftTargets;
    }> {
      const w = await seedImportWorld(db);
      createdTenants.push(w.A.tenant, w.B.tenant);

      return {
        w,
        targets: await seedGiftTargets(db, w.A),
        targetsB: await seedGiftTargets(db, w.B),
      };
    }

    async function importFile(
      actor: ImportActor,
      source: string,
      rows: ImportGiftFileRow[],
    ): Promise<SealedBatch> {
      const sealed = await sealGiftFile(db, actor, source, rows);
      expect(sealed.status.state).toBe("ready");
      ok(await commitSealed(db, actor, sealed));
      const run = await applyUntilSettled(db, sealed.batchId);
      expect(
        run.ticks.map((t) => (t.ok ? t.value.state : t.message)).at(-1),
      ).toBe("committed");

      return sealed;
    }

    async function effects(tenant: string): Promise<Record<string, number>> {
      await resetRole(db);
      const out: Record<string, number> = {};

      for (const table of NO_EFFECT_TABLES) {
        out[table] = Number(
          (
            await db.query(
              `SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`,
              [tenant],
            )
          ).rows[0]!.n,
        );
      }

      return out;
    }

    async function postedFor(tenant: string, batchId: string) {
      await resetRole(db);

      return (
        await db.query(
          `SELECT id, source_occurrence_key, posting_kind, entry_surface, recorded_outside_asym,
                  import_batch_id, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode,
                  posted_by_user_id, posted_by_assignment_id, auto_posting_policy_version,
                  fee_cover_amount_cents::text AS fee, amount::text AS amount, currency,
                  to_char(gift_date, 'YYYY-MM-DD') AS gift_date, legal_entity_id, donor_id, is_anonymous,
                  donation_id, staged_gift_id, payment_account_binding_id, site_id, source_code_id
             FROM public.posted_gifts
            WHERE tenant_id = $1 AND import_batch_id = $2
            ORDER BY source_occurrence_key`,
          [tenant, batchId],
        )
      ).rows as Record<string, unknown>[];
    }

    async function giftTotals(tenant: string) {
      await resetRole(db);

      return (
        await db.query(
          `SELECT (SELECT count(*)::int FROM public.posted_gifts WHERE tenant_id = $1) AS gifts,
                  (SELECT count(DISTINCT source_occurrence_key)::int FROM public.posted_gifts WHERE tenant_id = $1) AS keys,
                  (SELECT COALESCE(sum(amount), 0)::text FROM public.posted_gifts WHERE tenant_id = $1) AS amount,
                  (SELECT COALESCE(sum(amount), 0)::text FROM public.posted_gift_lines WHERE tenant_id = $1) AS lines`,
          [tenant],
        )
      ).rows[0] as {
        gifts: number;
        keys: number;
        amount: string;
        lines: string;
      };
    }

    async function outcomes(tenant: string, batchId: string) {
      await resetRole(db);

      return (
        await db.query(
          `SELECT row_no::int AS row_no, result, target_id
             FROM private.import_outcomes
            WHERE tenant_id = $1 AND batch_id = $2 AND phase = 'apply'
            ORDER BY row_no`,
          [tenant, batchId],
        )
      ).rows as { row_no: number; result: string; target_id: string }[];
    }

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

    function summary(
      rows: ImportGiftFileRow[],
      entity: string,
      created: number,
    ): Summary {
      return {
        counts: { worker: 0, fund: 0, donor: 0, gift: rows.length },
        totals: fileTotals(rows, entity),
        created,
        unchanged: rows.length - created,
      };
    }

    it("posts each imported gift once with its lines as recorded outside Asym, with no intake, receipt or mail row, and the export labels it previous_system", async () => {
      const { w, targets } = await fresh();
      const viewer = await donorViewer(db, w.A);

      const rows = [
        giftRow(SOURCE, "g-1", targets, { donor: viewer.donor }),
        giftRow(SOURCE, "g-2", targets, {
          donor: viewer.donor,
          anonymous: true,
          date: "2024-06-01",
          lines: [
            { kind: "worker", amount: "1000" },
            { kind: "fund", amount: "500" },
          ],
        }),
      ];

      const before = await effects(w.A.tenant);

      const sealed = await importFile(w.A.admin, SOURCE, rows);

      const gifts = await postedFor(w.A.tenant, sealed.batchId);

      const common = {
        posting_kind: "import",
        entry_surface: "import",
        recorded_outside_asym: true,
        import_batch_id: sealed.batchId,
        receipt_eligibility: "recorded_outside_asym",
        receipt_ineligibility_reason: "recorded_outside_asym",
        posted_by_mode: "import",
        posted_by_user_id: w.A.admin.user,
        posted_by_assignment_id: w.A.admin.assignment,
        auto_posting_policy_version: null,
        fee: "0",
        currency: "usd",
        legal_entity_id: w.A.entity,
        donor_id: viewer.donor,
        donation_id: null,
        staged_gift_id: null,
        payment_account_binding_id: null,
        site_id: null,
        source_code_id: null,
      };

      expect(gifts).toEqual([
        {
          ...common,
          id: expect.any(String),
          source_occurrence_key: `${SOURCE}:g-1`,
          amount: "2500",
          gift_date: "2024-03-15",
          is_anonymous: false,
        },
        {
          ...common,
          id: expect.any(String),
          source_occurrence_key: `${SOURCE}:g-2`,
          amount: "1500",
          gift_date: "2024-06-01",
          is_anonymous: true,
        },
      ]);
      const [g1, g2] = gifts.map((g) => g.id as string);

      const lines = (
        await db.query(
          `SELECT posted_gift_id, line_number, fund_id, missionary_id, amount::text AS amount,
                  is_fee_cover, legal_entity_id, currency
             FROM public.posted_gift_lines
            WHERE tenant_id = $1 AND posted_gift_id = ANY($2::uuid[])
            ORDER BY posted_gift_id = $3 DESC, line_number`,
          [w.A.tenant, [g1, g2], g1],
        )
      ).rows;

      const line = {
        is_fee_cover: false,
        legal_entity_id: w.A.entity,
        currency: "usd",
      };

      expect(lines).toEqual([
        {
          ...line,
          posted_gift_id: g1,
          line_number: 1,
          fund_id: targets.fund,
          missionary_id: null,
          amount: "2500",
        },
        {
          ...line,
          posted_gift_id: g2,
          line_number: 1,
          fund_id: null,
          missionary_id: targets.worker,
          amount: "1000",
        },
        {
          ...line,
          posted_gift_id: g2,
          line_number: 2,
          fund_id: targets.fund,
          missionary_id: null,
          amount: "500",
        },
      ]);

      const bindings = (
        await db.query(
          `SELECT external_id, kind, target_id, row_no::int AS row_no, party_id, archived_at
             FROM private.import_bindings
            WHERE tenant_id = $1 AND batch_id = $2
            ORDER BY row_no`,
          [w.A.tenant, sealed.batchId],
        )
      ).rows;

      expect(bindings).toEqual([
        {
          external_id: "g-1",
          kind: "gift",
          target_id: g1,
          row_no: 1,
          party_id: null,
          archived_at: null,
        },
        {
          external_id: "g-2",
          kind: "gift",
          target_id: g2,
          row_no: 2,
          party_id: null,
          archived_at: null,
        },
      ]);
      expect(await outcomes(w.A.tenant, sealed.batchId)).toEqual([
        { row_no: 1, result: "created", target_id: g1 },
        { row_no: 2, result: "created", target_id: g2 },
      ]);

      expect(await effects(w.A.tenant)).toEqual(before);
      expect((await giftTotals(w.B.tenant)).gifts).toBe(0);

      const year = await annualActivity(db, viewer.actor, 2024);
      expect(year.ok, year.ok ? "" : year.message).toBe(true);
      const exported = year.ok ? year.rows.flatMap((r) => r.gifts) : [];
      expect(
        exported
          .filter((g) => g.id === g1 || g.id === g2)
          .map((g) => [g.id, g.source])
          .sort(),
      ).toEqual(
        [
          [g1, "previous_system"],
          [g2, "previous_system"],
        ].sort(),
      );
    });

    it("reconciles a multi-chunk file: the dry run and the commit carry the file's counts and totals, and no stage or apply statement passes the write budget", async () => {
      const { w, targets } = await fresh();

      const rows = Array.from({ length: 23 }, (_, i) =>
        giftRow(SOURCE, `g-${i + 1}`, targets, {
          date: `2023-${String((i % 12) + 1).padStart(2, "0")}-15`,
          lines:
            i % 3 === 0
              ? [
                  { kind: "worker", amount: String(1000 + i) },
                  { kind: "fund", amount: String(200 + i) },
                ]
              : [{ kind: "fund", amount: String(3000 + i * 7) }],
        }),
      );

      const total = fileTotals(rows, w.A.entity)[`${w.A.entity}/usd`]!;

      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, rows, 10);
      expect(sealed.stageMs).toHaveLength(3);
      expect(sealed.status.state).toBe("ready");
      expect(sealed.status.expected).toEqual(summary(rows, w.A.entity, 23));

      ok(await commitSealed(db, w.A.admin, sealed));
      const run = await applyUntilSettled(db, sealed.batchId);
      expect(run.ticks.map((t) => (t.ok ? t.value.state : t.message))).toEqual([
        "committing",
        "committing",
        "committing",
        "committing",
        "committed",
      ]);

      const status = ok(
        await readImportBatchRpc(db, w.A.admin, {
          p_batch_id: sealed.batchId,
          p_after: 0,
        }),
      );

      expect(status.state).toBe("committed");
      expect(status.actual).toEqual(sealed.status.expected);
      expect(await giftTotals(w.A.tenant)).toEqual({
        gifts: 23,
        keys: 23,
        amount: total,
        lines: total,
      });
      expect(Math.max(...sealed.stageMs, ...run.applyMs)).toBeLessThan(
        WRITE_BUDGET_MS,
      );
    });

    async function peerDonor(
      side: ImportWorld["A"],
      donor: string,
      shard: "same" | "different",
    ) {
      const firstByte =
        Number.parseInt(donor.slice(0, 2), 16) ^ (shard === "same" ? 16 : 1);

      const id =
        firstByte.toString(16).padStart(2, "0") + randomUUID().slice(2);

      return await seedDonor(db, side, "WP13 peer", null, id);
    }

    it.each(["ready", "missing"])(
      "rejects donor overflow across months and chunks with a %s projection, including existing fee cover",
      async (projection) => {
        const { w, targets } = await fresh();
        await postPriorGiving(db, w.A, targets, 4999n);

        if (projection === "missing") {
          await db.query(
            "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2 AND currency = 'usd'",
            [w.A.tenant, targets.donor],
          );
        }

        const rows = [
          giftRow(SOURCE, "a", targets, { date: "2024-01-31" }),
          giftRow(SOURCE, "b", targets, {
            date: "2024-02-01",
            anonymous: true,
          }),
        ];

        const sealed = await sealGiftFile(db, w.A.admin, SOURCE, rows, 1);
        expect(sealed.status).toMatchObject({
          state: "rejected",
          problem: "gift_total_overflow",
          expected: summary(rows, w.A.entity, 2),
          rejected: 0,
        });
        expect((await commitSealed(db, w.A.admin, sealed)).ok).toBe(false);
        expect(await postedFor(w.A.tenant, sealed.batchId)).toEqual([]);
      },
    );

    it.each(["ready", "stale"])(
      "rejects monthly shard overflow across donors with a %s projection",
      async (projection) => {
        const { w, targets } = await fresh();
        const peer = await peerDonor(w.A, targets.donor, "same");
        await postPriorGiving(db, w.A, targets, 4999n);

        if (projection === "stale") {
          await db.query(
            "UPDATE private.giving_month SET ready = false, designated_cents = 0 WHERE tenant_id = $1",
            [w.A.tenant],
          );
        }

        const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [
          giftRow(SOURCE, "a", targets, { date: "2024-03-01" }),
          giftRow(SOURCE, "b", targets, { donor: peer, date: "2024-03-31" }),
        ]);

        expect(sealed.status).toMatchObject({
          state: "rejected",
          problem: "gift_total_overflow",
        });
        expect(await postedFor(w.A.tenant, sealed.batchId)).toEqual([]);
      },
    );

    it.each(["ready", "stale"])(
      "accepts the exact giving limit with %s projections, excluding replays and other shards",
      async (projection) => {
        const { w, targets } = await fresh();
        const peer = await peerDonor(w.A, targets.donor, "different");
        const replay = giftRow(SOURCE, "replay", targets);
        await importFile(w.A.admin, SOURCE, [replay]);
        await postPriorGiving(db, w.A, targets, 5000n);

        if (projection === "stale") {
          await db.query(
            "UPDATE private.donor_giving SET ready = false, designated_cents = designated_cents + 1 WHERE tenant_id = $1",
            [w.A.tenant],
          );
          await db.query(
            "UPDATE private.giving_month SET ready = false, designated_cents = designated_cents + 1 WHERE tenant_id = $1",
            [w.A.tenant],
          );
        }

        const rows = [
          replay,
          giftRow(SOURCE, "last", targets),
          giftRow(SOURCE, "other", targets, {
            donor: peer,
            lines: [{ kind: "fund", amount: "999999999999999" }],
          }),
        ];

        const sealed = await importFile(w.A.admin, SOURCE, rows);
        expect((await batchRow(db, sealed.batchId)).actual).toEqual(
          summary(rows, w.A.entity, 2),
        );
        expect(await postedFor(w.A.tenant, sealed.batchId)).toHaveLength(2);
        expect((await giftTotals(w.A.tenant)).amount).toBe(
          "9224372036854775806",
        );
      },
    );

    it("refuses a stale commit when giving used the remaining capacity after the dry run", async () => {
      const { w, targets } = await fresh();

      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [
        giftRow(SOURCE, "new", targets),
      ]);

      expect(sealed.status.state).toBe("ready");
      await postPriorGiving(db, w.A, targets, 2499n);
      expect(staleOf(await commitSealed(db, w.A.admin, sealed))).toEqual([
        "55000",
        "dry_run_stale",
      ]);
      expect(await postedFor(w.A.tenant, sealed.batchId)).toEqual([]);
      expect((await batchRow(db, sealed.batchId)).phase).toBeNull();
    });

    it.each(["donor", "month"])(
      "pauses at the last committed cursor when intervening giving causes %s overflow inside the next chunk",
      async (key) => {
        const { w, targets } = await fresh();

        const rows = Array.from({ length: 7 }, (_, i) =>
          giftRow(SOURCE, `gift-${i}`, targets),
        );

        const sealed = await sealGiftFile(db, w.A.admin, SOURCE, rows);
        ok(await commitSealed(db, w.A.admin, sealed));
        await applyUntilSettled(db, sealed.batchId, 1);
        const before = await batchRow(db, sealed.batchId);
        expect(before.cursor).toBe("5");

        const donor =
          key === "month"
            ? await peerDonor(w.A, targets.donor, "same")
            : targets.donor;

        await postPriorGiving(db, w.A, { ...targets, donor }, 17_499n);

        const run = await applyUntilSettled(db, sealed.batchId);
        expect(run.ticks).toEqual([
          {
            ok: true,
            value: {
              state: "paused",
              cursor: 5,
              problem: "gift_total_overflow",
            },
          },
        ]);
        expect(await batchRow(db, sealed.batchId)).toMatchObject({
          state: "paused",
          phase: "apply",
          cursor: before.cursor,
          actual: before.actual,
          problem: "gift_total_overflow",
        });
        expect(await postedFor(w.A.tenant, sealed.batchId)).toHaveLength(5);
        expect(await outcomes(w.A.tenant, sealed.batchId)).toHaveLength(5);
      },
    );

    it("re-running a committed file creates nothing and leaves every gift bound to its first import", async () => {
      const { w, targets } = await fresh();
      const rows = [1, 2, 3].map((n) => giftRow(SOURCE, `g-${n}`, targets));
      const first = await importFile(w.A.admin, SOURCE, rows);

      const firstIds = (await outcomes(w.A.tenant, first.batchId)).map(
        (o) => o.target_id,
      );

      const totals = await giftTotals(w.A.tenant);

      const again = await sealGiftFile(db, w.A.admin, SOURCE, rows);
      expect(again.status.expected).toEqual(summary(rows, w.A.entity, 0));
      ok(await commitSealed(db, w.A.admin, again));
      await applyUntilSettled(db, again.batchId);

      const settled = await batchRow(db, again.batchId);
      expect(settled.state).toBe("committed");
      expect(settled.actual).toEqual(settled.expected);
      expect(await outcomes(w.A.tenant, again.batchId)).toEqual(
        firstIds.map((id, i) => ({
          row_no: i + 1,
          result: "unchanged",
          target_id: id,
        })),
      );
      expect(await giftTotals(w.A.tenant)).toEqual(totals);
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS n, count(*) FILTER (WHERE batch_id = $2)::int AS mine FROM private.import_bindings WHERE tenant_id = $1",
            [w.A.tenant, first.batchId],
          )
        ).rows[0],
      ).toEqual({ n: 3, mine: 3 });
    });

    it("refuses with dry_run_stale a dry run of the same source that another batch committed after, and frees the organization's commit slot", async () => {
      const { w, targets } = await fresh();
      const rows = [giftRow(SOURCE, "g-1", targets)];
      const earlier = await sealGiftFile(db, w.A.admin, SOURCE, rows);
      const twin = await sealGiftFile(db, w.A.admin, SOURCE, rows);
      expect(twin.status.expected).toEqual(summary(rows, w.A.entity, 1));

      ok(await commitSealed(db, w.A.admin, twin));
      await applyUntilSettled(db, twin.batchId);
      expect((await batchRow(db, twin.batchId)).state).toBe("committed");

      const stale = await commitSealed(db, w.A.admin, earlier);
      expect(stale.ok ? "committed" : [stale.code, stale.message]).toEqual([
        "55000",
        "dry_run_stale",
      ]);
      expect((await batchRow(db, earlier.batchId)).state).toBe("ready");

      const rerun = await importFile(w.A.admin, SOURCE, rows);
      expect((await batchRow(db, rerun.batchId)).actual).toEqual(
        summary(rows, w.A.entity, 0),
      );
      expect((await giftTotals(w.A.tenant)).gifts).toBe(1);
    });

    it("does not call a dry run stale for a commit of another source or another organization", async () => {
      const { w, targets, targetsB } = await fresh();
      const rows = [giftRow(SOURCE, "g-1", targets)];
      const earlier = await sealGiftFile(db, w.A.admin, SOURCE, rows);

      await importFile(w.A.admin, "second_system", [
        giftRow("second_system", "g-1", targets),
      ]);
      await importFile(w.B.admin, SOURCE, [giftRow(SOURCE, "g-1", targetsB)]);

      ok(await commitSealed(db, w.A.admin, earlier));
      await applyUntilSettled(db, earlier.batchId);
      const settled = await batchRow(db, earlier.batchId);
      expect(settled.state).toBe("committed");
      expect(settled.actual).toEqual(summary(rows, w.A.entity, 1));
    });

    it("posts a known batch without leasing an older eligible batch from another organization", async () => {
      const { w, targets, targetsB } = await fresh();

      const queued = await sealGiftFile(db, w.B.admin, SOURCE, [
        giftRow(SOURCE, "queued", targetsB),
      ]);

      ok(await commitSealed(db, w.B.admin, queued));

      const lease = async () =>
        (
          await db.query(
            "SELECT attempt, lease_until, next_at FROM private.import_batches WHERE tenant_id = $1 AND id = $2",
            [w.B.tenant, queued.batchId],
          )
        ).rows[0];

      const before = await lease();
      expect(before).toMatchObject({ lease_until: null });
      await importFile(w.A.admin, SOURCE, [giftRow(SOURCE, "mine", targets)]);
      expect(await lease()).toEqual(before);
      expect((await giftTotals(w.B.tenant)).gifts).toBe(0);
    });

    it("resumes after a worker dies holding a lease and after one is killed mid-transaction, and the totals still match", async () => {
      const { w, targets } = await fresh();

      const rows = Array.from({ length: 12 }, (_, i) =>
        giftRow(SOURCE, `g-${i + 1}`, targets, {
          lines: [{ kind: "fund", amount: String(1000 + i) }],
        }),
      );

      const total = fileTotals(rows, w.A.entity)[`${w.A.entity}/usd`]!;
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

      const killed = new pg.Client({ connectionString: ADMIN_URL });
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

        expect(applied.rows[0]!.tick).toEqual({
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
          [pid.rows[0]!.pid],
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
      expect(await giftTotals(w.A.tenant)).toEqual({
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
      expect(
        (
          await db.query(
            "SELECT source_occurrence_key FROM public.posted_gifts WHERE tenant_id = $1 AND posting_kind = 'import' ORDER BY 1",
            [tenant],
          )
        ).rows.map((r) => r.source_occurrence_key),
      ).toEqual([`${SOURCE}:g-1`]);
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

      await expectPausedAtSecondRow(
        w.A.tenant,
        sealed,
        "gift_target_unavailable",
      );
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

      await expectPausedAtSecondRow(
        w.A.tenant,
        sealed,
        "gift_target_unavailable",
      );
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

      await expectPausedAtSecondRow(
        w.A.tenant,
        sealed,
        "gift_binding_conflict",
      );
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
      const [g1, g2, g3] = ids as [string, string, string];

      const facts = async () => {
        await resetRole(db);

        return (
          await db.query(
            `SELECT to_jsonb(g) AS gift,
                    (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_number)
                       FROM public.posted_gift_lines AS l
                      WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id) AS lines
               FROM public.posted_gifts AS g
              WHERE g.tenant_id = $1
              ORDER BY g.source_occurrence_key`,
            [w.A.tenant],
          )
        ).rows;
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
      const request = requested.ok ? requested.rows[0]!.r : null;
      expect(request?.status).toBe("pending");

      const decide = (who: ImportActor, id: string) =>
        callAsActor<{ r: { status: string } }>(
          db,
          who,
          "SELECT public.decide_contribution_change_request($1, 'approve', $2, true) AS r",
          [id, "Checked against the old system"],
        );

      const self = await decide(w.A.admin, request!.id);
      expect(self.ok ? "approved" : self.code).toBe("42501");
      const approved = await decide(w.A.secondAdmin, request!.id);
      expect(approved.ok ? approved.rows[0]!.r.status : approved.message).toBe(
        "approved",
      );

      const item = (gift: string) =>
        callAsActor<{ r: { id?: string; status: string } }>(
          db,
          w.A.admin,
          "SELECT public.apply_posted_gift_item($1, $2, 'imported_void', '{}'::jsonb, 0, $3, true) AS r",
          [gift, randomUUID(), "Wrong donor in the old system"],
        );

      const pending = await item(g2);
      expect(pending.ok ? pending.rows[0]!.r.status : pending.message).toBe(
        "pending",
      );

      const second = await decide(
        w.A.secondAdmin,
        pending.ok ? pending.rows[0]!.r.id! : "",
      );

      expect(second.ok ? second.rows[0]!.r.status : second.message).toBe(
        "approved",
      );

      const policy = await callAsActor(
        db,
        w.A.admin,
        "SELECT public.set_contribution_approval_policy('one_approver', '{}', '{}', $1, true) AS r",
        ["One approver for imported history"],
      );

      expect(policy.ok, policy.ok ? "" : policy.message).toBe(true);
      const direct = await item(g3);
      expect(direct.ok ? direct.rows[0]!.r.status : direct.message).toBe(
        "applied",
      );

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
      expect(await facts()).toEqual(before);

      const replay = await importFile(w.A.admin, SOURCE, rows);
      expect((await batchRow(db, replay.batchId)).actual).toEqual(
        summary(rows, w.A.entity, 0),
      );
      expect(await facts()).toEqual(before);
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

      return (
        await db.query(
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, public_visibility)
           VALUES ($1, $2, $3, 'usd', 'direct_link_only') RETURNING id`,
          [side.tenant, side.entity, `WP13 fund ${randomUUID().slice(0, 8)}`],
        )
      ).rows[0]!.id as string;
    }

    function staleOf(result: Awaited<ReturnType<typeof commitSealed>>) {
      return result.ok ? result.value.state : [result.code, result.message];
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

      expect(await reverseUntilSettled(reversed.batchId)).toBe("reversed");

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

      const holder = new pg.Client({ connectionString: ADMIN_URL });
      const committer = new pg.Client({ connectionString: ADMIN_URL });
      let pending: ReturnType<typeof commitSealed> | undefined;

      try {
        await holder.connect();
        await committer.connect();

        const pid = (await committer.query("SELECT pg_backend_pid() AS pid"))
          .rows[0]!.pid as number;

        await holder.query("BEGIN");
        await holder.query("SET LOCAL ROLE service_role");
        await holder.query("SELECT public.apply_import_chunk($1, $2)", [
          first.batchId,
          claim.attempt,
        ]);

        pending = commitSealed(committer, w.A.admin, twin);
        let waiting = false;

        for (let i = 0; i < 100 && !waiting; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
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
          await pending?.catch(() => undefined);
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

        await expectPausedAtSecondRow(
          w.A.tenant,
          sealed,
          "gift_target_unavailable",
        );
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

      gift.lines[0]!.target_ref = `core:${funds[1]}`;
      gift.lines[2]!.target_ref = `core:${funds[0]}`;
      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, [gift]);
      ok(await commitSealed(db, w.A.admin, sealed));
      const claim = await claimFor(db, "apply", sealed.batchId);

      const { rows } = await db.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );

      const closer = new pg.Client({ connectionString: ADMIN_URL });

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

        await expect
          .poll(
            async () => {
              const locks = await closer.query<{ waiting: boolean }>(
                "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS waiting",
                [rows[0]!.pid],
              );

              return locks.rows[0]!.waiting;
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
      }

      expect(await batchRow(db, sealed.batchId)).toMatchObject({
        state: "paused",
        phase: "apply",
        cursor: "0",
        problem: "gift_target_unavailable",
        actual: { counts: { gift: 0 } },
      });
      expect(await giftTotals(w.A.tenant)).toEqual({
        gifts: 0,
        keys: 0,
        amount: "0",
        lines: "0",
      });
      expect(await outcomes(w.A.tenant, sealed.batchId)).toEqual([]);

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

      const poster = new pg.Client({ connectionString: ADMIN_URL });

      try {
        await poster.connect();
        await poster.query("BEGIN");
        await poster.query("SET LOCAL ROLE service_role");

        const posted = await poster.query(
          "SELECT public.apply_import_chunk($1, $2) AS tick",
          [sealed.batchId, claim.attempt],
        );

        expect(posted.rows[0]!.tick.state).toBe("committed");

        for (const [table, id] of [
          ["donors", targets.donor],
          ["parties", parties.rows[0]!.donor],
          ["legal_entities", w.A.entity],
          ["funds", targets.fund],
          ["missionaries", targets.worker],
          ["parties", parties.rows[0]!.worker],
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

      expect(await giftTotals(w.A.tenant)).toEqual({
        gifts: 1,
        keys: 1,
        amount: "1800",
        lines: "1800",
      });
    });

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

      await expectPausedAtSecondRow(
        w.A.tenant,
        stuck,
        "gift_target_unavailable",
      );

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
      expect(await reverseUntilSettled(stuck.batchId)).toBe("stopped");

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
    });
  },
);
