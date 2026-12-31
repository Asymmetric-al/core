import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  missionaryOverPg,
  postgrestOverPg,
} from "../issue-2671/postgrest-over-pg";
import {
  HELD,
  answerHold,
  giftDueIn,
  pauseOp,
  resumeOp,
} from "../issue-2685/al813-pause-harness";
import {
  answerSkip,
  dayFrom,
  skipOp,
  skippableGift,
} from "../issue-2685/al813-skip-harness";
import { commitment } from "../issue-2685/monthly-commitment-fixture";
import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  feeFund,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { PostgrestCaller } from "../issue-2671/postgrest-over-pg";
import type { Gift } from "../issue-2685/al813-skip-harness";
import type { Monthly } from "../issue-2685/monthly-commitment-fixture";
import type { Side } from "./wp8a-rest1-harness";
import { MissionarySupportLine } from "../../../../packages/api/src/donate/recurring-contract";
import { GET as homeGET } from "../../../../packages/api/src/missionary-portal";
import { GET as donorsGET } from "../../../../packages/api/src/missionary-portal/donors";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MIGRATION =
  "supabase/migrations/20270357295000_al2671_missionary_monthly_support.sql";

const BEFORE_PANEL =
  /CREATE OR REPLACE FUNCTION tenant_guard\.missionary_recurring_support[\s\S]+?\$function\$;/.exec(
    readFileSync(
      "supabase/migrations/rollback_20270357348400_al2671_partner_panel_gifts.sql",
      "utf-8",
    ),
  )?.[0] ?? "";

const READER = "public.missionary_monthly_support(uuid[])";
const LINES = "private.worker_monthly_lines(uuid,uuid)";

const amountsSchema = z.array(
  z.strictObject({ currency: z.string(), cents: z.number() }),
);

const besideSchema = z.strictObject({
  giver_count: z.number(),
  monthly: amountsSchema.nullable(),
});

const supportSchema = z.strictObject({
  current: z.strictObject({ giver_count: z.number(), monthly: amountsSchema }),
  paused: besideSchema,
  uncollected: besideSchema,
  named_donor_ids: z.array(z.string()),
});

const shownBeside = z
  .object({ partnerCount: z.number(), monthly: amountsSchema.nullable() })
  .optional();

const homeSchema = z.object({
  portal: z.object({
    support: z.looseObject({
      recurringMonthlyCents: z.number().nullable(),
      recurringCurrency: z.string().nullable(),
      monthlyPartnerCount: z.number(),
      unnamedMonthlyPartnerCount: z.number().optional(),
      pausedSupport: shownBeside,
      uncollectedSupport: shownBeside,
    }),
    donorRelationships: z.array(
      z.looseObject({ id: z.string(), hasActivePledge: z.boolean() }),
    ),
  }),
});

const panelSchema = z.array(
  z.looseObject({ donor_id: z.string().nullable(), amount_cents: z.number() }),
);

const partnersSchema = z.object({
  donors: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      has_active_pledge: z.boolean(),
      is_anonymous: z.boolean(),
    }),
  ),
});

type Worker = PostgrestCaller & { worker: string; side: Side };

type NewPledge = {
  donor?: string | null;
  amount?: number;
  currency?: string;
  frequency?: string | null;
  status?: string;
  created?: string;
  id?: string;
};

const CURRENT = ["active", "past_due", "stop_pending"];
const NOT_CURRENT = ["pending", "cancelled", "not_started"];

const NONE = { giver_count: 0, monthly: [] };

const NOTHING = { ...NONE, named_donor_ids: [] };

