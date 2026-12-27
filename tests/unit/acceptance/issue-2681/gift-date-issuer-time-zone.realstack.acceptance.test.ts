import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  existingDonor,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const NEW_YEAR_EVE_LA = 1_798_788_600;
const DEC_10_LATE_LA = 1_796_974_200;
const FALL_BACK_FIRST_0130 = 1_793_521_800;
const FALL_BACK_SECOND_0130 = 1_793_525_400;
const FALL_BACK_0030_PDT = 1_793_518_200;
const SPRING_FORWARD_EVE_2330_PST = 1_772_955_000;

const LA = "America/Los_Angeles";
const KIRITIMATI = "Pacific/Kiritimati";

type World = { A: Side; B: Side; adminA: Staff; adminB: Staff };

type Resolution = {
  paid_at: string | null;
  gift_date: string | null;
  gift_date_time_zone: string | null;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-01: an online gift is dated once, at payment, in its issuer's tax time zone (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in FR-01 gift date test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function sessionZone(zone: string) {
      await db.query("SELECT pg_catalog.set_config('TimeZone', $1, true)", [
        zone,
      ]);
    }

    async function world(): Promise<World> {
      const { A, B } = await seedTwoTenants(db);

      for (const side of [A, B]) {
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [side.entity],
        );
      }

      return {
        A,
        B,
        adminA: await staff(db, A, "admin"),
        adminB: await staff(db, B, "admin"),
      };
    }

    async function setZone(who: Staff, entity: string, zone: string | null) {
      return await asCaller(
        db,
        who,
        "SELECT public.set_legal_entity_tax_time_zone($1, $2, $3, $4) AS r",
        [who.tenant, entity, zone, "Issuer tax time zone for receipts"],
      );
    }

    async function zoneSet(who: Staff, entity: string, zone: string) {
      return outcomeOf(await setZone(who, entity, zone));
    }

    async function clearZoneAsFixtureOwner(entity: string) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_time_zone = NULL WHERE id = $1",
        [entity],
      );
    }

    async function zoneOf(entity: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT tax_time_zone FROM public.legal_entities WHERE id = $1",
            [entity],
          )
        ).rows[0],
      ).tax_time_zone;
    }

    async function paidGift(side: Side, created: number) {
      const last = `Giver${randomUUID().slice(0, 8)}`;
      const email = `${randomUUID()}@example.test`;

      const donor = await existingDonor(db, side, {
        name: `Ada ${last}`,
        email,
      });

      const intake = await giftIntake(db, side, {
        lines: [{ amount: 12_500 }],
        contact: { email, first: "Ada", last },
      });

      const pi = `pi_${randomUUID().replaceAll("-", "")}`;
      await recordReference(db, intake.donationId, pi);

      const event = await storeEvent(db, side, {
        pi,
        amount: intake.amount,
        created,
      });

      const outcome = await work(db, event.id);
      const staged = readStagedGift(await giftOf(db, intake.donationId));
      expect(staged.donor_id).toBe(donor);

      return {
        side,
        donation: intake.donationId,
        staged: staged.id,
        event,
        outcome,
      };
    }

    async function resolutionOf(stagedId: string): Promise<Resolution> {
      await role(db, null);

      const [row] = readRows(
        (
          await db.query(
            `SELECT pg_catalog.to_char(paid_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS paid_at,
                    gift_date::text AS gift_date,
                    gift_date_time_zone
               FROM public.staged_gifts WHERE id = $1`,
            [stagedId],
          )
        ).rows,
      );

      return {
        paid_at: row?.paid_at === null ? null : readText(row?.paid_at),
        gift_date: row?.gift_date === null ? null : readText(row?.gift_date),
        gift_date_time_zone:
          row?.gift_date_time_zone === null
            ? null
            : readText(row?.gift_date_time_zone),
      };
    }

    async function postedOf(stagedId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT p.gift_date::text AS gift_date,
                    p.gift_date_time_zone,
                    f.gift_date::text AS receipt_gift_date,
                    f.gift_date_time_zone AS receipt_gift_date_time_zone
               FROM public.posted_gifts AS p
               LEFT JOIN public.gift_receipt_facts AS f ON f.posted_gift_id = p.id
              WHERE p.staged_gift_id = $1`,
            [stagedId],
          )
        ).rows,
      );
    }

    async function revisionOf(stagedId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id = $1",
              [stagedId],
            )
          ).rows[0],
        ).rev,
      );
    }

    async function staffPost(who: Staff, stagedId: string) {
      return await asCaller(
        db,
        who,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
        [
          who.tenant,
          stagedId,
          await revisionOf(stagedId),
          randomUUID(),
          "Post the gift after review",
        ],
      );
    }

    async function autoPosting(who: Staff, enabled: boolean) {
      outcomeOf(
        await asCaller(
          db,
          who,
          "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
          [who.tenant, enabled, "Configure the posting lane"],
        ),
      );
    }

    async function asService(sql: string, params: unknown[] = []) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const r = await attempt(db, sql, params);
      await role(db, null);

      return r;
    }

    async function autoPost(stagedId: string) {
      const r = await asService(
        "SELECT public.auto_post_staged_gift($1::uuid) AS r",
        [stagedId],
      );

      expect(r.ok, r.message).toBe(true);

      return readCommand(r.rows[0]);
    }

    async function dueForAutoPost() {
      const r = await asService(
        "SELECT d.id FROM public.money_due_work(NULL) AS d WHERE d.kind = 'auto_post'",
      );

      expect(r.ok, r.message).toBe(true);

      return r.rows.map((row) => readText(row.id));
    }

    it.each(["UTC", "Pacific/Pago_Pago", KIRITIMATI])(
      "a payment at 2026-12-31T23:30-08:00 to a Los Angeles issuer posts dated 2026-12-31 on the posted gift and its receipt facts, with the session in %s",
      (session) =>
        inTx(db, async () => {
          await sessionZone(session);
          const w = await world();
          await zoneSet(w.adminA, w.A.entity, LA);

          const gift = await paidGift(w.A, NEW_YEAR_EVE_LA);

          const posted = await staffPost(w.adminA, gift.staged);
          expect(posted.ok, posted.message).toBe(true);
          expect(outcomeOf(posted)).toMatchObject({
            receipt_eligibility: "eligible",
          });

          await expect(postedOf(gift.staged)).resolves.toEqual([
            {
              gift_date: "2026-12-31",
              gift_date_time_zone: LA,
              receipt_gift_date: "2026-12-31",
              receipt_gift_date_time_zone: LA,
            },
          ]);
          await expect(resolutionOf(gift.staged)).resolves.toEqual({
            paid_at: "2027-01-01T07:30:00Z",
            gift_date: "2026-12-31",
            gift_date_time_zone: LA,
          });
        }),
    );

    it("the same instant to a Pacific/Kiritimati issuer posts dated 2027-01-01 by automatic posting", () =>
      inTx(db, async () => {
        const w = await world();
        await zoneSet(w.adminA, w.A.entity, KIRITIMATI);
        await autoPosting(w.adminA, true);

        const gift = await paidGift(w.A, NEW_YEAR_EVE_LA);
        await expect(resolutionOf(gift.staged)).resolves.toMatchObject({
          gift_date: "2027-01-01",
          gift_date_time_zone: KIRITIMATI,
        });

        await expect(dueForAutoPost()).resolves.toContain(gift.staged);
        await expect(autoPost(gift.staged)).resolves.toMatchObject({
          outcome: "posted",
          receipt_eligibility: "eligible",
        });
        await expect(postedOf(gift.staged)).resolves.toEqual([
          {
            gift_date: "2027-01-01",
            gift_date_time_zone: KIRITIMATI,
            receipt_gift_date: "2027-01-01",
            receipt_gift_date_time_zone: KIRITIMATI,
          },
        ]);
      }));

    it("an event processed days after its payment is dated by the payment, not by its processing", () =>
      inTx(db, async () => {
        const w = await world();
        await zoneSet(w.adminA, w.A.entity, LA);

        const gift = await paidGift(w.A, DEC_10_LATE_LA);
        await expect(resolutionOf(gift.staged)).resolves.toEqual({
          paid_at: "2026-12-11T07:30:00Z",
          gift_date: "2026-12-10",
          gift_date_time_zone: LA,
        });

        expect((await staffPost(w.adminA, gift.staged)).ok).toBe(true);
        await expect(postedOf(gift.staged)).resolves.toMatchObject([
          { gift_date: "2026-12-10", receipt_gift_date: "2026-12-10" },
        ]);
      }));

    it("changing the issuer's zone after a gift is dated changes nothing already dated; a later payment uses the new zone", () =>
      inTx(db, async () => {
        const w = await world();
        await zoneSet(w.adminA, w.A.entity, LA);
        const before = await paidGift(w.A, NEW_YEAR_EVE_LA);

        await expect(
          zoneSet(w.adminA, w.A.entity, KIRITIMATI),
        ).resolves.toMatchObject({
          tax_time_zone: KIRITIMATI,
          changed: true,
        });
        await expect(resolutionOf(before.staged)).resolves.toMatchObject({
          gift_date: "2026-12-31",
          gift_date_time_zone: LA,
        });

        const after = await paidGift(w.A, NEW_YEAR_EVE_LA);
        await expect(resolutionOf(after.staged)).resolves.toMatchObject({
          gift_date: "2027-01-01",
          gift_date_time_zone: KIRITIMATI,
        });

        expect((await staffPost(w.adminA, before.staged)).ok).toBe(true);
        await expect(postedOf(before.staged)).resolves.toMatchObject([
          { gift_date: "2026-12-31", gift_date_time_zone: LA },
        ]);

        await zoneSet(w.adminA, w.A.entity, LA);
        await expect(postedOf(before.staged)).resolves.toMatchObject([
          { gift_date: "2026-12-31", receipt_gift_date_time_zone: LA },
        ]);
        await expect(resolutionOf(after.staged)).resolves.toMatchObject({
          gift_date: "2027-01-01",
          gift_date_time_zone: KIRITIMATI,
        });
      }));

    it("a gift whose issuer has no tax time zone is recorded but waits unposted, by automatic posting and by staff, and posts dated from its own payment once the zone is set", () =>
      inTx(db, async () => {
        const w = await world();
        await clearZoneAsFixtureOwner(w.A.entity);
        await autoPosting(w.adminA, true);

        const gift = await paidGift(w.A, NEW_YEAR_EVE_LA);
        expect(gift.outcome).toMatchObject({ outcome: "applied" });
        await expect(resolutionOf(gift.staged)).resolves.toEqual({
          paid_at: "2027-01-01T07:30:00Z",
          gift_date: null,
          gift_date_time_zone: null,
        });

        await role(db, null);
        await expect(
          db
            .query<{ status: string; observed: number }>(
              `SELECT d.status,
                      (SELECT pg_catalog.count(*) FROM public.payment_observations AS o
                        WHERE o.donation_id = d.id AND o.effect_kind = 'succeeded')::int AS observed
                 FROM public.donations AS d WHERE d.id = $1`,
              [gift.donation],
            )
            .then((r) => r.rows),
        ).resolves.toEqual([{ status: "completed", observed: 1 }]);

        await expect(dueForAutoPost()).resolves.not.toContain(gift.staged);
        await expect(autoPost(gift.staged)).resolves.toMatchObject({
          outcome: "waiting",
          waiting_on: "issuer_tax_time_zone",
        });

        const refused = await staffPost(w.adminA, gift.staged);
        expect(refused).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_issuer_tax_time_zone_missing",
        });
        await expect(postedOf(gift.staged)).resolves.toEqual([]);

        await zoneSet(w.adminA, w.A.entity, LA);
        await expect(resolutionOf(gift.staged)).resolves.toEqual({
          paid_at: "2027-01-01T07:30:00Z",
          gift_date: "2026-12-31",
          gift_date_time_zone: LA,
        });

        await expect(dueForAutoPost()).resolves.toContain(gift.staged);
        await expect(autoPost(gift.staged)).resolves.toMatchObject({
          outcome: "posted",
        });
        await expect(postedOf(gift.staged)).resolves.toEqual([
          {
            gift_date: "2026-12-31",
            gift_date_time_zone: LA,
            receipt_gift_date: "2026-12-31",
            receipt_gift_date_time_zone: LA,
          },
        ]);
      }));

    it("dates instants around daylight-saving changes by the issuer zone's rules, including both 01:30 of the repeated hour", () =>
      inTx(db, async () => {
        const w = await world();
        await zoneSet(w.adminA, w.A.entity, LA);

        const cases = [
          { at: FALL_BACK_0030_PDT, date: "2026-11-01" },
          { at: FALL_BACK_FIRST_0130, date: "2026-11-01" },
          { at: FALL_BACK_SECOND_0130, date: "2026-11-01" },
          { at: SPRING_FORWARD_EVE_2330_PST, date: "2026-03-07" },
        ];

        for (const c of cases) {
          const gift = await paidGift(w.A, c.at);
          await expect(resolutionOf(gift.staged)).resolves.toMatchObject({
            gift_date: c.date,
            gift_date_time_zone: LA,
          });
        }
      }));

    it("one organization's issuer zone never dates another organization's gift, and its staff cannot set the other's zone", () =>
      inTx(db, async () => {
        const w = await world();
        await zoneSet(w.adminA, w.A.entity, LA);
        await zoneSet(w.adminB, w.B.entity, KIRITIMATI);

        const giftA = await paidGift(w.A, NEW_YEAR_EVE_LA);
        const giftB = await paidGift(w.B, NEW_YEAR_EVE_LA);

        await expect(resolutionOf(giftA.staged)).resolves.toMatchObject({
          gift_date: "2026-12-31",
          gift_date_time_zone: LA,
        });
        await expect(resolutionOf(giftB.staged)).resolves.toMatchObject({
          gift_date: "2027-01-01",
          gift_date_time_zone: KIRITIMATI,
        });

        await expect(setZone(w.adminA, w.B.entity, LA)).resolves.toMatchObject({
          ok: false,
          code: "P0002",
          message: "legal_entity_not_found",
        });
        await expect(zoneOf(w.B.entity)).resolves.toBe(KIRITIMATI);
      }));

    it("sets the tax time zone only by an exact IANA name, with payments authority and a reason, and records who changed it from what", () =>
      inTx(db, async () => {
        const w = await world();
        await clearZoneAsFixtureOwner(w.A.entity);

        for (const bad of [
          "Mars/Olympus",
          "america/los_angeles",
          "posix/America/Los_Angeles",
          "right/America/Los_Angeles",
          "Factory",
          "localtime",
          "posixrules",
          "+05:00",
          "UTC+3",
          "",
          null,
        ]) {
          await expect(
            setZone(w.adminA, w.A.entity, bad),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "legal_entity_tax_time_zone_invalid",
          });
        }

        const short = await asCaller(
          db,
          w.adminA,
          "SELECT public.set_legal_entity_tax_time_zone($1, $2, $3, $4) AS r",
          [w.A.tenant, w.A.entity, LA, "no"],
        );

        expect(short).toMatchObject({
          ok: false,
          code: "22023",
          message: "legal_entity_tax_time_zone_reason_invalid",
        });

        const development = await staff(db, w.A, "development");
        await expect(
          setZone(development, w.A.entity, LA),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(zoneOf(w.A.entity)).resolves.toBeNull();

        await expect(zoneSet(w.adminA, w.A.entity, LA)).resolves.toEqual({
          tenant_id: w.A.tenant,
          legal_entity_id: w.A.entity,
          tax_time_zone: LA,
          changed: true,
        });
        await expect(zoneSet(w.adminA, w.A.entity, LA)).resolves.toMatchObject({
          changed: false,
        });
        await expect(
          zoneSet(w.adminA, w.A.entity, KIRITIMATI),
        ).resolves.toMatchObject({ changed: true });

        await role(db, null);

        const audit = readRows(
          (
            await db.query(
              `SELECT user_id, details - 'reason_sha256' AS details,
                      details ? 'reason_sha256' AS has_reason
                 FROM public.audit_logs
                WHERE tenant_id = $1 AND action = 'legal_entity_tax_time_zone_set'
                  AND resource_id = $2::text
                ORDER BY (details ->> 'changed')::boolean DESC,
                         details ->> 'previous_tax_time_zone' IS NOT NULL`,
              [w.A.tenant, w.A.entity],
            )
          ).rows,
        );

        expect(audit).toEqual([
          {
            user_id: w.adminA.user,
            details: {
              assignment_id: w.adminA.assignment,
              previous_tax_time_zone: null,
              tax_time_zone: LA,
              changed: true,
            },
            has_reason: true,
          },
          {
            user_id: w.adminA.user,
            details: {
              assignment_id: w.adminA.assignment,
              previous_tax_time_zone: LA,
              tax_time_zone: KIRITIMATI,
              changed: true,
            },
            has_reason: true,
          },
          {
            user_id: w.adminA.user,
            details: {
              assignment_id: w.adminA.assignment,
              previous_tax_time_zone: LA,
              tax_time_zone: LA,
              changed: false,
            },
            has_reason: true,
          },
        ]);

        const logged = await db.query(
          `SELECT pg_catalog.count(*)::int AS n FROM public.crm_command_logs
            WHERE tenant_id = $1 AND action = 'payments.legal_entity.set_tax_time_zone'
              AND resource_id = $2::text AND status = 'succeeded'`,
          [w.A.tenant, w.A.entity],
        );

        expect(logged.rows).toEqual([{ n: 3 }]);
      }));

    it("refuses an unknown zone written to a legal entity by any path, and accepts NULL", () =>
      inTx(db, async () => {
        const w = await world();
        await role(db, null);

        for (const bad of [
          "Mars/Olympus",
          "posix/Europe/Paris",
          "EUROPE/PARIS",
        ]) {
          const r = await attempt(
            db,
            "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
            [w.A.entity, bad],
          );

          expect(r).toMatchObject({
            ok: false,
            code: "22023",
            message: "legal_entity_tax_time_zone_invalid",
          });
        }

        const r = await attempt(
          db,
          `INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name, tax_time_zone)
           VALUES ($1, 'Unknown zone entity', 'US', 'usd', 'Unknown Zone Inc.', 'Nowhere/Town')`,
          [w.A.tenant],
        );

        expect(r).toMatchObject({
          ok: false,
          code: "22023",
          message: "legal_entity_tax_time_zone_invalid",
        });

        await clearZoneAsFixtureOwner(w.A.entity);
        await expect(zoneOf(w.A.entity)).resolves.toBeNull();
      }));
  },
);
