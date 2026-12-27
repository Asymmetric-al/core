import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  reapplyGiftDateAtPayment,
  unwindGiftDateAtPayment,
} from "./wp8a-p2r1a-harness";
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
  person,
  pidOf,
  recordReference,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "./wp8a-rest2a-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest2a-harness";
import { readRow, readRows, readStagedGift, readText } from "./postgres-result";
import {
  donorViewer,
  giftRow,
  setupPostingSuite,
} from "../issue-2686/wp13-3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const NEW_YEAR_0300_UTC = 1_798_772_400;
const NEW_YEAR_EVE_LA = 1_798_788_600;
const NEW_YEAR_LA = 1_798_794_000;

const NEW_YORK = "America/New_York";
const LA = "America/Los_Angeles";
const KIRITIMATI = "Pacific/Kiritimati";
const DEC_31 = "2026-12-31";
const JAN_1 = "2027-01-01";
const PAST_DEC_31 = "2025-12-31";

type Caller = { user: string; assignment: string; tenant: string };

type Gift = {
  donation: string;
  staged: string;
  donor: string;
  viewer: Caller;
};

const SEALED = { ok: false, code: "23514" };
const NO_RIGHT = { ok: false, code: "42501" };

function zoneSetSql(who: Staff, entity: string, zone: string) {
  return [
    "SELECT public.set_legal_entity_tax_time_zone($1, $2, $3, $4) AS r",
    [who.tenant, entity, zone, "Issuer tax time zone for receipts"],
  ] as const;
}

async function zoneSet(db: Client, who: Staff, entity: string, zone: string) {
  const [sql, params] = zoneSetSql(who, entity, zone);

  return outcomeOf(await asCaller(db, who, sql, [...params]));
}

async function clearZoneAsFixtureOwner(db: Client, entity: string) {
  await role(db, null);
  await db.query(
    "UPDATE public.legal_entities SET tax_time_zone = NULL WHERE id = $1",
    [entity],
  );
}

async function revisionOf(db: Client, stagedId: string) {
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

async function approve(db: Client, who: Staff, stagedId: string) {
  return await asCaller(
    db,
    who,
    "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
    [
      who.tenant,
      stagedId,
      await revisionOf(db, stagedId),
      randomUUID(),
      "Post the gift after review",
    ],
  );
}

async function signedInDonor(db: Client, side: Side) {
  const last = `Giver${randomUUID().slice(0, 8)}`;
  const email = `${randomUUID()}@example.test`;

  const login = await person(db, side, {
    link: true,
    donor: true,
    donorName: `Ada ${last}`,
    donorEmail: email,
  });

  await role(db, null);
  await db.query(
    "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
    [login.user, login.email],
  );

  const assignment = readText(
    readRow(
      (
        await db.query(
          "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true) RETURNING id::text AS id",
          [login.user, side.tenant],
        )
      ).rows[0],
    ).id,
  );

  return {
    email,
    last,
    donor: login.donor ?? "",
    viewer: { user: login.user, assignment, tenant: side.tenant },
  };
}

type Payer = Awaited<ReturnType<typeof signedInDonor>>;

async function paidGift(
  db: Client,
  side: Side,
  created: number,
  payer?: Payer,
): Promise<Gift> {
  const who = payer ?? (await signedInDonor(db, side));

  const intake = await giftIntake(db, side, {
    lines: [{ amount: 12_500 }],
    contact: { email: who.email, first: "Ada", last: who.last },
  });

  await role(db, null);
  await db.query("UPDATE public.donations SET gift_date = $2 WHERE id = $1", [
    intake.donationId,
    JAN_1,
  ]);

  const pi = `pi_${randomUUID().replaceAll("-", "")}`;
  await recordReference(db, intake.donationId, pi);

  const event = await storeEvent(db, side, {
    pi,
    amount: intake.amount,
    created,
  });

  await work(db, event.id);

  const staged = readStagedGift(await giftOf(db, intake.donationId));
  expect(staged.donor_id).toBe(who.donor);

  return {
    donation: intake.donationId,
    staged: staged.id,
    donor: who.donor,
    viewer: who.viewer,
  };
}

async function storedDates(db: Client, donation: string) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        `SELECT d.gift_date::text AS donation,
                s.gift_date::text AS staged,
                p.gift_date::text AS posted,
                f.gift_date::text AS receipt
           FROM public.donations AS d
           LEFT JOIN public.staged_gifts AS s ON s.donation_id = d.id
           LEFT JOIN public.posted_gifts AS p ON p.staged_gift_id = s.id
           LEFT JOIN public.gift_receipt_facts AS f ON f.posted_gift_id = p.id
          WHERE d.id = $1`,
        [donation],
      )
    ).rows[0],
  );
}

