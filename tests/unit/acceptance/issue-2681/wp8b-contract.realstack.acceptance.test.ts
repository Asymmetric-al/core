import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { inTx, role } from "./wp8a-p2r1a-harness";
import { person } from "./wp8a-rest1-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, rest2aWorld } from "./wp8a-rest2a-harness";

const FILE = "supabase/migrations/20261201030000_wp8b_contract.sql";
const source = () => readFileSync(FILE, "utf8");
const body = () => {
  const s = source();
  return s.slice(
    s.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    s.lastIndexOf("\nCOMMIT;"),
  );
};
const catchUp = () => {
  const s = source();
  return s.slice(
    s.indexOf("-- catch-up: begin\n") + "-- catch-up: begin\n".length,
    s.indexOf("-- catch-up: end"),
  );
};

const MANIFEST = JSON.parse(
  readFileSync("docs/security/field-policies/manifest.json", "utf8"),
) as { record_types: { donations: Record<string, unknown> } };

const DROPPED = [
  "public.begin_donation_saga(uuid,uuid,uuid,bigint,text,uuid,uuid,text,text,text,jsonb)",
  "public.atomic_create_donation_with_audit(uuid,uuid,uuid,uuid,bigint,text,uuid,text,text,jsonb,text,text)",
  "public.claim_donation_saga_event(uuid,uuid)",
  "public.claim_due_donation_saga_events(uuid,integer,uuid)",
  "public.claim_donation_saga_event_with_fee_quote(uuid,uuid,jsonb)",
  "public.complete_donation_saga_event(uuid,uuid,text,text,jsonb)",
  "public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer)",
  "public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer,uuid)",
  "public.claim_stripe_raw_event(uuid,uuid)",
  "public.complete_stripe_raw_event(uuid,uuid,text,jsonb,uuid)",
  "public.record_stripe_raw_event_failure(uuid,uuid,text,text,boolean,integer,integer)",
  "public.replace_staged_gift_allocations(uuid,uuid,jsonb)",
  "public.donor_portal_lifetime(uuid,uuid,uuid[])",
];

