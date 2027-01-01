import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import {
  missionaryOverPg,
  postgrestOverPg,
} from "../issue-2671/postgrest-over-pg";
import { givingLastYear } from "../../../fixtures/missionary-metrics";
import { readRowId } from "../../../fixtures/pg-results";
import { defined } from "../../../../packages/api/tests/fixtures/defined";
import { GET as metricsGET } from "../../../../packages/api/src/missionaries/metrics";
import { GET as homeGET } from "../../../../packages/api/src/missionary-portal";
import { GET as donorsGET } from "../../../../packages/api/src/missionary-portal/donors";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  giftIntake,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readPostedLines,
  readRow,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const migration = (name: string) =>
  defined(
    readdirSync("supabase/migrations").find((file) =>
      new RegExp(`^\\d+_al2671_${name}\\.sql$`).test(file),
    ),
  );

const OWNER_ONLY = "{postgres=X/postgres}";
const SIGNED_IN = "{postgres=X/postgres,authenticated=X/postgres}";

const ASK = "SELECT donor_id FROM public.missionary_partners_with_gifts($1)";
const RECENT = "SELECT * FROM public.missionary_recent_gifts()";
const NAMES = "SELECT * FROM public.missionary_named_partners($1)";
const SUMMARY = "SELECT public.missionary_giving_summary($1, $2)";

const WHOLE_LEDGER = `
  WITH gift AS (
    SELECT h.posted_gift_id, h.gift_date, h.currency,
           CASE WHEN bool_and(NOT h.is_anonymous) THEN (array_agg(h.donor_id))[1] END AS donor_id,
           sum(GREATEST(0, h.effective_amount_cents))::bigint AS amount_cents,
           bool_or(h.is_recurring) AS is_recurring
      FROM public.missionary_posted_gift_history() AS h
     GROUP BY 1, 2, 3
  )
  SELECT g.posted_gift_id, p.id AS donor_id, g.gift_date, g.currency,
         g.amount_cents, g.is_recurring
    FROM gift AS g
    LEFT JOIN public.missionary_own_partners() AS p
      ON p.id = g.donor_id AND p.named_to_worker AND NOT p.donor_is_restricted_party
   WHERE g.amount_cents > 0
   ORDER BY g.gift_date DESC, g.posted_gift_id DESC
   LIMIT 250`;

const FIRST = 400;
const LAST = 10;

const partnersSchema = z.object({
  donors: z.array(
    z.looseObject({
      name: z.string(),
      last_gift_date: z.string().nullable(),
      joined_date: z.string(),
      has_gift_history: z.boolean().nullable(),
      is_anonymous: z.boolean(),
    }),
  ),
});

const homeSchema = z.object({
  portal: z.object({
    recentGifts: z.array(
      z.object({
        donorId: z.string().nullable(),
        amountCents: z.number(),
        type: z.string(),
      }),
    ),
    donorRelationships: z.array(
      z.looseObject({ id: z.string(), displayName: z.string() }),
    ),
  }),
});

const givingSchema = z.object({
  donations: z.array(
    z.looseObject({
      amount: z.number(),
      currency: z.string().nullable(),
      donation_type: z.string(),
      gift_date: z.string(),
      donor_id: z.string().nullish(),
      status: z.string(),
    }),
  ),
  currency: z.string().nullable(),
  lastYear: z.unknown().optional(),
});

type Giving = z.infer<typeof givingSchema>;

function perDay({ donations, currency }: Giving) {
  const days = new Map<string, number>();

  for (const gift of donations) {
    if (gift.status === "completed") {
      const day = [gift.gift_date, gift.donation_type, gift.currency].join(" ");
      days.set(day, (days.get(day) ?? 0) + gift.amount);
    }
  }

  return { days, currency };
}

type Worker = Omit<Staff, "user"> & {
  user: string;
  worker: string;
  side: Side;
};

type Line = { fund?: string; worker?: string; amount: number };

type Change = {
  action: "imported_void" | "anonymity_correction" | "fund_correction";
  anonymous?: boolean;
  line?: string;
  from?: string;
  fund?: string;
};

