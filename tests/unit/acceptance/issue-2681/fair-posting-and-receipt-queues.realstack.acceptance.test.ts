import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  AUTO_POSTING_BUDGET_MS,
  runMoneySchedule,
} from "../../../../packages/api/src/donate/money-schedule";
import type { MoneyScheduleRpc } from "../../../../packages/api/src/donate/money-schedule";
import {
  RECEIPT_FILE_JOB_BUDGET_MS,
  runReceiptFileJob,
} from "../../../../packages/api/src/receipt-files/render-job";
import type {
  ReceiptFileJobClient,
  ReceiptRenderer,
} from "../../../../packages/api/src/receipt-files/render-job";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  pidOf,
  replica,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import { readRow, readRowId, readStagedGift } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type RpcArgs =
  | Parameters<MoneyScheduleRpc>[1]
  | NonNullable<Parameters<ReceiptFileJobClient["rpc"]>[1]>;

const HOST_LIMIT_MS = 300_000;

const FAULT = `
  CREATE SCHEMA queue_fault;
  CREATE FUNCTION queue_fault.refuse_receipt_fact() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM public.posted_gifts AS p
       WHERE p.id = NEW.posted_gift_id
         AND p.staged_gift_id::text = pg_catalog.current_setting('queue_fault.gift', true)
    ) THEN
      RAISE EXCEPTION 'injected posting failure' USING ERRCODE = '40001';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER queue_fault_refuse_receipt_fact
    BEFORE INSERT ON public.gift_receipt_facts
    FOR EACH ROW EXECUTE FUNCTION queue_fault.refuse_receipt_fact()`;

const CLONE_GIFT = `
  WITH source AS (
    SELECT g AS gift, d AS donation, n,
           md5(g.id::text || ':donation:' || n)::uuid AS donation_id,
           md5(g.id::text || ':gift:' || n)::uuid AS gift_id,
           'pi_' || md5(g.id::text || ':pi:' || n) AS pi,
           timestamptz '2000-01-01T00:00:00Z' + make_interval(mins => $3::integer + n) AS at
      FROM public.staged_gifts AS g
      JOIN public.donations AS d ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
     CROSS JOIN generate_series(1, $2::integer) AS n
     WHERE g.id = $1
  ), donated AS (
    INSERT INTO public.donations
    SELECT (jsonb_populate_record(s.donation, jsonb_build_object(
             'id', s.donation_id, 'stripe_payment_intent_id', s.pi, 'created_at', s.at
           ))).*
      FROM source AS s
  ), staged AS (
    INSERT INTO public.staged_gifts
    SELECT (jsonb_populate_record(s.gift, jsonb_build_object(
             'id', s.gift_id, 'donation_id', s.donation_id, 'stripe_event_id', 'evt_' || md5(s.pi),
             'stripe_payment_intent_id', s.pi, 'created_at', s.at
           ))).*
      FROM source AS s
  ), allocated AS (
    INSERT INTO public.staged_gift_allocations
    SELECT (jsonb_populate_record(a, jsonb_build_object(
             'id', gen_random_uuid(), 'staged_gift_id', s.gift_id
           ))).*
      FROM source AS s
      JOIN public.staged_gift_allocations AS a ON a.staged_gift_id = (s.gift).id
  )
  SELECT s.gift_id AS id FROM source AS s ORDER BY s.at`;

const CLONE_POSTED = `
  INSERT INTO public.posted_gifts
  SELECT (jsonb_populate_record(p, jsonb_build_object(
           'id', md5(p.id::text || ':posted:' || n)::uuid,
           'staged_gift_id', md5(p.id::text || ':staged:' || n)::uuid,
           'donation_id', md5(p.id::text || ':donation:' || n)::uuid,
           'source_occurrence_key', 'donation:' || md5(p.id::text || ':donation:' || n)::uuid
         ))).*
    FROM public.posted_gifts AS p
   CROSS JOIN generate_series(1, $2::integer) AS n
   WHERE p.id = (SELECT id FROM public.posted_gifts WHERE tenant_id = $1 LIMIT 1)`;