describe.skipIf(!ADMIN_URL)(
  "a missionary's monthly partners and committed amount (real stack)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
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

      if (!someone.worker) {
        throw new TypeError("The fixture made no worker record");
      }

      return {
        user: someone.user,
        tenant: side.tenant,
        assignment,
        worker: someone.worker,
        side,
      };
    }

    async function partnerOf(
      owner: Worker,
      name: string,
      hidden: boolean | null = false,
      worker: string | null = owner.worker,
    ) {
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
              `${randomUUID()}@monthly-support.test`,
              worker,
              hidden === null
                ? "{}"
                : JSON.stringify({ defaultAnonymousToRecipient: hidden }),
            ],
          )
        ).rows[0],
      );
    }

    async function gave(owner: Worker, donors: string[]) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.donations
           (tenant_id, donor_id, missionary_id, amount, currency, status, intake_format)
         SELECT $1, giver.id, $2, 1000, 'usd', 'completed', 'legacy_header'
           FROM unnest($3::uuid[]) AS giver(id)`,
        [owner.tenant, owner.worker, donors],
      );
    }

    async function restrict(donor: string) {
      await role(db, null);
      await db.query(
        `UPDATE public.parties
            SET security_level = 'restricted',
                security_level_source = 'manual',
                public_alias = 'A partner in the field'
          WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
        [donor],
      );
    }

    async function workerFund(owner: Worker) {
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

    async function monthly(
      owner: Worker,
      options: Omit<
        NonNullable<Parameters<typeof commitment>[2]>,
        "worker" | "invoice"
      > = {},
    ) {
      return await commitment(db, owner.side, {
        ...options,
        worker: options.fund ? undefined : owner.worker,
        invoice: null,
      });
    }

    async function addLine(
      owner: Worker,
      to: { group: string },
      line: {
        fund?: string;
        worker?: string;
        cents: number;
        fee?: boolean;
        status?: string;
      },
    ) {
      await role(db, null);
      const id = randomUUID();

      const target = [
        line.fund ?? null,
        line.worker ?? null,
        line.fee ?? false,
      ];

      await db.query(
        `INSERT INTO public.recurring_lines
           (tenant_id, id, group_id, legal_entity_id, line_num, fund_id, missionary_id, is_fee_cover, status)
         SELECT $1, $2, $3, $4, max(l.line_num) + 1, $5, $6, $7, $8
           FROM public.recurring_lines AS l WHERE l.tenant_id = $1 AND l.group_id = $3`,
        [
          owner.tenant,
          id,
          to.group,
          owner.side.entity,
          ...target,
          line.status ?? "active",
        ],
      );
      await db.query(
        `INSERT INTO public.recurring_line_terms
           (tenant_id, group_id, line_id, term_rev, version_num, fund_id, missionary_id, is_fee_cover, amount_cents, effective_date, by_kind)
         VALUES ($1, $2, $3, 1, 1, $4, $5, $6, $7, '2027-01-31', 'intake')`,
        [owner.tenant, to.group, id, ...target, line.cents],
      );
    }

    async function providerAmount(
      owner: Worker,
      of: { leg: string; line: string },
      cents: number,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.recurring_item_bindings (tenant_id, leg_id, line_id, item_id, active_cents, is_current)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [
          owner.tenant,
          of.leg,
          of.line,
          `si_${randomUUID().replaceAll("-", "")}`,
          cents,
        ],
      );
    }

    async function askedAmount(owner: Worker, of: Monthly, cents: number) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.recurring_line_terms
           (tenant_id, group_id, line_id, term_rev, version_num, missionary_id, is_fee_cover, amount_cents, effective_date, by_kind)
         VALUES ($1, $2, $3, 3, 3, $4, false, $5, '2027-02-28', 'donor')`,
        [owner.tenant, of.group, of.line, owner.worker, cents],
      );
    }

    async function pledge(owner: Worker, of: NewPledge = {}) {
      await role(db, null);
      const id = of.id ?? randomUUID();
      await db.query(
        `INSERT INTO public.donor_pledges
           (id, tenant_id, donor_id, missionary_id, amount, frequency, status, currency, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          owner.tenant,
          of.donor ?? null,
          owner.worker,
          of.amount ?? 2500,
          of.frequency === undefined ? "monthly" : of.frequency,
          of.status ?? "active",
          of.currency ?? "usd",
          of.created ?? "2026-01-01T00:00:00Z",
        ],
      );

      return id;
    }

    async function many(owner: Worker, count: number, cents: number) {
      await role(db, null);
      const { side } = owner;
      const mark = `r23a-${randomUUID()}`;
      const own = `SELECT g.id FROM public.recurring_groups AS g WHERE g.tenant_id = $1 AND g.unlisted_code = $2`;

      await db.query(
        `INSERT INTO public.recurring_groups
           (tenant_id, legal_entity_id, binding_id, provider_account_id, livemode, currency, cadence, cover_fees,
            pm_class, is_anonymous, surface, unlisted_code, key_digest, req_digest, needs_proof, commitment_status, commitment_revision)
         SELECT $1, $2, $3, $4, false, 'usd', 'monthly', false, 'card', false, 'website', $5,
                md5($5 || n) || md5(n || $5), repeat('b', 64), false, 'active', 1
           FROM generate_series(1, $6::integer) AS n`,
        [side.tenant, side.entity, side.binding, side.account, mark, count],
      );
      await db.query(
        `INSERT INTO public.recurring_lines
           (tenant_id, group_id, legal_entity_id, line_num, missionary_id, is_fee_cover, status)
         SELECT $1, own.id, $3, 1, $4, false, 'active' FROM (${own}) AS own`,
        [side.tenant, mark, side.entity, owner.worker],
      );
      await db.query(
        `INSERT INTO public.recurring_line_terms
           (tenant_id, group_id, line_id, term_rev, version_num, missionary_id, is_fee_cover, amount_cents, effective_date, by_kind)
         SELECT $1, l.group_id, l.id, 1, 1, l.missionary_id, false, $3, '2027-01-31', 'intake'
           FROM public.recurring_lines AS l WHERE l.tenant_id = $1 AND l.group_id IN (${own})`,
        [side.tenant, mark, cents],
      );
      await db.query(
        `INSERT INTO public.recurring_cohorts
           (tenant_id, group_id, binding_id, provider_account_id, livemode, ctrl_state, cohort_rev)
         SELECT $1, own.id, $3, $4, false, 'managed', 1 FROM (${own}) AS own`,
        [side.tenant, mark, side.binding, side.account],
      );
    }

    async function ask(who: PostgrestCaller, donorIds?: string[]) {
      return donorIds === undefined
        ? await asCaller(
            db,
            who,
            "SELECT public.missionary_monthly_support() AS answer",
          )
        : await asCaller(
            db,
            who,
            "SELECT public.missionary_monthly_support($1::uuid[]) AS answer",
            [donorIds],
          );
    }

    async function standings(who: PostgrestCaller, donorIds?: string[]) {
      const answer = await ask(who, donorIds);
      expect(answer.ok, answer.message).toBe(true);

      return supportSchema.parse(answer.rows[0]?.answer);
    }

    async function support(who: PostgrestCaller, donorIds?: string[]) {
      const { current, named_donor_ids } = await standings(who, donorIds);

      return { ...current, named_donor_ids };
    }

    async function panelAnswer(
      who: PostgrestCaller,
      donorIds: string[] | null = null,
    ) {
      const answer = await asCaller(
        db,
        who,
        "SELECT public.missionary_recurring_support($1, $2, 500) AS lines",
        [who.tenant, donorIds],
      );

      expect(answer.ok, answer.message).toBe(true);

      return panelSchema
        .parse(answer.rows[0]?.lines)
        .toSorted((a, b) => a.amount_cents - b.amount_cents);
    }

    async function panel(
      who: PostgrestCaller,
      donorIds: string[] | null = null,
    ) {
      return MissionarySupportLine.array()
        .parse(await panelAnswer(who, donorIds))
        .map(({ donor_id, amount_cents, currency, status, pause }) => ({
          donor_id,
          amount_cents,
          currency,
          status,
          pause,
        }));
    }

    async function pausedOnPanel(who: PostgrestCaller) {
      return (await panel(who)).filter((line) => line.pause).length;
    }

    async function hold(
      owner: Worker,
      of: Monthly,
      resumesOn: string | null = null,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.recurring_pause_events
           (tenant_id, group_id, cohort_id, event_num, kind, starts_on, resumes_on, by_kind)
         VALUES ($1, $2, $3, 1, 'opened', current_date - 1, $4, 'system')`,
        [owner.tenant, of.group, of.cohort, resumesOn],
      );
    }

    async function atProvider(leg: string, status: string) {
      await role(db, null);
      await db.query(
        "UPDATE public.recurring_execution_legs SET p_status = $2 WHERE id = $1",
        [leg, status],
      );
    }

    async function addLeg(
      owner: Worker,
      of: Monthly,
      leg: { cohort: string; index: number; status: string; cents: number },
    ) {
      await role(db, null);

      const id = readRowId(
        (
          await db.query(
            `INSERT INTO public.recurring_execution_legs
               (tenant_id, cohort_id, leg_index, binding_epoch, provider_account_id, livemode, sub_id, is_current, p_status)
             VALUES ($1, $2, $3, 1, $4, false, $5, true, $6) RETURNING id`,
            [
              owner.tenant,
              leg.cohort,
              leg.index,
              owner.side.account,
              `sub_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
              leg.status,
            ],
          )
        ).rows[0],
      );

      await providerAmount(owner, { ...of, leg: id }, leg.cents);
    }

    async function addCohort(
      owner: Worker,
      of: Monthly,
      cohort: { daysLater: number; status: string; cents: number },
    ) {
      await role(db, null);

      const id = readRowId(
        (
          await db.query(
            `INSERT INTO public.recurring_cohorts
               (tenant_id, group_id, binding_id, provider_account_id, livemode, ctrl_state, cohort_rev, created_at)
             SELECT c.tenant_id, c.group_id, c.binding_id, c.provider_account_id, c.livemode, c.ctrl_state, 2,
                    c.created_at + make_interval(days => $2)
               FROM public.recurring_cohorts AS c WHERE c.id = $1 RETURNING id`,
            [of.cohort, cohort.daysLater],
          )
        ).rows[0],
      );

      await db.query(
        `INSERT INTO public.recurring_schedule_epochs
           (tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date)
         SELECT e.tenant_id, $2, e.epoch_num, e.cadence, e.giving_tz, e.anchor_date, e.anchor_day, e.effective_date
           FROM public.recurring_schedule_epochs AS e WHERE e.cohort_id = $1`,
        [of.cohort, id],
      );
      await addLeg(owner, of, { ...cohort, cohort: id, index: 1 });

      return id;
    }

    async function workerOf(gift: Gift): Promise<Worker> {
      await role(db, null);
      await db.query(
        `INSERT INTO public.profiles (id, user_id, tenant_id, email, first_name, last_name)
         VALUES ($1, $1, $2, $3, 'Field', 'Worker') ON CONFLICT DO NOTHING`,
        [gift.missionary.user, gift.side.tenant, `${randomUUID()}@worker.test`],
      );

      const { rows } = await db.query<{ id: string }>(
        `UPDATE public.donors AS donor
            SET ministry_assignment_id = line.missionary_id,
                giving_preferences = '{"defaultAnonymousToRecipient": false}'
           FROM public.recurring_lines AS line
          WHERE donor.id = $1 AND line.group_id = $2 AND line.missionary_id IS NOT NULL
         RETURNING line.missionary_id AS id`,
        [gift.donorId, gift.group],
      );

      return {
        ...gift.missionary,
        worker: readRowId(rows[0]),
        side: gift.side,
      };
    }

    function request(owner: Worker, path: string) {
      return new NextRequest(`http://localhost:4000/api/missionary/${path}`, {
        headers: {
          authorization: "Bearer caller-token",
          "x-asym-role-class": "missionary",
          "x-asym-tenant": owner.tenant,
          "x-asym-assignment": owner.assignment,
        },
      });
    }

    function serve(
      owner: Worker,
      around?: (
        path: string,
        answer: () => Promise<Response>,
      ) => Promise<Response>,
    ) {
      const seen: URL[] = [];

      const respond = postgrestOverPg({
        db,
        caller: owner,
        maxRows: 1000,
        seen,
      });

      missionaryOverPg(
        owner,
        (address, sent) => {
          const answer = () => respond(address, sent);

          return around ? around(address.pathname, answer) : answer();
        },
        "caller-token",
      );

      return () => seen.map((address) => address.pathname.split("/").at(-1));
    }

    async function pages(owner: Worker) {
      serve(owner);
      const home = await homeGET(request(owner, "portal"));
      const homeText = await home.text();
      expect(home.status, homeText).toBe(200);
      const partners = await donorsGET(request(owner, "donors"));
      const partnersText = await partners.text();
      expect(partners.status, partnersText).toBe(200);

      return {
        ...homeSchema.parse(JSON.parse(homeText)).portal,
        partners: partnersSchema.parse(JSON.parse(partnersText)).donors,
        text: homeText + partnersText,
      };
    }

    it("counts a new monthly gift on Home, and marks the same partner on both pages", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const ada = await partnerOf(owner, "Ada Named");
        const once = await partnerOf(owner, "Once Only");
        await monthly(owner, { donor: ada, amount: 2500 });
        await gave(owner, [ada, once]);

        const {
          support: shown,
          donorRelationships,
          partners,
        } = await pages(owner);

        expect(shown).toMatchObject({
          monthlyPartnerCount: 1,
          unnamedMonthlyPartnerCount: 0,
          recurringMonthlyCents: 2500,
          recurringCurrency: "USD",
        });
        expect(
          donorRelationships.map((row) => [row.id, row.hasActivePledge]),
        ).toEqual(
          expect.arrayContaining([
            [ada, true],
            [once, false],
          ]),
        );
        expect(
          partners.map((row) => [row.name, row.has_active_pledge]),
        ).toEqual([
          ["Ada Named", true],
          ["Once Only", false],
        ]);
      }));

    it.each([
      ...CURRENT.map((status) => ({ status, counted: 1 })),
      ...NOT_CURRENT.map((status) => ({ status, counted: 0 })),
    ])("a commitment that is $status counts $counted", ({ status, counted }) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const donor = await partnerOf(owner, "Some Partner");
        await monthly(owner, { donor, status, amount: 3300 });

        await expect(support(owner)).resolves.toEqual(
          counted
            ? {
                giver_count: 1,
                monthly: [{ currency: "usd", cents: 3300 }],
                named_donor_ids: [donor],
              }
            : NOTHING,
        );
      }),
    );

    it("knows every commitment status the database allows", () =>
      inTx(db, async () => {
        const { rows } = await db.query<{ definition: string }>(
          `SELECT pg_catalog.pg_get_constraintdef(oid) AS definition
             FROM pg_catalog.pg_constraint
            WHERE conrelid = 'public.recurring_groups'::regclass
              AND conname = 'recurring_groups_commitment_status_check'`,
        );

        expect(
          new Set(
            [...(rows[0]?.definition ?? "").matchAll(/'([a-z_]+)'::text/g)].map(
              (match) => match[1],
            ),
          ),
        ).toEqual(new Set([...CURRENT, ...NOT_CURRENT]));
      }));

    it("adds up the worker's own lines at the amount the provider charges now", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const colleague = await missionaryIn(A);
        const fund = await workerFund(owner);
        const donor = await partnerOf(owner, "Split Partner");

        const raised = await monthly(owner, { donor, amount: 2500 });
        await providerAmount(owner, raised, 4000);
        await askedAmount(owner, raised, 9900);
        await addLine(owner, raised, {
          worker: owner.worker,
          cents: 121,
          fee: true,
        });

        const split = await monthly(owner, { fund, amount: 1500 });
        await addLine(owner, split, { worker: owner.worker, cents: 700 });
        await addLine(owner, split, { worker: colleague.worker, cents: 5000 });
        await addLine(owner, split, { fund: A.fund, cents: 6000 });
        await addLine(owner, split, {
          fund: await feeFund(db, A),
          cents: 88,
          fee: true,
        });

        const covered = await monthly(owner, { donor, amount: 300 });
        await addLine(owner, covered, { fund, cents: 13, fee: true });

        for (const to of [{ fund }, { worker: owner.worker }]) {
          await addLine(owner, covered, {
            ...to,
            cents: 1700,
            status: "ended",
          });
        }

        await monthly(owner, { amount: 100_000, needsProof: true });
        await monthly(owner, { fund: A.fund, amount: 200_000 });

        await expect(support(owner)).resolves.toEqual({
          giver_count: 2,
          monthly: [{ currency: "usd", cents: 4000 + 1500 + 700 + 300 }],
          named_donor_ids: [donor],
        });
        await expect(support(colleague)).resolves.toEqual({
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 5000 }],
          named_donor_ids: [],
        });
      }));

    it("keeps an unnamed gift apart from the same person's named one, and never gives the id for it", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const both = await partnerOf(owner, "Both Ways");
        const quiet = await partnerOf(owner, "Quiet Only");
        await monthly(owner, { donor: both, amount: 2000 });
        await monthly(owner, { donor: both, amount: 700, anonymous: true });
        await monthly(owner, { donor: quiet, amount: 300, anonymous: true });
        await monthly(owner, { donor: quiet, amount: 100, anonymous: true });

        await expect(support(owner)).resolves.toEqual({
          giver_count: 3,
          monthly: [{ currency: "usd", cents: 3100 }],
          named_donor_ids: [both],
        });

        await gave(owner, [both, quiet]);
        const shown = await pages(owner);

        expect(shown.support).toMatchObject({
          monthlyPartnerCount: 3,
          unnamedMonthlyPartnerCount: 2,
          recurringMonthlyCents: 3100,
        });
        expect(
          shown.partners.map((row) => [row.name, row.has_active_pledge]),
        ).toEqual([
          ["Both Ways", true],
          ["Quiet Only", false],
        ]);
        expect(
          new Map(
            shown.donorRelationships.map((row) => [
              row.id,
              row.hasActivePledge,
            ]),
          ),
        ).toEqual(
          new Map([
            [both, true],
            [quiet, false],
          ]),
        );
      }));

    it("moves a gift beside the total only while it is paused, as the partner panel shows it", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const owner = await workerOf(gift);
        const amount = [{ currency: "usd", cents: 3500 }];

        const counted = {
          current: { giver_count: 1, monthly: amount },
          paused: NONE,
          uncollected: NONE,
          named_donor_ids: [gift.donorId],
        };

        const beside = {
          current: NONE,
          paused: { giver_count: 1, monthly: amount },
          uncollected: NONE,
          named_donor_ids: [],
        };

        await expect(standings(owner)).resolves.toEqual(counted);

        const asked = await pauseOp(db, gift);
        await expect(standings(owner)).resolves.toEqual(counted);
        await expect(pausedOnPanel(owner)).resolves.toBe(0);

        await answerHold(db, gift, asked, HELD);
        await expect(standings(owner)).resolves.toEqual(beside);
        await expect(pausedOnPanel(owner)).resolves.toBe(1);

        await db.query("SAVEPOINT before_stop");
        await role(db, null);
        await db.query(
          "UPDATE public.recurring_groups SET commitment_status = 'stop_pending' WHERE id = $1",
          [gift.group],
        );
        await expect(standings(owner)).resolves.toEqual(beside);
        await db.query("ROLLBACK TO SAVEPOINT before_stop");

        const shown = await pages(owner);

        expect(shown.support).toMatchObject({
          monthlyPartnerCount: 0,
          unnamedMonthlyPartnerCount: 0,
          recurringMonthlyCents: null,
          pausedSupport: { partnerCount: 1, monthly: amount },
          uncollectedSupport: { partnerCount: 0, monthly: [] },
        });
        expect(shown.partners.map((row) => row.has_active_pledge)).toEqual([
          false,
        ]);

        const ending = await resumeOp(db, gift);
        await expect(standings(owner)).resolves.toEqual(counted);
        await expect(pausedOnPanel(owner)).resolves.toBe(0);

        await db.query("SAVEPOINT before_answer");
        await role(db, null);
        await db.query(
          "UPDATE public.recurring_provider_ops SET status = 'dead_letter', last_error = 'card_missing' WHERE id = $1",
          [ending],
        );
        await expect(standings(owner)).resolves.toEqual(beside);
        await expect(pausedOnPanel(owner)).resolves.toBe(1);
        expect(JSON.stringify(await standings(owner))).not.toContain("card");
        await db.query("ROLLBACK TO SAVEPOINT before_answer");

        await answerHold(db, gift, ending, null);
        await expect(standings(owner)).resolves.toEqual(counted);
        await expect(pausedOnPanel(owner)).resolves.toBe(0);
      }));

    it("lists on the partner panel each line Home and Partners count for a named partner, to the worker or to the worker's own fund, and no other", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const colleague = await missionaryIn(A);
        const stranger = await missionaryIn(B);
        const fund = await workerFund(owner);
        const colleagueFund = await workerFund(colleague);
        const strangerFund = await workerFund(stranger);
        const ada = await partnerOf(owner, "Ada Named");
        const quiet = await partnerOf(owner, "Quiet Partner", true);
        const noor = await partnerOf(stranger, "Noor Elsewhere");
        const resumesOn = dayFrom(45);

        const split = await monthly(owner, { donor: ada, fund, amount: 1100 });
        await providerAmount(owner, split, 1150);

        for (const line of [
          { worker: owner.worker, cents: 700 },
          { worker: colleague.worker, cents: 5000 },
          { fund: colleagueFund, cents: 5100 },
          { fund: A.fund, cents: 6000 },
          { fund, cents: 44, status: "ended" },
          { worker: owner.worker, cents: 88, fee: true },
        ]) {
          await addLine(owner, split, line);
        }

        const ofAda = { donor: ada, fund };
        await monthly(owner, { ...ofAda, amount: 2345, currency: "kwd" });
        await monthly(owner, { ...ofAda, amount: 410, status: "stop_pending" });
        await monthly(owner, { ...ofAda, amount: 90, anonymous: true });
        await monthly(owner, { ...ofAda, amount: 777, needsProof: true });
        await monthly(owner, { donor: quiet, fund, amount: 17 });
        await monthly(owner, { donor: quiet, amount: 19 });
        await hold(
          owner,
          await monthly(owner, { ...ofAda, amount: 3100, currency: "kwd" }),
          resumesOn,
        );
        await monthly(stranger, {
          donor: noor,
          fund: strangerFund,
          amount: 9000,
        });

        const line = {
          donor_id: ada,
          currency: "usd",
          status: "active",
          pause: null,
        };

        const named = [
          { ...line, amount_cents: 410, status: "stop_pending" },
          { ...line, amount_cents: 700 },
          { ...line, amount_cents: 1150 },
          { ...line, amount_cents: 2345, currency: "kwd" },
          {
            ...line,
            amount_cents: 3100,
            currency: "kwd",
            pause: { resumes_on: resumesOn, indefinite: false },
          },
        ];

        await expect(panel(owner, [ada])).resolves.toEqual(named);
        await expect(panel(owner)).resolves.toEqual([
          { ...line, donor_id: null, amount_cents: 19 },
          ...named,
        ]);
        await expect(panel(owner, [quiet, noor])).resolves.toEqual([]);
        await expect(standings(owner)).resolves.toEqual({
          current: {
            giver_count: 3,
            monthly: [
              { currency: "kwd", cents: 2345 },
              { currency: "usd", cents: 17 + 19 + 90 + 410 + 700 + 1150 },
            ],
          },
          paused: {
            giver_count: 1,
            monthly: [{ currency: "kwd", cents: 3100 }],
          },
          uncollected: NONE,
          named_donor_ids: [ada],
        });
        expect(
          (await pages(owner)).partners.map((row) => [
            row.id,
            row.has_active_pledge,
          ]),
        ).toEqual(
          expect.arrayContaining([
            [ada, true],
            [quiet, false],
          ]),
        );

        await expect(panel(colleague)).resolves.toEqual([
          { ...line, donor_id: null, amount_cents: 5000 },
        ]);
        expect((await standings(colleague)).current).toEqual({
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 10_100 }],
        });

        await expect(panel(stranger)).resolves.toEqual([
          { ...line, donor_id: noor, amount_cents: 9000 },
        ]);
        expect((await standings(stranger)).current).toEqual({
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 9000 }],
        });
      }));

    it("shows the same pause and resume date on the panel as Home counts, while a gift split with the worker's fund is paused, stopping or cannot resume", () =>
      inTx(db, async () => {
        const gift = await giftDueIn(db, 10);
        const owner = await workerOf(gift);
        await addLine(owner, gift, {
          fund: await workerFund(owner),
          cents: 725,
        });

        const resumesOn = dayFrom(50);
        const giving = [{ currency: "usd", cents: 4225 }];

        const both = (
          status: string,
          pause: { resumes_on: string | null; indefinite: boolean } | null,
        ) =>
          [725, 3500].map((amount_cents) => ({
            donor_id: gift.donorId,
            amount_cents,
            currency: "usd",
            status,
            pause,
          }));

        const running = async () => {
          await expect(panel(owner, [gift.donorId])).resolves.toEqual(
            both("active", null),
          );
          await expect(standings(owner)).resolves.toMatchObject({
            current: { giver_count: 1, monthly: giving },
            paused: NONE,
          });
        };

        const paused = async (
          status: string,
          resumes_on: string | null = resumesOn,
        ) => {
          await expect(panel(owner, [gift.donorId])).resolves.toEqual(
            both(status, { resumes_on, indefinite: false }),
          );
          await expect(standings(owner)).resolves.toMatchObject({
            current: NONE,
            paused: { giver_count: 1, monthly: giving },
          });
        };

        await running();
        const asked = await pauseOp(db, gift, { resumesOn });
        await running();
        await answerHold(db, gift, asked, HELD);
        await paused("active");

        await db.query("SAVEPOINT before_stop");
        await role(db, null);
        await db.query(
          "UPDATE public.recurring_groups SET commitment_status = 'stop_pending' WHERE id = $1",
          [gift.group],
        );
        await paused("stop_pending");

        const stopping = await asCaller(
          db,
          owner,
          "SELECT public.missionary_recurring_support($1, NULL, 500) AS lines",
          [owner.tenant],
        );

        expect(
          MissionarySupportLine.array()
            .parse(stopping.rows[0]?.lines)
            .map(({ next_date, skipped_next }) => [next_date, skipped_next]),
        ).toEqual([
          [null, null],
          [null, null],
        ]);
        await db.query("ROLLBACK TO SAVEPOINT before_stop");

        const ending = await resumeOp(db, gift);
        await running();
        await role(db, null);
        await db.query(
          "UPDATE public.recurring_provider_ops SET status = 'dead_letter', last_error = 'card_missing' WHERE id = $1",
          [ending],
        );
        await paused("active", null);
      }));

    it.each([
      { status: "active", provider: "active", uncollected: false },
      { status: "active", provider: "trialing", uncollected: false },
      { status: "active", provider: "paused", uncollected: true },
      { status: "active", provider: "unpaid", uncollected: true },
      { status: "past_due", provider: "past_due", uncollected: false },
      { status: "past_due", provider: "paused", uncollected: true },
      { status: "stop_pending", provider: "active", uncollected: false },
      { status: "stop_pending", provider: "unpaid", uncollected: true },
      { status: "cancelled", provider: "unpaid", uncollected: false },
      { status: "not_started", provider: "paused", uncollected: false },
    ])(
      "says on the panel whether a gift that is $status and $provider at the provider is collected, as Home counts it",
      ({ status, provider, uncollected }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const owner = await missionaryIn(A);
          const donor = await partnerOf(owner, "Some Partner");
          const gift = await monthly(owner, { donor, status, amount: 900 });
          await atProvider(gift.leg, provider);

          const answer = await panelAnswer(owner, [donor]);

          expect(
            answer.map((line) => ({
              ...line,
              next_date: Boolean(line.next_date),
            })),
          ).toEqual([
            {
              donor_id: donor,
              amount_cents: 900,
              currency: "usd",
              status,
              next_date:
                !uncollected && ["active", "past_due"].includes(status),
              skipped_next: null,
              skipped_dates: [],
              pause: null,
              invoice_status: null,
              uncollected,
            },
          ]);
          expect((await standings(owner)).uncollected.giver_count).toBe(
            uncollected ? 1 : 0,
          );
        }),
    );

    it.each([
      { name: "with no end", resumesOn: null },
      { name: "until a later day", resumesOn: dayFrom(40) },
    ])(
      "says that a gift the partner paused $name is not being collected once its subscription is paused at the provider, as Home counts it",
      ({ resumesOn }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const owner = await missionaryIn(A);
          const donor = await partnerOf(owner, "Some Partner");
          const gift = await monthly(owner, { donor, amount: 900 });
          await hold(owner, gift, resumesOn);

          await expect(panelAnswer(owner, [donor])).resolves.toMatchObject([
            {
              pause: { resumes_on: resumesOn, indefinite: resumesOn === null },
              uncollected: false,
            },
          ]);
          await expect(standings(owner)).resolves.toMatchObject({
            current: NONE,
            paused: { giver_count: 1 },
            uncollected: NONE,
          });

          await atProvider(gift.leg, "paused");

          await expect(panelAnswer(owner, [donor])).resolves.toMatchObject([
            { next_date: null, pause: null, uncollected: true },
          ]);
          await expect(standings(owner)).resolves.toMatchObject({
            current: NONE,
            paused: NONE,
            uncollected: { giver_count: 1 },
          });
        }),
    );

    it("gives no coming date, not even a skipped one, for a gift the provider does not collect", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const owner = await workerOf(gift);
        await answerSkip(db, gift, await skipOp(db, gift));

        await expect(panelAnswer(owner, [gift.donorId])).resolves.toMatchObject(
          [
            {
              next_date: gift.following,
              skipped_next: gift.next,
              uncollected: false,
            },
          ],
        );

        await role(db, null);
        await db.query(
          "UPDATE public.recurring_execution_legs SET p_status = 'paused' WHERE cohort_id = $1",
          [gift.cohort],
        );

        await expect(panelAnswer(owner, [gift.donorId])).resolves.toMatchObject(
          [{ next_date: null, skipped_next: null, uncollected: true }],
        );
      }));

    it("takes the amount and the provider's status from the newest subscription's first part, as Home does", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const donor = await partnerOf(owner, "Moved Partner");

        const gift = async (currency: string, status: string) => {
          const made = await monthly(owner, { donor, amount: 50, currency });
          await providerAmount(owner, made, 1111);
          await atProvider(made.leg, status);

          return made;
        };

        const renewed = await gift("usd", "paused");

        const newest = await addCohort(owner, renewed, {
          daysLater: 1,
          status: "active",
          cents: 2222,
        });

        await addLeg(owner, renewed, {
          cohort: newest,
          index: 2,
          status: "unpaid",
          cents: 3333,
        });

        await addCohort(owner, await gift("jpy", "active"), {
          daysLater: -1,
          status: "unpaid",
          cents: 4444,
        });
        await addCohort(owner, await gift("kwd", "active"), {
          daysLater: 1,
          status: "unpaid",
          cents: 5555,
        });

        await expect(panelAnswer(owner, [donor])).resolves.toMatchObject([
          { amount_cents: 1111, currency: "jpy", uncollected: false },
          { amount_cents: 2222, currency: "usd", uncollected: false },
          { amount_cents: 5555, currency: "kwd", uncollected: true },
        ]);
        await expect(standings(owner)).resolves.toMatchObject({
          current: {
            monthly: [
              { currency: "jpy", cents: 1111 },
              { currency: "usd", cents: 2222 },
            ],
          },
          uncollected: { monthly: [{ currency: "kwd", cents: 5555 }] },
        });
      }));

    it("answers for a giver who may not be named exactly what the reader before this migration answered, and more only for a named partner", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const fund = await workerFund(owner);
        const named = await partnerOf(owner, "Named Partner");
        const hidden = await partnerOf(owner, "Hidden Partner", true);
        const kept = await partnerOf(owner, "Restricted Partner");
        await restrict(kept);
        let cents = 100;

        for (const giver of [
          { donor: named },
          { donor: named, anonymous: true },
          { donor: hidden },
          { donor: kept },
          {},
        ]) {
          for (const to of [{}, { fund }]) {
            for (const status of ["active", "past_due", "stop_pending"]) {
              for (const state of ["running", "paused", "uncollected"]) {
                cents += 1;

                const gift = await monthly(owner, {
                  ...giver,
                  ...to,
                  status,
                  amount: cents,
                });

                if (state === "paused") {
                  await hold(owner, gift, dayFrom(40));
                } else if (state === "uncollected") {
                  await atProvider(gift.leg, "paused");
                }
              }
            }
          }
        }

        const after = await panelAnswer(owner);

        await expect(
          panelAnswer(owner, [named, hidden, kept]),
        ).resolves.toEqual(after.filter((line) => line.donor_id === named));

        await role(db, null);
        await db.query(BEFORE_PANEL);
        const before = await panelAnswer(owner);

        const unnamed = (lines: typeof after) =>
          lines.filter((line) => line.donor_id === null);

        const mine = (lines: typeof after) =>
          lines.filter((line) => line.donor_id === named);

        expect(before).toHaveLength(9 * 5);
        expect(unnamed(before)).toHaveLength(9 * 4);
        expect(unnamed(after)).toEqual(unnamed(before));
        expect(mine(before)).toHaveLength(9);
        expect(mine(after)).toHaveLength(9 * 2);
      }));

    it("gives the paused amount per currency, and hides all of it once it holds an unnamed gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const steady = await partnerOf(owner, "Steady Partner");
        const resting = await partnerOf(owner, "Resting Partner");
        await monthly(owner, { donor: steady, amount: 1000 });

        for (const [amount, currency] of [
          [2500, "usd"],
          [3000, "jpy"],
          [4125, "kwd"],
          [500, "usd"],
        ] as const) {
          await hold(
            owner,
            await monthly(owner, { donor: resting, amount, currency }),
          );
        }

        const current = {
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 1000 }],
        };

        const named = {
          current,
          paused: {
            giver_count: 1,
            monthly: [
              { currency: "jpy", cents: 3000 },
              { currency: "kwd", cents: 4125 },
              { currency: "usd", cents: 3000 },
            ],
          },
          uncollected: NONE,
          named_donor_ids: [steady],
        };

        await expect(standings(owner)).resolves.toEqual(named);
        await expect(standings(owner, [resting])).resolves.toEqual({
          ...named,
          named_donor_ids: [],
        });

        await db.query("SAVEPOINT all_named");
        await restrict(resting);
        await expect(standings(owner)).resolves.toEqual({
          ...named,
          paused: { giver_count: 1, monthly: null },
        });
        await db.query("ROLLBACK TO SAVEPOINT all_named");

        await hold(
          owner,
          await monthly(owner, {
            donor: resting,
            amount: 777,
            anonymous: true,
          }),
        );

        const mixed = {
          ...named,
          paused: { giver_count: 2, monthly: null },
        };

        await expect(standings(owner)).resolves.toEqual(mixed);
        await expect(standings(owner, [resting, steady])).resolves.toEqual(
          mixed,
        );
        expect((await pages(owner)).support).toMatchObject({
          monthlyPartnerCount: 1,
          recurringMonthlyCents: 1000,
          pausedSupport: { partnerCount: 2, monthly: null },
        });
      }));

    it("hides the uncollected amount once it holds an unnamed gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const named = await partnerOf(owner, "Uncollected Partner");
        const unnamed = await partnerOf(owner, "Unnamed Partner");

        async function uncollected(gift: Monthly) {
          await role(db, null);
          await db.query(
            "UPDATE public.recurring_execution_legs SET p_status = 'unpaid' WHERE id = $1",
            [gift.leg],
          );
        }

        await uncollected(await monthly(owner, { donor: named, amount: 640 }));
        await expect(standings(owner)).resolves.toMatchObject({
          current: NONE,
          uncollected: {
            giver_count: 1,
            monthly: [{ currency: "usd", cents: 640 }],
          },
        });

        await uncollected(
          await monthly(owner, { donor: unnamed, amount: 85, anonymous: true }),
        );
        await expect(standings(owner)).resolves.toMatchObject({
          current: NONE,
          uncollected: { giver_count: 2, monthly: null },
        });
        expect((await pages(owner)).support).toMatchObject({
          uncollectedSupport: { partnerCount: 2, monthly: null },
        });
      }));

    it("flags a partner only for a named gift that runs now, and asking about one partner changes nothing else", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const resting = await partnerOf(owner, "Named Part Paused");
        const giving = await partnerOf(owner, "Gives And Pauses");
        await monthly(owner, { donor: resting, amount: 400, anonymous: true });
        await monthly(owner, { donor: giving, amount: 1100 });
        await hold(owner, await monthly(owner, { donor: resting, amount: 90 }));
        await hold(owner, await monthly(owner, { donor: giving, amount: 7 }));

        const answer = {
          current: {
            giver_count: 2,
            monthly: [{ currency: "usd", cents: 1500 }],
          },
          paused: { giver_count: 2, monthly: [{ currency: "usd", cents: 97 }] },
          uncollected: NONE,
          named_donor_ids: [giving],
        };

        await expect(standings(owner)).resolves.toEqual(answer);
        await expect(standings(owner, [giving])).resolves.toEqual(answer);

        for (const asked of [[], [resting]]) {
          await expect(standings(owner, asked)).resolves.toEqual({
            ...answer,
            named_donor_ids: [],
          });
        }
      }));

    it.each([
      ["active", "active", "current"],
      ["active", "trialing", "current"],
      ["past_due", "past_due", "current"],
      ["stop_pending", "active", "current"],
      ["stop_pending", "unpaid", "uncollected"],
      ["active", "paused", "uncollected"],
    ])(
      "a commitment that is %s and %s at the provider is %s",
      (status, provider, standing) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const owner = await missionaryIn(A);
          const donor = await partnerOf(owner, "Some Partner");
          const gift = await monthly(owner, { donor, status, amount: 900 });
          await role(db, null);
          await db.query(
            "UPDATE public.recurring_execution_legs SET p_status = $2 WHERE id = $1",
            [gift.leg, provider],
          );

          await expect(standings(owner)).resolves.toEqual({
            current: NONE,
            paused: NONE,
            uncollected: NONE,
            [standing]: {
              giver_count: 1,
              monthly: [{ currency: "usd", cents: 900 }],
            },
            named_donor_ids: standing === "current" ? [donor] : [],
          });
        }),
    );

    it("keeps counting a gift on an account Core lost, which can still charge the giver", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const donor = await partnerOf(owner, "Some Partner");
        await monthly(owner, { donor, amount: 900, ctrl: "control_lost" });

        await expect(standings(owner)).resolves.toEqual({
          current: {
            giver_count: 1,
            monthly: [{ currency: "usd", cents: 900 }],
          },
          paused: NONE,
          uncollected: NONE,
          named_donor_ids: [donor],
        });
      }));

    it("counts one giver once across an older pledge and a new gift, and an unnamed gift beside the pledge", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const moved = await partnerOf(owner, "Older And New");
        const apart = await partnerOf(owner, "Older And Unnamed");
        await pledge(owner, { donor: moved, amount: 1000 });
        await monthly(owner, { donor: moved, amount: 2000 });
        await pledge(owner, { donor: apart, amount: 400 });
        await monthly(owner, { donor: apart, amount: 50, anonymous: true });

        await expect(support(owner)).resolves.toEqual({
          giver_count: 3,
          monthly: [{ currency: "usd", cents: 3450 }],
          named_donor_ids: [moved, apart].toSorted(),
        });
      }));

    it("counts a gift with no donor record yet as one unnamed giver each", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        await monthly(owner, { amount: 1100 });
        await monthly(owner, { amount: 1200 });
        await monthly(owner, { amount: 1300, anonymous: true });

        await expect(support(owner)).resolves.toEqual({
          giver_count: 3,
          monthly: [{ currency: "usd", cents: 3600 }],
          named_donor_ids: [],
        });
      }));

    it("does not move the count or the total when a giver's name is hidden or shown", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const other = await missionaryIn(A);
        const donor = await partnerOf(owner, "Changing Mind");
        await monthly(owner, { donor, amount: 2000 });
        await monthly(owner, { donor, amount: 700, anonymous: true });
        await pledge(owner, { donor, amount: 300 });

        const figures = {
          giver_count: 2,
          monthly: [{ currency: "usd", cents: 3000 }],
        };

        await expect(support(owner)).resolves.toEqual({
          ...figures,
          named_donor_ids: [donor],
        });

        const change = async (
          preferences: { defaultAnonymousToRecipient?: boolean },
          worker: string | null,
        ) => {
          await role(db, null);
          await db.query(
            "UPDATE public.donors SET giving_preferences = $2, ministry_assignment_id = $3 WHERE id = $1",
            [donor, JSON.stringify(preferences), worker],
          );

          return await support(owner);
        };

        const unnamed = { ...figures, named_donor_ids: [] };
        const shown = { defaultAnonymousToRecipient: false };

        await expect(
          change({ defaultAnonymousToRecipient: true }, owner.worker),
        ).resolves.toEqual(unnamed);
        await expect(change({}, owner.worker)).resolves.toEqual(unnamed);
        await expect(change(shown, other.worker)).resolves.toEqual(unnamed);
        await expect(change(shown, null)).resolves.toEqual(unnamed);
        await expect(change(shown, owner.worker)).resolves.toEqual({
          ...figures,
          named_donor_ids: [donor],
        });
        await restrict(donor);
        await expect(support(owner)).resolves.toEqual(unnamed);
      }));

    it("answers the same for a hidden, unknown, colleague's or other organization's donor, whatever is asked", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const colleague = await missionaryIn(A);
        const stranger = await missionaryIn(B);
        const named = await partnerOf(owner, "Named Partner");
        const hidden = await partnerOf(owner, "Hidden Partner", true);
        const unset = await partnerOf(owner, "Unset Partner", null);
        const kept = await partnerOf(owner, "Restricted Partner");
        await restrict(kept);
        const unnamedGift = await partnerOf(owner, "Unnamed Gift");
        const theirs = await partnerOf(colleague, "Colleague Partner");
        const foreign = await partnerOf(stranger, "Foreign Partner");

        for (const donor of [named, hidden, unset, kept]) {
          await monthly(owner, { donor, amount: 1000 });
        }

        await pledge(owner, { donor: hidden, amount: 500 });
        await monthly(owner, {
          donor: unnamedGift,
          amount: 1000,
          anonymous: true,
        });
        await monthly(colleague, { donor: theirs, amount: 8000 });
        await monthly(stranger, { donor: foreign, amount: 9000 });

        const figures = {
          giver_count: 5,
          monthly: [{ currency: "usd", cents: 5500 }],
        };

        await expect(support(owner)).resolves.toEqual({
          ...figures,
          named_donor_ids: [named],
        });
        await expect(support(owner, [named, hidden, foreign])).resolves.toEqual(
          {
            ...figures,
            named_donor_ids: [named],
          },
        );

        for (const asked of [
          [],
          [hidden],
          [unset],
          [kept],
          [unnamedGift],
          [theirs],
          [foreign],
          [randomUUID()],
        ]) {
          await expect(support(owner, asked)).resolves.toEqual({
            ...figures,
            named_donor_ids: [],
          });
        }

        await expect(
          support(colleague, [named, theirs, foreign]),
        ).resolves.toEqual({
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 8000 }],
          named_donor_ids: [theirs],
        });
        await expect(
          support(stranger, [named, theirs, foreign]),
        ).resolves.toEqual({
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 9000 }],
          named_donor_ids: [foreign],
        });

        const { text, partners } = await pages(owner);

        expect(
          Object.fromEntries(
            partners.map((row) => [row.id, row.has_active_pledge]),
          ),
        ).toEqual({
          [named]: true,
          [hidden]: true,
          [unset]: false,
          [kept]: false,
          [unnamedGift]: false,
        });

        for (const word of [
          "Hidden Partner",
          "Unset Partner",
          "Restricted Partner",
          "Colleague Partner",
          "Foreign Partner",
          theirs,
          foreign,
        ]) {
          expect(text).not.toContain(word);
        }
      }));

    it("refuses staff, a donor, a worker without a record and a signed-out caller", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        await monthly(owner, { amount: 1000 });

        const office = await staff(db, A, "finance");
        const giver = await person(db, A, { link: true, donor: true });
        const unlinked = await person(db, A, {});
        await role(db, null);

        const member = async (user: string, kind: string) => ({
          user,
          tenant: A.tenant,
          assignment: readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
                 VALUES ($1, $2, $3, true) RETURNING id`,
                [user, A.tenant, kind],
              )
            ).rows[0],
          ),
        });

        for (const caller of [
          office,
          await member(giver.user, "donor"),
          await member(unlinked.user, "missionary"),
          { ...owner, tenant: B.tenant },
        ]) {
          await expect(ask(caller)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        await role(db, "anon");

        const signedOut = await attempt(
          db,
          "SELECT public.missionary_monthly_support() AS answer",
        );

        await role(db, null);
        expect(signedOut).toMatchObject({ ok: false, code: "42501" });
      }));

    it("keeps each currency in its own minor units, in two organizations", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const mixed = await missionaryIn(A);
        const dinar = await missionaryIn(A);
        const yen = await missionaryIn(B);
        await monthly(mixed, { amount: 2500, currency: "usd" });
        await monthly(mixed, { amount: 5000, currency: "jpy" });
        await monthly(mixed, { amount: 12_345, currency: "kwd" });
        await monthly(dinar, { amount: 12_345, currency: "kwd" });
        await monthly(dinar, { amount: 1005, currency: "kwd" });
        await monthly(yen, { amount: 5000, currency: "jpy" });
        await pledge(yen, {
          amount: 1000,
          currency: "jpy",
          frequency: "quarterly",
        });

        expect((await support(mixed)).monthly).toEqual([
          { currency: "jpy", cents: 5000 },
          { currency: "kwd", cents: 12_345 },
          { currency: "usd", cents: 2500 },
        ]);
        expect((await pages(mixed)).support).toMatchObject({
          monthlyPartnerCount: 3,
          recurringMonthlyCents: null,
          recurringCurrency: null,
        });
        expect((await pages(dinar)).support).toMatchObject({
          monthlyPartnerCount: 2,
          recurringMonthlyCents: 13_350,
          recurringCurrency: "KWD",
        });
        expect((await pages(yen)).support).toMatchObject({
          monthlyPartnerCount: 2,
          recurringMonthlyCents: 5333,
          recurringCurrency: "JPY",
        });
      }));

    it("counts older pledges as before: newest active one per giver, at its yearly rate, rounded once", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);

        const colleague = await missionaryIn(A);

        const committed = async (
          ...pledges: [frequency: string, amount: number][]
        ) => {
          await role(db, null);
          await db.query(
            "UPDATE public.donor_pledges SET status = 'cancelled' WHERE missionary_id = $1",
            [owner.worker],
          );

          for (const [index, [frequency, amount]] of pledges.entries()) {
            const donor = await partnerOf(owner, "Giver", index % 2 > 0);
            await pledge(owner, { donor, amount, frequency });
          }

          const { giver_count, monthly: totals } = await support(owner);
          expect(giver_count).toBe(pledges.length);

          return totals.map((total) => total.cents);
        };

        await expect(committed(["weekly", 1200])).resolves.toEqual([5200]);
        await expect(committed(["biweekly", 2400])).resolves.toEqual([5200]);
        await expect(committed(["Monthly", 5000])).resolves.toEqual([5000]);
        await expect(committed(["quarterly", 30_000])).resolves.toEqual([
          10_000,
        ]);
        await expect(committed(["annually", 6])).resolves.toEqual([1]);
        await expect(committed(["annual", 5])).resolves.toEqual([0]);
        await expect(committed(["yearly", 18])).resolves.toEqual([2]);
        await expect(committed(["semimonthly", 700])).resolves.toEqual([1400]);
        await expect(committed(["semi_annual", 600])).resolves.toEqual([100]);
        await expect(committed(["yearly", 5], ["annual", 5])).resolves.toEqual([
          1,
        ]);
        await expect(
          committed(["biweekly", 1001], ["biweekly", 1001], ["biweekly", 1001]),
        ).resolves.toEqual([6507]);

        const donor = await partnerOf(owner, "Not Monthly");
        await pledge(owner, { donor, frequency: "one-time" });
        await pledge(owner, { donor, frequency: null });
        await pledge(owner, { donor, status: "cancelled" });
        await pledge(owner, { donor, status: "paused", amount: 450 });
        await pledge(colleague, { donor, amount: 7000 });
        await pledge(owner, { amount: 3000, created: "2026-01-01T00:00:00Z" });
        await pledge(owner, { amount: 2000, created: "2026-02-01T00:00:00Z" });

        await expect(support(owner)).resolves.toMatchObject({
          giver_count: 4,
          monthly: [{ currency: "usd", cents: 8507 }],
        });
        expect((await standings(owner)).paused).toEqual({
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 450 }],
        });
        expect((await support(owner)).named_donor_ids).not.toContain(donor);
        await expect(support(colleague)).resolves.toEqual({
          giver_count: 1,
          monthly: [{ currency: "usd", cents: 7000 }],
          named_donor_ids: [],
        });
      }));

    it("picks a giver's newest older pledge to the microsecond", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const donor = await partnerOf(owner, "Quick Change");

        await pledge(owner, {
          donor,
          amount: 900,
          created: "2026-03-01T10:00:00.123400Z",
          id: `ffffffff-${randomUUID().slice(9)}`,
        });
        await pledge(owner, {
          donor,
          amount: 100,
          created: "2026-03-01T10:00:00.123900Z",
          id: `00000000-${randomUUID().slice(9)}`,
        });

        expect((await support(owner)).monthly).toEqual([
          { currency: "usd", cents: 100 },
        ]);
      }));

    it("counts a giver once when a pledge changes while Home loads", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        await role(db, null);

        const early = `00000000-${randomUUID().slice(9)}`;
        const late = `ffffffff-${randomUUID().slice(9)}`;
        const mover = await partnerOf(owner, "Moving Giver", true);

        await db.query(
          `INSERT INTO public.donor_pledges
             (tenant_id, donor_id, missionary_id, amount, frequency, status, currency, created_at)
           SELECT $1, NULL, $2, 1, 'one-time', 'active', 'usd', '2025-01-01'
             FROM generate_series(1, 700)`,
          [owner.tenant, owner.worker],
        );
        await pledge(owner, {
          id: early,
          donor: mover,
          amount: 1000,
          created: "2026-02-01T00:00:00Z",
        });
        await pledge(owner, {
          id: late,
          donor: mover,
          amount: 1000,
          created: "2026-01-01T00:00:00Z",
        });

        let changed = false;

        const paths = serve(owner, async (path, answer) => {
          const response = await answer();

          if (!changed && /pledge|supporter_monthly/.test(path)) {
            changed = true;
            await role(db, null);
            await db.query(
              "UPDATE public.donor_pledges SET created_at = '2026-03-01' WHERE id = $1",
              [late],
            );
          }

          return response;
        });

        const response = await homeGET(request(owner, "portal"));
        const text = await response.text();
        expect(response.status, text).toBe(200);
        expect(changed).toBe(true);
        expect(homeSchema.parse(JSON.parse(text)).portal.support).toMatchObject(
          { monthlyPartnerCount: 1, recurringMonthlyCents: 1000 },
        );
        expect(
          paths().filter((path) => path === "missionary_supporter_monthly"),
        ).toHaveLength(1);
        expect(paths()).not.toContain("missionary_own_pledge_rows");
      }));

    it("counts all of 1,201 monthly gifts and 1,201 older pledges", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        await many(owner, 1201, 1500);
        await db.query(
          `WITH added AS (
             INSERT INTO public.donors (tenant_id, party_id, name, giving_preferences)
             SELECT $1, public.donor_party_for_insert($1, NULL, 'Giver ' || n, NULL), 'Giver ' || n, '{}'
               FROM generate_series(1, 1201) AS n RETURNING id)
           INSERT INTO public.donor_pledges
             (tenant_id, donor_id, missionary_id, amount, frequency, status, currency)
           SELECT $1, added.id, $2, 200, 'monthly', 'active', 'usd' FROM added`,
          [owner.tenant, owner.worker],
        );

        expect((await pages(owner)).support).toMatchObject({
          monthlyPartnerCount: 2402,
          unnamedMonthlyPartnerCount: 2402,
          recurringMonthlyCents: 1201 * 1700,
        });
      }));

    it("shows an error, never zero, when the read fails", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await missionaryIn(A);
        const donor = await partnerOf(owner, "Some Partner");
        await monthly(owner, { donor, amount: 2500 });

        serve(owner, async (path, answer) =>
          path.endsWith("/missionary_supporter_monthly")
            ? Response.json(
                {
                  code: "57014",
                  message: "canceling statement",
                  details: null,
                  hint: null,
                },
                { status: 500 },
              )
            : await answer(),
        );

        const home = await homeGET(request(owner, "portal"));
        const homeText = await home.text();
        expect(home.status, homeText).toBe(200);
        expect(
          z
            .object({ portal: z.object({ support: z.looseObject({}) }) })
            .parse(JSON.parse(homeText)).portal.support,
        ).toMatchObject({
          monthlyPartnerCount: null,
          recurringMonthlyCents: null,
          recurringCurrency: null,
        });

        const partners = await donorsGET(request(owner, "donors"));
        const partnersText = await partners.text();
        expect(partners.status, partnersText).toBeGreaterThanOrEqual(500);
        expect(partnersText).not.toContain("has_active_pledge");
      }));

    it("creates two postgres-owned functions, one of them for signed-in callers only", async () => {
      const { rows } = await db.query(
        `SELECT p.oid::regprocedure::text AS name,
                pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef AS definer,
                p.provolatile AS volatility,
                p.proacl::text AS acl
           FROM pg_catalog.pg_proc AS p
          WHERE p.oid IN (to_regprocedure($1), to_regprocedure($2))
          ORDER BY p.prosecdef`,
        [READER, LINES],
      );

      expect(rows).toEqual([
        {
          name: LINES,
          owner: "postgres",
          definer: false,
          volatility: "s",
          acl: "{postgres=X/postgres}",
        },
        {
          name: "missionary_monthly_support(uuid[])",
          owner: "postgres",
          definer: true,
          volatility: "s",
          acl: "{postgres=X/postgres,authenticated=X/postgres}",
        },
      ]);

      const check =
        /-- Check begins\n([\s\S]+?)-- Check ends/.exec(
          readFileSync(MIGRATION, "utf-8"),
        )?.[1] ?? "";

      const answer = await db.query<{ committed: boolean }>(
        check.replaceAll(/^-- ?/gm, "").replace(/\)\);\s*$/, ")) AS committed"),
      );

      expect(answer.rows).toEqual([{ committed: true }]);
    });
  },
);