function rowsOf(a: Awaited<ReturnType<typeof attempt>>) {
  expect(a.ok, a.message).toBe(true);

  return readRows(a.rows);
}

async function donorStagedGift(db: Client, gift: Gift) {
  return rowsOf(
    await asCaller(
      db,
      gift.viewer,
      `SELECT p.donation->'staged_gift' AS staged
         FROM public.donor_own_gift_page('', 100) AS p
        WHERE p.donation->>'id' = $1`,
      [gift.donation],
    ),
  );
}

async function readersOf(
  db: Client,
  gift: Gift,
  finance: Staff,
  statementYear: number,
) {
  const staffRow = await asCaller(
    db,
    finance,
    "SELECT gift_date::text AS gift_date FROM public.donations WHERE id = $1",
    [gift.donation],
  );

  const staffFiltered = await asCaller(
    db,
    finance,
    "SELECT gift_date::text AS gift_date FROM public.staff_filtered_contributions(NULL::uuid[], NULL::uuid[], NULL::text[]) WHERE id = $1",
    [gift.donation],
  );

  const staffLines = await asCaller(
    db,
    finance,
    "SELECT DISTINCT gift_date::text AS gift_date FROM public.posted_gift_effective_lines_for_staff($1, NULL, NULL, NULL, NULL)",
    [gift.donor],
  );

  const portal = await asCaller(
    db,
    gift.viewer,
    `SELECT p.donation->>'gift_date' AS donation,
            (SELECT pg_catalog.array_agg(DISTINCT l->>'gift_date')
               FROM pg_catalog.jsonb_array_elements(p.posted_lines) AS l)::text AS lines
       FROM public.donor_own_gift_page('', 100) AS p
      WHERE p.donation->>'id' = $1`,
    [gift.donation],
  );

  const apiDonations = await asCaller(
    db,
    gift.viewer,
    `SELECT g->>'gift_date' AS gift_date
       FROM pg_catalog.jsonb_array_elements(public.donor_own_donations(200, 0)) AS g
      WHERE g->>'id' = $1`,
    [gift.donation],
  );

  const years = await asCaller(
    db,
    gift.viewer,
    "SELECT pg_catalog.array_agg(giving_year ORDER BY giving_year)::text AS years FROM public.donor_own_giving_years()",
  );

  const statement = await asCaller(
    db,
    gift.viewer,
    `SELECT pg_catalog.array_agg(g->>'date' ORDER BY g->>'date')::text AS dates
       FROM public.donor_annual_activity($1::integer) AS a,
            pg_catalog.jsonb_array_elements(a.gifts) AS g`,
    [statementYear],
  );

  return {
    stored: await storedDates(db, gift.donation),
    staffRow: rowsOf(staffRow),
    staffFiltered: rowsOf(staffFiltered),
    staffLines: rowsOf(staffLines),
    portal: rowsOf(portal),
    apiDonations: rowsOf(apiDonations),
    years: rowsOf(years),
    statement: rowsOf(statement),
  };
}

function everywhere(date: string, years: string) {
  return {
    stored: { donation: date, staged: date, posted: date, receipt: date },
    staffRow: [{ gift_date: date }],
    staffFiltered: [{ gift_date: date }],
    staffLines: [{ gift_date: date }],
    portal: [{ donation: date, lines: `{${date}}` }],
    apiDonations: [{ gift_date: date }],
    years: [{ years }],
    statement: [{ dates: `{${date}}` }],
  };
}

