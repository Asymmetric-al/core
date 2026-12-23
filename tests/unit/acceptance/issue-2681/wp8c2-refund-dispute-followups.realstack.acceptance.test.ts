import { z } from "zod";
import type { JsonObject } from "@asym/database/types";
import { buildDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/model";
import type {
  DonorPortalDonorRow,
  DonorPortalDonationRow,
  DonorPostedGiftLine,
} from "../../../../packages/api/src/donor-portal/model";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  endClean,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  role,
  replica,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import {
  readInteger,
  readCommand,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const nullableText = z.string().nullable();

const donationSchema: z.ZodType<DonorPortalDonationRow> = z.looseObject({
  id: z.string(),
  amount: z.number(),
  refund_amount: z.number().nullable(),
  currency: nullableText,
  status: nullableText,
  donation_type: nullableText,
  payment_method: nullableText,
  is_recurring: z.boolean().nullable(),
  recurring_interval: nullableText,
  gift_date: nullableText,
  created_at: nullableText,
  completed_at: nullableText,
  processed_at: nullableText,
  stripe_payment_intent_id: nullableText,
  stripe_charge_id: nullableText,
  intake_format: nullableText,
  fund: z.looseObject({ id: z.string(), name: nullableText }).nullable(),
  missionary: z
    .looseObject({
      id: z.string(),
      worker_public_name: nullableText,
      worker_public_profile: z
        .looseObject({ photo_url: nullableText })
        .nullable()
        .optional(),
    })
    .nullable(),
  staged_gift: z.looseObject({ status: nullableText }).nullable(),
  lines: z.array(
    z.looseObject({
      donation_id: z.string(),
      line_number: z.number(),
      fund_id: nullableText,
      fund_name: nullableText,
      missionary_id: nullableText,
      worker_public_name: nullableText,
      is_fee_cover: z.boolean(),
      amount: z.number(),
    }),
  ),
});

const postedLineSchema: z.ZodType<DonorPostedGiftLine> = z.looseObject({
  tenant_id: z.string(),
  posted_gift_id: z.string(),
  donation_id: nullableText,
  donor_id: z.string(),
  legal_entity_id: z.string(),
  gift_date: z.string(),
  posted_at: z.string(),
  currency: z.string(),
  recorded_outside_asym: z.boolean(),
  is_anonymous: z.boolean(),
  effective_amount_cents: z.number(),
  fee_cover_amount_cents: z.number(),
  reversed_amount_cents: z.number(),
  refundedAmountCents: z.number(),
  fund_id: nullableText,
  fund_name: nullableText,
  missionary_id: nullableText,
  worker_public_name: nullableText,
});

const snapshotRows = z.array(
  z.looseObject({
    donation: donationSchema,
    posted_lines: z.array(postedLineSchema),
  }),
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("refund and dispute follow-ups", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  async function machine(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    expect(result.ok, result.message).toBe(true);

    return readRow(result.rows[0]).r;
  }

  async function gift(
    autoPost = false,
    target: "fund" | "split" | "worker" = "fund",
  ) {
    const { A } = await seedTwoTenants(db);
    const finance = await staff(db, A, "admin");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );
    const email = `${randomUUID()}@example.test`;
    const donor = await existingDonor(db, A, { name: "Refund Donor", email });

    const beneficiary =
      target === "worker" ? await worker(db, A, "standard") : null;

    const workerFund = beneficiary
      ? readRowId(
          (
            await db.query(
              "insert into public.funds(tenant_id,legal_entity_id,missionary_id,name,public_visibility) values($1,$2,$3,'Former identifying fund label','direct_link_only') returning id",
              [A.tenant, A.entity, beneficiary],
            )
          ).rows[0],
        )
      : undefined;

    const lines =
      target === "split"
        ? [
            { amount: 4000 },
            {
              amount: 6000,
              fund: readRowId(
                (
                  await db.query(
                    "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Second allocation','direct_link_only') returning id",
                    [A.tenant, A.entity],
                  )
                ).rows[0],
              ),
            },
          ]
        : [{ amount: 10_000, fund: workerFund }];

    const intake = await giftIntake(db, A, {
      lines,
      contact: { email, first: "Refund", last: "Donor" },
    });

    const { pi } = await pay(db, intake);
    const stage = readStagedGift(await giftOf(db, intake.donationId)).id;

    if (autoPost) {
      outcomeOf(
        await asCaller(
          db,
          finance,
          "select public.set_auto_posting_enabled($1,true,'Post eligible gifts') r",
          [A.tenant],
        ),
      );
    }

    return {
      A,
      pi,
      id: intake.donationId,
      stage,
      finance,
      donor,
      beneficiary,
      workerFund,
    };
  }

  async function queueEvent(
    f: { A: Side; pi: string },
    type: string,
    object: JsonObject,
    created?: number,
  ) {
    const e = await storeEvent(db, f.A, {
      type,
      created,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            ...object,
            payment_intent: f.pi,
            livemode: false,
            currency: "usd",
          },
        },
      }),
    });

    const transport = await claimEvent(db, e.id);
    await machine("select public.defer_payment_event($1,$2) r", [
      e.id,
      transport.attempt,
    ]);

    return e.id;
  }

  async function reduceQueued(eventId: string, type: string) {
    const lane = type.startsWith("charge.dispute.") ? "dispute" : "refund";

    const job = readRow(
      await machine(`select public.claim_deferred_${lane}($1) r`, [eventId]),
    );

    expect(job.claimed).toBe(true);

    const result = readRow(
      await machine(`select public.reduce_deferred_${lane}($1,$2) r`, [
        eventId,
        job.attempt,
      ]),
    );

    return Object.assign(result, { eventId });
  }

  async function deliver(
    f: { A: Side; pi: string },
    type: string,
    object: JsonObject,
    created?: number,
  ) {
    const eventId = await queueEvent(f, type, object, created);

    return await reduceQueued(eventId, type);
  }

  const dispute = (
    f: Awaited<ReturnType<typeof gift>>,
    id: string,
    status: string,
    amount: number,
    created?: number,
  ) =>
    deliver(
      f,
      "charge.dispute.updated",
      { object: "dispute", id, status, amount },
      created,
    );

  const available = async (f: Awaited<ReturnType<typeof gift>>) =>
    Number(
      readRow(
        (
          await db.query(
            "select private.available_dispute_cents($1,$2,null,null,null) as cents",
            [f.A.tenant, f.id],
          )
        ).rows[0],
      ).cents,
    );

  async function linkLogin(tenant: string, donor: string) {
    const login = randomUUID();
    await db.query("insert into auth.users(id,email) values ($1,$2)", [
      login,
      `${login}@example.test`,
    ]);
    expect(
      (
        await db.query(
          "insert into public.account_links(tenant_id,party_id,user_id,linked_via) select tenant_id,party_id,$3,'account_claim' from public.donors where tenant_id=$1 and id=$2 returning id",
          [tenant, donor, login],
        )
      ).rowCount,
    ).toBe(1);

    return login;
  }

  function postedLines(row: unknown) {
    const { posted_lines: lines } = readRow(row);

    if (!Array.isArray(lines)) {
      throw new TypeError("Expected posted gift lines");
    }

    return readRows(lines);
  }

  async function portal(
    tenant: string,
    donor: string,
    login: string,
    after = "",
    limit = 100,
  ) {
    const result = await machine(
      "select coalesce(jsonb_agg(to_jsonb(p) order by gift_key),'[]') r from public.donor_portal_gift_page($1,$2,$3,$4,$5) p",
      [tenant, donor, login, after, limit],
    );

    if (!Array.isArray(result)) {
      throw new TypeError("Expected a donor portal page");
    }

    return readRows(result);
  }

  it("reads current staged ownership, allocation and attribution holds together", () =>
    inTx(db, async () => {
      const f = await gift();
      const login = await linkLogin(f.A.tenant, f.donor);
      const next = await existingDonor(db, f.A, { name: "Second donor" });
      const nextLogin = await linkLogin(f.A.tenant, next);
      const visible = await portal(f.A.tenant, f.donor, login);
      expect(visible).toMatchObject([
        { donation: { id: f.id, lines: [{ amount: 10_000 }] } },
      ]);

      const revision = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [f.stage],
            )
          ).rows[0],
        ).rev,
      );

      const relink = await asCaller(
        db,
        f.finance,
        "select public.relink_staged_gift_donor($1,$2,$3,$4,$5) r",
        [f.A.tenant, f.stage, next, revision, "Correct the donor attribution"],
      );

      expect(relink.ok, relink.message).toBe(true);
      await expect(portal(f.A.tenant, f.donor, login)).resolves.toEqual([]);
      await expect(portal(f.A.tenant, next, login)).resolves.toEqual([]);
      await expect(portal(f.A.tenant, next, nextLogin)).resolves.toMatchObject([
        { donation: { id: f.id, lines: [{ amount: 10_000 }] } },
      ]);
      await expect(
        replica(
          db,
          "insert into public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details) values($1,$2,$3,$4,'name_mismatch','{}') returning id",
          [f.A.tenant, f.stage, f.id, f.A.entity],
        ),
      ).resolves.toHaveLength(1);
      await expect(portal(f.A.tenant, next, nextLogin)).resolves.toEqual([]);
    }));

  it("includes a donorless counted intake only for its own actor and organization", () =>
    inTx(db, async () => {
      const f = await gift();
      const login = await linkLogin(f.A.tenant, f.donor);
      const other = await existingDonor(db, f.A, { name: "Second login" });
      const otherLogin = await linkLogin(f.A.tenant, other);

      const open = await giftIntake(db, f.A, {
        status: "processing",
        lines: [{ amount: 450 }],
        actor: { user: login, confirmed: false },
        contact: null,
      });

      const ids = async (tenant: string, donor: string, user: string) =>
        (await portal(tenant, donor, user)).map((r) =>
          r.donation === null ? undefined : readRowId(r.donation),
        );

      await expect(ids(f.A.tenant, f.donor, login)).resolves.toContain(
        open.donationId,
      );
      await expect(ids(f.A.tenant, other, otherLogin)).resolves.not.toContain(
        open.donationId,
      );
      const { B } = await seedTwoTenants(db);
      await expect(ids(B.tenant, f.donor, login)).resolves.toEqual([]);
    }));

  it("shows a gift moved on donations or attributed on staged_gifts to the target donor and hides it from the original actor", () =>
    inTx(db, async () => {
      const f = await gift();
      const beeLogin = await linkLogin(f.A.tenant, f.donor);
      const aliceEmail = `${randomUUID()}@example.test`;

      const alice = await existingDonor(db, f.A, {
        name: "Pat Linked",
        email: aliceEmail,
      });

      const aliceLogin = await linkLogin(f.A.tenant, alice);

      const beeEmail = readText(
        readRow(
          (
            await db.query("select email from auth.users where id=$1", [
              beeLogin,
            ])
          ).rows[0],
        ).email,
      );

      const attributed = await giftIntake(db, f.A, {
        contact: { email: aliceEmail, first: "Pat", last: "Linked" },
      });

      await pay(db, attributed);

      const relinked = await giftIntake(db, f.A, {
        actor: { user: beeLogin, email: beeEmail, confirmed: true },
      });

      await pay(db, relinked);
      await role(db, null);
      expect(
        (
          await db.query(
            "update public.donations set donor_id=$2 where tenant_id=$1 and id=$3 returning id",
            [f.A.tenant, alice, relinked.donationId],
          )
        ).rowCount,
      ).toBe(1);

      const stagedOnly = await giftIntake(db, f.A, {
        actor: { user: beeLogin, email: beeEmail, confirmed: true },
      });

      await pay(db, stagedOnly);
      await role(db, null);
      expect(
        (
          await db.query(
            "update public.donations set donor_id=null where tenant_id=$1 and id=$2 returning id",
            [f.A.tenant, stagedOnly.donationId],
          )
        ).rowCount,
      ).toBe(1);
      await expect(
        replica(
          db,
          "update public.staged_gifts set donor_id=$2 where tenant_id=$1 and donation_id=$3 returning id",
          [f.A.tenant, alice, stagedOnly.donationId],
        ),
      ).resolves.toHaveLength(1);

      const idsOf = async (donorId: string, userId: string) =>
        (await portal(f.A.tenant, donorId, userId)).map((r) =>
          r.donation === null ? undefined : readRowId(r.donation),
        );

      await expect(idsOf(alice, aliceLogin)).resolves.toEqual(
        expect.arrayContaining([
          attributed.donationId,
          relinked.donationId,
          stagedOnly.donationId,
        ]),
      );
      const beeIds = await idsOf(f.donor, beeLogin);
      expect(beeIds).not.toContain(attributed.donationId);
      expect(beeIds).not.toContain(relinked.donationId);
      expect(beeIds).not.toContain(stagedOnly.donationId);
    }));

  it("names a restricted worker without an alias as Missionary support on donor portal", () =>
    inTx(db, async () => {
      const f = await gift(false, "worker");
      const login = await linkLogin(f.A.tenant, f.donor);

      const legacy = readRowId(
        (
          await db.query(
            "insert into public.donations(tenant_id,donor_id,missionary_id,amount,currency,status,gift_date) values($1,$2,$3,500,'usd','completed',current_date) returning id",
            [f.A.tenant, f.donor, f.beneficiary],
          )
        ).rows[0],
      );

      await replica(
        db,
        "update public.parties p set security_level='restricted',public_alias=null,do_not_publish=false from public.missionaries m where m.id=$1 and m.tenant_id=$2 and p.id=m.party_id and p.tenant_id=m.tenant_id returning p.id",
        [f.beneficiary, f.A.tenant],
      );

      const rows = snapshotRows.parse(await portal(f.A.tenant, f.donor, login));

      const donor = must(
        (
          await db.query<DonorPortalDonorRow>(
            "select * from public.donors where tenant_id=$1 and id=$2",
            [f.A.tenant, f.donor],
          )
        ).rows[0],
      );

      const snapshot = buildDonorPortalSnapshot({
        profile: {
          id: login,
          email: null,
          first_name: null,
          last_name: null,
          display_name: null,
          full_name: null,
          phone: null,
          avatar_url: null,
        },
        donor,
        pledges: [],
        feedPreferences: null,
        donations: rows.map((r) => r.donation),
        postedGiftLines: rows.flatMap((r) => r.posted_lines),
      });

      expect(snapshot.donations.find((d) => d.id === f.id)).toMatchObject({
        fund: { name: "Missionary support" },
        designation: { name: "Missionary support" },
      });
      expect(snapshot.donations.find((d) => d.id === legacy)).toMatchObject({
        designation: { name: "Missionary support" },
        missionary: { name: "Missionary support" },
      });
      await expect(
        machine(
          "select jsonb_build_array(public.donor_fund_label(f),public.donor_worker_label(m)) r from public.funds f join public.missionaries m on (m.tenant_id,m.id)=(f.tenant_id,f.missionary_id) where f.tenant_id=$1 and f.id=$2",
          [f.A.tenant, f.workerFund],
        ),
      ).resolves.toEqual(["Missionary support", "Missionary support"]);
    }));

  it("reads the posted net and refunded cents from the same gift version", () =>
    inTx(db, async () => {
      const f = await gift();
      const login = await linkLogin(f.A.tenant, f.donor);

      const revision = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [f.stage],
            )
          ).rows[0],
        ).rev,
      );

      const post = await asCaller(
        db,
        f.finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [f.A.tenant, f.stage, revision, randomUUID(), "Review for posting"],
      );

      expect(post.ok, post.message).toBe(true);

      const amount = async (net: number, refunded: number) => {
        const rows = await portal(f.A.tenant, f.donor, login);
        expect(rows).toMatchObject([
          {
            donation: { id: f.id },
            posted_lines: [
              { effective_amount_cents: net, refundedAmountCents: refunded },
            ],
          },
        ]);
        expect(
          Number(readRow(readRow(rows[0]).donation).refund_amount ?? 0) +
            readInteger(
              readRow(postedLines(rows[0])[0]).effective_amount_cents,
            ),
        ).toBe(10_000);
      };

      await amount(10_000, 0);
      expect(
        (
          await deliver(f, "refund.updated", {
            object: "refund",
            id: `re_${randomUUID().replaceAll("-", "")}`,
            status: "succeeded",
            amount: 3000,
          })
        ).outcome,
      ).toBe("applied");
      await amount(7000, 3000);

      const fillers = await db.query(
        `insert into public.donations(id,tenant_id,donor_id,amount,status,gift_date,intake_format)
        select ('00000000-0000-0000-0001-'||lpad(n::text,12,'0'))::uuid,d.tenant_id,d.donor_id,100,'completed',d.gift_date,'legacy_header'
        from public.donations d cross join generate_series(1,250) n where d.id=$1 returning id`,
        [f.id],
      );

      expect(fillers.rowCount).toBe(250);

      const extra = await portal(
        f.A.tenant,
        f.donor,
        login,
        "i:00000000-0000-0000-0001-000000000250",
        1,
      );

      expect(extra).toMatchObject([
        {
          donation: null,
          intakes_complete: false,
          posted_lines: [
            {
              donation_id: f.id,
              effective_amount_cents: 7000,
              refundedAmountCents: 3000,
            },
          ],
        },
      ]);
    }));

  it("pages whole posted gifts across a dispute loss without splitting either allocation", () =>
    inTx(db, async () => {
      const f = await gift(false, "split");
      const login = await linkLogin(f.A.tenant, f.donor);

      const revision = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [f.stage],
            )
          ).rows[0],
        ).rev,
      );

      const post = await asCaller(
        db,
        f.finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [f.A.tenant, f.stage, revision, randomUUID(), "Review split gift"],
      );

      expect(post.ok, post.message).toBe(true);
      const first = "00000000-0000-0000-0000-000000000000";
      expect(
        (
          await db.query(
            "insert into public.donations(id,tenant_id,donor_id,amount,status,intake_format) values($1,$2,$3,100,'completed','legacy_header') returning id",
            [first, f.A.tenant, f.donor],
          )
        ).rowCount,
      ).toBe(1);
      const before = await portal(f.A.tenant, f.donor, login, `i:${first}`, 1);
      expect(
        postedLines(before[0])
          .map((l) => readInteger(l.effective_amount_cents))
          .sort((a, b) => {
            const left = String(a);
            const right = String(b);

            if (left === right) {
              return 0;
            }

            return left < right ? -1 : 1;
          }),
      ).toEqual([4000, 6000]);
      const page = await portal(f.A.tenant, f.donor, login, "", 1);
      expect(page).toMatchObject([{ gift_key: `i:${first}` }]);
      expect(
        (
          await dispute(
            f,
            `dp_${randomUUID().replaceAll("-", "")}`,
            "lost",
            10_000,
          )
        ).outcome,
      ).toBe("applied");

      const next = await portal(
        f.A.tenant,
        f.donor,
        login,
        readText(readRow(page[0]).gift_key),
        1,
      );

      expect(next).toMatchObject([
        {
          gift_key: `i:${f.id}`,
          posted_lines: [
            { effective_amount_cents: 0, reversed_amount_cents: 10_000 },
            { effective_amount_cents: 0, reversed_amount_cents: 10_000 },
          ],
        },
      ]);
      await expect(
        portal(
          f.A.tenant,
          f.donor,
          login,
          readText(readRow(next[0]).gift_key),
          1,
        ),
      ).resolves.toEqual([]);
    }));

  it.each([false, true])(
    "masks staged, posted and legacy worker-fund names with do_not_publish=%s",
    (hidden) =>
      inTx(db, async () => {
        const f = await gift(false, "worker");
        const login = await linkLogin(f.A.tenant, f.donor);

        const legacy = readRowId(
          (
            await db.query(
              "insert into public.donations(tenant_id,donor_id,amount,status,fund_id,intake_format) values($1,$2,250,'completed',$3,'legacy_header') returning id",
              [f.A.tenant, f.donor, f.workerFund],
            )
          ).rows[0],
        );

        expect(
          (
            await db.query(
              "update public.parties p set security_level='restricted',public_alias='Field partner',do_not_publish=$3 from public.missionaries m where m.id=$1 and m.tenant_id=$2 and p.id=m.party_id and p.tenant_id=m.tenant_id returning p.id",
              [f.beneficiary, f.A.tenant, hidden],
            )
          ).rowCount,
        ).toBe(1);

        const donor = must(
          (
            await db.query<DonorPortalDonorRow>(
              "select * from public.donors where tenant_id=$1 and id=$2",
              [f.A.tenant, f.donor],
            )
          ).rows[0],
        );

        const expected = hidden ? "Missionary support" : "Field partner";

        const check = async () => {
          const rows = snapshotRows.parse(
            await portal(f.A.tenant, f.donor, login),
          );

          const result = buildDonorPortalSnapshot({
            profile: {
              id: login,
              email: null,
              first_name: null,
              last_name: null,
              display_name: null,
              full_name: null,
              phone: null,
              avatar_url: null,
            },
            donor,
            pledges: [],
            feedPreferences: null,
            donations: rows.map((r) => r.donation),
            postedGiftLines: rows.flatMap((r) => r.posted_lines),
          });

          for (const id of [f.id, legacy]) {
            expect(result.donations.find((d) => d.id === id)).toMatchObject({
              fund: { name: expected },
              designation: { name: expected },
            });
          }

          expect(JSON.stringify(rows)).not.toContain(
            "Former identifying fund label",
          );
        };

        await check();

        const rev = readText(
          readRow(
            (
              await db.query(
                "select updated_at::text rev from public.staged_gifts where id=$1",
                [f.stage],
              )
            ).rows[0],
          ).rev,
        );

        const post = await asCaller(
          db,
          f.finance,
          "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
          [f.A.tenant, f.stage, rev, randomUUID(), "Review worker gift"],
        );

        expect(post.ok, post.message).toBe(true);
        await check();
        await expect(
          machine(
            "select jsonb_build_array(public.donor_fund_label(f),public.donor_worker_label(m)) r from public.funds f join public.missionaries m on (m.tenant_id,m.id)=(f.tenant_id,f.missionary_id) where f.tenant_id=$1 and f.id=$2",
            [f.A.tenant, f.workerFund],
          ),
        ).resolves.toEqual([expected, expected]);

        const publish = async (level: string, dnp: boolean) => {
          expect(
            (
              await db.query(
                "update public.parties p set security_level=$3,do_not_publish=$4 from public.missionaries m where m.tenant_id=$1 and m.id=$2 and p.id=m.party_id and p.tenant_id=m.tenant_id returning p.id",
                [f.A.tenant, f.beneficiary, level, dnp],
              )
            ).rowCount,
          ).toBe(1);
        };

        await publish("standard", false);

        const posted = readRowId(
          (
            await db.query(
              "select id from public.posted_gifts where tenant_id=$1 and donation_id=$2",
              [f.A.tenant, f.id],
            )
          ).rows[0],
        );

        const request = await asCaller(
          db,
          f.finance,
          "select public.request_contribution_change($1,'designation_correction',$2,$3,true,$4,false) r",
          [
            posted,
            { designation: "Training project", reviewedRevision: 0 },
            "Correct designation",
            randomUUID(),
          ],
        );

        expect(request.ok, request.message).toBe(true);
        expect(readCommand(request.rows[0]).status).toBe("pending");
        const approver = await staff(db, f.A, "admin");

        const approval = await asCaller(
          db,
          approver,
          "select public.decide_contribution_change_request($1,'approve',$2,true) r",
          [readText(readCommand(request.rows[0]).id), "Reviewed designation"],
        );

        expect(approval.ok, approval.message).toBe(true);

        const corrected = (await portal(f.A.tenant, f.donor, login)).find(
          (row) => row.gift_key === `i:${f.id}`,
        );

        expect(corrected).toMatchObject({
          donation: { lines: [{ fund_name: "Training project" }] },
          posted_lines: [{ fund_name: "Training project" }],
        });
        await publish("restricted", hidden);
        await check();
      }),
  );

  it("projects balances and lines only for posted gifts on the current page", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const donor = await existingDonor(db, A, { name: "Paged donor" });

      const login = await linkLogin(A.tenant, donor);
      const ids = Array.from({ length: 103 }, () => randomUUID()).sort();
      await db.query("set constraints all deferred");
      expect(
        (
          await db.query(
            `insert into public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
      select id,$2,id::text,'import',$3,$4,1050,50,'usd',current_date,true,$5,'recorded_outside_asym','recorded_outside_asym','import' from unnest($1::uuid[]) id`,
            [ids, A.tenant, donor, A.entity, randomUUID()],
          )
        ).rowCount,
      ).toBe(103);
      expect(
        (
          await db.query(
            `insert into public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover)
      select $2,id,$3,'usd',n,case when n=1 then $4::uuid else $5::uuid end,case when n=1 then 1000 else 50 end,n=2 from unnest($1::uuid[]) id cross join generate_series(1,2) n`,
            [ids, A.tenant, A.entity, A.fund, await feeFund(db, A)],
          )
        ).rowCount,
      ).toBe(206);
      await db.query("set constraints all immediate");
      const first = await portal(A.tenant, donor, login);
      expect(first).toHaveLength(100);
      const after = readText(readRow(first[99]).gift_key);
      const last = await portal(A.tenant, donor, login, after);
      expect(last).toHaveLength(3);

      for (const [i, row] of [...first, ...last].entries()) {
        expect(row).toMatchObject({
          gift_key: `p:${ids[i]}`,
          donation: null,
          posted_lines: [
            {
              posted_gift_id: ids[i],
              effective_amount_cents: 1000,
              fee_cover_amount_cents: 50,
              reversed_amount_cents: 0,
            },
          ],
        });
      }

      const body: string = readText(
        readRow(
          (
            await db.query(
              "select prosrc from pg_proc where oid='public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure",
            )
          ).rows[0],
        ).prosrc,
      );

      const args = [
        "p_tenant_id",
        "p_donor_id",
        "p_login_id",
        "p_after",
        "p_limit",
      ];

      const query = body.replaceAll(
        /\b(p_tenant_id|p_donor_id|p_login_id|p_after|p_limit)\b/g,
        (name) =>
          `$${args.indexOf(name) + 1}::${
            ["uuid", "uuid", "uuid", "text", "integer"][args.indexOf(name)]
          }`,
      );

      const plan = must(
        must(
          (
            await db.query<{ "QUERY PLAN": { Plan: Plan }[] }>(
              `explain (analyze,verbose,format json,costs off) ${query}`,
              [A.tenant, donor, login, after, 100],
            )
          ).rows[0],
        )["QUERY PLAN"][0],
      ).Plan;

      type Plan = {
        "Function Name"?: string;
        "Subplan Name"?: string;
        "Actual Rows": number;
        Plans?: Plan[];
      };

      function nodes(node: Plan): Plan[] {
        return [node, ...(node.Plans ?? []).flatMap(nodes)];
      }

      const steps = nodes(plan);
      expect(steps.map((n) => n["Function Name"])).not.toContain(
        "posted_gift_effective_lines_for_tenant",
      );

      for (const cte of ["balances", "effective_lines"]) {
        expect(
          steps.find((n) => n["Subplan Name"] === `CTE ${cte}`)?.[
            "Actual Rows"
          ],
        ).toBe(3);
      }

      expect(
        steps.find((n) => n["Subplan Name"] === "CTE page")?.["Actual Rows"],
      ).toBe(3);
    }));

  it("holds each verified open dispute in review once, until that dispute is reconciled", () =>
    inTx(db, async () => {
      const f = await gift();
      const other = await gift();

      const key = randomUUID();
      const id = `dp_${randomUUID().replaceAll("-", "")}`;

      await machine(
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3500,$3) a",
        [f.A.tenant, f.id, key],
      );
      await expect(available(f)).resolves.toBe(6500);
      expect((await dispute(f, id, "needs_response", 7000)).outcome).toBe(
        "needs_review",
      );
      expect((await dispute(f, id, "under_review", 7000)).outcome).toBe(
        "needs_review",
      );
      await expect(available(f)).resolves.toBe(0);
      await expect(available(other)).resolves.toBe(10_000);
      await expect(
        machine(
          "select to_jsonb(v) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,null) v where a.idempotency_key=$1",
          [key, { status: "failed" }],
        ),
      ).resolves.toMatchObject({ applied: true });
      await expect(available(f)).resolves.toBe(3000);
      expect((await dispute(f, id, "prevented", 7000)).outcome).toBe("applied");
      await expect(available(f)).resolves.toBe(10_000);
    }));

  it.each([
    {
      initial: "needs_response",
      next: "under_review",
      availableCents: 8673,
      posting: { waiting_on: "dispute_reserved" },
    },
    {
      initial: "warning_closed",
      next: "prevented",
      availableCents: 10_000,
      posting: { outcome: "posted" },
    },
  ])(
    "reconciles an expired final dispute claim when $next advances the observation without changing the case status",
    ({ initial, next, availableCents, posting }) =>
      inTx(db, async () => {
        const f = await gift(true);
        const id = `dp_${randomUUID().replaceAll("-", "")}`;

        const observe = (status: string, created: number) =>
          dispute(f, id, status, 1327, created);

        expect((await observe(initial, 1_700_000_000)).outcome).toBe("applied");

        const event = await queueEvent(
          f,
          "charge.dispute.updated",
          { object: "dispute", id, status: "needs_response", amount: 1327 },
          1_700_000_020,
        );

        const claim = () =>
          machine("select public.claim_deferred_dispute($1) r", [event]);

        await db.query(
          "update public.stripe_connect_events set process_attempts=max_attempts-1 where id=$1",
          [event],
        );
        await expect(claim()).resolves.toMatchObject({
          claimed: true,
          attempt: 8,
        });
        await db.query(
          "update public.stripe_connect_events set next_attempt_at=now()-interval '1 minute' where id=$1",
          [event],
        );
        await expect(claim()).resolves.toMatchObject({
          terminal: true,
          outcome: "needs_review",
          awaiting_stage: false,
        });

        const reviewed = async () =>
          readRow(
            (
              await db.query(
                `select processing_status, processing_outcome->>'reconciled_by' as reconciled_by,
                        process_attempts from public.stripe_connect_events where id=$1`,
                [event],
              )
            ).rows[0],
          );

        expect((await observe(next, 1_700_000_010)).outcome).toBe("applied");
        await expect(reviewed()).resolves.toMatchObject({
          processing_status: "deferred",
          reconciled_by: null,
        });
        await expect(available(f)).resolves.toBe(8673);
        const accepted = await observe(next, 1_700_000_030);
        expect(accepted.outcome).toBe("applied");
        await expect(available(f)).resolves.toBe(availableCents);
        await expect(reviewed()).resolves.toEqual({
          processing_status: "processed",
          reconciled_by: accepted.eventId,
          process_attempts: 8,
        });
        await expect(
          machine("select public.auto_post_staged_gift($1) r", [f.stage]),
        ).resolves.toMatchObject(posting);
      }),
  );

  it("reserves a reviewed loss until a matching win, even after a warning closure", () =>
    inTx(db, async () => {
      const f = await gift();

      const key = randomUUID();
      const id = `dp_${randomUUID().replaceAll("-", "")}`;

      const event = (status: string, created: number) =>
        deliver(
          f,
          "charge.dispute.closed",
          { object: "dispute", id, status, amount: 7000 },
          created,
        );

      await machine(
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3500,$3) a",
        [f.A.tenant, f.id, key],
      );
      const loss = await event("lost", 1_700_000_000);
      expect(loss.outcome).toBe("needs_review");

      const state = async () =>
        readRow(
          (
            await db.query(
              "select processing_status from public.stripe_connect_events where tenant_id=$1 and id=$2",
              [f.A.tenant, loss.eventId],
            )
          ).rows[0],
        ).processing_status;

      await expect(
        machine(
          "select to_jsonb(v) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,null) v where a.idempotency_key=$1",
          [key, { status: "failed" }],
        ),
      ).resolves.toMatchObject({ applied: true });
      await expect(available(f)).resolves.toBe(3000);
      await role(db, "service_role");

      const excess = await attempt(
        db,
        "select public.claim_contribution_refund_attempt_locked($1,$2,3001,$3)",
        [f.A.tenant, f.id, randomUUID()],
      );

      await role(db, null);
      expect(excess).toMatchObject({ ok: false, code: "23514" });
      expect((await event("warning_closed", 1_700_000_010)).outcome).toBe(
        "applied",
      );
      await expect(state()).resolves.toBe("deferred");
      await expect(available(f)).resolves.toBe(3000);
      expect((await event("won", 1_700_000_020)).outcome).toBe("applied");
      await expect(state()).resolves.toBe("processed");
      await expect(available(f)).resolves.toBe(10_000);
    }));

  it("reserves only the excess of conflicting loss evidence over an already booked loss", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = `dp_${randomUUID().replaceAll("-", "")}`;

      expect((await dispute(f, id, "lost", 5000)).outcome).toBe("applied");
      expect((await dispute(f, id, "lost", 7000)).outcome).toBe("needs_review");
      await expect(available(f)).resolves.toBe(3000);
    }));

  it("restores only the refund worker grants when resuming after a pause", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = `dp_${randomUUID().replaceAll("-", "")}`;
      expect((await dispute(f, id, "needs_response", 2500)).outcome).toBe(
        "applied",
      );

      const rid = await queueEvent(f, "refund.updated", {
        object: "refund",
        status: "succeeded",
        amount: 1000,
        id: `re_${randomUUID().replaceAll("-", "")}`,
      });

      const did = await queueEvent(f, "charge.dispute.updated", {
        object: "dispute",
        status: "under_review",
        amount: 2500,
        id,
      });

      const routines = [
        "public.claim_deferred_refund(uuid)",
        "tenant_guard.claim_deferred_refund(uuid,uuid)",
        "public.reduce_deferred_refund(uuid,integer)",
        "tenant_guard.reduce_deferred_refund(uuid,uuid,integer)",
      ];

      const definitions = async () =>
        readRows(
          (
            await db.query(
              "select pg_get_functiondef(s::regprocedure) body from unnest($1::text[]) s order by s",
              [
                [
                  ...routines,
                  "public.money_due_work(integer)",
                  "private.available_dispute_cents(uuid,uuid,text,text,uuid)",
                  "private.apply_signed_refund(uuid,uuid,jsonb,uuid,text)",
                  "private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)",
                  "tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)",
                ],
              ],
            )
          ).rows,
        );

      const acl = async () =>
        readRows(
          (
            await db.query(
              "select s,proacl::text acl,has_function_privilege('service_role',p.oid,'execute') as enabled from unnest($1::text[]) s join pg_proc p on p.oid=s::regprocedure order by s",
              [routines],
            )
          ).rows,
        );

      const due = () =>
        machine(
          "select coalesce(jsonb_agg(kind order by kind),'[]') r from public.money_due_work(1000) where id in ($1,$2)",
          [rid, did],
        );

      const pause = readFileSync(
        "supabase/migrations/rollback_20261231030000_wp8c2_refund_events.sql",
        "utf-8",
      );

      const apply = async (sql: string) => {
        await db.query(sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));
      };

      const before = await definitions();
      const privileges = await acl();

      await expect(due()).resolves.toEqual(["dispute_event", "refund_event"]);
      await apply(pause);
      expect((await acl()).map((row) => row.enabled)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      await expect(due()).resolves.toEqual(["dispute_event"]);
      expect(pause).toContain("scripts/sql/resume-refund-reduction.sql");
      await apply(
        readFileSync("scripts/sql/resume-refund-reduction.sql", "utf-8"),
      );
      await expect(acl()).resolves.toEqual(privileges);
      await expect(definitions()).resolves.toEqual(before);
      await expect(due()).resolves.toEqual(["dispute_event", "refund_event"]);
      await expect(available(f)).resolves.toBe(7500);
    }));

  it.each(["matching", "different ID", "different amount"] as const)(
    "credits only a proven staff refund against an open dispute: %s",
    (mode) =>
      inTx(db, async () => {
        const f = await gift(true);
        const dp = `dp_${randomUUID().replaceAll("-", "")}`;
        const ref = `re_${randomUUID().replaceAll("-", "")}`;
        const key = randomUUID();

        expect((await dispute(f, dp, "needs_response", 2500)).outcome).toBe(
          "applied",
        );
        await machine(
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,7500,$3) a",
          [f.A.tenant, f.id, key],
        );
        expect(
          (
            await db.query(
              "update public.donations set refund_amount=7500,refunded_at=now(),stripe_refund_ids=array[$3::text] where tenant_id=$1 and id=$2 returning id",
              [f.A.tenant, f.id, ref],
            )
          ).rowCount,
        ).toBe(1);
        await expect(
          machine(
            "select to_jsonb(v) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) v where a.idempotency_key=$1",
            [key, { status: "succeeded", referenceId: ref }, ref],
          ),
        ).resolves.toMatchObject({ applied: true });

        const incoming = () =>
          deliver(f, "refund.updated", {
            object: "refund",
            id:
              mode === "different ID"
                ? `re_${randomUUID().replaceAll("-", "")}`
                : ref,
            status: "succeeded",
            amount: mode === "different amount" ? 7499 : 7500,
          });

        expect((await incoming()).outcome).toBe(
          mode === "matching" ? "awaiting_staff_posting" : "needs_review",
        );

        async function confirmRefund() {
          expect((await incoming()).outcome).toBe("applied");
          expect(
            (
              await db.query(
                "select state,amount::int from private.gift_refunds where tenant_id=$1 and donation_id=$2",
                [f.A.tenant, f.id],
              )
            ).rows,
          ).toEqual([{ state: "confirmed", amount: 7500 }]);
        }

        if (mode === "matching") {
          await confirmRefund();
        }

        await expect(available(f)).resolves.toBe(0);

        if (mode !== "matching") {
          return;
        }

        expect((await dispute(f, dp, "prevented", 2500)).outcome).toBe(
          "applied",
        );
        expect((await giftOf(db, f.id))?.status).toBe("posted");
        expect(
          (
            await db.query(
              "select count(*)::int entries,sum(e.amount_delta_cents)::int delta from public.posted_gift_entries e join public.posted_gifts g on g.tenant_id=e.tenant_id and g.id=e.posted_gift_id where g.tenant_id=$1 and g.donation_id=$2 and e.entry_kind='refund_reversal'",
              [f.A.tenant, f.id],
            )
          ).rows,
        ).toEqual([{ entries: 1, delta: -7500 }]);
      }),
  );

  async function placeLargeGiftHold(f: Awaited<ReturnType<typeof gift>>) {
    await expect(
      replica(
        db,
        "insert into public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details) values($1,$2,$3,$4,'large_gift','{}') returning id",
        [f.A.tenant, f.stage, f.id, f.A.entity],
      ),
    ).resolves.toHaveLength(1);
  }

  it.each(["eligible", "disabled", "held", "fully refunded"] as const)(
    "rechecks persisted partial refunds when the last evidence finishes: %s",
    (mode) =>
      inTx(db, async () => {
        const f = await gift(mode !== "disabled");

        if (mode === "held") {
          await placeLargeGiftHold(f);
        }

        const total = mode === "fully refunded" ? 10_000 : 3000;

        const refunds = [1000, total - 1000].map((amount) => ({
          id: `re_${randomUUID().replaceAll("-", "")}`,
          object: "refund",
          status: "succeeded",
          payment_intent: f.pi,
          currency: "usd",
          amount,
        }));

        const last = await queueEvent(f, "charge.refunded", {
          id: `ch_${randomUUID().replaceAll("-", "")}`,
          object: "charge",
          amount_refunded: total,
          refunds: { data: refunds, has_more: false },
        });

        for (const refund of refunds) {
          await deliver(f, "refund.updated", refund);
        }

        expect((await giftOf(db, f.id))?.status).not.toBe("posted");
        expect((await reduceQueued(last, "charge.refunded")).outcome).toBe(
          "applied",
        );

        const booked = async () =>
          (
            await db.query<{ gifts: number; entries: number; delta: number }>(
              "select count(distinct g.id)::int gifts,count(e.id)::int entries,coalesce(sum(e.amount_delta_cents),0)::int delta from public.posted_gifts g left join public.posted_gift_entries e on e.tenant_id=g.tenant_id and e.posted_gift_id=g.id and e.entry_kind='refund_reversal' where g.tenant_id=$1 and g.donation_id=$2",
              [f.A.tenant, f.id],
            )
          ).rows[0];

        await expect(booked()).resolves.toEqual(
          mode === "eligible"
            ? { gifts: 1, entries: 2, delta: -total }
            : { gifts: 0, entries: 0, delta: 0 },
        );

        if (mode !== "eligible") {
          return;
        }

        await machine("select public.auto_post_staged_gift($1) r", [f.stage]);
        await expect(booked()).resolves.toEqual({
          gifts: 1,
          entries: 2,
          delta: -total,
        });
      }),
  );

  it.each([false, true])(
    "posts a partial gift on clean dispute closure and preserves an independent hold: %s",
    (held) =>
      inTx(db, async () => {
        const f = await gift(true);
        const id = `dp_${randomUUID().replaceAll("-", "")}`;
        const re = `re_${randomUUID().replaceAll("-", "")}`;

        expect((await dispute(f, id, "needs_response", 2500)).outcome).toBe(
          "applied",
        );
        expect(
          (
            await deliver(f, "refund.updated", {
              object: "refund",
              id: re,
              status: "succeeded",
              amount: 1000,
            })
          ).outcome,
        ).toBe("awaiting_staff_posting");

        if (held) {
          await placeLargeGiftHold(f);
        }

        expect((await dispute(f, id, "prevented", 2500)).outcome).toBe(
          "applied",
        );
        expect((await dispute(f, id, "prevented", 2500)).outcome).toBe(
          "applied",
        );
        expect(
          (
            await db.query(
              "select count(distinct g.id)::int gifts,count(e.id)::int entries,coalesce(sum(e.amount_delta_cents),0)::int delta from public.posted_gifts g left join public.posted_gift_entries e on e.tenant_id=g.tenant_id and e.posted_gift_id=g.id and e.entry_kind='refund_reversal' where g.tenant_id=$1 and g.donation_id=$2",
              [f.A.tenant, f.id],
            )
          ).rows,
        ).toEqual([
          held
            ? { gifts: 0, entries: 0, delta: 0 }
            : { gifts: 1, entries: 1, delta: -1000 },
        ]);
      }),
  );

  it.each([
    "complete",
    "missing ID",
    "truncated",
    "duplicate ID",
    "later snapshot",
    "earlier failed",
    "earlier canceled",
    "pending member",
    "unmatched total",
    "pending with other cash",
    "truncated with other cash",
    "unmatched total with other cash",
  ] as const)(
    "settles only an older charge snapshot whose listed refund history accounts for the total: %s",
    (mode) =>
      inTx(db, async () => {
        const f = await gift();
        const id = `re_${randomUUID().replaceAll("-", "")}`;

        const base = {
          object: "refund",
          id,
          status: "succeeded",
          amount: 1000,
          currency: "usd",
          payment_intent: f.pi,
        };

        await deliver(f, "refund.updated", base, 1_700_000_000);
        await deliver(
          f,
          "refund.failed",
          { ...base, status: "failed" },
          1_700_000_100,
        );

        const pending =
          mode === "pending member" || mode === "pending with other cash";

        const earlierStatus = pending ? "pending" : "failed";

        const prior = {
          ...base,
          id: `re_${randomUUID().replaceAll("-", "")}`,
          amount: 400,
          status: mode === "earlier canceled" ? "canceled" : earlierStatus,
        };

        const otherCash = mode.endsWith("with other cash");

        if (otherCash) {
          await deliver(
            f,
            "refund.updated",
            {
              ...base,
              id: `re_${randomUUID().replaceAll("-", "")}`,
              amount: 2500,
            },
            1_700_000_200,
          );
        }

        const mixed =
          mode === "earlier failed" ||
          mode === "earlier canceled" ||
          mode === "pending member" ||
          mode === "unmatched total" ||
          otherCash;

        if (mixed) {
          await deliver(f, "refund.updated", prior, 1_699_999_990);
        }

        const complete =
          mode === "complete" ||
          mode === "earlier failed" ||
          mode === "earlier canceled";

        const history = mixed ? [prior, base] : [base];
        const identified = mode === "duplicate ID" ? [base, base] : history;
        const data = mode === "missing ID" ? [] : identified;

        const readCash = async () =>
          (
            await db.query<{ cents: number | null }>(
              "select refund_amount::int cents from public.donations where tenant_id=$1 and id=$2",
              [f.A.tenant, f.id],
            )
          ).rows;

        const priorCash = otherCash
          ? (
              await db.query(
                "select sum(amount)::int as cents from private.gift_refunds where tenant_id=$1 and donation_id=$2 and state='confirmed'",
                [f.A.tenant, f.id],
              )
            ).rows
          : await readCash();

        expect(priorCash).toEqual([{ cents: otherCash ? 2500 : 0 }]);

        const cashBefore = otherCash ? await readCash() : priorCash;
        const reportedAmount = mode.startsWith("unmatched total") ? 1400 : 1000;

        const old = await deliver(
          f,
          "charge.refunded",
          {
            object: "charge",
            id: `ch_${randomUUID().replaceAll("-", "")}`,
            amount_refunded: mode === "duplicate ID" ? 2000 : reportedAmount,
            refunds: {
              has_more:
                mode === "truncated" || mode === "truncated with other cash",
              data,
            },
          },
          mode === "later snapshot" ? 1_700_000_200 : 1_700_000_050,
        );

        expect(old.outcome).toBe(complete ? "applied" : "waiting_for_evidence");
        expect(
          readRow(
            (
              await db.query(
                "select processing_status from public.stripe_connect_events where tenant_id=$1 and id=$2",
                [f.A.tenant, old.eventId],
              )
            ).rows[0],
          ).processing_status,
        ).toBe(complete ? "processed" : "deferred");
        expect(
          (
            await db.query(
              "select count(*)::int n from public.payment_observations where tenant_id=$1 and event_id=$2",
              [f.A.tenant, old.eventId],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
        await expect(readCash()).resolves.toEqual(cashBefore);
      }),
  );
});