const CLONE_EVENTS = `
  INSERT INTO public.stripe_connect_events
  SELECT (jsonb_populate_record(e, jsonb_build_object(
           'id', md5(e.id::text || ':event:' || n)::uuid,
           'stripe_event_id', 'evt_' || md5(e.id::text || n),
           'processing_status', 'processed'
         ))).*
    FROM public.stripe_connect_events AS e
   CROSS JOIN generate_series(1, $2::integer) AS n
   WHERE e.id = (SELECT id FROM public.stripe_connect_events WHERE tenant_id = $1 LIMIT 1)`;

const slowAdmission = (lock: string) => `
  CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
  LANGUAGE plpgsql SET search_path = '' AS $$ BEGIN END $$;
  CREATE OR REPLACE FUNCTION private.receipt_file_admitted(r public.gift_receipt_files) RETURNS boolean
  LANGUAGE plpgsql SET search_path = '' AS $$
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('${lock}', 0));
    RETURN true;
  END $$`;

const isPosting = (fn: string) => fn === "auto_post_staged_gift";

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-33: every organization's due gifts and receipt files get a turn in the first run, and one run drains what its time allows (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function emptyQueues() {
      await replica(
        db,
        "UPDATE public.contribution_approval_policies SET auto_posting_enabled = false WHERE auto_posting_enabled",
      );
      await db.query(
        "UPDATE private.receipt_reissue_rollout SET finished = true WHERE NOT finished",
      );
      await db.query(
        "UPDATE private.receipt_reissues SET completed_at = now() WHERE completed_at IS NULL",
      );
      await replica(
        db,
        `INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version, status, pending_reason)
         SELECT f.tenant_id, f.id, private.receipt_file_template(f.facts_version), 'pending', 'render_failed'
           FROM public.gift_receipt_facts AS f
          WHERE f.fact_reason <> 'void'
         ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING`,
      );
      await replica(
        db,
        `UPDATE public.gift_receipt_files
            SET status = 'pending', pending_reason = 'render_failed', claim_token = NULL, claimed_at = NULL
          WHERE status <> 'ready'`,
      );
    }

    async function organizations(count: number) {
      const sides: Side[] = [];

      while (sides.length < count) {
        const { A, B } = await seedTwoTenants(db);
        sides.push(A, B);
      }

      for (const side of sides) {
        const admin = await staff(db, side, "admin");
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [side.entity],
        );
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.set_auto_posting_enabled($1, true, $2) AS r",
            [admin.tenant, "Clean online gifts post themselves"],
          ),
        );
      }

      return sides.slice(0, count);
    }

    async function twoOrganizations() {
      const [A, B] = await organizations(2);

      if (!A || !B) {
        throw new Error("two organizations are seeded");
      }

      return { A, B };
    }

    async function world() {
      await emptyQueues();

      return await twoOrganizations();
    }

    async function dueGifts(side: Side, count: number, minutes: number) {
      const intake = await giftIntake(db, side);
      await pay(db, intake);
      const first = readStagedGift(await giftOf(db, intake.donationId)).id;
      await replica(
        db,
        "UPDATE public.staged_gifts SET created_at = timestamptz '2000-01-01T00:00:00Z' + make_interval(mins => $2) WHERE id = $1",
        [first, minutes],
      );

      const more =
        count > 1
          ? await replica(db, CLONE_GIFT, [first, count - 1, minutes])
          : [];

      return [first, ...more.map(readRowId)];
    }

    async function asService(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const answer = await attempt(db, sql, params);
      await role(db, null);

      return answer.ok
        ? { data: answer.rows, error: null }
        : {
            data: null,
            error: { code: answer.code, message: answer.message ?? "" },
          };
    }

    const named = (args: RpcArgs) =>
      Object.keys(args)
        .map((name, i) => `${name} => $${i + 1}`)
        .join(", ");

    const values = (args: RpcArgs) =>
      Object.values(args).map((value: unknown) =>
        isRecord(value) ? JSON.stringify(value) : value,
      );

    async function post(giftIds: string[]) {
      for (const id of giftIds) {
        const answer = await asService(
          "SELECT public.auto_post_staged_gift($1) AS r",
          [id],
        );

        expect(answer.data?.map((row) => readRow(row).r)).toEqual([
          expect.objectContaining({ outcome: "posted" }),
        ]);
      }
    }

    async function postingRun(postMs: number, limit?: number) {
      let now = 0;
      const attempted: string[] = [];

      const rpc: MoneyScheduleRpc = async (fn, args) => {
        if (fn === "purge_intake_attempts") {
          return { data: null, error: null };
        }

        const answer = await asService(
          isPosting(fn)
            ? `SELECT public.${fn}(${named(args)}) AS r`
            : `SELECT to_jsonb(w) AS r FROM public.${fn}(${named(args)}) AS w`,
          values(args),
        );

        const read = answer.data?.map((row) => readRow(row).r) ?? [];

        if (!isPosting(fn)) {
          return answer.error
            ? answer
            : {
                data: read.filter(
                  (row) =>
                    fn !== "money_due_work" ||
                    readRow(row).kind === "auto_post",
                ),
                error: null,
              };
        }

        const id = z.string().parse(Object.values(args)[0]);
        attempted.push(id);
        now += postMs;

        return answer.error ? answer : { data: read[0], error: null };
      };

      const refuse = () => {
        throw new Error("no provider is used by posting");
      };

      const { parts } = await runMoneySchedule({
        rpc,
        paymentAdapter: refuse,
        accountReader: refuse,
        clock: () => now,
        postingBudgetMs: AUTO_POSTING_BUDGET_MS,
        limit,
      });

      return {
        attempted,
        posting: parts.find((part) => part.part === "posting"),
        tookMs: now,
      };
    }

    async function postedOf(giftIds: string[]) {
      const { rows } = await db.query<{ id: string }>(
        "SELECT staged_gift_id AS id FROM public.posted_gifts WHERE staged_gift_id = ANY($1::uuid[])",
        [giftIds],
      );

      const posted = new Set(rows.map((row) => row.id));

      return giftIds.filter((id) => posted.has(id));
    }

    async function filesOf(side: Side, minutes: number) {
      const { rows } = await db.query<{ id: string }>(
        `UPDATE public.gift_receipt_files AS r
            SET created_at = g.created_at + make_interval(mins => $2)
           FROM public.gift_receipt_facts AS f
           JOIN public.posted_gifts AS p ON p.tenant_id = f.tenant_id AND p.id = f.posted_gift_id
           JOIN public.staged_gifts AS g ON g.tenant_id = p.tenant_id AND g.id = p.staged_gift_id
          WHERE r.tenant_id = $1 AND f.tenant_id = r.tenant_id AND f.id = r.facts_id
          RETURNING r.id`,
        [side.tenant, minutes],
      );

      return rows.map((row) => row.id);
    }

    async function receiptRun(renderMs: number, failing?: string) {
      let now = 0;
      const rendered: string[] = [];
      const files = new Map<string, Uint8Array<ArrayBuffer>>();

      const { storage } = createFakeSupabaseClient(async (input, init) => {
        const key = decodeURIComponent(
          postgrestRequestUrl(input).pathname.replace(
            /^\/storage\/v1\/object\/gift-files\//u,
            "",
          ),
        );

        if (init?.method === "POST") {
          const bytes = new Uint8Array(
            await new Response(init.body).arrayBuffer(),
          );

          await role(db, null);
          await db.query(
            `INSERT INTO storage.objects (bucket_id, name, metadata)
             VALUES ('gift-files', $1, jsonb_build_object('size', $2::integer, 'mimetype', 'application/pdf'))`,
            [key, bytes.byteLength],
          );
          files.set(key, bytes);

          return Response.json({ Key: `gift-files/${key}` });
        }

        const stored = files.get(key);

        return stored
          ? new Response(stored)
          : Response.json(
              { statusCode: "404", message: "Object not found" },
              { status: 404 },
            );
      });

      const client: ReceiptFileJobClient = {
        storage,
        rpc: async (fn, args = {}) => {
          const answer = await asService(
            `SELECT public.${fn}(${named(args)}) AS r`,
            values(args),
          );

          return answer.error
            ? answer
            : { data: readRow(answer.data[0]).r, error: null };
        },
      };

      const renderer: ReceiptRenderer = {
        render: async ({ fileId }) => {
          rendered.push(fileId);
          now += renderMs;

          if (fileId === failing) {
            throw new Error("the fake provider refuses this file");
          }

          return new TextEncoder().encode(`%PDF-1.7\n${randomUUID()}\n%%EOF`);
        },
      };

      const result = await runReceiptFileJob({
        client,
        resolveRenderer: async () => renderer,
        now: () => now,
      });

      return { rendered, result, tookMs: now };
    }

    async function readyOf(fileIds: string[]) {
      const { rows } = await db.query<{ id: string }>(
        "SELECT id FROM public.gift_receipt_files WHERE id = ANY($1::uuid[]) AND status = 'ready'",
        [fileIds],
      );

      return rows.map((row) => row.id).sort();
    }

    it(
      "posting: an organization with one newer gift is posted in the first run although another has 300 older ones and the run has time for only 18",
      () =>
        inTx(db, async () => {
          const { A, B } = await world();
          const older = await dueGifts(A, 300, 0);
          const newer = await dueGifts(B, 1, 10_000);

          const run = await postingRun(10_000);

          await expect(postedOf(newer)).resolves.toEqual(newer);
          expect(run.attempted.slice(0, 2)).toEqual([older[0], newer[0]]);
          await expect(postedOf(older)).resolves.toEqual(older.slice(0, 17));
          expect(run.attempted).toHaveLength(18);
        }),
      120_000,
    );

    it(
      "posting: one run posts more than 25 due gifts, stops at its time budget, and says how many are still due and how old the oldest is",
      () =>
        inTx(db, async () => {
          const { A } = await world();
          const gifts = await dueGifts(A, 60, 0);

          const run = await postingRun(4000);

          await expect(postedOf(gifts)).resolves.toEqual(gifts.slice(0, 44));
          expect(run.tookMs).toBeLessThanOrEqual(AUTO_POSTING_BUDGET_MS);
          expect(run.tookMs).toBeLessThan(HOST_LIMIT_MS);
          expect(run.posting).toMatchObject({
            status: "done",
            handled: 44,
            failures: 0,
            due: 16,
          });
          expect(run.posting?.oldestDueSeconds).toBeGreaterThan(
            20 * 365 * 24 * 3600,
          );

          const next = await postingRun(4000);

          await expect(postedOf(gifts)).resolves.toEqual(gifts);
          expect(next.posting).toMatchObject({
            handled: 16,
            due: 0,
            oldestDueSeconds: null,
          });
        }),
      120_000,
    );

    it(
      "posting: a gift whose post always fails is tried once a run, and neither its organization nor another waits behind it",
      () =>
        inTx(db, async () => {
          const { A, B } = await world();
          const [failing = "", ...healthy] = await dueGifts(A, 40, 0);
          const other = await dueGifts(B, 2, 10_000);
          await role(db, null);
          await db.query(FAULT);
          await db.query("SELECT set_config('queue_fault.gift', $1, true)", [
            failing,
          ]);

          const run = await postingRun(100);

          expect(run.attempted.filter((id) => id === failing)).toHaveLength(1);
          expect(run.attempted[0]).toBe(failing);
          expect(new Set(run.attempted).size).toBe(run.attempted.length);
          await expect(
            postedOf([failing, ...healthy, ...other]),
          ).resolves.toEqual([...healthy, ...other]);
          expect(run.posting).toMatchObject({
            handled: 41,
            failures: 1,
            due: 1,
          });
        }),
      120_000,
    );

    it(
      "posting: with one organization more than the first page holds, the last organization's only gift is posted 26th, before any other organization's second one",
      () =>
        inTx(db, async () => {
          await emptyQueues();
          const sides = await organizations(26);
          const firsts: string[] = [];
          const seconds: string[] = [];

          for (const [n, side] of sides.entries()) {
            const [first = "", ...second] =
              n < 25
                ? await dueGifts(side, 2, n * 10)
                : await dueGifts(side, 1, 10_000);

            firsts.push(first);
            seconds.push(...second);
          }

          const run = await postingRun(4000);

          expect(run.attempted.indexOf(firsts[25] ?? "")).toBe(25);
          expect(run.attempted).toEqual([...firsts, ...seconds].slice(0, 44));
          await expect(postedOf(firsts)).resolves.toEqual(firsts);
        }),
      120_000,
    );

    it(
      "posting: a run that reads many short pages posts in the same strict turns as one long list, so no organization gets a second turn at a page's end while another waits for its first",
      () =>
        inTx(db, async () => {
          await emptyQueues();
          const counts = [6, 5, 4, 4, 3, 2, 1, 1];
          const turns: { id: string; turn: number }[] = [];

          for (const [n, side] of (
            await organizations(counts.length)
          ).entries()) {
            const ids = await dueGifts(side, counts[n] ?? 0, n * 100);
            turns.push(...ids.map((id, turn) => ({ id, turn })));
          }

          const inTurns = turns
            .toSorted((a, b) => a.turn - b.turn)
            .map((gift) => gift.id);

          const run = await postingRun(100, 3);

          expect(run.attempted).toEqual(inTurns);
          await expect(postedOf(inTurns)).resolves.toEqual(inTurns);
          expect(run.posting).toMatchObject({ handled: 26, due: 0 });
        }),
      120_000,
    );

    it(
      "posting: gifts a run has tried are listed after every other one and count as turns their organization has had, posted or not, and each row says how many are due in all",
      () =>
        inTx(db, async () => {
          const { A, B } = await world();
          const [a1 = "", a2 = "", a3 = ""] = await dueGifts(A, 3, 0);
          const [b1 = "", b2 = ""] = await dueGifts(B, 2, 10_000);

          const listed = async (limit: number, tried: string[], due = 5) => {
            const answer = await asService(
              "SELECT w.id, w.due::integer AS due FROM public.auto_post_due_work($1, $2) AS w",
              [limit, tried],
            );

            return z
              .array(z.object({ id: z.string(), due: z.literal(due) }))
              .parse(answer.data)
              .map((row) => row.id);
          };

          await expect(listed(10, [])).resolves.toEqual([a1, b1, a2, b2, a3]);
          await expect(listed(10, [a1])).resolves.toEqual([b1, a2, b2, a3, a1]);
          await expect(listed(10, [a1, a2])).resolves.toEqual([
            b1,
            b2,
            a3,
            a1,
            a2,
          ]);
          await expect(listed(2, [a1, a2])).resolves.toEqual([b1, b2]);

          await post([a1, a2]);
          await expect(listed(10, [a1, a2], 3)).resolves.toEqual([b1, b2, a3]);
          await expect(listed(10, [], 3)).resolves.toEqual([a3, b1, b2]);
        }),
      120_000,
    );

    it(
      "posting: one list reads the payment events and the posted gifts at most once, not again for each due gift, so a long history does not make an organization's due gifts too slow to list",
      () =>
        inTx(db, async () => {
          const { A } = await world();
          await post(await dueGifts(A, 1, 0));
          const gifts = await dueGifts(A, 40, 0);
          await replica(db, CLONE_EVENTS, [A.tenant, 2000]);
          await replica(db, CLONE_POSTED, [A.tenant, 2000]);

          const count = async (sql: string) => {
            const { rows } = await db.query(sql);

            return z
              .object({ events: z.number(), posted: z.number() })
              .parse(rows[0]);
          };

          const read = () =>
            count(
              `SELECT sum(seq_tup_read + COALESCE(idx_tup_fetch, 0))
                        FILTER (WHERE relname = 'stripe_connect_events')::integer AS events,
                      sum(seq_tup_read + COALESCE(idx_tup_fetch, 0))
                        FILTER (WHERE relname = 'posted_gifts')::integer AS posted
                 FROM pg_catalog.pg_stat_xact_user_tables
                WHERE schemaname = 'public'`,
            );

          const stored = await count(
            `SELECT (SELECT count(*)::integer FROM public.stripe_connect_events) AS events,
                    (SELECT count(*)::integer FROM public.posted_gifts) AS posted`,
          );

          const list = async () => {
            const before = await read();

            const listed = await asService(
              "SELECT w.id FROM public.auto_post_due_work($1, $2) AS w",
              [500, []],
            );

            const after = await read();

            return {
              gifts: listed.data?.map(readRowId),
              events: after.events - before.events,
              posted: after.posted - before.posted,
            };
          };

          const first = await list();

          await db.query(
            "ANALYZE public.stripe_connect_events, public.posted_gifts, public.staged_gifts, public.donations",
          );

          const analysed = await list();

          expect([first.gifts, analysed.gifts]).toEqual([gifts, gifts]);
          expect(first.events).toBeLessThanOrEqual(stored.events);
          expect(analysed.events).toBeLessThanOrEqual(stored.events);
          expect(analysed.posted).toBeLessThanOrEqual(stored.posted);
        }),
      120_000,
    );

    it(
      "receipt files: an organization with one newer file gets it in the first run although another has 30 older ones and the run has time for only six",
      () =>
        inTx(db, async () => {
          const { A, B } = await world();
          await post(await dueGifts(A, 30, 0));
          await post(await dueGifts(B, 1, 10_000));
          const older = await filesOf(A, 0);
          const newer = await filesOf(B, 0);

          const run = await receiptRun(30_000);

          await expect(readyOf(newer)).resolves.toEqual(newer);
          expect(run.rendered.slice(0, 2)).toEqual([
            expect.toSatisfy((id: string) => older.includes(id)),
            newer[0],
          ]);
          expect(run.result).toMatchObject({ claimed: 6, ready: 6, due: 25 });
        }),
      120_000,
    );

    it(
      "receipt files: one run makes more than ten, stops at its time budget, and says how many are still due and how old the oldest is",
      () =>
        inTx(db, async () => {
          const { A } = await world();
          await post(await dueGifts(A, 40, 0));
          const files = await filesOf(A, 0);

          const run = await receiptRun(6000);

          await expect(readyOf(files)).resolves.toHaveLength(30);
          expect(run.tookMs).toBeLessThanOrEqual(RECEIPT_FILE_JOB_BUDGET_MS);
          expect(run.result).toMatchObject({
            outcome: "ran",
            claimed: 30,
            ready: 30,
            due: 10,
          });
          expect(run.result).toHaveProperty(
            "oldestDueSeconds",
            expect.toSatisfy((age: number) => age > 20 * 365 * 24 * 3600),
          );

          const next = await receiptRun(6000);

          await expect(readyOf(files)).resolves.toHaveLength(40);
          expect(next.result).toMatchObject({
            claimed: 10,
            due: 0,
            oldestDueSeconds: null,
          });
        }),
      120_000,
    );

    it(
      "receipt files: a file whose render always fails is tried once a run, and neither its organization nor another waits behind it",
      () =>
        inTx(db, async () => {
          const { A, B } = await world();
          await post(await dueGifts(A, 14, 0));
          await post(await dueGifts(B, 2, 10_000));
          const mine = await filesOf(A, 0);
          const other = await filesOf(B, 0);

          const { rows } = await db.query<{ id: string }>(
            "SELECT id FROM public.gift_receipt_files WHERE id = ANY($1::uuid[]) ORDER BY created_at, id LIMIT 1",
            [mine],
          );

          const failing = rows[0]?.id ?? "";
          const run = await receiptRun(100, failing);

          expect(run.rendered[0]).toBe(failing);
          expect(run.rendered.filter((id) => id === failing)).toHaveLength(1);
          await expect(readyOf([...mine, ...other])).resolves.toEqual(
            [...mine, ...other].filter((id) => id !== failing).sort(),
          );
          expect(run.result).toMatchObject({ ready: 15, failed: 1, due: 0 });
        }),
      120_000,
    );

    it(
      "receipt files: an organization whose files are all refused by the admission check does not end the run for another",
      () =>
        inTx(db, async () => {
          const { A, B } = await world();
          const refused = await dueGifts(A, 70, 0);
          await post(refused);
          await post(await dueGifts(B, 3, 10_000));
          await filesOf(A, 0);
          const other = await filesOf(B, 0);
          await replica(
            db,
            `UPDATE public.donations AS d SET refund_amount = 500
             FROM public.staged_gifts AS g
            WHERE g.id = ANY($1::uuid[]) AND d.tenant_id = g.tenant_id AND d.id = g.donation_id`,
            [refused],
          );

          const run = await receiptRun(100);

          await expect(readyOf(other)).resolves.toEqual([...other].sort());
          expect(run.result).toMatchObject({ claimed: 3, ready: 3, due: 0 });
        }),
      120_000,
    );

    it("receipt files: a file that a second connection claims while the first is still working through its candidates is claimed once, by the second", async () => {
      const slow = new Client({ connectionString: ADMIN_URL });
      const quick = new Client({ connectionString: ADMIN_URL });
      const lock = randomUUID();
      const longAgo = -100 * 365 * 24 * 60;
      let tenants: string[] = [];

      const { rows: rollout } = await db.query<{ finished: boolean }>(
        "SELECT finished FROM private.receipt_reissue_rollout",
      );

      const claim = async (client: Client, files: number) => {
        const { rows } = await client.query(
          "SELECT public.gift_receipt_file_claim($1, 2, $2) AS r",
          [files, [randomUUID()]],
        );

        return z
          .object({
            rows: z.array(
              z.object({ id: z.string(), claim_token: z.string() }),
            ),
          })
          .parse(readRow(rows[0]).r).rows;
      };

      try {
        await db.query("BEGIN");
        const { A, B } = await twoOrganizations();
        await post(await dueGifts(A, 1, 0));
        await post(await dueGifts(B, 1, 1));
        const [older = ""] = await filesOf(A, longAgo);
        const [newer = ""] = await filesOf(B, longAgo);
        await db.query(
          "UPDATE private.receipt_reissue_rollout SET finished = true",
        );
        await db.query("COMMIT");
        tenants = [A.tenant, B.tenant];

        await db.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
          lock,
        ]);
        await Promise.all([slow.connect(), quick.connect()]);
        await slow.query("BEGIN");
        await slow.query(slowAdmission(lock));
        await slow.query("SET LOCAL ROLE service_role");
        await quick.query("SET ROLE service_role");
        const slowPid = await pidOf(slow);

        const working = claim(slow, 2);
        await expect(blockedBy(db, slowPid)).resolves.toBe(true);
        const quickly = await claim(quick, 1);
        await db.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
          lock,
        ]);

        const slowly = (await working).filter((file) =>
          [older, newer].includes(file.id),
        );

        expect(quickly.map((file) => file.id)).toEqual([newer]);
        expect(slowly.map((file) => file.id)).toEqual([older]);

        await slow.query("RESET ROLE");

        const { rows: stored } = await slow.query(
          `SELECT id, attempts, claim_token FROM public.gift_receipt_files
              WHERE id = ANY($1::uuid[]) ORDER BY created_at`,
          [[older, newer]],
        );

        expect(stored).toEqual(
          [...slowly, ...quickly].map((file) => ({ ...file, attempts: 1 })),
        );
      } finally {
        await db.query("ROLLBACK");
        await db.query("SELECT pg_advisory_unlock_all()");
        await Promise.all([slow.end(), quick.end()]);
        await db.query(
          "UPDATE private.receipt_reissue_rollout SET finished = $1",
          [rollout[0]?.finished],
        );

        const { rows: users } = await db.query<{ id: string }>(
          "SELECT DISTINCT user_id AS id FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
          [tenants],
        );

        await removeTenantsAndLogins(db, {
          tenants,
          users: users.map((user) => user.id),
        });
      }
    }, 120_000);

    it(
      "receipt files: a receipt that has no file row gets one from the first claim of a run, and later claims of the run do not search again",
      () =>
        inTx(db, async () => {
          const { A } = await world();
          await post(await dueGifts(A, 2, 0));
          const [kept = "", missing = ""] = await filesOf(A, 0);

          const withoutFile = async () => {
            const { rows } = await db.query(
              `SELECT f.id FROM public.gift_receipt_facts AS f
              WHERE f.tenant_id = $1
                AND NOT EXISTS (
                      SELECT 1 FROM public.gift_receipt_files AS r
                       WHERE r.tenant_id = f.tenant_id AND r.facts_id = f.id
                    )`,
              [A.tenant],
            );

            return rows.length;
          };

          const claim = async (claimed: string[]) => {
            const answer = await asService(
              "SELECT public.gift_receipt_file_claim(1, 2, $1) AS r",
              [claimed],
            );

            return z
              .object({ rows: z.array(z.object({ id: z.string() })) })
              .parse(readRow(answer.data?.[0]).r)
              .rows.map((row) => row.id);
          };

          await replica(
            db,
            "DELETE FROM public.gift_receipt_files WHERE id = $1",
            [missing],
          );

          await expect(claim([randomUUID()])).resolves.toEqual([kept]);
          await expect(withoutFile()).resolves.toBe(1);
          await expect(claim([])).resolves.toHaveLength(1);
          await expect(withoutFile()).resolves.toBe(0);
        }),
      120_000,
    );

    it(
      "a gift and a receipt file dated 1900 are still posted and rendered, and their age in seconds is reported although it is past the integer range",
      () =>
        inTx(db, async () => {
          const { A } = await world();
          const gifts = await dueGifts(A, 2, 0);
          await replica(
            db,
            "UPDATE public.staged_gifts SET created_at = timestamptz '1900-01-01' WHERE id = ANY($1::uuid[])",
            [gifts],
          );

          const posting = await postingRun(AUTO_POSTING_BUDGET_MS);

          expect(posting.posting).toMatchObject({ handled: 1, due: 1 });
          expect(posting.posting?.oldestDueSeconds).toBeGreaterThan(2 ** 31);

          await postingRun(100);
          await filesOf(A, 0);
          const receipts = await receiptRun(RECEIPT_FILE_JOB_BUDGET_MS);

          expect(receipts.result).toMatchObject({ ready: 1, due: 1 });
          expect(receipts.result).toHaveProperty(
            "oldestDueSeconds",
            expect.toSatisfy((age: number) => age > 2 ** 31),
          );
        }),
      120_000,
    );
  },
);
