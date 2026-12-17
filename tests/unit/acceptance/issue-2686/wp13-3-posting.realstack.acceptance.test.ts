import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";

import type { Tables } from "@asym/database/types";

import { readRequiredRow } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  readImportBatchRpc,
  resetRole,
} from "./wp13-0-harness";
import type { ImportWorld } from "./wp13-0-harness";
import {
  annualActivity,
  applyUntilSettled,
  batchRow,
  commitSealed,
  donorViewer,
  fileTotals,
  fixtureId,
  giftRow,
  ok,
  postPriorGiving,
  sealGiftFile,
  seedDonor,
  setupPostingSuite,
  staleOf,
} from "./wp13-3-harness";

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

function compareActivityGifts(
  left: readonly unknown[],
  right: readonly unknown[],
) {
  const leftKey = left.join(",");
  const rightKey = right.join(",");

  if (leftKey === rightKey) {
    return 0;
  }

  return leftKey < rightKey ? -1 : 1;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2686 WP13 lane 3: import posting and reconciliation",
  () => {
    const { db, fresh, importFile, giftTotals, outcomes, summary } =
      setupPostingSuite();

    async function effects(tenant: string): Promise<Record<string, number>> {
      await resetRole(db);
      const out: Record<string, number> = {};

      for (const table of NO_EFFECT_TABLES) {
        const { rows } = await db.query<{ n: string }>(
          `SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`,
          [tenant],
        );

        if (!rows[0]) {
          throw new Error(`Expected an effect count for ${table}`);
        }

        out[table] = Number(rows[0].n);
      }

      return out;
    }

    async function postedFor(tenant: string, batchId: string) {
      await resetRole(db);

      return (
        await db.query<Pick<Tables<"posted_gifts">, "id">>(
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
      ).rows;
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

      const giftId: unknown = expect.any(String);
      expect(gifts).toEqual([
        {
          ...common,
          id: giftId,
          source_occurrence_key: `${SOURCE}:g-1`,
          amount: "2500",
          gift_date: "2024-03-15",
          is_anonymous: false,
        },
        {
          ...common,
          id: giftId,
          source_occurrence_key: `${SOURCE}:g-2`,
          amount: "1500",
          gift_date: "2024-06-01",
          is_anonymous: true,
        },
      ]);
      const g1 = fixtureId(gifts[0]?.id);
      const g2 = fixtureId(gifts[1]?.id);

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
      await expect(outcomes(w.A.tenant, sealed.batchId)).resolves.toEqual([
        { row_no: 1, result: "created", target_id: g1 },
        { row_no: 2, result: "created", target_id: g2 },
      ]);

      await expect(effects(w.A.tenant)).resolves.toEqual(before);
      expect((await giftTotals(w.B.tenant)).gifts).toBe(0);

      const year = await annualActivity(db, viewer.actor, 2024);
      expect(year.ok, year.ok ? "" : year.message).toBe(true);
      const exported = year.ok ? year.rows.flatMap((r) => r.gifts) : [];
      expect(
        exported
          .filter((g) => g.id === g1 || g.id === g2)
          .map((g) => [g.id, g.source])
          .sort(compareActivityGifts),
      ).toEqual(
        [
          [g1, "previous_system"],
          [g2, "previous_system"],
        ].sort(compareActivityGifts),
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

      const total = fileTotals(rows, w.A.entity)[`${w.A.entity}/usd`];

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
      await expect(giftTotals(w.A.tenant)).resolves.toEqual({
        gifts: 23,
        keys: 23,
        amount: total,
        lines: total,
      });
      expect(Math.max(...sealed.stageMs, ...run.applyMs)).toBeLessThan(
        WRITE_BUDGET_MS,
      );
    });

    it("waits for the database clock before claiming the next gift chunk", async () => {
      const { w, targets } = await fresh();

      const rows = Array.from({ length: 6 }, (_, i) =>
        giftRow(SOURCE, `g-${i + 1}`, targets),
      );

      const sealed = await sealGiftFile(db, w.A.admin, SOURCE, rows);
      ok(await commitSealed(db, w.A.admin, sealed));

      const first = await applyUntilSettled(db, sealed.batchId, 1);
      expect(first.ticks.map(ok)).toEqual([
        { state: "committing", cursor: 5, problem: null },
      ]);

      const { rows: scheduled } = await db.query<{
        due: string;
        attempt: number;
      }>(
        `UPDATE private.import_batches
            SET next_at = clock_timestamp() + interval '750 milliseconds'
          WHERE tenant_id = $1 AND id = $2 AND state = 'committing' AND phase = 'apply'
            AND cursor = 5 AND lease_until IS NULL AND problem IS NULL
          RETURNING next_at::text AS due, attempt::int`,
        [w.A.tenant, sealed.batchId],
      );

      expect(scheduled).toHaveLength(1);

      const last = await applyUntilSettled(db, sealed.batchId, 1);
      expect(last.ticks.map(ok)).toEqual([
        { state: "committed", cursor: 6, problem: null },
      ]);

      const schedule = readRequiredRow(scheduled[0]);

      const { rows: settled } = await db.query(
        `SELECT committed_at >= $3::timestamptz AS on_time, attempt::int, failures
           FROM private.import_batches WHERE tenant_id = $1 AND id = $2`,
        [w.A.tenant, sealed.batchId, schedule.due],
      );

      expect(settled).toEqual([
        { on_time: true, attempt: schedule.attempt + 1, failures: 0 },
      ]);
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
        await expect(postedFor(w.A.tenant, sealed.batchId)).resolves.toEqual(
          [],
        );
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
        await expect(postedFor(w.A.tenant, sealed.batchId)).resolves.toEqual(
          [],
        );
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
        await expect(
          postedFor(w.A.tenant, sealed.batchId),
        ).resolves.toHaveLength(2);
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
      await expect(postedFor(w.A.tenant, sealed.batchId)).resolves.toEqual([]);
      expect((await batchRow(db, sealed.batchId)).phase).toBeNull();
    });

    it.each(["donor", "month"])(
      "pauses at the last committed cursor when intervening giving causes %s overflow inside the next chunk",
      async (key) => {
        const { w, targets } = await fresh();

        const rows = Array.from({ length: 7 }, (_, i) =>
          giftRow(SOURCE, `gift-${i}`, targets, {
            date: key === "donor" ? "2024-02-15" : "2024-03-15",
          }),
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
        await expect(batchRow(db, sealed.batchId)).resolves.toMatchObject({
          state: "paused",
          phase: "apply",
          cursor: before.cursor,
          actual: before.actual,
          problem: "gift_total_overflow",
        });
        await expect(
          postedFor(w.A.tenant, sealed.batchId),
        ).resolves.toHaveLength(5);
        await expect(
          outcomes(w.A.tenant, sealed.batchId),
        ).resolves.toHaveLength(5);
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
      const repeatedOutcomes = await outcomes(w.A.tenant, again.batchId);
      expect(repeatedOutcomes).toEqual(
        firstIds.map((id, i) => ({
          row_no: i + 1,
          result: "unchanged",
          target_id: id,
        })),
      );
      await expect(giftTotals(w.A.tenant)).resolves.toEqual(totals);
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
          await db.query<{
            attempt: string;
            lease_until: Date | null;
            next_at: Date | null;
          }>(
            "SELECT attempt, lease_until, next_at FROM private.import_batches WHERE tenant_id = $1 AND id = $2",
            [w.B.tenant, queued.batchId],
          )
        ).rows[0];

      const before = await lease();
      expect(before).toMatchObject({ lease_until: null });
      await importFile(w.A.admin, SOURCE, [giftRow(SOURCE, "mine", targets)]);
      await expect(lease()).resolves.toEqual(before);
      expect((await giftTotals(w.B.tenant)).gifts).toBe(0);
    });
  },
);