const KEPT = [
  "public.replace_staged_gift_allocations(uuid,uuid,jsonb,text)",
  "public.donor_portal_login_lifetime(uuid,uuid,uuid)",
  "public.checkout_giving_config(text,jsonb,text,uuid)",
];

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b pull request 1: the line-based intake is the contract (real stack, every test rolled back)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    type World = Awaited<ReturnType<typeof rest2aWorld>>;
    type Side = World["A"];

    async function as(
      name: string | null,
      sql: string,
      params: unknown[] = [],
    ): Promise<string> {
      await role(db, null);
      await db.query("SAVEPOINT wp8b_as");
      try {
        if (name) await db.query(`SET LOCAL ROLE ${name}`);
        await db.query(sql, params);
        await db.query("RELEASE SAVEPOINT wp8b_as");
        return "ok";
      } catch (e) {
        await db.query("ROLLBACK TO SAVEPOINT wp8b_as");
        const err = e as { code?: string; message?: string };
        return `${err.code} ${err.message}`;
      } finally {
        await role(db, null);
      }
    }

    async function runBody() {
      await role(db, null);
      await db.query("SAVEPOINT wp8b_body");
      try {
        await db.query(body());
        await db.query("ROLLBACK TO SAVEPOINT wp8b_body");
        return { code: "applied", detail: "" };
      } catch (e) {
        await db.query("ROLLBACK TO SAVEPOINT wp8b_body");
        const err = e as { code?: string; message?: string; detail?: string };
        return { code: `${err.code} ${err.message}`, detail: err.detail ?? "" };
      }
    }

    async function replica<T>(fn: () => Promise<T>) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      try {
        return await fn();
      } finally {
        await db.query("SET LOCAL session_replication_role = origin");
      }
    }

    async function legacyGift(
      side: Side,
      status: string,
      ageDays = 0,
      donor: string | null = null,
    ) {
      return replica(
        async () =>
          (
            await db.query(
              `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, intake_format, created_at, updated_at)
               VALUES ($1, $2, 1000, 'usd', $3, 'legacy_header', now() - make_interval(days => $4), now() - make_interval(days => $4))
               RETURNING id`,
              [side.tenant, donor, status, ageDays],
            )
          ).rows[0].id as string,
      );
    }

    async function donorOf(side: Side) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Planted Party')",
        [party, side.tenant],
      );
      return (
        await db.query(
          "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Planted Donor') RETURNING id",
          [side.tenant, party],
        )
      ).rows[0].id as string;
    }

    async function planted<T>(fn: () => Promise<T>) {
      await role(db, null);
      await db.query("SAVEPOINT wp8b_plant");
      try {
        return await fn();
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT wp8b_plant");
      }
    }

    it("never 1: each gated kind planted in turn stops the migration with 55000 and its count, before any change; production's rows (legacy gifts pending for more than 30 days, every queue drained) pass the gates", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const kinds: Array<[string, RegExp, () => Promise<unknown>]> = [
          [
            "a legacy saga outbox row not completed",
            /legacy saga outbox rows not completed: 1;/,
            async () => {
              const gift = await legacyGift(w.A, "completed", 90);
              const own = await donorOf(w.A);
              await replica(() =>
                db.query(
                  `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status, kind)
                   VALUES ($1, $2, $3, 1000, 'usd', $4, 'pending', 'legacy_saga')`,
                  [w.A.tenant, gift, own, randomUUID()],
                ),
              );
            },
          ],
          [
            "a raw event waiting",
            /raw events received, processing or failed: 1;/,
            () =>
              replica(() =>
                db.query(
                  `INSERT INTO public.stripe_raw_events (tenant_id, stripe_event_id, event_type, livemode, payload_sha256, processing_status)
                   VALUES ($1, $2, 'payment_intent.succeeded', false, $3, 'failed')`,
                  [
                    w.A.tenant,
                    `evt_${randomUUID().replace(/-/g, "")}`,
                    createHash("sha256").update(randomUUID()).digest("hex"),
                  ],
                ),
              ),
          ],
          [
            "a legacy gift pending within 30 days",
            /legacy intakes pending or processing within 30 days: 1;/,
            () => legacyGift(w.A, "pending", 29),
          ],
          [
            "a staged gift with another organization's donor",
            /staged gifts with another organization's donor: 1;/,
            async () => {
              const gift = await legacyGift(w.A, "completed", 90);
              const foreign = await donorOf(w.B);
              await replica(() =>
                db.query(
                  `INSERT INTO public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency, intake_format)
                   VALUES ($1, $2, $3, 1000, 'usd', 'legacy_header')`,
                  [w.A.tenant, gift, foreign],
                ),
              );
            },
          ],
          [
            "an outbox row with another organization's donor",
            /outbox rows with another or no organization's donor: 1\./,
            async () => {
              const gift = await legacyGift(w.A, "completed", 90);
              const foreign = await donorOf(w.B);
              await replica(() =>
                db.query(
                  `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status, kind)
                   VALUES ($1, $2, $3, 1000, 'usd', $4, 'completed', 'legacy_saga')`,
                  [w.A.tenant, gift, foreign, randomUUID()],
                ),
              );
            },
          ],
        ];
        for (const [name, count, plant] of kinds) {
          const r = await planted(async () => {
            await plant();
            return runBody();
          });
          expect(r.code, name).toBe("55000 wp8b_contract_not_drained");
          expect(r.detail, name).toMatch(count);
          expect(r.detail, name).not.toMatch(
            /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,
          );
        }
        const passed = await planted(async () => {
          await legacyGift(w.A, "pending", 31);
          await legacyGift(w.A, "processing", 300);
          return runBody();
        });
        expect(passed.code).toMatch(
          /^42883 function public\.begin_donation_saga/,
        );
      }));

    it("never 2 (drops): every dropped signature is gone and a call to it is 42883; the four-argument replace, the login lifetime and the anonymous checkout config stay", () =>
      inTx(db, async () => {
        await role(db, null);
        for (const signature of DROPPED)
          expect(
            (
              await db.query("SELECT to_regprocedure($1) IS NULL AS gone", [
                signature,
              ])
            ).rows[0].gone,
            signature,
          ).toBe(true);
        for (const signature of KEPT)
          expect(
            (
              await db.query("SELECT to_regprocedure($1) IS NOT NULL AS kept", [
                signature,
              ])
            ).rows[0].kept,
            signature,
          ).toBe(true);
        expect(
          await as(
            "service_role",
            "SELECT public.claim_stripe_raw_event(gen_random_uuid(), gen_random_uuid())",
          ),
        ).toMatch(/^42883 /);
      }));

    it("never 2 (refusals): no runtime role writes or stages a legacy-format row, named or by default; postgres still may", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        await role(db, null);
        const may = async (table: string) =>
          (
            await db.query(
              "SELECT has_table_privilege('service_role', $1, 'INSERT') AS may",
              [table],
            )
          ).rows[0].may as boolean;
        const service = (await may("public.donations"))
          ? /^23514 donation_legacy_intake_retired/
          : /^42501 /;
        const insertGift = (format: string | null) =>
          format
            ? `INSERT INTO public.donations (tenant_id, amount, currency, intake_format) VALUES ('${w.A.tenant}', 1000, 'usd', '${format}')`
            : `INSERT INTO public.donations (tenant_id, amount, currency) VALUES ('${w.A.tenant}', 1000, 'usd')`;
        expect(await as("service_role", insertGift(null))).toMatch(service);
        expect(await as("service_role", insertGift("legacy_header"))).toMatch(
          service,
        );
        for (const runtime of ["anon", "authenticated"])
          expect(await as(runtime, insertGift(null)), runtime).toMatch(
            /^42501 /,
          );

        const gift = await legacyGift(w.A, "completed", 90);
        expect(
          await as(
            "service_role",
            "INSERT INTO public.staged_gifts (tenant_id, donation_id, amount, currency) VALUES ($1, $2, 1000, 'usd')",
            [w.A.tenant, gift],
          ),
        ).toMatch(/^23514 staged_gift_legacy_retired/);
        expect(
          await as(
            "service_role",
            `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, amount, currency, idempotency_key, status)
             VALUES ($1, $2, 1000, 'usd', $3, 'pending')`,
            [w.A.tenant, gift, randomUUID()],
          ),
        ).toMatch(
          (await may("public.donation_saga_outbox"))
            ? /^23514 donation_saga_outbox_legacy_retired/
            : /^42501 /,
        );

        await role(db, null);
        await db.query("SAVEPOINT wp8b_guard");
        await db.query("SET LOCAL ROLE tenant_guard");
        await db.query("SELECT tenant_guard.enter($1::uuid)", [w.A.tenant]);
        let named = "ok";
        try {
          await db.query(insertGift("legacy_header"));
        } catch (e) {
          const err = e as { code?: string; message?: string };
          named = `${err.code} ${err.message}`;
        }
        await db.query("ROLLBACK TO SAVEPOINT wp8b_guard");
        await role(db, null);
        expect(named).toMatch(/^42501 /);

        expect(await as(null, insertGift(null))).toBe("ok");
      }));

    it("never 3: a staged gift or outbox row cannot name another organization's donor (23503), and deleting a donor clears a staged gift's reference without 23502 and is refused (23503) while an outbox row names it", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await legacyGift(w.A, "completed", 90);
        const foreign = await donorOf(w.B);
        expect(
          await as(
            null,
            "INSERT INTO public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency) VALUES ($1, $2, $3, 1000, 'usd')",
            [w.A.tenant, gift, foreign],
          ),
        ).toMatch(/^23503 /);
        expect(
          await as(
            null,
            `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status)
             VALUES ($1, $2, $3, 1000, 'usd', $4, 'completed')`,
            [w.A.tenant, gift, foreign, randomUUID()],
          ),
        ).toMatch(/^23503 /);

        const own = await donorOf(w.A);
        await role(db, null);
        const staged = (
          await db.query(
            "INSERT INTO public.staged_gifts (tenant_id, donation_id, donor_id, amount, currency) VALUES ($1, $2, $3, 1000, 'usd') RETURNING id",
            [w.A.tenant, gift, own],
          )
        ).rows[0].id as string;
        const outbox = (
          await db.query(
            `INSERT INTO public.donation_saga_outbox (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status)
             VALUES ($1, $2, $3, 1000, 'usd', $4, 'completed') RETURNING id`,
            [w.A.tenant, gift, own, randomUUID()],
          )
        ).rows[0].id as string;
        expect(
          await as(null, "DELETE FROM public.donors WHERE id = $1", [own]),
        ).toMatch(/^23503 .*donation_saga_outbox_donor_id_fkey/);
        expect(
          (
            await db.query(
              `SELECT (SELECT donor_id FROM public.donation_saga_outbox WHERE id = $1) AS outbox`,
              [outbox],
            )
          ).rows[0],
        ).toEqual({ outbox: own });
        await replica(() =>
          db.query("DELETE FROM public.donation_saga_outbox WHERE id = $1", [
            outbox,
          ]),
        );
        expect(
          await as(null, "DELETE FROM public.donors WHERE id = $1", [own]),
        ).toBe("ok");
        expect(
          (
            await db.query(
              `SELECT donor_id AS staged, count(*) OVER ()::int AS kept FROM public.staged_gifts WHERE id = $1`,
              [staged],
            )
          ).rows[0],
        ).toEqual({ staged: null, kept: 1 });
      }));

    it("never 4: a signed-in person reads donations by the manifest's columns only; a column the manifest does not name is not readable", () =>
      inTx(db, async () => {
        await role(db, null);
        const columns = Object.keys(MANIFEST.record_types.donations);
        for (const column of columns)
          expect(
            (
              await db.query(
                "SELECT has_column_privilege('authenticated', 'public.donations', $1, 'SELECT') AS may",
                [column],
              )
            ).rows[0].may,
            column,
          ).toBe(true);
        expect(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'donations' AND grantee = 'authenticated' AND privilege_type = 'SELECT'",
            )
          ).rows[0].n,
        ).toBe(0);
        await db.query(
          "ALTER TABLE public.donations ADD COLUMN wp8b_unlisted TEXT",
        );
        expect(
          (
            await db.query(
              "SELECT has_column_privilege('authenticated', 'public.donations', 'wp8b_unlisted', 'SELECT') AS may",
            )
          ).rows[0].may,
        ).toBe(false);
      }));

    it("never 5: the catch-up links an unlinked login to its one Party, and skips a login with two Parties, a deleted login and a login already linked; donors keep their profile", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const unlinked = await person(db, w.A, { donorProfile: true });
        const linked = await person(db, w.A, {
          link: true,
          donorProfile: true,
        });
        const twoParties = await person(db, w.A, { donorProfile: true });
        const deleted = await person(db, w.A, { donorProfile: true });
        await role(db, null);
        const second = randomUUID();
        await db.query(
          "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Second Party')",
          [second, w.A.tenant],
        );
        await db.query(
          "INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id, profile_id) VALUES ($1, $2, $3, $4)",
          [w.A.tenant, w.A.entity, second, twoParties.user],
        );
        const hasDeletedAt = (
          await db.query(
            "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = 'deleted_at'",
          )
        ).rows[0].n as number;
        if (!hasDeletedAt)
          await db.query(
            "ALTER TABLE auth.users ADD COLUMN deleted_at TIMESTAMPTZ",
          );
        await db.query(
          "UPDATE auth.users SET deleted_at = now() WHERE id = $1",
          [deleted.user],
        );
        await db.query(catchUp());
        const links = async (user: string) =>
          (
            await db.query(
              "SELECT party_id, linked_via FROM public.account_links WHERE tenant_id = $1 AND user_id = $2",
              [w.A.tenant, user],
            )
          ).rows;
        expect(await links(unlinked.user)).toEqual([
          { party_id: unlinked.party, linked_via: "profile_backfill" },
        ]);
        expect(await links(linked.user)).toEqual([
          { party_id: linked.party, linked_via: "account_claim" },
        ]);
        expect(await links(twoParties.user)).toEqual([]);
        expect(await links(deleted.user)).toEqual([]);
        expect(
          (
            await db.query(
              "SELECT profile_id FROM public.donors WHERE id = $1",
              [unlinked.donor],
            )
          ).rows[0].profile_id,
        ).toBe(unlinked.user);
      }));

    it("never 6: no runtime role writes stripe_raw_events, an owner write is refused in origin mode (23514), and its readers still select", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const insert = `INSERT INTO public.stripe_raw_events (tenant_id, stripe_event_id, event_type, livemode, payload_sha256)
                        VALUES ('${w.A.tenant}', 'evt_${randomUUID().replace(/-/g, "")}', 'payment_intent.succeeded', false, repeat('a', 64))`;
        for (const runtime of ["service_role", "authenticated", "anon"])
          expect(await as(runtime, insert), runtime).toMatch(/^42501 /);
        expect(await as(null, insert)).toMatch(
          /^23514 stripe_raw_events_sealed/,
        );
        const planted = await replica(
          async () =>
            (await db.query(`${insert} RETURNING id`)).rows[0].id as string,
        );
        expect(
          await as(
            null,
            "UPDATE public.stripe_raw_events SET processing_status = 'processed' WHERE id = $1",
            [planted],
          ),
        ).toMatch(/^23514 stripe_raw_events_sealed/);
        expect(
          await as(null, "DELETE FROM public.stripe_raw_events WHERE id = $1", [
            planted,
          ]),
        ).toMatch(/^23514 stripe_raw_events_sealed/);
        expect(
          await as(null, "TRUNCATE public.stripe_raw_events CASCADE"),
        ).toMatch(/^23514 stripe_raw_events_sealed/);
        expect(
          await as(
            "service_role",
            "SELECT id, processing_status FROM public.stripe_raw_events LIMIT 1",
          ),
        ).toBe("ok");
        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT tgenabled::text AS mode FROM pg_trigger WHERE tgname = 'stripe_raw_events_sealed' AND tgrelid = 'public.stripe_raw_events'::regclass",
            )
          ).rows,
        ).toEqual([{ mode: "O" }]);
      }));
  },
);