const committedCheck = (file: string) =>
  (
    /-- Check begins\n([\s\S]+?)-- Check ends/.exec(
      readFileSync(`supabase/migrations/${file}`, "utf-8"),
    )?.[1] ?? ""
  ).replaceAll(/^-- ?/gm, "");

describe.skipIf(!ADMIN_URL)(
  "which partners have given to a missionary (real stack)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function missionaryIn(side: Side): Promise<Worker> {
      const someone = await person(db, side, { link: true, worker: true });
      await role(db, null);
      await db.query(
        `INSERT INTO public.profiles (id, user_id, tenant_id, email, first_name, last_name)
         VALUES ($1, $1, $2, $3, 'Field', 'Worker') ON CONFLICT DO NOTHING`,
        [someone.user, side.tenant, someone.email],
      );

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

    async function partnerOf(owner: Worker, name: string, named = true) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.donors
               (tenant_id, party_id, name, email, ministry_assignment_id, giving_preferences)
             VALUES ($1, public.donor_party_for_insert($1, NULL, $2, NULL), $2, $3, $4, $5)
             RETURNING id`,
            [
              owner.tenant,
              name,
              `${randomUUID()}@partners-with-gifts.test`,
              owner.worker,
              JSON.stringify({ defaultAnonymousToRecipient: !named }),
            ],
          )
        ).rows[0],
      );
    }

    async function fundOf(owner: Worker) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
             VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [
              owner.tenant,
              owner.side.entity,
              `Fund ${randomUUID()}`,
              owner.worker,
            ],
          )
        ).rows[0],
      );
    }

    async function post(
      side: Side,
      donor: string,
      lines: Line[],
      {
        day = LAST,
        anonymous = false,
        donation = null,
      }: { day?: number; anonymous?: boolean; donation?: string | null } = {},
    ) {
      const id = randomUUID();
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,
           posted_by_mode,is_anonymous,donation_id)
         VALUES($1,$2,$1::uuid::text,'manual',$3,$4,$5,'usd',current_date-$6::int,
           'issuer_tax_id_missing','issuer_tax_id_missing','human',$7,$8)`,
        [
          id,
          side.tenant,
          donor,
          side.entity,
          lines.reduce((sum, line) => sum + line.amount, 0),
          day,
          anonymous,
          donation,
        ],
      );

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,missionary_id,amount)
         SELECT $1,$2,$3,'usd',a.n,a.fund,a.worker,a.amount
           FROM jsonb_to_recordset($4::jsonb) AS a(n integer,fund uuid,worker uuid,amount bigint)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          side.entity,
          JSON.stringify(
            lines.map((line, index) => ({
              n: index + 1,
              fund: line.worker ? null : (line.fund ?? side.fund),
              worker: line.worker ?? null,
              amount: line.amount,
            })),
          ),
        ],
      );

      return {
        id,
        lines: readPostedLines(rows)
          .sort((a, b) => a.line_number - b.line_number)
          .map((row) => row.id),
      };
    }

    async function refund(
      side: Side,
      gift: { id: string; lines: string[] },
      cents: number,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key)
         VALUES($1,$2,$3,$4,'usd','refund_reversal',$5,gen_random_uuid()::text)`,
        [side.tenant, gift.id, gift.lines[0], side.entity, -cents],
      );
    }

    async function correct(actor: Staff, gift: string, change: Change) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
           command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,is_anonymous,reason,
           actor_user_id,actor_assignment_id)
         SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
           gen_random_uuid(),decode(repeat('04',32),'hex'),$3::text,$4::uuid,$5::uuid,$6::uuid,$7::boolean,
           'Partners with gifts test fixture',$8::uuid,$9::uuid
           FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
        [
          actor.tenant,
          gift,
          change.action,
          change.line ?? null,
          change.from ?? null,
          change.fund ?? null,
          change.anonymous ?? null,
          actor.user,
          actor.assignment,
        ],
      );
    }

    async function ask(who: Worker, ids: string[]) {
      const answer = await asCaller(db, who, ASK, [ids]);
      expect(answer.ok, answer.message).toBe(true);

      return answer.rows.map((row) => readText(row.donor_id)).sort();
    }

    async function answers(
      who: Omit<Staff, "user"> & { user: string },
      sql: string,
      params?: unknown[],
    ) {
      const answer = await asCaller(db, who, sql, params);
      expect(answer.ok, answer.message).toBe(true);

      return answer.rows;
    }

    async function page(owner: Worker, get: typeof donorsGET, path: string) {
      const seen: URL[] = [];
      const bearer = `partners-with-gifts-${randomUUID()}`;
      missionaryOverPg(
        owner,
        postgrestOverPg({ db, caller: owner, maxRows: 1000, seen }),
        bearer,
      );

      const response = await get(
        new NextRequest(`http://missionary.test/api/missionary/${path}`, {
          headers: {
            authorization: `Bearer ${bearer}`,
            "x-asym-role-class": "missionary",
            "x-asym-tenant": owner.tenant,
            "x-asym-assignment": owner.assignment,
          },
        }),
      );

      const text = await response.text();
      expect(response.status, text).toBe(200);

      return {
        body: JSON.parse(text) as unknown,
        reads: seen.map(({ pathname }) => pathname.split("/").at(-1)),
      };
    }

    async function dateOf(ago: number) {
      const { rows } = await db.query(
        "SELECT (current_date - $1::int)::text AS day",
        [ago],
      );

      return readText(readRow(rows[0]).day);
    }

    async function ledger() {
      const { A, B } = await seedTwoTenants(db);
      const owner = await missionaryIn(A);
      const other = await missionaryIn(A);
      const finance = await staff(db, A, "finance");
      const ownFund = await fundOf(owner);
      const otherFund = await fundOf(other);
      const toOwner = [{ worker: owner.worker, amount: 5000 }];

      const gave = await partnerOf(owner, "Gave twice");
      await post(A, gave, toOwner, { day: FIRST });
      await post(A, gave, [{ fund: ownFund, amount: 700 }]);

      const refunded = await partnerOf(owner, "Refunded");
      await refund(A, await post(A, refunded, toOwner), 5000);

      const voided = await partnerOf(owner, "Voided");
      await correct(finance, (await post(A, voided, toOwner)).id, {
        action: "imported_void",
      });

      const unnamed = await partnerOf(owner, "Gave without a name");
      await post(A, unnamed, toOwner, { anonymous: true });

      const nowNamed = await partnerOf(owner, "Named by a correction");
      const revealed = await post(A, nowNamed, toOwner, { anonymous: true });

      await correct(finance, revealed.id, {
        action: "anonymity_correction",
        anonymous: false,
      });
      await refund(A, revealed, 5000);

      const nowUnnamed = await partnerOf(owner, "Unnamed by a correction");
      await correct(finance, (await post(A, nowUnnamed, toOwner)).id, {
        action: "anonymity_correction",
        anonymous: true,
      });

      const movedAway = await partnerOf(owner, "Moved away");
      const left = await post(A, movedAway, [{ fund: ownFund, amount: 900 }]);

      await correct(finance, left.id, {
        action: "fund_correction",
        line: left.lines[0],
        from: ownFund,
        fund: otherFund,
      });

      const movedIn = await partnerOf(owner, "Moved in");

      const arrived = await post(A, movedIn, [
        { fund: otherFund, amount: 800 },
      ]);

      await correct(finance, arrived.id, {
        action: "fund_correction",
        line: arrived.lines[0],
        from: otherFund,
        fund: ownFund,
      });
      await refund(A, arrived, 800);

      const elsewhere = await partnerOf(owner, "Gave to someone else");
      await post(A, elsewhere, [{ worker: other.worker, amount: 1200 }]);
      await post(A, elsewhere, [{ amount: 1300 }]);

      const quiet = await partnerOf(owner, "No gift");

      const restricted = await partnerOf(owner, "Restricted");
      await refund(A, await post(A, restricted, toOwner), 5000);
      await db.query(
        `UPDATE public.parties
            SET security_level = 'restricted',
                security_level_source = 'manual',
                public_alias = 'A partner in the field'
          WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
        [restricted],
      );

      const asksToBeUnnamed = await partnerOf(
        owner,
        "Asks not to be named",
        false,
      );

      await refund(A, await post(A, asksToBeUnnamed, toOwner), 5000);

      const abroad = await missionaryIn(B);
      const foreign = await partnerOf(abroad, "Other organization");
      await post(B, foreign, [{ worker: abroad.worker, amount: 5000 }]);

      return {
        side: A,
        owner,
        other,
        finance,
        abroad,
        foreign,
        ownFund,
        otherFund,
        partners: {
          gave,
          refunded,
          voided,
          unnamed,
          nowNamed,
          nowUnnamed,
          movedAway,
          movedIn,
          elsewhere,
          quiet,
          restricted,
          asksToBeUnnamed,
        },
      };
    }

    it("answers the partners the gift ledger names to the same missionary, refunded and voided gifts included", () =>
      inTx(db, async () => {
        const { owner, other, abroad, foreign, partners } = await ledger();
        const everyone = [...Object.values(partners), foreign, randomUUID()];
        const answer = await ask(owner, everyone);

        expect(answer).toEqual(
          [
            partners.gave,
            partners.refunded,
            partners.voided,
            partners.nowNamed,
            partners.movedIn,
            partners.asksToBeUnnamed,
          ].sort(),
        );

        for (const [who, theirs] of [
          [owner, answer],
          [other, [partners.movedAway, partners.elsewhere]],
          [abroad, [foreign]],
        ] as const) {
          await expect(ask(who, everyone)).resolves.toEqual([...theirs].sort());

          const listed = await asCaller(
            db,
            who,
            `SELECT DISTINCT donor_id FROM public.missionary_posted_effective_lines()
              WHERE donor_id IS NOT NULL`,
          );

          expect(
            listed.rows.map((row) => readText(row.donor_id)).sort(),
          ).toEqual([...theirs].sort());
        }

        await expect(
          ask(owner, [partners.quiet, partners.refunded]),
        ).resolves.toEqual([partners.refunded]);
        await expect(ask(owner, [])).resolves.toEqual([]);
      }));

    it("the Partners page shows the same gift dates and never reads the gift ledger", () =>
      inTx(db, async () => {
        const { owner } = await ledger();

        const { body, reads } = await page(
          owner,
          donorsGET,
          "donors?limit=100",
        );

        const { donors } = partnersSchema.parse(body);

        expect(reads).not.toContain("missionary_posted_effective_lines");
        expect(reads).not.toContain("missionary_posted_gift_history");
        expect(
          reads.filter((read) => read === "missionary_partners_with_gifts"),
        ).toHaveLength(1);

        const first = await dateOf(FIRST);
        const last = await dateOf(LAST);

        const shown = donors
          .filter((donor) => !donor.is_anonymous)
          .map((donor) => [
            donor.name,
            donor.has_gift_history,
            donor.last_gift_date &&
              new Date(donor.last_gift_date).toISOString().slice(0, 10),
            donor.joined_date,
          ]);

        expect(shown).toEqual([
          ["Gave to someone else", false, null, ""],
          ["Gave twice", true, last, first],
          ["Gave without a name", false, null, ""],
          ["Moved away", false, null, ""],
          ["Moved in", true, null, ""],
          ["Named by a correction", true, null, ""],
          ["No gift", false, null, ""],
          ["Refunded", true, null, ""],
          ["Unnamed by a correction", false, null, ""],
          ["Voided", true, null, ""],
        ]);
        expect(
          donors
            .filter((donor) => donor.is_anonymous)
            .map((donor) => [donor.has_gift_history, donor.last_gift_date]),
        ).toEqual([
          [null, null],
          [null, null],
        ]);
      }));

    async function moreGifts(made: Awaited<ReturnType<typeof ledger>>) {
      const { side, owner, other, finance, ownFund, otherFund, partners } =
        made;

      const giver = await partnerOf(owner, "Gives in every way");
      const toOwner = [{ worker: owner.worker, amount: 5000 }];
      await refund(side, await post(side, giver, toOwner), 1500);

      await post(side, giver, [
        { worker: owner.worker, amount: 1000 },
        { worker: other.worker, amount: 2000 },
        { fund: ownFund, amount: 300 },
      ]);

      const arrived = await post(side, giver, [
        { fund: otherFund, amount: 800 },
        { worker: owner.worker, amount: 50 },
      ]);

      await correct(finance, arrived.id, {
        action: "fund_correction",
        line: arrived.lines[0],
        from: otherFund,
        fund: ownFund,
      });

      await post(side, partners.restricted, toOwner);
      await post(side, partners.asksToBeUnnamed, toOwner);

      const secondFund = await fundOf(owner);

      for (const [amount, ...stops] of [
        [440, ownFund, secondFund],
        [450, ownFund, otherFund, ownFund],
      ] as const) {
        const moved = await post(side, giver, [{ fund: ownFund, amount }]);

        for (const [index, fund] of stops.slice(1).entries()) {
          await correct(finance, moved.id, {
            action: "fund_correction",
            line: moved.lines[0],
            from: stops[index],
            fund,
          });
        }
      }

      const monthly = await giftIntake(db, side, {
        lines: [{ amount: 60 }],
        status: "completed",
      });

      await role(db, null);
      await db.query(
        "UPDATE public.donations SET is_recurring = true WHERE id = $1",
        [monthly.donationId],
      );
      await post(side, giver, [{ worker: owner.worker, amount: 60 }], {
        donation: monthly.donationId,
      });

      return giver;
    }

    it("Home reads the newest gifts with the figures, dates and names of the whole ledger", () =>
      inTx(db, async () => {
        const made = await ledger();
        const giver = await moreGifts(made);
        const { owner, other, abroad, partners } = made;

        for (const who of [owner, other, abroad]) {
          const recent = await answers(who, RECENT);
          expect(recent).not.toEqual([]);
          expect(recent).toEqual(await answers(who, WHOLE_LEDGER));
        }

        const { body, reads } = await page(owner, homeGET, "portal");

        const { recentGifts, donorRelationships } =
          homeSchema.parse(body).portal;

        const names = new Map(
          donorRelationships.map((donor) => [donor.id, donor.displayName]),
        );

        expect(
          recentGifts
            .map((gift) => [
              gift.donorId && names.get(gift.donorId),
              gift.amountCents,
              gift.type,
            ])
            .toSorted((a, b) => String(a).localeCompare(String(b))),
        ).toEqual([
          [null, 5000, "One-Time"],
          [null, 5000, "One-Time"],
          [null, 5000, "One-Time"],
          ["Asks not to be named", 5000, "One-Time"],
          ["Gave twice", 5000, "One-Time"],
          ["Gave twice", 700, "One-Time"],
          ["Gives in every way", 1300, "One-Time"],
          ["Gives in every way", 3500, "One-Time"],
          ["Gives in every way", 440, "One-Time"],
          ["Gives in every way", 450, "One-Time"],
          ["Gives in every way", 60, "Recurring"],
          ["Gives in every way", 850, "One-Time"],
        ]);
        expect([...names.keys()].toSorted()).toEqual(
          [partners.gave, partners.asksToBeUnnamed, giver].toSorted(),
        );
        expect(reads).not.toContain("missionary_posted_gift_history");
        expect(reads).not.toContain("missionary_own_partners");
      }));

    it("Home reads no more than the newest 250 gifts, and breaks a tie on the day the same way", () =>
      inTx(db, async () => {
        const { side, owner, partners } = await ledger();
        await db.query(
          `WITH gift AS (
             INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
               amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
             SELECT $1,gen_random_uuid()::text,'manual',$2,$3,n,'usd',current_date-20-n%5,
               'issuer_tax_id_missing','issuer_tax_id_missing','human'
               FROM generate_series(1,260) AS n
             RETURNING id,amount
           )
           INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
             missionary_id,amount)
           SELECT $1,id,$3,'usd',1,$4,amount FROM gift`,
          [side.tenant, partners.quiet, side.entity, owner.worker],
        );

        const recent = await answers(owner, RECENT);
        expect(recent).toHaveLength(250);
        expect(recent).toEqual(await answers(owner, WHOLE_LEDGER));
      }));

    it("names the same partners as the partner list, and nobody else", () =>
      inTx(db, async () => {
        const { owner, other, abroad, foreign, partners } = await ledger();
        const everyone = [...Object.values(partners), foreign, randomUUID()];

        for (const [who, count] of [
          [owner, Object.keys(partners).length - 2],
          [other, 0],
          [abroad, 1],
        ] as const) {
          const named = await answers(who, `${NAMES} ORDER BY id`, [everyone]);
          expect(named).toHaveLength(count);
          expect(named).toEqual(
            await answers(
              who,
              `SELECT id, name, email, avatar_url
                 FROM public.missionary_own_partners($1)
                WHERE named_to_worker AND NOT donor_is_restricted_party
                ORDER BY id`,
              [everyone],
            ),
          );
        }
      }));

    async function oldGifts(
      owner: Worker,
      { giver, unnamed }: { giver: string; unnamed: string },
    ) {
      await role(db, null);

      const { rows } = await db.query(
        `INSERT INTO public.donations
           (tenant_id, donor_id, missionary_id, amount, refund_amount, currency, status,
            donation_type, gift_date, created_at, intake_format)
         SELECT $1, gift.donor, $2, gift.amount, gift.refund, 'usd', gift.status, gift.kind,
                current_date - gift.ago, now() - make_interval(days => gift.ago), 'legacy_header'
           FROM (VALUES
             ($3::uuid, 1101, 0, 'completed', 'offline', 420),
             ($3, 2203, 203, 'succeeded', 'recurring', 40),
             ($3, 900, 900, 'completed', 'one_time', 30),
             ($3, 700, 0, 'pending', 'one_time', 20),
             ($4, 1300, 0, 'completed', 'one_time', 500),
             ($3, 4000, 0, 'completed', 'one_time', 900)
           ) AS gift(donor, amount, refund, status, kind, ago)
         RETURNING id, amount`,
        [owner.tenant, owner.worker, giver, unnamed],
      );

      const corrected = readRows(rows).find(
        (row) => Number(row.amount) === 1101,
      );

      await db.query(
        `INSERT INTO public.contribution_adjustments
           (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
         VALUES ($1, $2, 'correction', 'applied', '{"amountCents": 1601}', 'Fixture', 'contribution_hub')`,
        [owner.tenant, readText(defined(corrected).id)],
      );
    }

    it("dates the partner from the latest older gift with money left after refunds", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const giver = await partnerOf(owner, "Older gifts only");
        const unnamed = await partnerOf(owner, "Unnamed", false);
        await oldGifts(owner, { giver, unnamed });

        const { body, reads } = await page(owner, donorsGET, "donors");
        expect(reads).not.toContain("missionary_partner_gifts");
        expect(partnersSchema.parse(body).donors).toMatchObject([
          { is_anonymous: true, last_gift_date: null, has_gift_history: null },
          {
            name: "Older gifts only",
            last_gift_date: await dateOf(40),
            has_gift_history: true,
            last_gift_amount: null,
            total_given: null,
          },
        ]);
      }));

    it("prefers a newer eligible older gift over an earlier posted gift without leaking other missionaries' or tenants' older gifts", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const peer = await missionaryIn(A);
        const abroad = await missionaryIn(B);
        const mixed = await partnerOf(owner, "Mixed giver");
        const unnamed = await partnerOf(owner, "Unnamed mixed", false);
        const foreign = await partnerOf(abroad, "Foreign giver");

        await post(
          owner.side,
          mixed,
          [{ worker: owner.worker, amount: 5000 }],
          { day: 60 },
        );
        await oldGifts(owner, { giver: mixed, unnamed });
        await role(db, null);
        await db.query(
          `INSERT INTO public.donations
             (tenant_id, donor_id, missionary_id, amount, refund_amount, currency, status,
              donation_type, gift_date, created_at, intake_format)
           VALUES
             ($1, $2, $3, 3000, 0, 'usd', 'completed', 'one_time', current_date - 5, now() - interval '5 days', 'legacy_header'),
             ($4, $5, $6, 3000, 0, 'usd', 'completed', 'one_time', current_date - 2, now() - interval '2 days', 'legacy_header')`,
          [
            owner.tenant,
            mixed,
            peer.worker,
            abroad.tenant,
            foreign,
            abroad.worker,
          ],
        );

        const { body } = await page(owner, donorsGET, "donors");
        expect(partnersSchema.parse(body).donors).toMatchObject([
          { is_anonymous: true, last_gift_date: null, has_gift_history: null },
          {
            name: "Mixed giver",
            last_gift_date: await dateOf(40),
            has_gift_history: true,
          },
        ]);
      }));

    async function giftsAroundMonths(owner: Worker) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT m AS months, current_date
                - (date_trunc('month', current_date) - make_interval(months => m))::date AS first
           FROM unnest(ARRAY[0, 11, 12, 23]) AS m`,
      );

      for (const row of readRows(rows)) {
        const first = Number(row.first);

        for (const day of [first, first + 1]) {
          const giver = await partnerOf(owner, `Gave ${day} days ago`);
          const amount = 10_000 + day;
          await post(owner.side, giver, [{ worker: owner.worker, amount }], {
            day,
          });
        }
      }
    }

    it("Analytics adds up the same giving as the list of every gift, old records and corrections included", () =>
      inTx(db, async () => {
        const made = await ledger();
        const giver = await moreGifts(made);
        const { side, owner, other, abroad, partners } = made;
        const toOwner = [{ worker: owner.worker, amount: 3300 }];
        await post(side, giver, toOwner, { day: 500 });
        await post(side, giver, toOwner, { day: 800 });
        await post(side, partners.asksToBeUnnamed, toOwner, { day: 450 });
        await post(side, partners.restricted, toOwner, { day: 450 });
        await post(abroad.side, made.foreign, [
          { worker: abroad.worker, amount: 3333 },
        ]);
        await oldGifts(owner, { giver, unnamed: partners.restricted });
        await giftsAroundMonths(owner);

        const started = await db.query("SELECT now() AS at");
        const now = z.date().parse(readRow(started.rows[0]).at);
        vi.useFakeTimers({ toFake: ["Date"], now });
        const since = new Date(now);
        since.setUTCMonth(since.getUTCMonth() - 25);
        const firstDay = since.toISOString().slice(0, 10);

        const ago = Number(
          readRow(
            (
              await db.query("SELECT current_date - $1::date AS days", [
                firstDay,
              ])
            ).rows[0],
          ).days,
        );

        await post(side, giver, toOwner, { day: ago });
        await post(side, giver, toOwner, { day: ago + 1 });
        const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

        const firstDays = new Map<Worker, string | undefined>();

        for (const [who, at] of [
          [owner, now],
          [owner, lastMonth],
          [other, now],
          [abroad, now],
        ] as const) {
          const month = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;

          const read = async (path: string) => {
            const { body, reads } = await page(
              who,
              (request) =>
                metricsGET(request, {
                  params: Promise.resolve({ id: who.worker }),
                }),
              path,
            );

            return { giving: givingSchema.parse(body), reads };
          };

          const every = (await read("metrics?months=25")).giving;
          const summary = await read(`metrics?months=25&month=${month}`);

          const gifts = every.donations.map((gift) => ({
            amountCents: gift.amount,
            date: `${gift.gift_date}T00:00:00`,
            donorId: gift.donor_id ?? null,
            status: gift.status,
          }));

          expect(every.donations.length).toBeGreaterThan(0);
          firstDays.set(who, summary.giving.donations[0]?.gift_date);

          expect(perDay(summary.giving)).toEqual(perDay(every));
          expect(summary.giving.lastYear).toEqual(givingLastYear(gifts, at));
          expect(summary.reads).toEqual([
            "profiles",
            "missionary_own_workspace_record",
            "missionary_supporter_summary",
          ]);
          expect(JSON.stringify(summary.giving)).not.toContain(giver);
        }

        expect(firstDays.get(owner)).toBe(firstDay);
      }));

    it("refuses anyone but a missionary, and more than 250 partners", () =>
      inTx(db, async () => {
        const { owner, finance, partners } = await ledger();

        await expect(asCaller(db, finance, RECENT)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });

        const today = await dateOf(0);
        await expect(
          asCaller(db, finance, SUMMARY, [today, today]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(
          asCaller(db, owner, SUMMARY, [today, null]),
        ).resolves.toMatchObject({ ok: false, code: "22023" });

        for (const sql of [ASK, NAMES]) {
          await expect(
            asCaller(db, finance, sql, [[partners.refunded]]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(
            asCaller(db, owner, sql, [
              Array.from({ length: 251 }, () => partners.refunded),
            ]),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
        }

        await expect(
          ask(
            owner,
            Array.from({ length: 250 }, () => partners.refunded),
          ),
        ).resolves.toEqual([partners.refunded]);
      }));

    async function rollBack(name: string) {
      await db.query(
        readFileSync(`supabase/migrations/rollback_${name}`, "utf-8")
          .replace("\nBEGIN;\n", "\n")
          .replace("\nCOMMIT;\n", "\n"),
      );
    }

    it("keeps Home's readers while the giving summary stands on them", () =>
      inTx(db, async () => {
        await role(db, null);
        await expect(
          rollBack(migration("missionary_home_gifts")),
        ).rejects.toMatchObject({ code: "2BP01" });
      }));

    it.each<{
      file: string;
      first?: string[];
      functions: Record<string, string>;
    }>([
      {
        file: migration("partners_with_gifts"),
        functions: {
          "public.missionary_partners_with_gifts(uuid[])": SIGNED_IN,
        },
      },
      {
        file: migration("missionary_home_gifts"),
        first: [migration("missionary_giving_summary")],
        functions: {
          "private.worker_posted_gifts(uuid,uuid,date,integer)": OWNER_ONLY,
          "public.missionary_recent_gifts()": SIGNED_IN,
          "public.missionary_named_partners(uuid[])": SIGNED_IN,
        },
      },
      {
        file: migration("missionary_giving_summary"),
        functions: {
          "public.missionary_giving_summary(timestamptz,date)": SIGNED_IN,
        },
      },
    ])(
      "$file adds postgres-owned readers, for signed-in callers only, and its down file removes them",
      ({ file, first, functions }) =>
        inTx(db, async () => {
          await role(db, null);

          const catalog = async () =>
            readRows(
              (
                await db.query(
                  `SELECT name,
                          pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                          p.prosecdef AS definer,
                          p.provolatile AS volatility,
                          p.proconfig AS config,
                          p.proacl::text AS acl
                     FROM unnest($1::text[]) WITH ORDINALITY AS f(name, place)
                     JOIN pg_catalog.pg_proc AS p
                       ON p.oid = pg_catalog.to_regprocedure(f.name)
                    ORDER BY place`,
                  [Object.keys(functions)],
                )
              ).rows,
            );

          await expect(catalog()).resolves.toEqual(
            Object.entries(functions).map(([name, acl]) => ({
              name,
              owner: "postgres",
              definer: acl === SIGNED_IN,
              volatility: "s",
              config: ['search_path=""'],
              acl,
            })),
          );
          expect((await db.query(committedCheck(file))).rows).toEqual([
            { committed: true },
          ]);

          for (const name of first ?? []) {
            await rollBack(name);
          }

          await rollBack(file);
          await expect(catalog()).resolves.toEqual([]);
          expect((await db.query(committedCheck(file))).rows).toEqual([
            { committed: false },
          ]);
        }),
    );
  },
);
