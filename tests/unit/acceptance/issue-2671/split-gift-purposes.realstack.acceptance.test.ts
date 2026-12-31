import { readFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import type { Database } from "@asym/database/types";

import { loadAnnualActivity } from "../../../../packages/api/src/donor-portal/annual-activity";
import { buildDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/model";
import type {
  DonorPortalDonationRow,
  DonorPostedGiftLine,
} from "../../../../packages/api/src/donor-portal/model";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
} from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import {
  asCaller,
  existingDonor,
  feeFund,
  inTx,
  role,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

const donationRow = z.custom<DonorPortalDonationRow>(
  (value) => z.looseObject({ id: z.string() }).safeParse(value).success,
);

const postedLine = z.custom<DonorPostedGiftLine>(
  (value) =>
    z.looseObject({ posted_gift_id: z.string() }).safeParse(value).success,
);

const giftPage = z.array(
  z.looseObject({
    donation: donationRow.nullable(),
    posted_lines: z.array(postedLine),
  }),
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the split gift database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-139: a donor reads each purpose of a split gift with its own amount",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = ledgerKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type Login = Awaited<ReturnType<typeof kit.login>>;

    async function giftPageOf(who: Login) {
      const page = await asCaller(
        db,
        who,
        "select donation, posted_lines from public.donor_own_gift_page('',100)",
      );

      expect(page.ok, page.message).toBe(true);

      return readRows(page.rows);
    }

    async function portalDonations(who: Login) {
      const rows = giftPage.parse(await giftPageOf(who));

      const { donations } = buildDonorPortalSnapshot({
        profile: {
          id: who.user,
          email: null,
          first_name: null,
          last_name: null,
          display_name: null,
          full_name: null,
          phone: null,
          avatar_url: null,
        },
        donor: {
          id: "donor",
          tenant_id: who.tenant,
          name: null,
          email: null,
          phone: null,
          mobile: null,
          preferred_contact: null,
          avatar_url: null,
          location: null,
          status: null,
          giving_preferences: null,
          total_given: null,
          first_gift_date: null,
          last_gift_date: null,
          last_gift_amount: null,
          gift_count: null,
          frequency: null,
          joined_date: null,
          receipt_email_frequency: null,
          default_update_frequency: null,
          preferred_language: null,
          do_not_contact: null,
          do_not_email: null,
          has_active_pledge: null,
        },
        pledges: [],
        feedPreferences: null,
        donations: rows.flatMap((row) => row.donation ?? []),
        postedGiftLines: rows.flatMap((row) => row.posted_lines),
      });

      return donations;
    }

    async function portalGifts(who: Login) {
      return (await portalDonations(who)).map((gift) => ({
        id: gift.id,
        shownAs: gift.designation.name,
        cents: gift.amountCents,
        refunded: gift.refundedAmountCents,
        purposes: gift.purposes?.map((purpose) => [
          purpose.name,
          purpose.amountCents,
        ]),
        feeCover: gift.feeCoverCents,
      }));
    }

    async function exportedGifts(who: Login, year: number) {
      const answer = await asCaller(
        db,
        who,
        "select * from public.donor_annual_activity($1) order by page_number",
        [year],
      );

      expect(answer.ok, answer.message).toBe(true);

      const pages = answer.rows.map((page) => {
        const row = readRow(page);

        return {
          ...row,
          page_number: Number(row.page_number),
          gift_count: Number(row.gift_count),
        };
      });

      const client = createClient<Database>("https://api.test", "test-key", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: async (input) => {
            expect(new URL(new Request(input).url).pathname).toBe(
              "/rest/v1/rpc/donor_annual_activity",
            );

            return Response.json(pages, {
              headers: {
                "content-range": `0-${pages.length - 1}/${pages.length}`,
              },
            });
          },
        },
      });

      const { gifts } = await loadAnnualActivity(client, year);

      return gifts.map((gift) => ({
        id: gift.id,
        designation: gift.designation,
        gross: gift.gross,
        refunded: gift.refunded,
        purposes: gift.purposes?.map((purpose) => [
          purpose.name,
          purpose.gross,
        ]),
        feeCover: gift.fee_cover,
      }));
    }

    async function giftYear(gift: string) {
      return readInteger(
        readRow(
          (
            await kit.rows(
              "select extract(year from gift_date)::int as year from public.posted_gifts where id=$1",
              [gift],
            )
          )[0],
        ).year,
      );
    }

    async function fund(side: Side, name: string, missionary?: string) {
      return readRowId(
        (
          await kit.rows(
            "insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) values($1,$2,$3,$4,'direct_link_only') returning id",
            [side.tenant, side.entity, name, missionary ?? null],
          )
        )[0],
      );
    }

    async function splitWorld() {
      const { A, B, admin } = await kit.world();
      await kit.directCorrections(admin);
      const partner = await worker(db, A, "standard");
      const partnerFund = await fund(A, "Private fund label", partner);

      const stage = await kit.stage(A, admin, {
        lines: [
          { amount: 6001 },
          { amount: 3899, fund: partnerFund },
          { amount: 100, fund: await feeFund(db, A), fee: true },
        ],
      });

      const owner = await kit.login(A, stage.giver.id);

      return { A, B, admin, partner, stage, owner };
    }

    const split = [
      ["R1a fund", 6001],
      ["Field partner", 3899],
    ];

    it("keeps one designation and its processing fee through posting and a refund", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();

        const stage = await kit.stage(A, admin, {
          lines: [
            { amount: 10_000 },
            { amount: 330, fund: await feeFund(db, A), fee: true },
          ],
        });

        const owner = await kit.login(A, stage.giver.id);

        const shown = {
          id: stage.donation,
          shownAs: "R1a fund",
          cents: 10_330,
          refunded: 0,
          purposes: [["R1a fund", 10_000]],
          feeCover: 330,
        };

        await expect(portalGifts(owner)).resolves.toEqual([shown]);
        const { posted_gift_id: gift } = await kit.approve(stage);
        const year = await giftYear(gift);

        const exported = {
          id: stage.donation,
          designation: "R1a fund",
          gross: 10_330,
          refunded: 0,
          purposes: [["R1a fund", 10_000]],
          feeCover: 330,
        };

        await expect(portalGifts(owner)).resolves.toEqual([shown]);
        await expect(exportedGifts(owner, year)).resolves.toEqual([exported]);
        await kit.event(stage, "refund", "succeeded", 1033);
        await expect(portalGifts(owner)).resolves.toEqual([
          { ...shown, refunded: 1033 },
        ]);
        await expect(portalDonations(owner)).resolves.toMatchObject([
          { purposes: [{ amountCents: 10_000, keptCents: 9000 }] },
        ]);
        await expect(exportedGifts(owner, year)).resolves.toEqual([
          { ...exported, refunded: 1033 },
        ]);
        await kit.event(stage, "refund", "succeeded", 9297);
        await expect(exportedGifts(owner, year)).resolves.toEqual([
          { ...exported, refunded: 10_330 },
        ]);
      }));

    it("before and after posting, for that donor only", () =>
      inTx(db, async () => {
        const { A, B, stage, owner } = await splitWorld();

        const neighbour = await kit.login(
          A,
          await existingDonor(db, A, { name: "Other donor" }),
        );

        const outsider = await kit.login(
          B,
          await existingDonor(db, B, { name: "Other organization" }),
        );

        const shown = {
          id: stage.donation,
          shownAs: "2 purposes",
          cents: 10_000,
          refunded: 0,
          purposes: split,
          feeCover: 100,
        };

        await expect(portalGifts(owner)).resolves.toEqual([shown]);

        const { posted_gift_id: gift } = await kit.approve(stage);
        const year = await giftYear(gift);

        await expect(portalGifts(owner)).resolves.toEqual([shown]);
        await expect(exportedGifts(owner, year)).resolves.toEqual([
          {
            id: stage.donation,
            designation: "R1a fund, Field partner",
            gross: 10_000,
            refunded: 0,
            purposes: split,
            feeCover: 100,
          },
        ]);

        for (const other of [neighbour, outsider]) {
          await expect(portalGifts(other)).resolves.toEqual([]);
          await expect(exportedGifts(other, year)).resolves.toEqual([]);
        }
      }));

    it("still with the amounts given after part of it, and then all of it, was refunded", () =>
      inTx(db, async () => {
        const { stage, owner } = await splitWorld();
        const { posted_gift_id: gift } = await kit.approve(stage);
        const year = await giftYear(gift);

        for (const [refund, refunded] of [
          [2000, 2000],
          [8000, 10_000],
        ] as const) {
          await kit.event(stage, "refund", "succeeded", refund);
          await expect(portalGifts(owner)).resolves.toEqual([
            {
              id: stage.donation,
              shownAs: "2 purposes",
              cents: 10_000,
              refunded,
              purposes: split,
              feeCover: 100,
            },
          ]);
          await expect(exportedGifts(owner, year)).resolves.toMatchObject([
            { gross: 10_000, refunded, purposes: split, feeCover: 100 },
          ]);
        }
      }));

    it("with a corrected amount, a moved purpose, and one purpose again once both lines are for it", () =>
      inTx(db, async () => {
        const { A, admin, stage, owner } = await splitWorld();
        const { posted_gift_id: gift } = await kit.approve(stage);
        const year = await giftYear(gift);
        const relief = await fund(A, "Winter Relief");

        await kit.correct(admin, gift, "amount_correction", {
          amountCents: 5000,
        });

        const corrected = await kit.rows(
          `select l.line_number::int as line, (l.amount + coalesce(sum(e.amount_delta_cents),0))::int as cents
             from public.posted_gift_lines l
             left join public.posted_gift_entries e on (e.tenant_id,e.posted_gift_line_id)=(l.tenant_id,l.id)
            where l.posted_gift_id=$1 group by l.id, l.line_number, l.amount order by l.line_number`,
          [gift],
        );

        const [first, second, fee] = corrected.map((row) =>
          readInteger(row.cents),
        );

        expect((first ?? 0) + (second ?? 0) + (fee ?? 0)).toBe(5000);
        expect(first).toBeLessThan(6001);

        await kit.correct(admin, gift, "fund_correction", {
          lineId: await kit.lineId(gift, 2),
          fundId: relief,
        });

        const moved = [
          ["R1a fund", first],
          ["Winter Relief", second],
        ];

        await expect(portalGifts(owner)).resolves.toMatchObject([
          {
            shownAs: "2 purposes",
            cents: 5000,
            purposes: moved,
            feeCover: fee,
          },
        ]);
        await expect(exportedGifts(owner, year)).resolves.toMatchObject([
          {
            designation: "R1a fund, Winter Relief",
            gross: 5000,
            purposes: moved,
            feeCover: fee,
          },
        ]);

        await kit.correct(admin, gift, "fund_correction", {
          lineId: await kit.lineId(gift, 1),
          fundId: relief,
        });

        await expect(portalGifts(owner)).resolves.toMatchObject([
          {
            shownAs: "Winter Relief",
            cents: 5000,
            purposes: [
              ["Winter Relief", first],
              ["Winter Relief", second],
            ],
            feeCover: fee,
          },
        ]);
        await expect(exportedGifts(owner, year)).resolves.toMatchObject([
          {
            gross: 5000,
            purposes: [
              ["Winter Relief", first],
              ["Winter Relief", second],
            ],
            feeCover: fee,
          },
        ]);
      }));

    async function refundLine(
      side: Side,
      gift: string,
      line: number,
      cents: number,
    ) {
      await kit.rows(
        "insert into public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key) values($1,$2,$3,$4,'usd','refund_reversal',$5,gen_random_uuid()::text)",
        [side.tenant, gift, await kit.lineId(gift, line), side.entity, -cents],
      );
    }

    it.each([
      ["nothing was refunded", 0],
      ["part of it was refunded", 1500],
    ])(
      "A-7: with the amounts given after an imported gift is voided, when %s before (red: $0.00, or only the refunded part)",
      (_name, refunded) =>
        inTx(db, async () => {
          const { A, admin } = await kit.world();
          await kit.directCorrections(admin);
          const one = await kit.importedGift(A, [2500, 7400], { fee: 100 });
          const owner = await kit.login(A, one.donor);
          await kit.correct(admin, one.id, "fund_correction", {
            lineId: await kit.lineId(one.id, 2),
            fundId: await fund(A, "Winter Relief"),
          });

          if (refunded > 0) {
            await refundLine(A, one.id, 2, refunded);
          }

          await kit.correct(admin, one.id, "imported_void", {});

          await expect(portalDonations(owner)).resolves.toMatchObject([
            {
              id: one.id,
              status: "Voided",
              amountCents: 10_000,
              amount: 100,
              refundedAmountCents: 0,
              purposes: [
                { name: "R1a fund", amountCents: 2500 },
                { name: "Winter Relief", amountCents: 7400 },
              ],
              feeCoverCents: 100,
            },
          ]);
        }),
    );

    it("A-7: with every other gift read as before: paid, refunded, disputed, corrected and imported", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        await kit.directCorrections(admin);
        const fee = await feeFund(db, A);
        const logins = new Map<string, Login>();

        for (const kind of ["paid", "refund", "dispute", "correct"]) {
          const stage = await kit.stage(A, admin, {
            lines: [{ amount: 9000 }, { amount: 1000, fund: fee, fee: true }],
          });

          const { posted_gift_id: gift } = await kit.approve(stage);

          if (kind === "refund") {
            await kit.event(stage, "refund", "succeeded", 2000);
          } else if (kind === "dispute") {
            await kit.event(stage, "dispute", "lost", 10_000);
          } else if (kind === "correct") {
            await kit.correct(admin, gift, "amount_correction", {
              amountCents: 5000,
            });
          }

          logins.set(kind, await kit.login(A, stage.giver.id));
        }

        const imported = await kit.importedGift(A, [2500, 7400], { fee: 100 });
        logins.set("imported", await kit.login(A, imported.donor));

        const voided = await kit.importedGift(A, [600]);
        logins.set("voided", await kit.login(A, voided.donor));
        await kit.correct(admin, voided.id, "imported_void", {});

        const pages = async () => {
          const read: [string, unknown[]][] = [];

          for (const [kind, who] of logins) {
            const lines = (await giftPageOf(who)).map(
              (row) => row.posted_lines,
            );

            expect(lines, kind).toHaveLength(1);
            read.push([kind, lines]);
          }

          return new Map(read);
        };

        const now = await pages();
        await role(db, null);
        await db.query(
          readFileSync(
            "supabase/migrations/rollback_20270357364354_al2671_donor_gift_not_dated.sql",
            "utf-8",
          )
            .replace("\nBEGIN;\n", "\n")
            .replace("\nCOMMIT;\n", "\n"),
        );
        const before = await pages();

        expect(now.get("voided")).toMatchObject([
          [{ given_amount_cents: 600 }],
        ]);
        expect(before.get("voided")).toMatchObject([
          [{ given_amount_cents: 0 }],
        ]);

        logins.delete("voided");

        for (const kind of logins.keys()) {
          expect(now.get(kind), kind).toEqual(before.get(kind));
        }
      }));

    it("without the name of a worker who may no longer be named", () =>
      inTx(db, async () => {
        const { partner, stage, owner } = await splitWorld();
        const { posted_gift_id: gift } = await kit.approve(stage);
        await kit.rows(
          "update public.parties p set do_not_publish=true from public.missionaries m where m.id=$1 and (p.tenant_id,p.id)=(m.tenant_id,m.party_id)",
          [partner],
        );

        const portal = await portalGifts(owner);
        const exported = await exportedGifts(owner, await giftYear(gift));

        expect(portal[0]?.purposes).toEqual([
          ["R1a fund", 6001],
          ["Missionary support", 3899],
        ]);
        expect(exported[0]?.purposes).toEqual([
          ["R1a fund", 6001],
          ["Project", 3899],
        ]);
        expect(JSON.stringify([portal, exported])).not.toMatch(
          /Field partner|Private fund label|Rest1 worker/,
        );
      }));

    it("also on imported gifts, and by name alone when an older entry names no line", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        await kit.directCorrections(admin);
        const relief = await fund(A, "Winter Relief");
        const one = await kit.importedGift(A, [2500, 7400], { fee: 100 });
        const owner = await kit.login(A, one.donor);

        await expect(portalGifts(owner)).resolves.toMatchObject([
          {
            shownAs: "R1a fund",
            cents: 10_000,
            purposes: [
              ["R1a fund", 2500],
              ["R1a fund", 7400],
            ],
            feeCover: 100,
          },
        ]);

        await kit.correct(admin, one.id, "fund_correction", {
          lineId: await kit.lineId(one.id, 2),
          fundId: relief,
        });

        const purposes = [
          ["R1a fund", 2500],
          ["Winter Relief", 7400],
        ];

        await expect(portalGifts(owner)).resolves.toMatchObject([
          { shownAs: "2 purposes", cents: 10_000, purposes, feeCover: 100 },
        ]);
        await expect(exportedGifts(owner, 2026)).resolves.toMatchObject([
          { gross: 10_000, purposes, feeCover: 100 },
        ]);

        await allowOlderEntriesWithoutLine(db);
        await kit.rows(
          "insert into public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key) values($1,$2,$3,'usd','correction_delta',-1000,'older-correction')",
          [A.tenant, one.id, A.entity],
        );

        const [gift] = await portalGifts(owner);
        expect(gift).toMatchObject({
          shownAs: "2 purposes",
          cents: 9000,
          purposes: [
            ["R1a fund", null],
            ["Winter Relief", null],
          ],
          feeCover: undefined,
        });
      }));
  },
);
