import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { PATCH as decideRequest } from "../../../../packages/api/src/follower-requests/request";
import { POST as createTask } from "../../../../packages/api/src/missionary-portal/tasks";
import { commitment } from "../issue-2685/monthly-commitment-fixture";
import { postingKit } from "./donor-giving-posting-harness";
import { readRow, readRowId, readText } from "./postgres-result";
import { expectNoTrace, namedGiversKit } from "./worker-named-givers-fixture";
import type { Supporter, Worker } from "./worker-named-givers-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  endClean,
  inTx,
  person,
  role,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const HIDDEN_CENTS = 91_337;

const answerSchema = z.record(z.string(), z.json());

const readAnswer = (text: string) => answerSchema.parse(JSON.parse(text));

const SUPPORTER_COLUMNS = [
  "anniversary",
  "avatar_url",
  "birthday",
  "can_edit",
  "contact_wish",
  "created_at",
  "donor_is_restricted_party",
  "email",
  "first_gift_date",
  "frequency",
  "has_active_pledge",
  "id",
  "last_gift_date",
  "list_mark",
  "location",
  "mobile",
  "name",
  "named_to_worker",
  "organization",
  "own_partner",
  "phone",
  "place",
  "preferred_contact",
  "spouse",
  "website",
  "work_phone",
];

const NOT_FOR_A_GIVER = {
  anniversary: null,
  birthday: null,
  created_at: null,
  frequency: null,
  has_active_pledge: null,
  location: null,
  organization: null,
  spouse: null,
  website: null,
};

const NEW_READERS = [
  "public.missionary_supporters()",
  "public.missionary_supporter_names('{}')",
  "public.missionary_supporter_recent_gifts()",
  "public.missionary_supporter_gifts(gen_random_uuid())",
  "public.missionary_supporter_summary(now(), current_date)",
  "public.missionary_supporter_monthly()",
  "public.missionary_supporter_requests()",
];

