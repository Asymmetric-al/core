import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import {
  missionaryOverPg,
  postgrestOverPg,
} from "../issue-2671/postgrest-over-pg";
import { readRowId } from "../../../fixtures/pg-results";
import { defined } from "../../../../packages/api/tests/fixtures/defined";
import { partnerGiftsGET } from "../../../../packages/api/src/missionary-portal";
import { PartnerGift } from "../../../../packages/database/partner-gift";
import { postingKit } from "./donor-giving-posting-harness";
import { readRow, readRows, readText } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  feeFund,
  inTx,
  person,
  role,
} from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FILE = defined(
  readdirSync("supabase/migrations").find((name) =>
    /^\d+_al2671_partner_gifts\.sql$/.test(name),
  ),
);

type Worker = Omit<Staff, "user"> & {
  user: string;
  worker: string;
  side: Side;
};

describe.skipIf(!ADMIN_URL)(
  "one partner's gifts to one missionary, from a posted gift to the Giving tab (real stack)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);

    beforeAll(() => db.connect());

    afterAll(async () => {
      vi.unstubAllGlobals();
      await endClean(db);
    });

    async function missionaryIn(side: Side): Promise<Worker> {
      const someone = await person(db, side, { link: true, worker: true });
      await role(db, null);

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
             VALUES ($1, $2, 'missionary', true) RETURNING id`,
            [someone.user, side.tenant],
          )
        ).rows[0],
      );

      return {
        user: readText(someone.user),
        tenant: side.tenant,
        assignment,
        worker: readText(someone.worker),
        side,
      };
    }

    async function partnerOf(owner: Worker, named = true) {
      const giver = await kit.giver(owner.side);
      await role(db, null);
      await db.query(
        `UPDATE public.donors SET ministry_assignment_id = $2, giving_preferences = $3 WHERE id = $1`,
        [
          giver.id,
          owner.worker,
          JSON.stringify({ defaultAnonymousToRecipient: !named }),
        ],
      );

      return giver;
    }

    async function ask(who: Worker, donor: string) {
      const bearer = `partner-gifts-${randomUUID()}`;
      missionaryOverPg(
        who,
        postgrestOverPg({ db, caller: who, maxRows: 1000 }),
        bearer,
      );

      const response = await partnerGiftsGET(
        new NextRequest(
          `http://missionary.test/api/missionary/donors/${donor}/gifts`,
          {
            headers: {
              authorization: `Bearer ${bearer}`,
              "x-asym-role-class": "missionary",
              "x-asym-tenant": who.tenant,
              "x-asym-assignment": who.assignment,
            },
          },
        ),
        { params: Promise.resolve({ donorId: donor }) },
      );

      return { status: response.status, body: await response.text() };
    }

    async function giftsOf(who: Worker, donor: string) {
      const { status, body } = await ask(who, donor);
      expect(status, body).toBe(200);

      return z
        .strictObject({ gifts: z.array(PartnerGift) })
        .parse(JSON.parse(body)).gifts;
    }

    const cents = async (who: Worker, donor: string) =>
      (await giftsOf(who, donor)).map((gift) => gift.amount_cents);

    async function world() {
      const w = await kit.world();
      await kit.directCorrections(w.admin);

      return {
        ...w,
        owner: await missionaryIn(w.A),
        other: await missionaryIn(w.A),
        abroad: await missionaryIn(w.B),
      };
    }

    async function olderGift(
      side: Side,
      donor: string,
      worker: string,
      over: {
        amount: number;
        refunded?: number;
        status?: string;
        currency?: string;
        id?: string;
      },
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.donations
               (tenant_id, donor_id, missionary_id, amount, refund_amount, status, currency, id,
                intake_format, gift_date, is_recurring)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'legacy_header', '2025-04-01', true) RETURNING id`,
            [
              side.tenant,
              donor,
              worker,
              over.amount,
              over.refunded ?? 0,
              over.status ?? "completed",
              over.currency ?? "usd",
              over.id ?? randomUUID(),
            ],
          )
        ).rows[0],
      );
    }

    it("shows a gift once it is posted, then what is left after each refund, and drops it when nothing is left", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await partnerOf(owner);

        const lines: Line[] = [
          { amount: 6000, missionary: owner.worker },
          { amount: 100, fund: await feeFund(db, A), fee: true },
        ];

        const staged = await kit.stage(A, admin, { giver, lines });
        await expect(giftsOf(owner, giver.id)).resolves.toEqual([]);

        const posted = (await kit.approve(staged)).posted_gift_id;

        const { rows } = await db.query(
          "SELECT gift_date::text AS day FROM public.posted_gifts WHERE id = $1",
          [posted],
        );

        await expect(giftsOf(owner, giver.id)).resolves.toEqual([
          {
            gift_id: posted,
            gift_date: readText(readRow(rows[0]).day),
            currency: "usd",
            amount_cents: 6000,
            is_recurring: false,
          },
        ]);

        await kit.event(staged, "refund", "succeeded", 2000);
        const [left] = await cents(owner, giver.id);
        expect(left).toBeGreaterThanOrEqual(4000);
        expect(left).toBeLessThan(4100);

        await kit.event(staged, "refund", "succeeded", 4100);
        await expect(giftsOf(owner, giver.id)).resolves.toEqual([]);
      }));

    it("an anonymous gift changes nothing in the answer, and a correction of who may be named moves it in and out", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await partnerOf(owner);
        const lines: Line[] = [{ amount: 5000, missionary: owner.worker }];
        const nobody = await ask(owner, giver.id);

        const hidden = await kit.approve(
          await kit.stage(A, admin, { giver, lines, anonymous: true }),
        );

        await expect(ask(owner, giver.id)).resolves.toEqual(nobody);

        await kit.correct(
          admin,
          hidden.posted_gift_id,
          "anonymity_correction",
          { anonymous: false },
        );
        await expect(cents(owner, giver.id)).resolves.toEqual([5000]);

        await kit.correct(
          admin,
          hidden.posted_gift_id,
          "anonymity_correction",
          { anonymous: true },
        );
        await expect(ask(owner, giver.id)).resolves.toEqual(nobody);
      }));

    it("gives only this missionary's share, and older gifts beside posted ones", () =>
      inTx(db, async () => {
        const { A, admin, owner, other } = await world();
        const giver = await partnerOf(owner);

        await kit.approve(
          await kit.stage(A, admin, {
            giver,
            lines: [
              { amount: 3000, missionary: owner.worker },
              { amount: 7000, missionary: other.worker },
              { amount: 900 },
            ],
          }),
        );
        await olderGift(A, giver.id, owner.worker, {
          amount: 2500,
          refunded: 500,
        });
        await olderGift(A, giver.id, owner.worker, {
          amount: 1100,
          refunded: 1100,
        });
        await olderGift(A, giver.id, owner.worker, {
          amount: 1200,
          status: "failed",
        });
        await olderGift(A, giver.id, other.worker, { amount: 1300 });

        await expect(
          giftsOf(owner, giver.id).then((gifts) =>
            gifts.map((gift) => [gift.amount_cents, gift.is_recurring]),
          ),
        ).resolves.toEqual([
          [3000, false],
          [2000, true],
        ]);
      }));

    it("keeps a gift's own currency, whether it is monthly, and any id the database can hold", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await partnerOf(owner);
        const seeded = `81000000-0000-0000-0001-${randomUUID().slice(-12)}`;
        const lines: Line[] = [{ amount: 4000, missionary: owner.worker }];
        const monthly = await kit.stage(A, admin, { giver, lines });
        await role(db, null);
        await db.query(
          "UPDATE public.donations SET is_recurring = true WHERE id = $1",
          [monthly.donation],
        );
        await kit.approve(monthly);
        await olderGift(A, giver.id, owner.worker, {
          amount: 3300,
          currency: "eur",
          id: seeded,
        });

        await expect(
          giftsOf(owner, giver.id).then((gifts) =>
            gifts.map((gift) => [
              gift.amount_cents,
              gift.currency,
              gift.is_recurring,
              gift.gift_id === seeded,
            ]),
          ),
        ).resolves.toEqual([
          [4000, "usd", true, false],
          [3300, "eur", true, true],
        ]);
      }));

    it("reads older gifts by the rules of the workspace's own reader, and only this partner's, newest first", () =>
      inTx(db, async () => {
        const { A, owner, other } = await world();
        const giver = await partnerOf(owner);
        const neighbour = await partnerOf(owner);

        const older = (donor: string, worker: string, amount: number) =>
          olderGift(A, donor, worker, { amount });

        async function adjusted(gift: string, values: z.core.util.JSONType) {
          await db.query(
            `INSERT INTO public.contribution_adjustments
               (tenant_id, donation_id, adjustment_type, effective_values, reason, source_surface, status)
             VALUES ($1, $2, 'correction', $3, 'fixture', 'api', 'applied')`,
            [A.tenant, gift, JSON.stringify(values)],
          );
        }

        await older(giver.id, owner.worker, 1000);
        await adjusted(await older(giver.id, owner.worker, 1200), {
          amountCents: 900,
        });
        await adjusted(await older(giver.id, owner.worker, 1300), {
          missionaryId: other.worker,
        });
        await adjusted(await older(giver.id, other.worker, 1400), {
          missionaryId: owner.worker,
        });
        await adjusted(await older(giver.id, owner.worker, 1500), {
          designationLines: [
            { missionaryId: owner.worker, amountCents: 500 },
            { missionaryId: other.worker, amountCents: 1000 },
          ],
        });

        const own = await asCaller(
          db,
          owner,
          `SELECT id AS gift_id, amount - COALESCE(refund_amount, 0) AS cents
             FROM public.missionary_own_legacy_gifts()
            WHERE donor_id = $1 AND status = 'completed'
              AND amount > COALESCE(refund_amount, 0)`,
          [giver.id],
        );

        const listed = new Map(
          (await giftsOf(owner, giver.id)).map((gift) => [
            gift.gift_id,
            gift.amount_cents,
          ]),
        );

        expect(listed).toEqual(
          new Map(
            readRows(own.rows).map((row) => [
              readText(row.gift_id),
              Number(row.cents),
            ]),
          ),
        );
        expect([...listed.values()].toSorted((a, b) => a - b)).toEqual([
          500, 900, 1000,
        ]);

        await db.query(
          `INSERT INTO public.donations
             (tenant_id, donor_id, missionary_id, amount, currency, status, intake_format, gift_date)
           SELECT $1, CASE WHEN n <= 300 THEN $2::uuid ELSE $3::uuid END, $4, 100, 'usd', 'completed',
                  'legacy_header', DATE '2020-01-01' + n
             FROM pg_catalog.generate_series(1, 400) AS n`,
          [A.tenant, giver.id, neighbour.id, owner.worker],
        );
        await db.query("SET LOCAL track_functions = 'all'");

        const readings = async () =>
          Number(
            readRow(
              (
                await db.query(
                  `SELECT COALESCE(pg_catalog.sum(calls), 0) AS calls
                     FROM pg_catalog.pg_stat_xact_user_functions
                    WHERE schemaname = 'private' AND funcname = 'legacy_gift_worker_view'`,
                )
              ).rows[0],
            ).calls,
          );

        const before = await readings();
        const newest = await giftsOf(owner, giver.id);
        expect(newest).toHaveLength(250);
        expect(newest.at(-1)?.gift_date).toBe("2020-02-24");
        await role(db, null);
        const taken = (await readings()) - before;
        expect(taken).toBeGreaterThan(0);
        expect(taken).toBeLessThanOrEqual(260);
      }));

    it("answers an anonymous, restricted, foreign or unknown partner as one without gifts, and follows the gift's own choice over the setting and the list the partner is on", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB, owner, other, abroad } = await world();
        const to = (who: Worker) => [{ amount: 5000, missionary: who.worker }];
        const anonymous = await partnerOf(owner, false);
        const switchedOff = await partnerOf(owner, false);
        const restricted = await partnerOf(owner);
        const theirs = await partnerOf(other);
        const foreign = await partnerOf(abroad);

        for (const giver of [anonymous, switchedOff, restricted, theirs]) {
          await kit.approve(
            await kit.stage(A, admin, {
              giver,
              lines: to(owner),
              anonymous: giver === anonymous,
            }),
          );
        }

        await kit.approve(
          await kit.stage(B, adminB, { giver: foreign, lines: to(abroad) }),
        );
        await role(db, null);
        await db.query(
          `UPDATE public.parties
              SET security_level = 'restricted', security_level_source = 'manual',
                  public_alias = 'A partner in the field'
            WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
          [restricted.id],
        );

        const nothing = { status: 200, body: JSON.stringify({ gifts: [] }) };

        for (const id of [
          anonymous.id,
          restricted.id,
          foreign.id,
          randomUUID(),
        ]) {
          await expect(ask(owner, id)).resolves.toEqual(nothing);
        }

        for (const id of [switchedOff.id, theirs.id]) {
          await expect(cents(owner, id)).resolves.toEqual([5000]);
        }

        await expect(ask(other, theirs.id)).resolves.toEqual(nothing);
        await expect(cents(abroad, foreign.id)).resolves.toEqual([5000]);
      }));

    it("lists the newest 250 of a partner's gifts, posted and older together", () =>
      inTx(db, async () => {
        const { A, owner } = await world();
        const giver = await partnerOf(owner);
        await olderGift(A, giver.id, owner.worker, { amount: 700 });
        await role(db, null);
        await db.query(
          `WITH gift AS (
             INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
               amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode,is_anonymous)
             SELECT $1,gen_random_uuid()::text,'manual',$2,$3,1000+n,'usd',DATE '2025-12-01'+n,
               'issuer_tax_id_missing','issuer_tax_id_missing','human',false
               FROM pg_catalog.generate_series(1,260) AS n
             RETURNING id,amount)
           INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,missionary_id,amount)
           SELECT $1,gift.id,$3,'usd',1,$4,gift.amount FROM gift`,
          [A.tenant, giver.id, A.entity, owner.worker],
        );

        const all = await cents(owner, giver.id);
        expect(all).toHaveLength(250);
        expect(all[0]).toBe(1260);
        expect(all.at(-1)).toBe(1011);
      }));

    it("refuses staff, keeps the new function to signed-in callers, and the down file removes it", () =>
      inTx(db, async () => {
        const { admin } = await world();

        await expect(
          asCaller(
            db,
            admin,
            "SELECT * FROM public.missionary_partner_gifts($1)",
            [randomUUID()],
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });

        await role(db, null);

        async function catalog() {
          const { rows } = await db.query(
            `SELECT pg_catalog.pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
                    p.provolatile AS volatility, p.proconfig AS config, p.proacl::text AS acl
               FROM pg_catalog.pg_proc AS p
              WHERE p.oid = pg_catalog.to_regprocedure('public.missionary_partner_gifts(uuid)')`,
          );

          return readRows(rows);
        }

        async function committed() {
          const check = defined(
            /-- Check begins\n([\s\S]+?)-- Check ends/.exec(
              readFileSync(`supabase/migrations/${FILE}`, "utf-8"),
            )?.[1],
          ).replaceAll(/^-- ?/gm, "");

          return readRows((await db.query(check)).rows);
        }

        await expect(catalog()).resolves.toEqual([
          {
            owner: "postgres",
            definer: true,
            volatility: "s",
            config: ['search_path=""'],
            acl: "{postgres=X/postgres,authenticated=X/postgres}",
          },
        ]);
        await expect(committed()).resolves.toEqual([{ committed: true }]);

        await db.query(
          readFileSync(`supabase/migrations/rollback_${FILE}`, "utf-8")
            .replace("\nBEGIN;\n", "\n")
            .replace("\nCOMMIT;\n", "\n"),
        );
        await expect(catalog()).resolves.toEqual([]);
        await expect(committed()).resolves.toEqual([{ committed: false }]);
      }));
  },
);
