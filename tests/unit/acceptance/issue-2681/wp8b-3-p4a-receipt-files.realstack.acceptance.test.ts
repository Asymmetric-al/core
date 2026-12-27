import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Attempt, GiftOptions, Side, Staff } from "./wp8a-rest2a-harness";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import {
  receiptFileInputSchema,
  receiptFileTemplate,
} from "../../../../packages/api/src/receipt-files/template";
import {
  readBoolean,
  readCommand,
  readDueReceipts,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import type { Tables } from "@asym/database/types";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MIGRATION = path.join(
  process.cwd(),
  "supabase/migrations/20261228010000_wp8b_3_p4a_receipt_files.sql",
);

const TAX_ID = "99-0011223";
const FREE_TEXT = "Free text fund name";
const ALIAS = "Field partner";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

type Claimed = {
  id: string;
  tenant_id: string;
  template_version: number;
  storage_key: string;
  claim_token: string;
  attempt: number;
  stored: boolean;
  facts: ReturnType<typeof readRow>;
  lines: ReturnType<typeof readRows>;
};

const STORAGE_DELETE_GUARD = `
  CREATE FUNCTION storage.p4a_test_protect_delete() RETURNS trigger
  LANGUAGE plpgsql AS $guard$
  BEGIN
    IF COALESCE(current_setting('storage.allow_delete_query', true), 'false') != 'true' THEN
      RAISE EXCEPTION 'Direct deletion from storage tables is not allowed. Use the Storage API instead.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NULL;
  END $guard$;
  CREATE TRIGGER p4a_test_protect_buckets_delete BEFORE DELETE ON storage.buckets
    FOR EACH STATEMENT EXECUTE FUNCTION storage.p4a_test_protect_delete();
  CREATE TRIGGER p4a_test_protect_objects_delete BEFORE DELETE ON storage.objects
    FOR EACH STATEMENT EXECUTE FUNCTION storage.p4a_test_protect_delete();`;

function headerDown() {
  const text = readFileSync(MIGRATION, "utf-8");
  const block = /-- Down \([\s\S]*?\n((?:--   .*\n)+)/.exec(text);
  expect(block, "the migration header holds the Down").not.toBeNull();

  const sql = must(must(block)[1])
    .split("\n")
    .map((line) => line.replace(/^-- {3}/, ""))
    .join("\n");

  const body = /^BEGIN;\n([\s\S]*)\nCOMMIT;$/m.exec(sql);
  expect(body, "the Down's SQL runs in one transaction").not.toBeNull();

  return { text, body: must(must(body)[1]) };
}

function reissueDown() {
  const text = readFileSync(
    path.join(
      process.cwd(),
      "supabase/migrations/20270121010000_wp8b_3_p6_receipt_reissue.sql",
    ),
    "utf-8",
  );

  const body = /^-- BEGIN;\n([\s\S]+?)^-- COMMIT;$/m.exec(text);

  if (!body) {
    throw new Error("Missing receipt reissue Down");
  }

  return must(body[1]).replaceAll(/^-- /gm, "");
}

function operatorReset(fileId: string) {
  const text = readFileSync(MIGRATION, "utf-8");
  const block = /-- Operator words\.[\s\S]*?\n((?:--   .*\n)+)/.exec(text);
  expect(block, "the migration header holds the operator words").not.toBeNull();

  return must(must(block)[1])
    .split("\n")
    .map((line) => line.replace(/^-- {3}/, ""))
    .join("\n")
    .replace("<file id>", fileId);
}

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b part 3, P4a: one stored receipt file per frozen facts row (real stack, single session, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in the receipt-file test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    it("lets the legacy and anchored mail roles resolve all three receipt checks while keeping the private schema closed", async () => {
      const checks = [
        "receipt_version_obsolete",
        "reconciled_receipt_parent_accepted",
        "reissued_receipt_still_due",
      ];

      const result = await db.query(
        `SELECT p.proname,
                has_schema_privilege('service_role', n.oid, 'USAGE') AND has_function_privilege('service_role', p.oid, 'EXECUTE') AS legacy,
                has_schema_privilege('tenant_guard', n.oid, 'USAGE') AND has_function_privilege('tenant_guard', p.oid, 'EXECUTE') AS anchored,
                has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE') AS client_execute
           FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE p.proname = ANY($1::text[]) ORDER BY p.proname`,
        [checks],
      );

      expect(result.rows).toEqual(
        checks.map((proname) => ({
          proname,
          legacy: true,
          anchored: true,
          client_execute: false,
        })),
      );
      expect(
        (
          await db.query(
            "SELECT has_schema_privilege('service_role','private','USAGE') AS allowed",
          )
        ).rows,
      ).toEqual([{ allowed: false }]);
    });

    async function workerFund(side: Side, missionaryId: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, FREE_TEXT, missionaryId],
          )
        ).rows[0],
      );
    }

    async function orgFund(admin: Staff, side: Side, name: string) {
      return readRowId(
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', 'listed', NULL) AS r",
            [side.tenant, side.entity, name],
          ),
        ),
      );
    }

    async function world() {
      const fx = await seedTwoTenants(db);
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = $2 WHERE id = ANY($1::uuid[])",
        [[fx.A.entity, fx.B.entity], TAX_ID],
      );
      const adminA = await staff(db, fx.A, "admin");
      const financeA = await staff(db, fx.A, "finance");
      const financeB = await staff(db, fx.B, "finance");
      const w = await worker(db, fx.A, "standard");
      const own = await workerFund(fx.A, w);
      const general = await orgFund(adminA, fx.A, "General Fund");

      return { fx, adminA, financeA, financeB, w, own, general };
    }

    async function setting(admin: Staff, enabled: boolean) {
      outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
          [admin.tenant, enabled, "Clean online gifts post themselves"],
        ),
      );
    }

    async function paidGift(side: Side, options: GiftOptions) {
      const intake = await giftIntake(db, side, options);
      await pay(db, intake);

      return readStagedGift(await giftOf(db, intake.donationId)).id;
    }

    async function asService(sql: string, params: unknown[] = []) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const answer = await attempt(db, sql, params);
      await role(db, null);

      return answer;
    }

    const autoPost = (giftId: string): Promise<Attempt> =>
      asService("SELECT public.auto_post_staged_gift($1::uuid) AS r", [giftId]);

    async function approve(finance: Staff, giftId: string) {
      await role(db, null);

      const rev = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [giftId],
            )
          ).rows[0],
        ).updated_at,
      );

      return await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
        [finance.tenant, giftId, rev, randomUUID(), "Approved by a person"],
      );
    }

    async function approved(finance: Staff, giftId: string) {
      expect(outcomeOf(await approve(finance, giftId))).toMatchObject({
        duplicate: false,
      });
    }

    async function factsOf(giftId: string) {
      await role(db, null);

      return (
        await db.query<{
          id: string;
          tenant_id: string;
          facts_version: number;
        }>(
          `SELECT f.id, f.tenant_id, f.facts_version
             FROM public.gift_receipt_facts AS f
             JOIN public.posted_gifts AS p ON p.tenant_id = f.tenant_id AND p.id = f.posted_gift_id
            WHERE p.staged_gift_id = $1
            ORDER BY f.facts_version`,
          [giftId],
        )
      ).rows;
    }

    async function filesOf(giftId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT r.id, r.tenant_id, r.facts_id, f.facts_version, r.template_version, r.status,
                  r.pending_reason, r.storage_key, r.sha256, r.byte_size::int AS byte_size, r.attempts
             FROM public.gift_receipt_files AS r
             JOIN public.gift_receipt_facts AS f ON f.tenant_id = r.tenant_id AND f.id = r.facts_id
             JOIN public.posted_gifts AS p ON p.tenant_id = f.tenant_id AND p.id = f.posted_gift_id
            WHERE p.staged_gift_id = $1
            ORDER BY f.facts_version`,
            [giftId],
          )
        ).rows,
      );
    }

    async function first(tenant: string) {
      await role(db, null);
      await db.query(
        "UPDATE public.gift_receipt_files SET created_at = timestamptz '1900-01-01' WHERE tenant_id = $1 AND status <> 'ready'",
        [tenant],
      );
    }

    async function claim(limit: number, tenant: string): Promise<Claimed[]> {
      const answer = await asService(
        "SELECT public.gift_receipt_file_claim($1, 4) AS r",
        [limit],
      );

      expect(answer.ok, answer.message).toBe(true);
      const { rows } = readCommand(answer.rows[0]);

      if (!Array.isArray(rows)) {
        throw new TypeError("Expected a receipt file claim page");
      }

      return readRows(rows)
        .filter((row) => row.tenant_id === tenant)
        .map((row) => {
          if (!Array.isArray(row.lines)) {
            throw new TypeError("Expected receipt file lines");
          }

          return {
            ...row,
            id: readText(row.id),
            tenant_id: readText(row.tenant_id),
            template_version: readInteger(row.template_version),
            storage_key: readText(row.storage_key),
            claim_token: readText(row.claim_token),
            attempt: readInteger(row.attempt),
            stored: readBoolean(row.stored),
            facts: readRow(row.facts),
            lines: readRows(row.lines),
          };
        });
    }

    async function nextTenantClaim(tenant: string): Promise<Claimed[]> {
      const backlog = await db.query(
        "SELECT count(*)::int AS n FROM public.gift_receipt_facts",
      );

      for (
        let page = 0;
        page <= Math.ceil(readInteger(readRow(backlog.rows[0]).n) / 25) + 1;
        page++
      ) {
        const rows = await claim(25, tenant);

        if (rows.length) {
          return rows;
        }
      }

      throw new Error("The tenant's current receipt file was never claimed");
    }

    async function finish(
      id: string,
      token: string,
      sha: string,
      size: number,
    ) {
      return await asService(
        "SELECT public.gift_receipt_file_finish($1, $2, $3, $4) AS r",
        [id, token, sha, size],
      );
    }

    async function fail(id: string, token: string, reason: string) {
      return await asService(
        "SELECT public.gift_receipt_file_fail($1, $2, $3) AS r",
        [id, token, reason],
      );
    }

    async function store(key: string, size: number, connection = db) {
      await role(connection, null);
      await connection.query(
        `INSERT INTO storage.objects (bucket_id, name, metadata)
         VALUES ('gift-files', $1, jsonb_build_object('size', $2::int, 'mimetype', 'application/pdf'))`,
        [key, size],
      );
    }

    async function lapse(id: string) {
      await role(db, null);
      await db.query(
        "UPDATE public.gift_receipt_files SET claimed_at = now() - interval '11 minutes' WHERE id = $1",
        [id],
      );
    }

    const r = (a: Attempt) => readCommand(a.rows[0]);

    async function partyOf(workerId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT party_id FROM public.missionaries WHERE id = $1",
              [workerId],
            )
          ).rows[0],
        ).party_id,
      );
    }

    async function frozenWorker(side: Side, displayName: string) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
           VALUES ($1, $2, $3, NULL, 'standard', 'manual')`,
        [party, side.tenant, displayName],
      );

      const id = readRowId(
        (
          await db.query(
            `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
           VALUES ($1, $2, $3) RETURNING id`,
            [side.tenant, side.entity, party],
          )
        ).rows[0],
      );

      await workerFund(side, id);

      return { id, party };
    }

    async function withhold(
      party: string,
      alias: string,
      doNotPublish: boolean,
    ) {
      await role(db, null);
      await db.query(
        "UPDATE public.parties SET security_level = 'restricted', public_alias = $2, do_not_publish = $3 WHERE id = $1",
        [party, alias, doNotPublish],
      );
    }

    async function snapshotsOf(giftId: string) {
      await role(db, null);

      return (
        await db.query<{
          facts_version: number;
          lines_snapshot: ReturnType<typeof readRows>;
        }>(
          `SELECT f.facts_version, f.lines_snapshot
             FROM public.gift_receipt_facts AS f
             JOIN public.posted_gifts AS p ON p.tenant_id = f.tenant_id AND p.id = f.posted_gift_id
            WHERE p.staged_gift_id = $1
            ORDER BY f.facts_version`,
          [giftId],
        )
      ).rows;
    }

    async function olderVersion(factsId: string, lines: unknown[]) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.gift_receipt_facts (
           tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version,
           fact_reason, donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
           issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
           lines_snapshot)
         SELECT tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, 2,
                'correction', donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
                issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
                $2::jsonb
           FROM public.gift_receipt_facts WHERE id = $1`,
        [factsId, JSON.stringify(lines)],
      );
    }

    function printed(row: Claimed) {
      const template = receiptFileTemplate(row.template_version);
      expect(template).not.toBeNull();

      return must(template)(
        receiptFileInputSchema.parse({ facts: row.facts, lines: row.lines }),
      ).html;
    }

    it("(a) approval by hand, as finance staff under the guard: the posting succeeds and exactly one pending file row exists for its facts, keyed by its own ids", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);
        const facts = await factsOf(id);
        expect(facts).toHaveLength(1);
        const files = await filesOf(id);
        expect(files).toEqual([
          expect.objectContaining({
            tenant_id: fx.A.tenant,
            facts_id: must(facts[0]).id,
            template_version: 3,
            status: "pending",
            pending_reason: "awaiting_render",
            sha256: null,
            attempts: 0,
          }),
        ]);
        expect(must(files[0]).storage_key).toBe(
          `${fx.A.tenant}/${readRowId(files[0])}.pdf`,
        );
      }));

    it("(a) the automatic post, as the service role through the worker wrapper: the posting succeeds and exactly one pending file row exists", () =>
      inTx(db, async () => {
        const { fx, adminA, general } = await world();
        await setting(adminA, true);

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        expect(outcomeOf(await autoPost(id))).toMatchObject({
          outcome: "posted",
          receipt_eligibility: "eligible",
        });
        await expect(filesOf(id)).resolves.toEqual([
          expect.objectContaining({
            status: "pending",
            pending_reason: "awaiting_render",
            facts_version: 1,
          }),
        ]);
      }));

    it("(c)(d) the race: a lapsed claim is taken again with a new token; the old token, a missing object and a wrong size are refused; the row then holds the stored bytes' hash, a repeat does nothing, a different hash raises, and a ready row never changes", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);

        const one = must((await claim(1, fx.A.tenant))[0]);
        expect(one).toMatchObject({ attempt: 1, stored: false });
        await expect(claim(1, fx.A.tenant)).resolves.toEqual([]);
        await lapse(one.id);
        const two = must((await claim(1, fx.A.tenant))[0]);
        expect(two).toMatchObject({ id: one.id, attempt: 2, stored: false });
        expect(two.claim_token).not.toBe(one.claim_token);
        expect(two.storage_key).toBe(`${fx.A.tenant}/${one.id}.pdf`);

        expect(r(await finish(one.id, two.claim_token, HASH_A, 1200))).toEqual({
          outcome: "object_mismatch",
        });
        await store(two.storage_key, 1200);
        expect(r(await finish(one.id, one.claim_token, HASH_A, 1200))).toEqual({
          outcome: "stale_claim",
        });
        expect(r(await finish(one.id, two.claim_token, HASH_A, 999))).toEqual({
          outcome: "object_mismatch",
        });
        expect(r(await finish(one.id, two.claim_token, HASH_A, 1200))).toEqual({
          outcome: "ready",
        });
        await expect(filesOf(id)).resolves.toEqual([
          expect.objectContaining({
            status: "ready",
            pending_reason: null,
            sha256: HASH_A,
            byte_size: 1200,
          }),
        ]);
        expect(r(await finish(one.id, two.claim_token, HASH_A, 1200))).toEqual({
          outcome: "already_ready",
        });
        const conflict = await finish(one.id, two.claim_token, HASH_B, 1200);
        expect(conflict).toMatchObject({ ok: false, code: "23514" });
        await role(db, null);

        const frozen = await attempt(
          db,
          "UPDATE public.gift_receipt_files SET sha256 = $2 WHERE id = $1",
          [one.id, HASH_B],
        );

        expect(frozen).toMatchObject({ ok: false, code: "55000" });
        await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
      }));

    it("(d) finish refuses an object that carries no size: a file is ready only when its size was checked", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);
        const one = must((await claim(1, fx.A.tenant))[0]);

        await role(db, null);
        await db.query(
          `INSERT INTO storage.objects (bucket_id, name, metadata)
           VALUES ('gift-files', $1, jsonb_build_object('mimetype', 'application/pdf'))`,
          [one.storage_key],
        );
        expect(r(await finish(one.id, one.claim_token, HASH_A, 1200))).toEqual({
          outcome: "object_mismatch",
        });

        await role(db, null);
        await db.query(
          "UPDATE storage.objects SET metadata = NULL WHERE bucket_id = 'gift-files' AND name = $1",
          [one.storage_key],
        );
        expect(r(await finish(one.id, one.claim_token, HASH_A, 1200))).toEqual({
          outcome: "object_mismatch",
        });
        await expect(filesOf(id)).resolves.toEqual([
          expect.objectContaining({ status: "rendering", sha256: null }),
        ]);

        await role(db, null);
        await db.query(
          "UPDATE storage.objects SET metadata = jsonb_build_object('size', 1200) WHERE bucket_id = 'gift-files' AND name = $1",
          [one.storage_key],
        );
        expect(r(await finish(one.id, one.claim_token, HASH_A, 1200))).toEqual({
          outcome: "ready",
        });
      }));

    it("(d) an interrupted upload, a lapsed claim whose object is stored, is offered as stored, also past its third attempt, up to the sixth; past it the file is parked as render_failed, its stored object is left, and the operator words recover it from the stored bytes", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);
        const [file] = await filesOf(id);
        await role(db, null);
        await db.query(
          `UPDATE public.gift_receipt_files
              SET status = 'rendering', pending_reason = NULL, claim_token = gen_random_uuid(),
                  claimed_at = now() - interval '11 minutes', attempts = 3,
                  prior_delivery_checked_at = now()
            WHERE id = $1`,
          [readRow(file).id],
        );
        await store(readText(readRow(file).storage_key), 800);

        for (const expected of [4, 5, 6]) {
          const again = must((await claim(25, fx.A.tenant))[0]);
          expect(again).toMatchObject({
            id: readRow(file).id,
            stored: true,
            attempt: expected,
          });
          await lapse(again.id);
        }

        await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
        await expect(filesOf(id)).resolves.toEqual([
          expect.objectContaining({
            status: "pending",
            pending_reason: "render_failed",
            attempts: 6,
          }),
        ]);
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id = 'gift-files' AND name = $1",
              [readRow(file).storage_key],
            )
          ).rows,
        ).toEqual([{ n: 1 }]);

        await db.query(operatorReset(readRowId(file)));
        const back = must((await claim(25, fx.A.tenant))[0]);
        expect(back).toMatchObject({
          id: readRow(file).id,
          stored: true,
          attempt: 1,
        });
        expect(r(await finish(back.id, back.claim_token, HASH_A, 800))).toEqual(
          { outcome: "ready" },
        );
      }));

    it("(d) a file that failed is not chosen again on any run, even with an object stored at its key: render_failed and template_unknown stay as they are until a person resets them", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);
        const [file] = await filesOf(id);
        await store(readText(readRow(file).storage_key), 800);

        for (const [reason, attempts] of [
          ["render_failed", 3],
          ["template_unknown", 1],
        ] as const) {
          await role(db, null);
          await db.query(
            "UPDATE public.gift_receipt_files SET attempts = $2, pending_reason = $3 WHERE id = $1",
            [readRow(file).id, attempts, reason],
          );
          await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
          await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
          await expect(filesOf(id)).resolves.toEqual([
            expect.objectContaining({
              status: "pending",
              pending_reason: reason,
              attempts,
            }),
          ]);
        }
      }));

    it("three failed attempts: the file reads render_failed and is not claimed again on its own; the operator words in the migration's header make it pending again", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);

        for (const expected of [
          "awaiting_render",
          "awaiting_render",
          "render_failed",
        ]) {
          const c = must((await nextTenantClaim(fx.A.tenant))[0]);
          expect(r(await fail(c.id, c.claim_token, "render_failed"))).toEqual({
            outcome: "pending",
            reason: expected,
          });

          const advanceRenderRetry = async () => {
            await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
            await role(db, null);
            expect(
              (
                await db.query(
                  "UPDATE public.gift_receipt_files SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE id=$1 AND next_attempt_at BETWEEN clock_timestamp() + interval '29 minutes' AND clock_timestamp() + interval '31 minutes' RETURNING id",
                  [c.id],
                )
              ).rows,
            ).toEqual([{ id: c.id }]);
          };

          if (expected === "awaiting_render") {
            await advanceRenderRetry();
          }
        }

        await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
        const [file] = await filesOf(id);
        expect(file).toMatchObject({
          status: "pending",
          pending_reason: "render_failed",
          attempts: 3,
        });

        await role(db, null);
        await db.query(operatorReset(readRowId(file)));
        await first(fx.A.tenant);
        const back = must((await nextTenantClaim(fx.A.tenant))[0]);
        expect(back).toMatchObject({ id: readRow(file).id, attempt: 1 });

        await lapse(back.id);
        await role(db, null);
        await db.query(
          "UPDATE public.gift_receipt_files SET attempts = 3 WHERE id = $1",
          [back.id],
        );
        await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
        await expect(filesOf(id)).resolves.toEqual([
          expect.objectContaining({
            status: "pending",
            pending_reason: "render_failed",
          }),
        ]);
      }));

    it("(e) a template version the renderer does not know parks the file as template_unknown, and it is not claimed again", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);
        const c = must((await claim(1, fx.A.tenant))[0]);
        expect(c.template_version).toBe(3);

        expect(r(await fail(c.id, c.claim_token, "template_unknown"))).toEqual({
          outcome: "pending",
          reason: "template_unknown",
        });
        await expect(claim(25, fx.A.tenant)).resolves.toEqual([]);
        expect(r(await fail(c.id, c.claim_token, "render_failed"))).toEqual({
          outcome: "stale_claim",
        });
      }));

    it("current version only, names from the frozen facts: worker lines by the frozen public name, organization lines by name and class; after a later version only its file is claimed, and its older line shapes read the worker's projection (never the fund's free text) and the fund's class (D-18 AL-2681: claimed through the two-argument claim with template 4, because a later version's file is a template-4 row the one-argument claim of the previous release never hands out)", () =>
      inTx(db, async () => {
        const { fx, financeA, w, own, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [
            { fund: own, amount: 2500 },
            { missionary: w, amount: 1500 },
            { fund: general, amount: 1000 },
          ],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);

        const v1 = must((await claim(1, fx.A.tenant))[0]);
        expect(v1.facts).toMatchObject({
          facts_version: 1,
          fact_reason: "initial",
          issuer_tax_id: TAX_ID,
          total_amount_cents: 5000,
        });

        const unanswered: unknown = expect.objectContaining({
          is_confirmed: false,
          received: null,
        });

        expect(v1.lines).toEqual([
          {
            line_number: 1,
            amount_cents: 2500,
            kind: "worker",
            name: ALIAS,
            restriction_class: null,
            statement: unanswered,
          },
          {
            line_number: 2,
            amount_cents: 1500,
            kind: "worker",
            name: ALIAS,
            restriction_class: null,
            statement: unanswered,
          },
          {
            line_number: 3,
            amount_cents: 1000,
            kind: "organization",
            name: "General Fund",
            restriction_class: "unrestricted",
            statement: unanswered,
          },
        ]);
        expect(JSON.stringify(v1)).not.toContain(FREE_TEXT);
        expect(r(await fail(v1.id, v1.claim_token, "render_failed"))).toEqual({
          outcome: "pending",
          reason: "awaiting_render",
        });

        const facts = must((await factsOf(id))[0]);
        await role(db, null);
        await db.query(
          `INSERT INTO public.gift_receipt_facts (
             tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version,
             fact_reason, donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
             issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
             lines_snapshot)
           SELECT tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, 2,
                  'correction', donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
                  issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
                  $2::jsonb
             FROM public.gift_receipt_facts WHERE id = $1`,
          [
            facts.id,
            JSON.stringify([
              {
                line_number: 1,
                amount_cents: 2500,
                is_fee_cover: false,
                fund_id: own,
                missionary_id: null,
                label: FREE_TEXT,
              },
              {
                line_number: 2,
                amount_cents: 1500,
                is_fee_cover: false,
                fund_id: null,
                missionary_id: w,
                label: ALIAS,
              },
              {
                line_number: 3,
                amount_cents: 1000,
                is_fee_cover: false,
                fund_id: general,
                missionary_id: null,
                label: "General Fund",
              },
            ]),
          ],
        );
        const files = await filesOf(id);
        expect(
          files.map((f) => [f.facts_version, f.status, f.pending_reason]),
        ).toEqual([
          [1, "pending", "awaiting_render"],
          [2, "pending", "awaiting_render"],
        ]);
        await first(fx.A.tenant);

        const claimed = await nextTenantClaim(fx.A.tenant);
        expect(claimed.map((c) => c.id)).toEqual([
          readRow((await filesOf(id))[2]).id,
        ]);
        expect((await factsOf(id)).map((f) => f.facts_version)).toEqual([
          1, 2, 3,
        ]);
        expect(must(claimed[0]).facts).toMatchObject({
          facts_version: 3,
          fact_reason: "worker_restricted",
        });
        expect(must(claimed[0]).lines).toEqual([
          {
            line_number: 1,
            amount_cents: 2500,
            kind: "worker",
            name: ALIAS,
            restriction_class: null,
          },
          {
            line_number: 2,
            amount_cents: 1500,
            kind: "worker",
            name: ALIAS,
            restriction_class: null,
          },
          {
            line_number: 3,
            amount_cents: 1000,
            kind: "organization",
            name: "General Fund",
            restriction_class: "unrestricted",
          },
        ]);
        expect(JSON.stringify(claimed)).not.toContain(FREE_TEXT);
      }));

    it("a do-not-publish worker with an alias prints Project in the stored file, on an older worker-fund line and on a worker line; the frozen facts stay as they are (D-18 AL-2681: claimed through the two-argument claim with template 4, because the restriction's version-2 file is a template-4 row)", () =>
      inTx(db, async () => {
        const { fx, financeA, w, own, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [
            { fund: own, amount: 2500 },
            { missionary: w, amount: 1500 },
            { fund: general, amount: 1000 },
          ],
        });

        await approved(financeA, id);
        const facts = must((await factsOf(id))[0]);
        await olderVersion(facts.id, [
          {
            line_number: 1,
            amount_cents: 2500,
            is_fee_cover: false,
            fund_id: own,
            missionary_id: null,
            label: FREE_TEXT,
          },
          {
            line_number: 2,
            amount_cents: 1500,
            is_fee_cover: false,
            fund_id: null,
            missionary_id: w,
            label: ALIAS,
          },
          {
            line_number: 3,
            amount_cents: 1000,
            is_fee_cover: false,
            fund_id: general,
            missionary_id: null,
            label: "General Fund",
          },
        ]);
        const frozen = await snapshotsOf(id);
        await withhold(await partyOf(w), ALIAS, true);
        await first(fx.A.tenant);

        const c = must((await nextTenantClaim(fx.A.tenant))[0]);
        expect(c.facts).toMatchObject({
          facts_version: 3,
          fact_reason: "worker_restricted",
        });
        expect(c.lines.map((l) => [l.kind, l.name])).toEqual([
          ["worker", null],
          ["worker", null],
          ["organization", "General Fund"],
        ]);
        const html = printed(c);
        expect(html).toContain("Project");

        for (const withheld of [ALIAS, FREE_TEXT, "Rest1 worker"]) {
          expect(html).not.toContain(withheld);
        }

        const history = await snapshotsOf(id);
        expect(history.slice(0, -1)).toEqual(frozen);
        expect(
          history.at(-1)?.lines_snapshot.map((line) => line.label),
        ).toEqual(c.lines.map((line) => line.name ?? "Project"));
      }));

    it("a worker whose name froze while publishable and who is restricted before the first file prints the alias, or Project when also do-not-publish, never the frozen name; a publishable worker reads as before (D-18 AL-2681: claimed through the two-argument claim with template 4, because a restricted version-2 file is a template-4 row)", () =>
      inTx(db, async () => {
        const { fx, financeA } = await world();
        const quiet = await frozenWorker(fx.A, "Frozen Quiet");
        const hidden = await frozenWorker(fx.A, "Frozen Hidden");
        const open = await frozenWorker(fx.A, "Frozen Open");

        const id = await paidGift(fx.A, {
          lines: [
            { missionary: quiet.id, amount: 1500 },
            { missionary: hidden.id, amount: 1000 },
            { missionary: open.id, amount: 500 },
          ],
        });

        await approved(financeA, id);
        const frozen = await snapshotsOf(id);
        expect(
          must(frozen[0]).lines_snapshot.map((l) => [l.missionary_id, l.label]),
        ).toEqual([
          [quiet.id, "Frozen Quiet"],
          [hidden.id, "Frozen Hidden"],
          [open.id, "Frozen Open"],
        ]);
        await withhold(quiet.party, "Quiet partner", false);
        await withhold(hidden.party, "Hidden partner", true);
        await first(fx.A.tenant);

        const c = must((await nextTenantClaim(fx.A.tenant))[0]);
        expect(c.facts).toMatchObject({
          facts_version: 2,
          fact_reason: "worker_restricted",
        });
        expect(c.lines.map((l) => [l.kind, l.name])).toEqual([
          ["worker", "Quiet partner"],
          ["worker", null],
          ["worker", "Frozen Open"],
        ]);
        const html = printed(c);
        expect(html).toContain("Quiet partner");
        expect(html).toContain("Project");
        expect(html).toContain("Frozen Open");

        for (const withheld of [
          "Frozen Quiet",
          "Frozen Hidden",
          "Hidden partner",
        ]) {
          expect(html).not.toContain(withheld);
        }

        const history = await snapshotsOf(id);
        expect(history.slice(0, -1)).toEqual(frozen);
        expect(
          history.at(-1)?.lines_snapshot.map((line) => line.label),
        ).toEqual(c.lines.map((line) => line.name ?? "Project"));
      }));

    it("(a)(note 1) when the file row cannot be written, because another session holds a lock on the file table, the posting still succeeds: the trigger's wait is bounded, no file row is written, and the next claim seeds it", async () => {
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        await inTx(db, async () => {
          const { fx, financeA, general } = await world();

          const id = await paidGift(fx.A, {
            lines: [{ fund: general, amount: 2500 }],
          });

          await other.query("BEGIN");
          await other.query(
            "LOCK TABLE public.gift_receipt_files IN SHARE MODE",
          );
          await role(db, null);
          await db.query("SET LOCAL statement_timeout = '5s'");

          await approved(financeA, id);
          await other.query("ROLLBACK");
          await role(db, null);
          await db.query("SET LOCAL statement_timeout = 0");
          await expect(factsOf(id)).resolves.toHaveLength(1);
          await expect(filesOf(id)).resolves.toEqual([]);

          await expect(nextTenantClaim(fx.A.tenant)).resolves.toHaveLength(1);
          await expect(filesOf(id)).resolves.toEqual([
            expect.objectContaining({ status: "rendering", attempts: 1 }),
          ]);
        });
      } finally {
        await other.query("ROLLBACK").catch(() => null);
        await other.end();
      }
    });

    it("hold: with no production renderer, waiting files read renderer_not_configured and nothing is claimed; once a renderer runs they are claimed", () =>
      inTx(db, async () => {
        const { fx, financeA, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);

        const held = await asService(
          "SELECT public.gift_receipt_file_hold() AS r",
        );

        expect(held.ok, held.message).toBe(true);
        expect(r(held).held).toBeGreaterThanOrEqual(1);
        await expect(filesOf(id)).resolves.toEqual([
          expect.objectContaining({
            status: "pending",
            pending_reason: "renderer_not_configured",
            attempts: 0,
          }),
        ]);

        await first(fx.A.tenant);
        await expect(claim(25, fx.A.tenant)).resolves.toHaveLength(1);
      }));

    it("hold excludes superseded and queued predecessor files while holding current successor files", () =>
      inTx(db, async () => {
        const { fx, financeA, general, own, w } = await world();

        const restrictedGift = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2500 }],
        });

        await approved(financeA, restrictedGift);
        await withhold(await partyOf(w), ALIAS, true);

        const correctedGift = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 3000 }],
        });

        await approved(financeA, correctedGift);
        await role(db, null);
        const corrV1 = must((await factsOf(correctedGift))[0]);
        await db.query(
          `INSERT INTO public.gift_receipt_facts
           SELECT (jsonb_populate_record(NULL::public.gift_receipt_facts,
             to_jsonb(f)||jsonb_build_object('id',gen_random_uuid(),'facts_version',f.facts_version+1,'fact_reason','correction'))).*
           FROM public.gift_receipt_facts f WHERE id=$1`,
          [corrV1.id],
        );

        const held = await asService(
          "SELECT public.gift_receipt_file_hold() AS r",
        );

        expect(held.ok, held.message).toBe(true);

        const restrictedFiles = await filesOf(restrictedGift);
        expect(restrictedFiles).toHaveLength(2);
        expect(restrictedFiles[0]).toMatchObject({
          status: "pending",
          pending_reason: "awaiting_render",
        });
        expect(restrictedFiles[1]).toMatchObject({
          status: "pending",
          pending_reason: "renderer_not_configured",
        });

        const correctedFiles = await filesOf(correctedGift);
        expect(correctedFiles).toHaveLength(2);
        expect(correctedFiles[0]).toMatchObject({
          status: "pending",
          pending_reason: "awaiting_render",
        });
        expect(correctedFiles[1]).toMatchObject({
          status: "pending",
          pending_reason: "renderer_not_configured",
        });
      }));

    it("(c) no function takes a storage key or an organization: the six are exactly these signatures, the key is a column generated from the row's ids, and B's staff cannot reach A's rows (D-18 AL-2681: the claim gains a template-bound overload; AL-2671 FR-33: a second overload takes the ids of the files a run has claimed; still no key or organization argument)", () =>
      inTx(db, async () => {
        await role(db, null);
        expect(
          (
            await db.query(
              `SELECT p.proname AS name, pg_get_function_identity_arguments(p.oid) AS args,
                      p.prosecdef AS definer, p.proconfig AS config
                 FROM pg_proc AS p
                 JOIN pg_namespace AS n ON n.oid = p.pronamespace
                WHERE n.nspname = 'public' AND p.proname LIKE 'gift\\_receipt\\_file\\_%'
                ORDER BY p.proname, p.pronargs`,
            )
          ).rows,
        ).toEqual([
          {
            name: "gift_receipt_file_claim",
            args: "p_limit integer",
            definer: true,
            config: ['search_path=""'],
          },
          {
            name: "gift_receipt_file_claim",
            args: "p_limit integer, p_max_template integer",
            definer: true,
            config: ['search_path=""'],
          },
          {
            name: "gift_receipt_file_claim",
            args: "p_limit integer, p_max_template integer, p_claimed uuid[]",
            definer: true,
            config: ['search_path=""'],
          },
          {
            name: "gift_receipt_file_fail",
            args: "p_file_id uuid, p_claim_token uuid, p_reason text",
            definer: true,
            config: ['search_path=""'],
          },
          {
            name: "gift_receipt_file_finish",
            args: "p_file_id uuid, p_claim_token uuid, p_sha256 text, p_byte_size bigint",
            definer: true,
            config: ['search_path=""'],
          },
          {
            name: "gift_receipt_file_hold",
            args: "",
            definer: true,
            config: ['search_path=""'],
          },
        ]);

        const key = (
          await db.query<{ attgenerated: string; expr: string }>(
            `SELECT attgenerated, pg_get_expr(d.adbin, d.adrelid) AS expr
               FROM pg_attribute AS a
               JOIN pg_attrdef AS d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
              WHERE a.attrelid = 'public.gift_receipt_files'::regclass AND a.attname = 'storage_key'`,
          )
        ).rows;

        expect(key).toHaveLength(1);
        expect(must(key[0]).attgenerated).toBe("s");
        expect(must(key[0]).expr.replaceAll(/[()\s]/g, "")).toBe(
          "tenant_id::text||'/'::text||id::text||'.pdf'::text",
        );

        const { fx, financeA, financeB, general } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 2500 }],
        });

        await approved(financeA, id);

        const read = await asCaller(
          db,
          financeB,
          "SELECT count(*)::int AS n FROM public.gift_receipt_files",
          [],
        );

        expect(read).toMatchObject({ ok: false, code: "42501" });

        const call = await asCaller(
          db,
          financeB,
          "SELECT public.gift_receipt_file_claim(25) AS r",
          [],
        );

        expect(call).toMatchObject({ ok: false, code: "42501" });
      }));

    it("grants: only the service role runs the six functions and reads the table; nobody runs the trigger functions; anon, authenticated and tenant_guard hold nothing; row security is on and forced with no policy (D-18 AL-2681, AL-2671 FR-33: both claim overloads have exactly the same single grantee)", () =>
      inTx(db, async () => {
        await role(db, null);
        const roles = ["anon", "authenticated", "service_role", "tenant_guard"];

        const fns = [
          "public.gift_receipt_file_claim(integer)",
          "public.gift_receipt_file_claim(integer,integer)",
          "public.gift_receipt_file_claim(integer,integer,uuid[])",
          "public.gift_receipt_file_finish(uuid,uuid,text,bigint)",
          "public.gift_receipt_file_fail(uuid,uuid,text)",
          "public.gift_receipt_file_hold()",
          "private.gift_receipt_files_seed()",
          "private.gift_receipt_files_ready_frozen()",
        ];

        const exec = (
          await db.query<{ fn: string; role: string; can: boolean }>(
            `SELECT f COLLATE "C" AS fn, r COLLATE "C" AS role, has_function_privilege(r, f, 'EXECUTE') AS can
               FROM unnest($1::text[]) AS f, unnest($2::text[]) AS r
              ORDER BY f COLLATE "C", r COLLATE "C"`,
            [fns, roles],
          )
        ).rows;

        expect(
          exec.filter((e) => e.can).map((e) => `${e.fn} ${e.role}`),
        ).toEqual([
          "public.gift_receipt_file_claim(integer) service_role",
          "public.gift_receipt_file_claim(integer,integer) service_role",
          "public.gift_receipt_file_claim(integer,integer,uuid[]) service_role",
          "public.gift_receipt_file_fail(uuid,uuid,text) service_role",
          "public.gift_receipt_file_finish(uuid,uuid,text,bigint) service_role",
          "public.gift_receipt_file_hold() service_role",
        ]);

        const tableGrants = async () =>
          (
            await db.query<{ grantee: string; privilege_type: string }>(
              `SELECT COALESCE(g.rolname, 'PUBLIC') AS grantee, a.privilege_type
                 FROM pg_catalog.pg_class AS c
                 CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) AS a
                 LEFT JOIN pg_catalog.pg_roles AS g ON g.oid = a.grantee
                WHERE c.oid = 'public.gift_receipt_files'::regclass
                  AND (a.grantee = 0
                       OR g.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard'))
                ORDER BY 1, 2`,
            )
          ).rows;

        await expect(tableGrants()).resolves.toEqual([
          { grantee: "service_role", privilege_type: "SELECT" },
        ]);
        await db.query("GRANT SELECT ON public.gift_receipt_files TO PUBLIC");
        await expect(tableGrants()).resolves.toEqual([
          { grantee: "PUBLIC", privilege_type: "SELECT" },
          { grantee: "service_role", privilege_type: "SELECT" },
        ]);
        expect(
          (
            await db.query(
              `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
                      (SELECT count(*)::int FROM pg_policy AS p WHERE p.polrelid = c.oid) AS policies
                 FROM pg_class AS c WHERE c.oid = 'public.gift_receipt_files'::regclass`,
            )
          ).rows,
        ).toEqual([{ rls: true, forced: true, policies: 0 }]);
      }));

    it.each(["missing", "changed"])(
      "stops the reissue migration atomically when the financial claim prerequisite is %s",
      async (variant) => {
        const file = "20270121010000_wp8b_3_p6_receipt_reissue.sql";
        const replay = await openMailReplay(ADMIN_URL, file);
        const catalog = new Client({ connectionString: replay.url });

        try {
          await catalog.connect();
          const signature = "private.posted_receipt_claim_current(uuid,uuid)";

          if (
            must(
              (
                await catalog.query<{ oid: string | null }>(
                  "SELECT to_regprocedure($1) AS oid",
                  [signature],
                )
              ).rows[0],
            ).oid
          ) {
            await catalog.query(
              `ALTER FUNCTION ${
                signature
              } RENAME TO test_previous_financial_claim`,
            );
          }

          if (variant === "changed") {
            await catalog.query(
              "CREATE FUNCTION private.posted_receipt_claim_current(uuid,uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false'",
            );
          }

          expect(() => replay.apply(file)).toThrow(
            /WP8c Piece 7a.*posted_receipt_claim_current/,
          );
          expect(
            (
              await catalog.query(
                `SELECT to_regclass('private.receipt_reissues') AS queue,
                        to_regprocedure('private.receipt_worker_label(uuid,uuid,text)') AS label_fn`,
              )
            ).rows,
          ).toEqual([{ queue: null, label_fn: null }]);
        } finally {
          await catalog.end();
          await replay.close();
        }
      },
    );

    it("unrelated Party edits never read receipt facts and restrictions find the affected snapshots through the designation index (D-18, AL-2681 RC1-9: the gift's first target is released, not held)", () =>
      inTx(db, async () => {
        const { fx, financeA, w, own } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2500 }],
        });

        await approved(financeA, id);
        await role(db, null);
        const party = await partyOf(w);

        const donor = readRowId(
          (
            await db.query(
              "INSERT INTO public.parties(tenant_id,display_name) VALUES ($1,'Donor contact') RETURNING id",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        expect(donor).toBeTruthy();
        await db.query("SET LOCAL enable_seqscan=off");

        const scans = async () =>
          Number(
            readRow(
              (
                await db.query(
                  `SELECT pg_stat_get_xact_numscans('public.gift_receipt_facts'::regclass)
            + COALESCE(sum(pg_stat_get_xact_numscans(indexrelid)),0) AS reads
           FROM pg_index WHERE indrelid='public.gift_receipt_facts'::regclass`,
                )
              ).rows[0],
            ).reads,
          );

        const before = await scans();
        expect(
          (
            await db.query(
              "UPDATE public.parties SET do_not_publish=true WHERE id=$1 RETURNING id",
              [donor],
            )
          ).rowCount,
        ).toBe(1);
        await expect(scans()).resolves.toBe(before);
        expect(
          (
            await db.query(
              "UPDATE public.parties SET public_alias='Another public name' WHERE id=$1 RETURNING id",
              [party],
            )
          ).rowCount,
        ).toBe(1);
        await expect(scans()).resolves.toBe(before);
        await withhold(party, "Restricted alias", true);
        expect(
          Number(
            readRow(
              (
                await db.query(
                  "SELECT pg_stat_get_xact_numscans('public.receipt_worker_designations'::regclass) AS scans",
                )
              ).rows[0],
            ).scans,
          ),
        ).toBeGreaterThan(0);
        expect(
          (
            await db.query(
              "SELECT previous_facts_id,mail_reason,mail_disposition FROM private.receipt_reissues WHERE tenant_id=$1 ORDER BY previous_facts_id NULLS FIRST",
              [fx.A.tenant],
            )
          ).rows,
        ).toEqual([
          {
            previous_facts_id: null,
            mail_reason: "first",
            mail_disposition: null,
          },
          {
            previous_facts_id: must((await factsOf(id))[0]).id,
            mail_reason: "label",
            mail_disposition: null,
          },
        ]);
        const restrictedScans = await scans();
        expect(
          (
            await db.query(
              "UPDATE public.parties SET do_not_publish=false,public_alias='Project' WHERE id=$1 RETURNING id",
              [party],
            )
          ).rowCount,
        ).toBe(1);
        await expect(scans()).resolves.toBe(restrictedScans);
      }));

    it("reissues a restricted worker-fund receipt once and refuses the previous renderer", () =>
      inTx(db, async () => {
        const { fx, financeA, own, w } = await world();

        const id = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2500 }],
        });

        await approved(financeA, id);
        await first(fx.A.tenant);
        const old = must((await claim(1, fx.A.tenant))[0]);
        expect(old).toBeDefined();
        await withhold(await partyOf(w), ALIAS, true);
        await store(old.storage_key, 120);
        expect(
          r(await finish(old.id, old.claim_token, "a".repeat(64), 120)).outcome,
        ).toBe("stale_claim");
        await claim(25, fx.A.tenant);
        await claim(25, fx.A.tenant);

        const versions = await db.query(
          `SELECT fact_reason,receipt_number::text,donor_id,total_amount_cents::int,lines_snapshot->0->>'label' AS label
          FROM public.gift_receipt_facts WHERE posted_gift_id=(SELECT id FROM public.posted_gifts WHERE staged_gift_id=$1)
          ORDER BY facts_version`,
          [id],
        );

        expect(versions.rows).toHaveLength(2);
        expect(versions.rows[1]).toEqual({
          ...versions.rows[0],
          fact_reason: "worker_restricted",
          label: "Project",
        });
        await expect(filesOf(id)).resolves.toHaveLength(2);
      }));

    it("the rollback drains file and facts writers before deciding whether retained work permits any DDL", async () => {
      const writer = new Client({ connectionString: ADMIN_URL });
      await writer.connect();

      try {
        await inTx(db, async () => {
          const guard = must(reissueDown().split("DO $guard$")[0]);
          await db.query(guard);
          await writer.query("BEGIN");

          for (const table of ["gift_receipt_files", "gift_receipt_facts"]) {
            const write = await attempt(
              writer,
              `LOCK TABLE public.${table} IN ROW EXCLUSIVE MODE NOWAIT`,
            );

            expect(write).toMatchObject({ ok: false, code: "55P03" });
          }
        });
      } finally {
        await writer.query("ROLLBACK");
        await writer.end();
      }
    });

    it("the rollout cursor reaches a preexisting stale worker-fund receipt in one-row pages and retains its evidence on Down", () =>
      inTx(db, async () => {
        const { fx, financeA, own, w } = await world();

        const gift = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2500 }],
        });

        await approved(financeA, gift);
        const fact = must((await factsOf(gift))[0]);
        await withhold(await partyOf(w), ALIAS, true);
        await role(db, null);
        expect(
          (
            await db.query(
              "DELETE FROM private.receipt_reissues WHERE previous_facts_id=$1 RETURNING previous_facts_id",
              [fact.id],
            )
          ).rows,
        ).toEqual([{ previous_facts_id: fact.id }]);

        const before = (
          await db.query<Pick<Tables<"gift_receipt_facts">, "id">>(
            "SELECT id FROM public.gift_receipt_facts WHERE id<$1 ORDER BY id DESC LIMIT 2",
            [fact.id],
          )
        ).rows;

        await db.query(
          "UPDATE private.receipt_reissue_rollout SET ceiling=$1,last_id=$2,finished=false WHERE singleton",
          [fact.id, before[1]?.id ?? null],
        );

        for (let page = 0; page < 3; page++) {
          await db.query("SELECT private.scan_receipt_reissue_rollout(1)");
        }

        expect(
          (
            await db.query(
              "SELECT last_id,finished FROM private.receipt_reissue_rollout WHERE singleton",
            )
          ).rows,
        ).toEqual([{ last_id: fact.id, finished: true }]);

        const due = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM private.receipt_reissues WHERE completed_at IS NULL",
              )
            ).rows[0],
          ).n,
        );

        for (let page = 0; page <= Math.ceil(due / 25); page++) {
          await db.query("SELECT private.process_receipt_reissues(25)");
        }

        const facts = await factsOf(gift);
        expect(facts.map((v) => v.facts_version)).toEqual([1, 2]);

        const lookup =
          "SELECT successor_facts_id FROM private.receipt_reissues WHERE tenant_id=$1 AND previous_facts_id=$2";

        expect((await db.query(lookup, [fx.A.tenant, fact.id])).rows).toEqual([
          { successor_facts_id: must(facts[1]).id },
        ]);
        await expect(attempt(db, reissueDown())).resolves.toMatchObject({
          ok: false,
          code: "55000",
        });
        expect((await db.query(lookup, [fx.A.tenant, fact.id])).rows).toEqual([
          { successor_facts_id: must(facts[1]).id },
        ]);
        await expect(factsOf(gift)).resolves.toEqual(facts);
      }));

    it("a ready restriction version overtaken by a financial successor leaves the mail sweep permanently", () =>
      inTx(db, async () => {
        const { fx, financeA, own, w } = await world();

        const gift = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2500 }],
        });

        await approved(financeA, gift);
        await withhold(await partyOf(w), ALIAS, true);
        await role(db, null);
        const base = must((await factsOf(gift))[0]);
        await db.query("SELECT private.process_receipt_reissues(25)");
        const safe = must((await factsOf(gift))[1]);
        expect(safe).toBeDefined();
        expect(
          (
            await db.query(
              "UPDATE public.gift_receipt_files SET status='ready',pending_reason=null,sha256=$2,byte_size=42,rendered_at=clock_timestamp(),prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE facts_id=$1 RETURNING facts_id",
              [safe.id, HASH_A],
            )
          ).rows,
        ).toEqual([{ facts_id: safe.id }]);
        await db.query(
          `INSERT INTO public.gift_receipt_facts
          SELECT (jsonb_populate_record(NULL::public.gift_receipt_facts,
            to_jsonb(f)||jsonb_build_object('id',gen_random_uuid(),'facts_version',f.facts_version+1,'fact_reason','correction'))).*
          FROM public.gift_receipt_facts f WHERE id=$1`,
          [safe.id],
        );
        expect(
          (
            await db.query(
              "SELECT authz.receipt_version_obsolete($1,$2,$3) AS obsolete",
              [fx.A.tenant, gift, safe.id],
            )
          ).rows,
        ).toEqual([{ obsolete: true }]);

        for (let i = 0; i < 2; i++) {
          const due = readDueReceipts(
            readRow(
              (
                await db.query(
                  "SELECT private.due_receipt_reissues(200) AS rows",
                )
              ).rows[0],
            ).rows,
          );

          expect(
            due.some((row: { facts_id: string }) => row.facts_id === safe.id),
          ).toBe(false);
        }

        expect(
          (
            await db.query(
              "SELECT mail_disposition FROM private.receipt_reissues WHERE previous_facts_id=$1",
              [base.id],
            )
          ).rows,
        ).toEqual([{ mail_disposition: "ineligible" }]);
      }));

    it("mail_delivery_sweep reserves bounded capacity for ready reissues even when ordinary due rows fill p_limit", () =>
      inTx(db, async () => {
        const { fx, financeA, general, own, w } = await world();

        const dueGifts = [
          await paidGift(fx.A, { lines: [{ fund: general, amount: 1500 }] }),
          await paidGift(fx.A, { lines: [{ fund: general, amount: 1600 }] }),
        ];

        for (const giftId of dueGifts) {
          await approved(financeA, giftId);
          await role(db, null);

          const donorId = readText(
            readRow(
              (
                await db.query(
                  "SELECT donor_id FROM public.staged_gifts WHERE id=$1",
                  [giftId],
                )
              ).rows[0],
            ).donor_id,
          );

          await db.query(
            `INSERT INTO public.email_send_logs
               (tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
                staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, requested_at)
             VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                     '{"allowed":true}'::jsonb, repeat('a', 64), clock_timestamp() - interval '5 minutes')`,
            [fx.A.tenant, `ordinary-${randomUUID()}`, giftId, donorId],
          );
        }

        const reissueGift = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2500 }],
        });

        await approved(financeA, reissueGift);
        await withhold(await partyOf(w), ALIAS, true);
        await role(db, null);
        await db.query("SELECT private.process_receipt_reissues(25)");
        const safe = must((await factsOf(reissueGift))[1]);
        expect(safe).toBeDefined();
        await db.query(
          "UPDATE public.gift_receipt_files SET status='ready',pending_reason=null,sha256=$2,byte_size=42,rendered_at=clock_timestamp(),prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE facts_id=$1",
          [safe.id, HASH_A],
        );

        const zero = r(
          await asService(
            "SELECT public.mail_delivery_sweep(0, 'receipt', 'staged_gift') AS r",
          ),
        );

        expect(zero.reissues).toEqual([]);

        const swept = r(
          await asService(
            "SELECT public.mail_delivery_sweep(2, 'receipt', 'staged_gift') AS r",
          ),
        );

        expect(swept.rows).toHaveLength(2);
        expect(swept.reissues).toContainEqual({
          tenant_id: fx.A.tenant,
          staged_gift_id: reissueGift,
          facts_id: safe.id,
        });
      }));

    it("mail_delivery_sweep retries uncertain reissues after earlier attempts settle and prioritizes fresh rows ahead of uncertain ones", () =>
      inTx(db, async () => {
        const { fx, financeA, own, w } = await world();

        const failedGift = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2100 }],
        });

        const sentGift = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2200 }],
        });

        await approved(financeA, failedGift);
        await approved(financeA, sentGift);
        await withhold(await partyOf(w), ALIAS, true);
        await role(db, null);

        const failedBase = must((await factsOf(failedGift))[0]);
        const sentBase = must((await factsOf(sentGift))[0]);
        await db.query("SELECT private.process_receipt_reissues(25)");
        const [, failedSafe] = await factsOf(failedGift);
        const [, sentSafe] = await factsOf(sentGift);
        expect(failedSafe).toBeDefined();
        expect(sentSafe).toBeDefined();

        for (const safe of [must(failedSafe), must(sentSafe)]) {
          await db.query(
            "UPDATE public.gift_receipt_files SET status='ready',pending_reason=null,sha256=$2,byte_size=42,rendered_at=clock_timestamp(),prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE facts_id=$1",
            [safe.id, HASH_A],
          );
        }

        const insertSubmitting = async (giftId: string) => {
          const donorId = readText(
            readRow(
              (
                await db.query(
                  "SELECT donor_id FROM public.staged_gifts WHERE id=$1",
                  [giftId],
                )
              ).rows[0],
            ).donor_id,
          );

          return readRowId(
            (
              await db.query(
                `INSERT INTO public.email_send_logs
                 (tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
                  staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, claimed_at)
               VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'submitting',
                       '{"allowed":true}'::jsonb, repeat('b', 64), clock_timestamp())
               RETURNING id`,
                [fx.A.tenant, `in-flight-${randomUUID()}`, giftId, donorId],
              )
            ).rows[0],
          );
        };

        const failedLogId = await insertSubmitting(failedGift);
        const sentLogId = await insertSubmitting(sentGift);

        const firstSweep = r(
          await asService(
            "SELECT public.mail_delivery_sweep(25, 'receipt', 'staged_gift') AS r",
          ),
        );

        expect(
          readDueReceipts(firstSweep.reissues).filter(
            (row) =>
              row.staged_gift_id === failedGift ||
              row.staged_gift_id === sentGift,
          ),
        ).toEqual([]);
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT previous_facts_id, mail_disposition FROM private.receipt_reissues WHERE previous_facts_id = ANY($1::uuid[]) ORDER BY previous_facts_id",
              [[failedBase.id, sentBase.id]],
            )
          ).rows,
        ).toEqual(
          [
            {
              previous_facts_id: failedBase.id,
              mail_disposition: "uncertain",
            },
            { previous_facts_id: sentBase.id, mail_disposition: "uncertain" },
          ].sort((a, b) =>
            a.previous_facts_id.localeCompare(b.previous_facts_id),
          ),
        );

        await db.query(
          "UPDATE public.email_send_logs SET status='failed' WHERE id=$1",
          [failedLogId],
        );
        await db.query(
          "UPDATE public.email_send_logs SET status='sent', sent_at=clock_timestamp() WHERE id=$1",
          [sentLogId],
        );

        const freshGift = await paidGift(fx.A, {
          lines: [{ fund: own, amount: 2300 }],
        });

        await role(db, null);

        const openHold = (
          await db.query<Pick<Tables<"staged_gift_holds">, "id">>(
            "SELECT id FROM public.staged_gift_holds WHERE staged_gift_id=$1 AND resolved_at IS NULL",
            [freshGift],
          )
        ).rows[0];

        if (openHold) {
          await asCaller(
            db,
            financeA,
            "SELECT public.resolve_gift_hold($1, $2, 'Reviewed worker') AS r",
            [fx.A.tenant, openHold.id],
          );
        }

        await approved(financeA, freshGift);
        await role(db, null);
        const freshBase = must((await factsOf(freshGift))[0]);

        const freshPostedId = readRowId(
          (
            await db.query(
              "SELECT id FROM public.posted_gifts WHERE staged_gift_id=$1",
              [freshGift],
            )
          ).rows[0],
        );

        const freshSafeId = readRowId(
          (
            await db.query(
              `INSERT INTO public.gift_receipt_facts
             SELECT (jsonb_populate_record(NULL::public.gift_receipt_facts,
               to_jsonb(f)||jsonb_build_object('id',gen_random_uuid(),'facts_version',f.facts_version+1,'fact_reason','worker_restricted'))).*
             FROM public.gift_receipt_facts f WHERE id=$1 RETURNING id`,
              [freshBase.id],
            )
          ).rows[0],
        );

        await db.query(
          "UPDATE public.gift_receipt_files SET status='ready',pending_reason=null,sha256=$2,byte_size=42,rendered_at=clock_timestamp(),prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE facts_id=$1",
          [freshSafeId, HASH_A],
        );
        await db.query(
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, requested_at, completed_at, mail_disposition)
           VALUES ($1, $2, $3, $4, clock_timestamp() + interval '1 hour', clock_timestamp(), NULL)`,
          [fx.A.tenant, freshPostedId, freshBase.id, freshSafeId],
        );

        const prioritized = r(
          await asService(
            "SELECT public.mail_delivery_sweep(1, 'receipt', 'staged_gift') AS r",
          ),
        );

        expect(prioritized.reissues).toEqual([
          {
            tenant_id: fx.A.tenant,
            staged_gift_id: freshGift,
            facts_id: freshSafeId,
          },
        ]);

        const recovered = r(
          await asService(
            "SELECT public.mail_delivery_sweep(25, 'receipt', 'staged_gift') AS r",
          ),
        );

        expect(recovered.reissues).toContainEqual({
          tenant_id: fx.A.tenant,
          staged_gift_id: failedGift,
          facts_id: must(failedSafe).id,
        });
        expect(recovered.reissues).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: sentGift }),
        );
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT mail_disposition FROM private.receipt_reissues WHERE previous_facts_id=$1",
              [failedBase.id],
            )
          ).rows,
        ).toEqual([{ mail_disposition: null }]);
        expect(
          (
            await db.query(
              "SELECT mail_disposition FROM private.receipt_reissues WHERE previous_facts_id=$1",
              [sentBase.id],
            )
          ).rows,
        ).toEqual([{ mail_disposition: "staff" }]);
      }));

    it("the store: gift-files is private, PDF only, at most 2 MB, and no storage.objects policy names it", () =>
      inTx(db, async () => {
        await role(db, null);
        expect(
          (
            await db.query(
              `SELECT public, file_size_limit::int AS limit, allowed_mime_types AS types
                 FROM storage.buckets WHERE id = 'gift-files'`,
            )
          ).rows,
        ).toEqual([
          { public: false, limit: 2_097_152, types: ["application/pdf"] },
        ]);
        expect(
          (
            await db.query(
              `SELECT count(*)::int AS n FROM pg_policies
                WHERE schemaname = 'storage' AND tablename = 'objects'
                  AND (coalesce(qual, '') ILIKE '%gift-files%' OR coalesce(with_check, '') ILIKE '%gift-files%')`,
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
        const key = `bucket-check/${randomUUID()}.pdf`;
        await store(key, 64);
        await db.query(
          "GRANT USAGE ON SCHEMA storage TO anon,authenticated,service_role",
        );
        await db.query(
          "GRANT SELECT ON storage.objects TO anon,authenticated,service_role",
        );

        for (const reader of ["anon", "authenticated", "service_role"]) {
          await role(db, reader);

          const rows = await db.query(
            "SELECT name,metadata->>'size' AS size FROM storage.objects WHERE bucket_id='gift-files' AND name=$1",
            [key],
          );

          expect(rows.rows).toEqual(
            reader === "service_role" ? [{ name: key, size: "64" }] : [],
          );
        }

        await role(db, null);
      }));

    it("refuses bad input: a claim outside 1..25, a hash that is not 64 lower-case hex digits, a size below one byte and a reason it does not know", () =>
      inTx(db, async () => {
        for (const limit of [0, 26]) {
          await expect(
            asService("SELECT public.gift_receipt_file_claim($1)", [limit]),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
        }

        const someone = randomUUID();

        for (const [sha, size] of [
          ["A".repeat(64), 10],
          ["a".repeat(63), 10],
          [HASH_A, 0],
        ] as const) {
          await expect(
            finish(someone, someone, sha, size),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        await expect(fail(someone, someone, "anything")).resolves.toMatchObject(
          {
            ok: false,
            code: "22023",
          },
        );
        expect(r(await finish(someone, someone, HASH_A, 10))).toEqual({
          outcome: "not_found",
        });
      }));

    describe("rollback on a disposable database at the receipt-file migration", () => {
      let replay: Awaited<ReturnType<typeof openMailReplay>>;
      let rollbackDb: Client;
      beforeAll(async () => {
        replay = await openMailReplay(
          ADMIN_URL,
          "20261229010000_mail_gateway_anchors.sql",
        );
        rollbackDb = new Client({ connectionString: replay.url });
        await rollbackDb.connect();
      }, 120_000);

      afterAll(async () => {
        await rollbackDb?.end();
        await replay?.close();
      });

      it("the Down in the header ends where it says under Storage's delete guard: its SQL refuses while a file is stored, otherwise removes the trigger, the functions and the table and leaves the empty bucket, which a step of its own deletes through the Storage API", () =>
        inTx(rollbackDb, async () => {
          const { text, body } = headerDown();
          await role(rollbackDb, null);
          await rollbackDb.query(STORAGE_DELETE_GUARD);
          await expect(
            attempt(
              rollbackDb,
              "DELETE FROM storage.buckets WHERE id = 'gift-files'",
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });

          await rollbackDb.query("SAVEPOINT p4a_stored");
          await store(`${randomUUID()}/${randomUUID()}.pdf`, 800, rollbackDb);
          await role(rollbackDb, null);
          await expect(attempt(rollbackDb, body)).resolves.toMatchObject({
            ok: false,
            code: "55000",
          });
          await rollbackDb.query("ROLLBACK TO SAVEPOINT p4a_stored");

          const down = await attempt(rollbackDb, body);
          expect(down.ok, down.message).toBe(true);
          expect(
            (
              await rollbackDb.query(
                `SELECT to_regclass('public.gift_receipt_files')::text AS files,
                      to_regprocedure('public.gift_receipt_file_claim(integer)')::text AS claim,
                      to_regprocedure('private.gift_receipt_files_seed()')::text AS seed,
                      (SELECT count(*)::int FROM pg_catalog.pg_trigger
                        WHERE tgname = 'gift_receipt_files_seed') AS triggers,
                      (SELECT count(*)::int FROM storage.buckets
                        WHERE id = 'gift-files') AS buckets`,
              )
            ).rows,
          ).toEqual([
            { files: null, claim: null, seed: null, triggers: 0, buckets: 1 },
          ]);
          expect(body).not.toMatch(/DELETE\s+FROM\s+storage\./i);
          expect(text).toMatch(/-- Step 2[^\n]*Storage API/);
          expect(text).toContain("DELETE /storage/v1/bucket/gift-files");
        }));
    });
  },
);