async function world(db: Client) {
  const fx = await seedTwoTenants(db);
  await role(db, null);
  await db.query(
    "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
    [fx.A.entity],
  );

  return {
    fx,
    A: fx.A,
    admin: await staff(db, fx.A, "admin"),
    finance: await staff(db, fx.A, "finance"),
  };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-01 review thread A: a gift's header carries the one date resolved at payment, so every reader shows the posted date (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in FR-01 one-date test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    const utcSession = () =>
      db.query("SELECT pg_catalog.set_config('TimeZone', 'UTC', true)");

    it("a payment at 2027-01-01T03:00Z to a New York issuer reads 2026-12-31 from every source", () =>
      inTx(db, async () => {
        await utcSession();
        const w = await world(db);
        await zoneSet(db, w.admin, w.A.entity, NEW_YORK);

        const gift = await paidGift(db, w.A, NEW_YEAR_0300_UTC);
        expect((await approve(db, w.admin, gift.staged)).ok).toBe(true);

        await expect(readersOf(db, gift, w.finance, 2026)).resolves.toEqual(
          everywhere(DEC_31, "{2026}"),
        );
      }));

    it("a payment at 2027-01-01T07:30Z to a Los Angeles issuer, in a UTC session, files under 2026 everywhere, and the staff date filters and sort place it on 2026-12-31", () =>
      inTx(db, async () => {
        await utcSession();
        const w = await world(db);
        await zoneSet(db, w.admin, w.A.entity, LA);

        const payer = await signedInDonor(db, w.A);
        const lastEve = await paidGift(db, w.A, NEW_YEAR_EVE_LA, payer);
        const firstDay = await paidGift(db, w.A, NEW_YEAR_LA, payer);

        for (const gift of [lastEve, firstDay]) {
          expect((await approve(db, w.admin, gift.staged)).ok).toBe(true);
        }

        const readers = await readersOf(db, lastEve, w.finance, 2026);
        expect(readers).toMatchObject({
          stored: {
            donation: DEC_31,
            staged: DEC_31,
            posted: DEC_31,
            receipt: DEC_31,
          },
          staffRow: [{ gift_date: DEC_31 }],
          staffFiltered: [{ gift_date: DEC_31 }],
          portal: [{ donation: DEC_31, lines: `{${DEC_31}}` }],
          apiDonations: [{ gift_date: DEC_31 }],
          years: [{ years: "{2026,2027}" }],
          statement: [{ dates: `{${DEC_31}}` }],
        });
        expect(
          (await readersOf(db, firstDay, w.finance, 2027)).statement,
        ).toEqual([{ dates: `{${JAN_1}}` }]);

        const ids = [lastEve.donation, firstDay.donation];

        const listed = async (source: string, bound: string) =>
          rowsOf(
            await asCaller(
              db,
              w.finance,
              `SELECT gift_date::text AS gift_date FROM ${source}
                WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND ${bound}
                ORDER BY gift_date DESC, id`,
              [w.A.tenant, ids],
            ),
          );

        for (const source of [
          "public.donations",
          "public.staff_filtered_contributions(NULL::uuid[], NULL::uuid[], NULL::text[])",
        ]) {
          await expect(
            listed(source, "gift_date <= '2026-12-31'"),
          ).resolves.toEqual([{ gift_date: DEC_31 }]);
          await expect(
            listed(source, "gift_date >= '2027-01-01'"),
          ).resolves.toEqual([{ gift_date: JAN_1 }]);
          await expect(listed(source, "true")).resolves.toEqual([
            { gift_date: JAN_1 },
            { gift_date: DEC_31 },
          ]);
        }
      }));

    it("on upgrade, dates a waiting gift when its issuer already has a zone and keeps that date through posting", () =>
      inTx(db, async () => {
        await unwindGiftDateAtPayment(db);
        const w = await world(db);
        await zoneSet(db, w.admin, w.A.entity, LA);
        const gift = await paidGift(db, w.A, NEW_YEAR_EVE_LA);
        await expect(storedDates(db, gift.donation)).resolves.toMatchObject({
          donation: JAN_1,
          staged: null,
        });

        await reapplyGiftDateAtPayment(db);
        await expect(storedDates(db, gift.donation)).resolves.toMatchObject({
          donation: DEC_31,
          staged: DEC_31,
        });

        const approval = await approve(db, w.admin, gift.staged);
        expect(approval.ok, approval.message).toBe(true);
        await expect(readersOf(db, gift, w.finance, 2026)).resolves.toEqual(
          everywhere(DEC_31, "{2026}"),
        );
      }));

    it("on upgrade, recovers payment time even when the issuer still needs a zone", () =>
      inTx(db, async () => {
        await unwindGiftDateAtPayment(db);
        const w = await world(db);
        await clearZoneAsFixtureOwner(db, w.A.entity);
        const gift = await paidGift(db, w.A, NEW_YEAR_EVE_LA);

        await role(db, null);
        await reapplyGiftDateAtPayment(db);
        await expect(storedDates(db, gift.donation)).resolves.toMatchObject({
          donation: JAN_1,
          staged: null,
        });
        await expect(approve(db, w.admin, gift.staged)).resolves.toMatchObject({
          ok: false,
          message: "staged_gift_issuer_tax_time_zone_missing",
        });

        await zoneSet(db, w.admin, w.A.entity, LA);
        await expect(storedDates(db, gift.donation)).resolves.toMatchObject({
          donation: DEC_31,
          staged: DEC_31,
        });
      }));

    it("a gift that waited for its issuer's zone has its header dated when the zone is set, then reads one date everywhere", () =>
      inTx(db, async () => {
        await utcSession();
        const w = await world(db);
        await clearZoneAsFixtureOwner(db, w.A.entity);

        const gift = await paidGift(db, w.A, NEW_YEAR_EVE_LA);
        const waiting = await storedDates(db, gift.donation);
        expect(waiting).toMatchObject({ staged: null, posted: null });
        expect(waiting.donation).toBe(JAN_1);
        await expect(donorStagedGift(db, gift)).resolves.toEqual([
          { staged: { status: "needs_review", gift_date: null } },
        ]);

        await zoneSet(db, w.admin, w.A.entity, LA);
        await expect(storedDates(db, gift.donation)).resolves.toMatchObject({
          donation: DEC_31,
          staged: DEC_31,
        });
        await expect(donorStagedGift(db, gift)).resolves.toEqual([
          { staged: { status: "needs_review", gift_date: DEC_31 } },
        ]);

        expect((await approve(db, w.admin, gift.staged)).ok).toBe(true);
        await expect(readersOf(db, gift, w.finance, 2026)).resolves.toEqual(
          everywhere(DEC_31, "{2026}"),
        );
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-01 review thread A: once resolved, a line-based gift's header date is sealed (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in FR-01 seal test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function asRole(name: string, sql: string, params: unknown[]) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, name);
      const r = await attempt(db, sql, params);
      await role(db, null);

      return r;
    }

    const asOwner = async (sql: string, params: unknown[]) => {
      await role(db, null);

      return await attempt(db, sql, params);
    };

    const redate = "UPDATE public.donations SET gift_date = $2 WHERE id = $1";

    it("refuses every later change of a resolved gift's header date: the service role, tenant_guard and staff have no right to it, and the owner role is refused by the seal, on a waiting, a dated and a posted gift", () =>
      inTx(db, async () => {
        const w = await world(db);
        await zoneSet(db, w.admin, w.A.entity, LA);
        const posted = await paidGift(db, w.A, NEW_YEAR_EVE_LA);
        expect((await approve(db, w.admin, posted.staged)).ok).toBe(true);
        const dated = await paidGift(db, w.A, NEW_YEAR_EVE_LA);

        for (const gift of [posted, dated]) {
          for (const date of ["2026-01-01", JAN_1, "2026-12-22"]) {
            await expect(
              asRole("service_role", redate, [gift.donation, date]),
            ).resolves.toMatchObject(NO_RIGHT);
            await expect(
              asRole("tenant_guard", redate, [gift.donation, date]),
            ).resolves.toMatchObject(NO_RIGHT);
            await expect(
              asCaller(db, w.finance, redate, [gift.donation, date]),
            ).resolves.toMatchObject(NO_RIGHT);
            const owner = await asOwner(redate, [gift.donation, date]);
            expect(owner).toMatchObject(SEALED);
            expect(owner.message).toContain("donation_gift_date_sealed");
          }

          const ordinary = await asOwner(
            "UPDATE public.donations SET notes = 'kept', gift_date = gift_date WHERE id = $1",
            [gift.donation],
          );

          expect(ordinary.ok, ordinary.message).toBe(true);
          await expect(storedDates(db, gift.donation)).resolves.toMatchObject({
            donation: DEC_31,
            staged: DEC_31,
          });
        }

        await expect(storedDates(db, posted.donation)).resolves.toEqual({
          donation: DEC_31,
          staged: DEC_31,
          posted: DEC_31,
          receipt: DEC_31,
        });
      }));

    it("a later change of the issuer's zone changes no resolved header date, staged date or posted date", () =>
      inTx(db, async () => {
        const w = await world(db);
        await zoneSet(db, w.admin, w.A.entity, LA);
        const posted = await paidGift(db, w.A, NEW_YEAR_EVE_LA);
        expect((await approve(db, w.admin, posted.staged)).ok).toBe(true);
        const dated = await paidGift(db, w.A, NEW_YEAR_EVE_LA);

        await zoneSet(db, w.admin, w.A.entity, KIRITIMATI);

        await expect(storedDates(db, posted.donation)).resolves.toEqual({
          donation: DEC_31,
          staged: DEC_31,
          posted: DEC_31,
          receipt: DEC_31,
        });
        await expect(storedDates(db, dated.donation)).resolves.toMatchObject({
          donation: DEC_31,
          staged: DEC_31,
          posted: null,
        });
      }));

    it("leaves a legacy row's date, and a line-based intake's date before its gift is dated, as editable as before", () =>
      inTx(db, async () => {
        const w = await world(db);
        await clearZoneAsFixtureOwner(db, w.A.entity);

        await role(db, null);

        const legacy = readText(
          readRow(
            (
              await db.query(
                "INSERT INTO public.donations (tenant_id, amount, currency, status) VALUES ($1, 500, 'usd', 'completed') RETURNING id::text AS id",
                [w.A.tenant],
              )
            ).rows[0],
          ).id,
        );

        const unpaid = (
          await giftIntake(db, w.A, { lines: [{ amount: 2500 }] })
        ).donationId;

        const waiting = await paidGift(db, w.A, NEW_YEAR_EVE_LA);

        for (const donation of [legacy, unpaid, waiting.donation]) {
          await expect(
            asRole("service_role", redate, [donation, "2025-02-03"]),
          ).resolves.toMatchObject(NO_RIGHT);
          const owner = await asOwner(redate, [donation, "2025-02-03"]);
          expect(owner.ok, owner.message).toBe(true);
          await expect(storedDates(db, donation)).resolves.toMatchObject({
            donation: "2025-02-03",
          });
        }

        await zoneSet(db, w.admin, w.A.entity, LA);
        await expect(storedDates(db, waiting.donation)).resolves.toMatchObject({
          donation: DEC_31,
          staged: DEC_31,
        });
        await expect(storedDates(db, legacy)).resolves.toMatchObject({
          donation: "2025-02-03",
        });
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-01 review thread A: an imported gift keeps the date its file gives, with no intake row to write or seal",
  () => {
    const { db, fresh, importFile } = setupPostingSuite();

    it("posts an imported gift dated by its file, writes no intake or staged gift, and a later zone change leaves it as posted", async () => {
      const { w, targets } = await fresh();
      const viewer = await donorViewer(db, w.A);

      const sealed = await importFile(w.A.admin, "legacy_crm", [
        giftRow("legacy_crm", "fr01-1", targets, {
          donor: viewer.donor,
          date: PAST_DEC_31,
        }),
      ]);

      const postedOf = async () => {
        await db.query("RESET ROLE");

        return readRows(
          (
            await db.query(
              `SELECT gift_date::text AS gift_date, donation_id, staged_gift_id
                 FROM public.posted_gifts
                WHERE tenant_id = $1 AND import_batch_id = $2`,
              [w.A.tenant, sealed.batchId],
            )
          ).rows,
        );
      };

      const asPosted = [
        { gift_date: PAST_DEC_31, donation_id: null, staged_gift_id: null },
      ];

      await expect(postedOf()).resolves.toEqual(asPosted);

      await db.query(
        "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
        [w.A.entity, KIRITIMATI],
      );
      await expect(postedOf()).resolves.toEqual(asPosted);
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-01 review thread A: dating a waiting gift's header when its zone is set locks the intake before the gift, as every money command does, so the two orders never deadlock (real stack, two sessions)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture | undefined;
    let admin: Staff;
    let finance: Staff;

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in FR-01 lock order test");
      });
      await db.connect();
      fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [fx.A.entity],
      );
      admin = await staff(db, fx.A, "admin");
      finance = await staff(db, fx.A, "finance");
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.query("ROLLBACK").catch(() => undefined);

      if (fx) {
        await removeTwoTenants(db, fx);
      }

      await db.end();
    });

    async function committedWaitingGift(side: Side) {
      await clearZoneAsFixtureOwner(db, side.entity);
      await db.query("BEGIN");

      try {
        const gift = await paidGift(db, side, NEW_YEAR_EVE_LA);
        await db.query("COMMIT");

        return gift;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function twoSessions(fn: (a: Client, z: Client) => Promise<void>) {
      const a = new Client({ connectionString: ADMIN_URL });
      const z = new Client({ connectionString: ADMIN_URL });

      try {
        await Promise.all([a.connect(), z.connect()]);
        await fn(a, z);
      } finally {
        await Promise.allSettled([a.end(), z.end()]);
      }
    }

    function zoneSetIn(client: Client, entity: string) {
      const [sql, params] = zoneSetSql(admin, entity, LA);

      return asCaller(client, admin, sql, [...params]);
    }

    it("a command holding the gift's intake first: the zone set waits for it, the command still takes the gift and answers its own refusal, and the zone set then dates the gift and its header", () =>
      twoSessions(async (a, z) => {
        const side = fx?.A;

        if (!side) {
          throw new Error("Expected the committed fixture");
        }

        const gift = await committedWaitingGift(side);

        await a.query("BEGIN");
        await a.query(
          "SELECT 1 FROM public.donations WHERE id = $1 FOR NO KEY UPDATE",
          [gift.donation],
        );

        const zoner = await pidOf(z);
        await z.query("BEGIN");
        const zoning = zoneSetIn(z, side.entity);
        await expect(blockedBy(db, zoner)).resolves.toBe(true);

        const approval = await approve(a, finance, gift.staged);
        expect(approval).toMatchObject(SEALED);
        expect(approval.message).toContain(
          "staged_gift_issuer_tax_time_zone_missing",
        );
        await a.query("ROLLBACK");

        const zoned = await zoning;
        expect(zoned.ok, zoned.message).toBe(true);
        await z.query("COMMIT");

        await expect(storedDates(db, gift.donation)).resolves.toMatchObject({
          donation: DEC_31,
          staged: DEC_31,
          posted: null,
        });
      }));

    it("the zone set first: posting waits for it, then posts the gift on the date the zone set gave it and its header", () =>
      twoSessions(async (a, z) => {
        const side = fx?.A;

        if (!side) {
          throw new Error("Expected the committed fixture");
        }

        const gift = await committedWaitingGift(side);

        await z.query("BEGIN");
        const zoned = await zoneSetIn(z, side.entity);
        expect(zoned.ok, zoned.message).toBe(true);

        const approver = await pidOf(a);
        await a.query("BEGIN");
        const approval = approve(a, finance, gift.staged);
        await expect(blockedBy(db, approver)).resolves.toBe(true);
        await z.query("COMMIT");

        const posted = await approval;
        expect(posted.ok, posted.message).toBe(true);
        await a.query("COMMIT");

        await expect(storedDates(db, gift.donation)).resolves.toEqual({
          donation: DEC_31,
          staged: DEC_31,
          posted: DEC_31,
          receipt: DEC_31,
        });
      }));
  },
);