describe.skipIf(!ADMIN_URL)(
  "a missionary sees who gave to them, and nothing of who gave without a name (real stack)",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);
    const givers = namedGiversKit(db, kit);

    const { supporter, give, read, everything } = givers;

    beforeAll(() => db.connect());

    afterAll(async () => {
      vi.unstubAllGlobals();
      await endClean(db);
    });

    async function world() {
      const w = await kit.world();
      await kit.directCorrections(w.admin);
      const owner = await givers.missionaryIn(w.A);

      return {
        ...w,
        owner,
        other: await givers.missionaryIn(w.A),
        ownerInB: await givers.alsoIn(owner, w.B),
        abroad: await givers.missionaryIn(w.B),
      };
    }

    const to = (who: Worker, amount: number) => [
      { amount, missionary: who.worker },
    ];

    const rowOf = async (who: Worker, giver: Supporter) =>
      (await read.partners(who)).donors.find((donor) => donor.id === giver.id);

    async function expectNamed(who: Worker, giver: Supporter, gift: string) {
      await expect(rowOf(who, giver)).resolves.toMatchObject({
        name: `Ada ${giver.last}`,
        email: giver.email,
        phone: giver.phone,
        mobile: giver.mobile,
        work_phone: giver.workPhone,
        is_anonymous: false,
      });

      const home = await read.home(who);
      expect(home.recentGifts).toContainEqual(
        expect.objectContaining({ id: gift, donorId: giver.id }),
      );
      expect(home.donorRelationships).toContainEqual(
        expect.objectContaining({
          id: giver.id,
          displayName: `Ada ${giver.last}`,
        }),
      );
      await expect(read.metrics(who)).resolves.toContainEqual(
        expect.objectContaining({ id: gift, donor_id: giver.id }),
      );
    }

    async function unknownAnswers(who: Worker, id: string) {
      return [
        await givers.ask.gifts(who, id),
        await givers.ask.recurring(who, id),
        ...(await Promise.all(
          ["missionary_supporter_names", "missionary_supporter_monthly"].map(
            async (reader) => {
              const answer = await asCaller(
                db,
                who,
                `SELECT to_jsonb(r) AS body FROM public.${reader}(ARRAY[$1]::uuid[]) AS r`,
                [id],
              );

              expect(answer.ok, answer.message).toBe(true);

              return JSON.stringify(answer.rows);
            },
          ),
        )),
      ];
    }

    async function postedBefore(
      side: Side,
      giver: Supporter,
      worker: Worker,
      days: number,
      anonymous = false,
    ) {
      await role(db, null);
      await db.query(
        `WITH gift AS (
           INSERT INTO public.posted_gifts (tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
             amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, receipt_ineligibility_reason,
             posted_by_mode, is_anonymous)
           VALUES ($1, gen_random_uuid()::text, 'manual', $2, $3, 2500, 0, 'usd', current_date - $6::integer,
             'issuer_tax_id_missing', 'issuer_tax_id_missing', 'human', $5)
           RETURNING id
         )
         INSERT INTO public.posted_gift_lines (tenant_id, posted_gift_id, legal_entity_id, currency, line_number,
           missionary_id, amount, is_fee_cover)
         SELECT $1, gift.id, $3, 'usd', 1, $4, 2500, false FROM gift`,
        [side.tenant, giver.id, side.entity, worker.worker, anonymous, days],
      );
    }

    async function olderGift(
      side: Side,
      giver: Supporter,
      worker: Worker,
      currency = "usd",
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.donations
           (tenant_id, donor_id, missionary_id, amount, currency, status, intake_format, gift_date)
         VALUES ($1, $2, $3, 7100, $4, 'completed', 'legacy_header', current_date - 60)`,
        [side.tenant, giver.id, worker.worker, currency],
      );
    }

    it("names online and imported givers on Partners, Home and Analytics, with the details the contract lists", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const online = await supporter(A);

        const silent = await supporter(A, {
          preferences: { defaultAnonymousToRecipient: true },
        });

        const first = await give(admin, A, online, to(owner, 5000));
        const second = await give(admin, A, silent, to(owner, 3000));
        await expectNamed(owner, online, first.id);
        await expectNamed(owner, silent, second.id);

        await expect(
          givers.ask.gifts(owner, online.id).then(readAnswer),
        ).resolves.toMatchObject({ gifts: [{ amount_cents: 5000 }] });
      }));

    it("names a giver of both kinds for the named gift only and shows nothing of the other", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const mixed = await supporter(A);
        await role(db, null);
        await db.query(
          `UPDATE public.donors
              SET birthday = '1980-05-04', anniversary = '2005-06-07', spouse = 'Sam',
                  location = 'Kampala', website = 'https://giver.test',
                  organization = 'Harbour Trust', frequency = 'monthly'
            WHERE id = $1`,
          [mixed.id],
        );
        const named = await give(admin, A, mixed, to(owner, 4000));

        const before = [
          await rowOf(owner, mixed),
          await givers.ask.gifts(owner, mixed.id),
        ];

        const hidden = await give(
          admin,
          A,
          mixed,
          to(owner, HIDDEN_CENTS),
          true,
        );

        await expectNamed(owner, mixed, named.id);
        await expect(rowOf(owner, mixed)).resolves.toEqual(before[0]);
        await expect(givers.ask.gifts(owner, mixed.id)).resolves.toBe(
          before[1],
        );

        const home = await read.home(owner);
        expect(home.recentGifts).toContainEqual(
          expect.objectContaining({ id: hidden.id, donorId: null }),
        );
        await expect(read.metrics(owner)).resolves.toContainEqual(
          expect.objectContaining({
            id: hidden.id,
            donor_id: null,
            amount: HIDDEN_CENTS,
          }),
        );

        const rows = await asCaller(
          db,
          owner,
          "SELECT to_jsonb(s) AS row FROM public.missionary_supporters() AS s",
        );

        expect(rows.rows).toHaveLength(1);
        const row = readRow(readRow(rows.rows[0]).row);
        expect(Object.keys(row).sort()).toEqual(SUPPORTER_COLUMNS);
        expect(row).toMatchObject({
          ...NOT_FOR_A_GIVER,
          own_partner: false,
          can_edit: false,
        });
      }));

    it("leaves no trace of anonymous, restricted, foreign or older-format givers in any answer", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB, owner, other, ownerInB, abroad } =
          await world();

        const anonymous = await supporter(A);
        const restricted = await supporter(A);
        const highRisk = await supporter(A);
        const older = await supporter(A);
        const theirs = await supporter(A);
        const foreign = await supporter(B);
        const foreignToOwner = await supporter(B);
        const reversed = await supporter(A);

        await give(admin, A, anonymous, to(owner, 5000), true);

        for (const giver of [restricted, highRisk]) {
          await give(admin, A, giver, to(owner, 5000));
        }

        await givers.restrict(restricted);
        await givers.restrict(highRisk, "high_risk");
        await olderGift(A, older, owner);
        await give(admin, A, theirs, to(other, 5000));
        await give(adminB, B, foreign, to(abroad, 5000));
        await give(adminB, B, foreignToOwner, to(ownerInB, 5000));

        const undone = await give(admin, A, reversed, to(owner, 5000));
        await kit.event(undone.stage, "refund", "succeeded", 5000);

        await commitment(db, A, {
          donor: anonymous.id,
          worker: owner.worker,
          anonymous: true,
        });
        await commitment(db, A, {
          donor: restricted.id,
          worker: owner.worker,
        });
        await givers.follow(anonymous, owner);
        await givers.follow(restricted, owner);

        const hidden = [
          anonymous,
          restricted,
          highRisk,
          older,
          theirs,
          foreign,
          foreignToOwner,
          reversed,
        ];

        expectNoTrace(await givers.shown(owner, hidden), hidden);
        expectNoTrace(
          await everything(owner, hidden),
          hidden.filter((giver) => giver !== reversed),
        );
        await expect(read.partners(owner)).resolves.toMatchObject({
          donors: [],
        });

        const nobody = await unknownAnswers(owner, randomUUID());

        for (const giver of hidden) {
          await expect(unknownAnswers(owner, giver.id)).resolves.toEqual(
            nobody,
          );
        }

        const inB = await everything(ownerInB, hidden);
        expect(inB).toContain(foreignToOwner.id);
        expectNoTrace(
          inB,
          hidden.filter((giver) => giver !== foreignToOwner),
        );
        await expect(
          read
            .followers(owner)
            .then((rows) => rows.map((row) => [row.donor_id, row.name])),
        ).resolves.toEqual([
          [null, "Anonymous partner"],
          [null, "Anonymous partner"],
        ]);
      }));

    it("follows corrections of who may be named, and of where the gift went", () =>
      inTx(db, async () => {
        const { A, admin, owner, other } = await world();
        const giver = await supporter(A);
        const gift = await give(admin, A, giver, to(owner, 5000));
        await expectNamed(owner, giver, gift.id);

        await kit.correct(admin, gift.id, "anonymity_correction", {
          anonymous: true,
        });
        expectNoTrace(await everything(owner, [giver]), [giver]);

        await kit.correct(admin, gift.id, "anonymity_correction", {
          anonymous: false,
        });
        await expectNamed(owner, giver, gift.id);

        const moved = await supporter(A);

        const fundOf = async (worker: Worker) => {
          await role(db, null);

          return readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
                 VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
                [A.tenant, A.entity, `Fund ${randomUUID()}`, worker.worker],
              )
            ).rows[0],
          );
        };

        const from = await fundOf(owner);
        const into = await fundOf(other);

        const transfer = await give(admin, A, moved, [
          { amount: 6000, fund: from },
        ]);

        await expectNamed(owner, moved, transfer.id);

        const line = readRow(
          (
            await db.query(
              "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1",
              [transfer.id],
            )
          ).rows[0],
        ).id;

        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_successors (tenant_id, posted_gift_id, revision, command_id, command_digest,
             action, posted_gift_line_id, previous_fund_id, fund_id, reason, actor_user_id, actor_assignment_id)
           VALUES ($1, $2, 1, gen_random_uuid(), decode(repeat('03', 32), 'hex'), 'fund_correction', $3, $4, $5,
             'Named givers fixture', $6, $7)`,
          [
            A.tenant,
            transfer.id,
            line,
            from,
            into,
            admin.user,
            admin.assignment,
          ],
        );

        expectNoTrace(await everything(owner, [moved]), [moved]);
        await expect(rowOf(owner, moved)).resolves.toBeUndefined();
        await expectNamed(other, moved, transfer.id);
      }));

    it("shows each worker only their own part of a split gift", () =>
      inTx(db, async () => {
        const { A, admin, owner, other } = await world();
        const giver = await supporter(A);

        const gift = await give(admin, A, giver, [
          ...to(owner, 3000),
          ...to(other, 7123),
        ]);

        await expectNamed(owner, giver, gift.id);
        await expectNamed(other, giver, gift.id);
        await expect(everything(owner, [giver])).resolves.not.toMatch(
          /7123|10123/,
        );
        await expect(everything(other, [giver])).resolves.not.toMatch(
          /3000|10123/,
        );
      }));

    it("lets the gift's own choice decide, whatever the donor's setting says", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();

        for (const preferences of [
          { defaultAnonymousToRecipient: true },
          { defaultAnonymousToRecipient: "yes" },
          [],
        ]) {
          const named = await supporter(A, { preferences });
          const gift = await give(admin, A, named, to(owner, 2500));
          await expectNamed(owner, named, gift.id);
        }

        const hidden = await supporter(A, {
          preferences: { defaultAnonymousToRecipient: false },
        });

        await give(admin, A, hidden, to(owner, 2500), true);
        expectNoTrace(await everything(owner, [hidden]), [hidden]);
        await expect(rowOf(owner, hidden)).resolves.toBeUndefined();
      }));

    it("keeps partners the missionary added as they are, and names one who gave with a name", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();

        const added = await supporter(A, {
          partnerOf: owner,
          preferences: { defaultAnonymousToRecipient: false },
        });

        const quiet = await supporter(A, {
          partnerOf: owner,
          preferences: { defaultAnonymousToRecipient: true },
        });

        const giver = await supporter(A);
        await give(admin, A, giver, to(owner, 2500));

        await expect(rowOf(owner, added)).resolves.toMatchObject({
          name: `Ada ${added.last}`,
          own_partner: true,
          can_edit: true,
        });
        await expect(rowOf(owner, quiet)).resolves.toMatchObject({
          name: "Anonymous partner",
          email: "",
          phone: "",
          own_partner: true,
          can_edit: false,
          last_gift_date: null,
        });
        await expect(rowOf(owner, giver)).resolves.toMatchObject({
          own_partner: false,
          can_edit: false,
        });
        await expect(
          read.picker(owner).then((rows) => rows.map((row) => row.id).sort()),
        ).resolves.toEqual([added.id, quiet.id].sort());

        await give(admin, A, quiet, to(owner, 2500));
        await expect(rowOf(owner, quiet)).resolves.toMatchObject({
          name: `Ada ${quiet.last}`,
          own_partner: true,
          can_edit: false,
        });
      }));

    it("shows a wish not to be contacted beside the details", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const noEmail = await supporter(A, { wish: "email" });
        const noContact = await supporter(A, { wish: "contact" });

        for (const giver of [noEmail, noContact]) {
          await give(admin, A, giver, to(owner, 2500));
        }

        await expect(rowOf(owner, noEmail)).resolves.toMatchObject({
          email: noEmail.email,
          contact_wish: "no_email",
        });
        await expect(rowOf(owner, noContact)).resolves.toMatchObject({
          email: noContact.email,
          phone: noContact.phone,
          contact_wish: "no_contact",
        });

        const quiet = await supporter(A, {
          partnerOf: owner,
          wish: "contact",
        });

        await expect(rowOf(owner, quiet)).resolves.toMatchObject({
          name: "Anonymous partner",
          contact_wish: null,
        });
      }));

    it("pages own partners and givers one at a time, each exactly once", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const expected: string[] = [];

        for (const index of [0, 1, 2]) {
          const partner = await supporter(A, { partnerOf: owner });
          const giver = await supporter(A);
          await give(admin, A, giver, to(owner, 1000 + index));

          if (index === 1) {
            await give(admin, A, partner, to(owner, 1500));
          }

          expected.push(partner.id, giver.id);
        }

        const seen: string[] = [];
        let offset: number | null = 0;

        while (offset !== null) {
          const page = await read.partners(owner, `limit=1&offset=${offset}`);
          seen.push(...page.donors.map((donor) => donor.id));
          offset = page.nextOffset;
        }

        expect(seen).toHaveLength(expected.length);
        expect(seen.toSorted()).toEqual(expected.toSorted());
      }));

    it("names a monthly giver only when both the monthly gift and a posted gift may be named, and gives a pledge to nobody new", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const monthly = await supporter(A);
        const quietMonthly = await supporter(A);
        const notYet = await supporter(A);
        const pledged = await supporter(A);
        const stoppedAndQuiet = await supporter(A);

        for (const giver of [monthly, quietMonthly, pledged, stoppedAndQuiet]) {
          await give(admin, A, giver, to(owner, 2500));
        }

        await commitment(db, A, { donor: monthly.id, worker: owner.worker });
        await commitment(db, A, {
          donor: quietMonthly.id,
          worker: owner.worker,
          anonymous: true,
          amount: HIDDEN_CENTS,
        });
        await commitment(db, A, { donor: notYet.id, worker: owner.worker });

        const stopped = await commitment(db, A, {
          donor: stoppedAndQuiet.id,
          worker: owner.worker,
          amount: 1900,
        });

        await db.query(
          "UPDATE public.recurring_execution_legs SET p_status = 'unpaid' WHERE id = $1",
          [stopped.leg],
        );
        await commitment(db, A, {
          donor: stoppedAndQuiet.id,
          worker: owner.worker,
          anonymous: true,
          amount: HIDDEN_CENTS,
        });
        await db.query(
          `INSERT INTO public.recurring_schedule_epochs
             (tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date, final_date)
           SELECT tenant_id, cohort_id, 2, cadence, giving_tz, anchor_date, anchor_day, effective_date, '2028-01-31'
             FROM public.recurring_schedule_epochs WHERE tenant_id = $1`,
          [A.tenant],
        );
        await db.query(
          `INSERT INTO public.donor_pledges
             (tenant_id, donor_id, missionary_id, amount, currency, frequency, status, total_paid, total_expected)
           VALUES ($1, $2, $3, 4321, 'usd', 'monthly', 'active', 0, 0)`,
          [A.tenant, pledged.id, owner.worker],
        );

        const badge = async (giver: Supporter) =>
          (await rowOf(owner, giver))?.has_active_pledge;

        await expect(badge(monthly)).resolves.toBe(true);
        await expect(badge(quietMonthly)).resolves.toBe(false);
        await expect(badge(pledged)).resolves.toBe(false);
        await expect(badge(stoppedAndQuiet)).resolves.toBe(false);
        await expect(rowOf(owner, pledged)).resolves.toMatchObject({
          recurring_donations: [],
        });

        await expect(read.recurring(owner, monthly.id)).resolves.toMatchObject([
          { donor_id: monthly.id, amount_cents: 2500, end_date: "2028-01-31" },
        ]);
        await expect(read.recurring(owner, quietMonthly.id)).resolves.toEqual(
          [],
        );

        const all = await read.recurring(owner);
        expect(all.flatMap((line) => line.donor_id ?? []).toSorted()).toEqual(
          [monthly.id, stoppedAndQuiet.id].toSorted(),
        );
        expect(
          all.filter((line) => line.donor_id === null).map(Object.keys),
        ).not.toContainEqual(expect.arrayContaining(["end_date"]));
        expectNoTrace(await everything(owner, [notYet]), [notYet]);
      }));

    it.each([
      ["active", 3, { giver_count: 0, monthly: [] }],
      ["paused", 2, { giver_count: 2, monthly: null }],
    ])(
      "keeps the monthly badge of a named monthly gift beside an older pledge that is %s, and tells nothing of the pledge",
      (status, current, paused) =>
        inTx(db, async () => {
          const { A, admin, owner } = await world();
          const both = await supporter(A);

          const added = await supporter(A, {
            partnerOf: owner,
            preferences: { defaultAnonymousToRecipient: false },
          });

          for (const giver of [both, added]) {
            await give(admin, A, giver, to(owner, 2500));
            await commitment(db, A, {
              donor: giver.id,
              worker: owner.worker,
              amount: 3500,
            });
          }

          const addPledge = async (giver: Supporter) =>
            await db.query(
              `INSERT INTO public.donor_pledges
                 (tenant_id, donor_id, missionary_id, amount, currency, frequency, status, total_paid, total_expected)
               VALUES ($1, $2, $3, 1234, 'usd', 'monthly', $4, 0, 0)`,
              [A.tenant, giver.id, owner.worker, status],
            );

          const monthly = async () => {
            const answer = await asCaller(
              db,
              owner,
              "SELECT public.missionary_supporter_monthly() AS answer",
            );

            expect(answer.ok, answer.message).toBe(true);

            return readRow(readRow(answer.rows[0]).answer);
          };

          await addPledge(added);
          await expect(monthly()).resolves.toMatchObject({
            current: { giver_count: 2 },
          });

          await addPledge(both);
          await expect(rowOf(owner, both)).resolves.toMatchObject({
            has_active_pledge: true,
            recurring_donations: [],
          });
          await expect(read.recurring(owner, both.id)).resolves.toMatchObject([
            { donor_id: both.id, amount_cents: 3500 },
          ]);

          const answer = await monthly();
          expect(answer.named_donor_ids).toEqual(
            expect.arrayContaining([both.id, added.id]),
          );
          expect(answer).toMatchObject({
            current: { giver_count: current },
            paused,
          });
        }),
    );

    it.each(["usd", "eur"])(
      "counts an older pledge in %s alike in both monthly readers, whoever gave it",
      (currency) =>
        inTx(db, async () => {
          const { A, admin, owner } = await world();
          const named = await supporter(A);
          const second = await supporter(A);
          await give(admin, A, named, to(owner, 2500));
          await commitment(db, A, {
            donor: named.id,
            worker: owner.worker,
            amount: 3500,
          });

          const { rows } = await db.query(
            `INSERT INTO public.donor_pledges
               (tenant_id, donor_id, missionary_id, amount, currency, frequency, status, total_paid, total_expected)
             VALUES ($1, $2, $3, 1234, $4, 'monthly', 'active', 0, 0) RETURNING id`,
            [A.tenant, named.id, owner.worker, currency],
          );

          const pledge = readRowId(rows[0]);

          const support = async (reader: string, ids: string[] | null) => {
            const answer = await asCaller(
              db,
              owner,
              `SELECT public.${reader}($1::uuid[]) AS answer`,
              [ids],
            );

            expect(answer.ok, answer.message).toBe(true);

            return readRow(readRow(answer.rows[0]).answer);
          };

          const expected = {
            current: {
              giver_count: 2,
              monthly:
                currency === "usd"
                  ? [{ currency, cents: 4734 }]
                  : [
                      { currency, cents: 1234 },
                      { currency: "usd", cents: 3500 },
                    ],
            },
            paused: { giver_count: 0, monthly: [] },
            uncollected: { giver_count: 0, monthly: [] },
          };

          for (const pledger of [named, second]) {
            await role(db, null);
            await db.query(
              "UPDATE public.donor_pledges SET donor_id = $2 WHERE id = $1",
              [pledge, pledger.id],
            );

            for (const ids of [null, [named.id]]) {
              await expect(
                support("missionary_monthly_support", ids),
              ).resolves.toEqual({ ...expected, named_donor_ids: [] });
              await expect(
                support("missionary_supporter_monthly", ids),
              ).resolves.toEqual({ ...expected, named_donor_ids: [named.id] });
            }
          }
        }),
    );

    it.each([
      [
        "paused",
        `INSERT INTO public.recurring_pause_events
           (tenant_id, group_id, cohort_id, event_num, kind, starts_on, by_kind)
         SELECT tenant_id, group_id, id, 1, 'opened', current_date - 1, 'system'
           FROM public.recurring_cohorts WHERE id = $1`,
      ],
      [
        "uncollected",
        "UPDATE public.recurring_execution_legs SET p_status = 'unpaid' WHERE cohort_id = $1",
      ],
    ])(
      "withholds the %s amount in both monthly readers once a gift without a donor record is part of it",
      (standing, change) =>
        inTx(db, async () => {
          const { A, admin, owner } = await world();

          const named = await supporter(A, {
            partnerOf: owner,
            preferences: { defaultAnonymousToRecipient: false },
          });

          await give(admin, A, named, to(owner, 2500));

          const add = async (donor: string | null, amount: number) => {
            const gift = await commitment(db, A, {
              donor,
              worker: owner.worker,
              amount,
            });

            await db.query(change, [gift.cohort]);
          };

          const expectBoth = async (expected: {
            giver_count: number;
            monthly: { currency: string; cents: number }[] | null;
          }) => {
            for (const reader of [
              "missionary_monthly_support",
              "missionary_supporter_monthly",
            ]) {
              const answer = await asCaller(
                db,
                owner,
                `SELECT public.${reader}() AS answer`,
              );

              expect(answer.ok, answer.message).toBe(true);
              expect(
                readRow(readRow(answer.rows[0]).answer)[standing],
                reader,
              ).toEqual(expected);
            }
          };

          await add(named.id, 3500);
          await expectBoth({
            giver_count: 1,
            monthly: [{ currency: "usd", cents: 3500 }],
          });

          await add(null, 1234);
          await expectBoth({ giver_count: 2, monthly: null });
        }),
    );

    it("gives no median for a year with gifts in two currencies", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await supporter(A);
        await give(admin, A, giver, to(owner, 2500));

        const month = new Date().toISOString().slice(0, 7);

        const lastYear = async () =>
          readAnswer(
            await givers.ask.metrics(owner, `?months=25&month=${month}`),
          );

        await olderGift(A, giver, owner, "USD");
        await expect(lastYear()).resolves.toMatchObject({
          lastYear: { giftCount: 2, medianGiftCents: 4800 },
        });

        await olderGift(A, giver, owner, "eur");
        await expect(lastYear()).resolves.toMatchObject({
          lastYear: { giftCount: 3, medianGiftCents: null },
        });
      }));

    it("marks the list anew when a named gift moves, adds or withdraws somebody, and for nothing a missionary may not see", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const [early, late] = [await supporter(A), await supporter(A)];

        await postedBefore(A, early, owner, 1000);
        await postedBefore(A, late, owner, 900);

        const pages = async () => {
          const at = async (offset: number) =>
            await read.partners(owner, `limit=1&offset=${offset}`);

          const [first, second] = [await at(0), await at(1)];
          expect(first.listMark).toEqual(expect.any(String));
          expect(second.listMark).toBe(first.listMark);

          return {
            mark: first.listMark,
            order: [...first.donors, ...second.donors].map((row) => row.id),
          };
        };

        const before = await pages();
        expect(before.order).toEqual([late.id, early.id]);

        await give(admin, A, early, to(owner, HIDDEN_CENTS), true);
        await give(admin, A, await supporter(A), to(owner, 700), true);
        await expect(pages()).resolves.toEqual(before);

        const again = await give(admin, A, early, to(owner, 900));

        const moved = await pages();
        expect(moved.order).toEqual([early.id, late.id]);
        expect(moved.mark).not.toBe(before.mark);

        const added = await supporter(A);
        await give(admin, A, added, to(owner, 900));
        const arrived = await pages();
        expect(arrived.mark).not.toBe(moved.mark);

        await kit.correct(admin, again.id, "anonymity_correction", {
          anonymous: true,
        });
        await expect(pages().then(({ mark }) => mark)).resolves.not.toBe(
          arrived.mark,
        );
      }));

    it("leaves a restricted partner of the missionary as a row without a name, and says nothing else about them", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();

        const partner = await supporter(A, {
          partnerOf: owner,
          preferences: { defaultAnonymousToRecipient: false },
          wish: "contact",
        });

        await give(admin, A, partner, to(owner, 2500));
        await givers.restrict(partner);

        await expect(rowOf(owner, partner)).resolves.toMatchObject({
          name: "Anonymous partner",
          email: "",
          phone: "",
          last_gift_date: null,
          contact_wish: null,
          is_anonymous: true,
          can_edit: false,
        });
        expectNoTrace(await everything(owner, [partner]), [
          { ...partner, id: "not checked: the row keeps its id" },
        ]);
      }));

    it("names in tasks whom Partners names, and nobody else", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const hides = { defaultAnonymousToRecipient: true };

        const partners = {
          named: await supporter(A, { partnerOf: owner, preferences: hides }),
          silent: await supporter(A, { partnerOf: owner, preferences: hides }),
          unnamedGift: await supporter(A, {
            partnerOf: owner,
            preferences: hides,
          }),
          restricted: await supporter(A, { partnerOf: owner }),
        };

        const giver = await supporter(A);

        for (const [partner, anonymous] of [
          [partners.named, false],
          [partners.unnamedGift, true],
          [partners.restricted, false],
          [giver, false],
        ] as const) {
          await give(admin, A, partner, to(owner, 2500), anonymous);
        }

        await givers.restrict(partners.restricted);
        await role(db, null);

        for (const [title, partner] of [
          ...Object.entries(partners),
          ["giver", giver] as const,
          ["nobody", { id: null }] as const,
        ]) {
          await db.query(
            `INSERT INTO public.missionary_tasks
               (tenant_id, ministry_assignment_id, donor_id, title, status, priority, task_type, sort_key)
             VALUES ($1, $2, $3, $4, 'not_started', 'none', 'to_do', 1)`,
            [A.tenant, owner.worker, partner.id, title],
          );
        }

        const { named } = partners;
        const seen = [named.id, `Ada ${named.last}`, named.email, true];

        const expected = {
          named: seen,
          silent: [partners.silent.id, null, null, false],
          unnamedGift: [partners.unnamedGift.id, null, null, false],
          restricted: [partners.restricted.id, null, null, false],
          giver: [null, null, null, false],
          nobody: [null, null, null, false],
        };

        const list = await asCaller(
          db,
          owner,
          `SELECT title, jsonb_build_array(donor_id, donor_name, donor_email, donor_named_to_worker) AS who
             FROM public.missionary_own_tasks()`,
        );

        expect(list.ok, list.message).toBe(true);
        expect(
          Object.fromEntries(
            list.rows.map((row) => [readRow(row).title, readRow(row).who]),
          ),
        ).toEqual(expected);

        const page = async (search: string | null) => {
          const answer = await asCaller(
            db,
            owner,
            `SELECT task ->> 'title' AS title,
                    jsonb_build_array(task -> 'donor_id', task -> 'donor_name', task -> 'donor_email', task -> 'donor_named') AS who
               FROM jsonb_array_elements(
                 public.missionary_task_page(p_view => 'all', p_search => $1) -> 'tasks') AS task`,
            [search],
          );

          expect(answer.ok, answer.message).toBe(true);

          return Object.fromEntries(
            answer.rows.map((row) => [
              readText(readRow(row).title),
              readRow(row).who,
            ]),
          );
        };

        await expect(page(null)).resolves.toEqual(expected);
        await expect(page(named.last)).resolves.toEqual({ named: seen });

        for (const partner of [
          partners.silent,
          partners.unnamedGift,
          partners.restricted,
          giver,
        ]) {
          await expect(page(partner.last)).resolves.toEqual({});
        }

        await expect(
          page("Anonymous partner").then((found) => Object.keys(found).sort()),
        ).resolves.toEqual(["restricted", "silent", "unnamedGift"]);

        for (const [partner, shown] of [
          [named, { name: `Ada ${named.last}`, email: named.email }],
          [partners.silent, { name: "Anonymous partner", email: null }],
        ] as const) {
          const response = await createTask(
            givers.request(owner, "/api/missionary/tasks", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "idempotency-key": randomUUID(),
              },
              body: JSON.stringify({
                title: "Say thank you",
                donor_id: partner.id,
              }),
            }),
          );

          const body = await response.text();
          expect(response.status, body).toBe(201);
          expect(JSON.parse(body)).toMatchObject({
            task: { donor_id: partner.id, donor: { id: partner.id, ...shown } },
          });
        }
      }));

    it("names a follower who gave with a name, before and after the decision", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await supporter(A);
        const anonymous = await supporter(A);
        await give(admin, A, giver, to(owner, 2500));
        await give(admin, A, anonymous, to(owner, 2500), true);

        const requests = {
          giver: await givers.follow(giver, owner),
          anonymous: await givers.follow(anonymous, owner),
        };

        const rows = await read.followers(owner);
        expect(rows).toContainEqual(
          expect.objectContaining({
            id: requests.giver,
            donor_id: giver.id,
            name: `Ada ${giver.last}`,
            is_donor: true,
          }),
        );
        expect(rows).toContainEqual(
          expect.objectContaining({
            id: requests.anonymous,
            donor_id: null,
            name: "Anonymous partner",
            is_donor: false,
          }),
        );

        const decide = async (requestId: string) => {
          const response = await decideRequest(
            givers.request(owner, `/api/follower-requests/${requestId}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ status: "approved" }),
            }),
            { params: Promise.resolve({ requestId }) },
          );

          const body = await response.text();
          expect(response.status, body).toBe(200);

          return body;
        };

        expect(JSON.parse(await decide(requests.giver))).toMatchObject({
          request: { donor_id: giver.id, name: `Ada ${giver.last}` },
        });
        expectNoTrace(await decide(requests.anonymous), [anonymous]);
      }));

    it("counts a giver who gave again among the partners who stayed", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const stayed = await supporter(A);
        const hidden = await supporter(A);

        for (const [giver, anonymous] of [
          [stayed, false],
          [hidden, true],
        ] as const) {
          await give(admin, A, giver, to(owner, 2500), anonymous);
          await postedBefore(A, giver, owner, 400, anonymous);
        }

        const month = new Date().toISOString().slice(0, 7);

        await expect(
          givers.ask
            .metrics(owner, `?months=25&month=${month}`)
            .then(readAnswer),
        ).resolves.toMatchObject({
          lastYear: { giftCount: 2, priorPartners: 1, retainedPartners: 1 },
        });
      }));

    it("keeps every one of 1,200 givers named in the gift list", () =>
      inTx(db, async () => {
        const { A, owner } = await world();
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          `WITH people AS (
             SELECT gen_random_uuid() AS party, gen_random_uuid() AS donor, gen_random_uuid() AS gift, n
               FROM generate_series(1, 1200) AS n
           ), parties AS (
             INSERT INTO public.parties (id, tenant_id, display_name)
             SELECT party, $1, 'Giver ' || n FROM people
           ), donors AS (
             INSERT INTO public.donors (id, tenant_id, party_id, name)
             SELECT donor, $1, party, 'Giver ' || n FROM people
           ), gifts AS (
             INSERT INTO public.posted_gifts (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
               amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, receipt_ineligibility_reason,
               posted_by_mode, is_anonymous)
             SELECT gift, $1, gift::text, 'manual', donor, $2, 100, 0, 'usd', current_date - 1,
                    'issuer_tax_id_missing', 'issuer_tax_id_missing', 'human', false FROM people
           )
           INSERT INTO public.posted_gift_lines (tenant_id, posted_gift_id, legal_entity_id, currency, line_number,
             missionary_id, amount, is_fee_cover)
           SELECT $1, gift, $2, 'usd', 1, $3, 100, false FROM people`,
          [A.tenant, A.entity, owner.worker],
        );
        await db.query("SET LOCAL session_replication_role = 'origin'");

        const gifts = await read.metrics(owner);
        expect(gifts).toHaveLength(1200);
        expect(gifts.filter((gift) => gift.donor_id === null)).toEqual([]);

        const page = await read.partners(owner, "limit=100&offset=1100");
        expect(page).toMatchObject({ hasMore: false, nextOffset: null });
        expect(page.donors).toHaveLength(100);
      }));

    it("refuses anyone who is not a missionary of the organization, and gives a missionary no gift rows directly", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await supporter(A);
        await give(admin, A, giver, to(owner, 2500));

        const giftRows = await asCaller(
          db,
          owner,
          "SELECT id, donor_id FROM public.donations",
        );

        expect(giftRows.ok ? giftRows.rows : []).toEqual([]);

        const donor = await person(db, A, { link: true, donor: true });
        await role(db, null);

        const membership = readRowId(
          (
            await db.query(
              `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
               VALUES ($1, $2, 'donor', true) RETURNING id`,
              [donor.user, A.tenant],
            )
          ).rows[0],
        );

        const asDonor = {
          user: readText(donor.user),
          tenant: A.tenant,
          assignment: membership,
        };

        const readers = [
          ...NEW_READERS,
          `public.missionary_supporter_recurring('${A.tenant}')`,
        ];

        for (const reader of readers) {
          const sql = `SELECT * FROM ${reader}`;

          for (const caller of [admin, asDonor]) {
            await expect(asCaller(db, caller, sql)).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
          }

          for (const direct of ["anon", "service_role"] as const) {
            await role(db, direct);
            await expect(attempt(db, sql, [])).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
            await role(db, null);
          }

          await expect(asCaller(db, owner, sql)).resolves.toMatchObject({
            ok: true,
          });
        }

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [owner.assignment],
        );

        for (const reader of readers) {
          await expect(
            asCaller(db, owner, `SELECT * FROM ${reader}`),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }
      }));

    it("still refuses to change a giver who is not an assigned partner", () =>
      inTx(db, async () => {
        const { A, admin, owner } = await world();
        const giver = await supporter(A);
        await give(admin, A, giver, to(owner, 2500));

        const edit = await asCaller(
          db,
          owner,
          "SELECT * FROM public.update_missionary_partner($1, $2, $3::jsonb)",
          [A.tenant, giver.id, JSON.stringify({ phone: "+1 555 9999" })],
        );

        const note = await asCaller(
          db,
          owner,
          `SELECT * FROM public.record_missionary_partner_activity(
             p_tenant_id => $1, p_donor_id => $2, p_type => 'note', p_title => 'Note',
             p_note => 'Called', p_date => now(), p_idempotency_key => NULL)`,
          [A.tenant, giver.id],
        );

        expect(edit.ok ? edit.rows : []).toEqual([
          { update_missionary_partner: null },
        ]);
        expect(note.ok ? note.rows : []).toEqual([]);

        await expect(rowOf(owner, giver)).resolves.toMatchObject({
          phone: giver.phone,
        });
      }));
  },
);
