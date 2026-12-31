import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  pay,
  replica,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import { beforeOnlinePaymentLimit } from "./gift-payment-migration";
import type { Line, Side } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function receiptLines(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected an array of receipt lines");
  }

  return readRows(value);
}

describe.skipIf(!ADMIN_URL)("RC1-1 current receipt source facts", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const read = "select * from private.current_receipt_source($1,$2)";

  const source = async (tenant: string, gift: string) =>
    readRows((await db.query(read, [tenant, gift])).rows);

  const withheld = (decision: string) => [
    { decision, facts_id: null, facts_version: null },
  ];

  async function rpc(sql: string, args: unknown[]) {
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const r = await attempt(db, sql, args);
    await role(db, null);

    if (!r.ok) {
      throw new Error(`${r.code} ${r.message}`);
    }

    return readCommand(r.rows[0]);
  }

  async function split(side: Side, missionary?: string, firstAmount = 6000) {
    return [
      { amount: firstAmount },
      { amount: 3900, missionary },
      { amount: 100, fund: await feeFund(db, side), fee: true },
    ];
  }

  async function stage(side: Side, surname: string, lines?: Line[]) {
    const admin = await staff(db, side, "admin");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [side.entity],
    );
    const email = `${randomUUID()}@example.test`;

    const donor = await existingDonor(db, side, {
      name: `Ada ${surname}`,
      email,
    });

    const intake = await giftIntake(db, side, {
      lines: lines ?? (await split(side)),
      contact: { email, first: "Ada", last: surname },
    });

    const { pi } = await pay(db, intake);
    const row = readStagedGift(await giftOf(db, intake.donationId));
    expect(row.donor_id).toBe(donor);

    return {
      side,
      admin,
      donor,
      pi,
      donation: intake.donationId,
      stageId: row.id,
    };
  }

  type Stage = Awaited<ReturnType<typeof stage>>;

  async function post(s: Stage) {
    const rev = readText(
      readRow(
        (
          await db.query(
            "select updated_at::text rev from public.staged_gifts where id=$1",
            [s.stageId],
          )
        ).rows[0],
      ).rev,
    );

    const result = await asCaller(
      db,
      s.admin,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
      [s.side.tenant, s.stageId, rev, randomUUID(), "Post receipt fixture"],
    );

    expect(result.ok, result.message).toBe(true);
    const gift = readText(readCommand(result.rows[0]).posted_gift_id);
    expect(gift).toBeTruthy();

    return { ...s, gift };
  }

  type Gift = Awaited<ReturnType<typeof post>>;

  async function fixture(withWorker = false) {
    const { A, B } = await seedTwoTenants(db);
    const missionary = withWorker ? await worker(db, A, "standard") : undefined;

    const control = await post(
      await stage(B, "Other", await split(B, undefined, 7000)),
    );

    const first = await post(
      await stage(A, "Giver", await split(A, missionary)),
    );

    return { ...first, A, B, control, missionary };
  }

  async function change(
    s: Stage,
    kind: "dispute" | "refund",
    amount: number,
    status: string,
    id = (kind === "refund" ? "re_" : "dp_") + randomUUID().replaceAll("-", ""),
    outcome = "applied",
  ) {
    const refundType = status === "failed" ? "refund.failed" : "refund.updated";
    const type = kind === "dispute" ? "charge.dispute.updated" : refundType;

    const event = await storeEvent(db, s.side, {
      type,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: kind,
            id,
            amount,
            status,
            currency: "usd",
            livemode: false,
            payment_intent: s.pi,
          },
        },
      }),
    });

    const c = await claimEvent(db, event.id);
    await expect(
      rpc("select public.defer_payment_event($1,$2) r", [event.id, c.attempt]),
    ).resolves.toMatchObject({ outcome: "deferred" });

    const claim = await rpc(`select public.claim_deferred_${kind}($1) r`, [
      event.id,
    ]);

    expect(claim.claimed).toBe(true);
    await expect(
      rpc(`select public.reduce_deferred_${kind}($1,$2) r`, [
        event.id,
        claim.attempt,
      ]),
    ).resolves.toMatchObject({ outcome });

    return id;
  }

  async function snapshot(
    s: Gift,
    version: number,
    reason: string,
    cents: number[],
  ) {
    const { rows } = await db.query(
      `select f.id, f.fact_reason, f.receipt_number, f.donor_id, f.lines_snapshot,
      f.total_amount_cents::int total, f.tax_deductible_amount_cents::int deductible
      from public.gift_receipt_facts f where tenant_id=$1 and posted_gift_id=$2 order by facts_version`,
      [s.side.tenant, s.gift],
    );

    expect(rows).toHaveLength(version);
    const head = readRow(rows[version - 1]);
    const total = cents.reduce((n, c) => n + c, 0);
    expect(head).toMatchObject({
      fact_reason: reason,
      receipt_number: readRow(rows[0]).receipt_number,
      donor_id: s.donor,
      total,
      deductible: total,
    });
    expect(
      receiptLines(head.lines_snapshot).map((l) => l.amount_cents),
    ).toEqual(cents);

    return readText(head.id);
  }

  async function current(
    s: Gift,
    version: number,
    reason: string,
    cents: number[],
  ) {
    const id = await snapshot(s, version, reason, cents);
    await expect(source(s.side.tenant, s.gift)).resolves.toEqual([
      { decision: "current", facts_id: id, facts_version: version },
    ]);

    return id;
  }

  const gross = [6000, 3900, 100];

  it("keeps the read owner-only and returns no file or sending decision", () =>
    inTx(db, async () => {
      const grants =
        await db.query(`select p.prosecdef, p.provolatile, pg_get_userbyid(a.grantee) grantee
      from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
      where p.oid='private.current_receipt_source(uuid,uuid)'::regprocedure and a.privilege_type='EXECUTE'`);

      expect(grants.rows).toEqual([
        { prosecdef: false, provolatile: "s", grantee: "postgres" },
      ]);
      const f = await fixture();
      await current(f, 1, "initial", gross);

      for (const who of [
        "anon",
        "authenticated",
        "service_role",
        "tenant_guard",
      ]) {
        await role(db, who);
        await expect(
          attempt(db, read, [f.A.tenant, f.gift]),
        ).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        await role(db, null);
      }

      for (const id of [f.control.gift, randomUUID()]) {
        await expect(
          attempt(db, read, [f.A.tenant, id]),
        ).resolves.toMatchObject({
          ok: false,
          code: "P0002",
          message: "Posted gift not found.",
        });
      }
    }));

  it("04 exhausts split cash and fee in two returns without reviving version two", () =>
    inTx(db, async () => {
      const f = await fixture();
      const other = await current(f.control, 1, "initial", [7000, 3900, 100]);
      await change(f, "refund", 3000, "succeeded");
      await current(f, 2, "refund", [4200, 2730, 70]);
      await change(f, "refund", 7000, "succeeded");
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("withdrawn"),
      );
      await expect(
        current(f.control, 1, "initial", [7000, 3900, 100]),
      ).resolves.toBe(other);
    }));

  it("05 has no posted source during a full pre-post refund or its return to review", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const s = await stage(A, "Unposted");
      const id = await change(s, "refund", 10_000, "succeeded");

      for (const status of ["refunded", "needs_review"]) {
        if (status === "needs_review") {
          await change(s, "refund", 10_000, "failed", id);
        }

        expect((await giftOf(db, s.donation))?.status).toBe(status);
        expect(
          (
            await db.query(
              "select id from public.posted_gifts where tenant_id=$1 and donation_id=$2",
              [A.tenant, s.donation],
            )
          ).rows,
        ).toEqual([]);
        await expect(
          attempt(db, read, [A.tenant, s.stageId]),
        ).resolves.toMatchObject({
          ok: false,
          code: "P0002",
        });
      }
    }));

  it("reads one net initial v1 fact after a partial return before posting", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const s = await stage(A, "Net");
      await change(
        s,
        "refund",
        3000,
        "succeeded",
        undefined,
        "awaiting_staff_posting",
      );
      const f = await post(s);
      await current(f, 1, "initial", [4200, 2730, 70]);
      expect(
        (
          await db.query(
            "select facts_version, fact_reason, total_amount_cents::int total from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2 order by facts_version",
            [A.tenant, f.gift],
          )
        ).rows,
        "D-18 AL-2681 net initial posting: pre-post partial refund must write one net initial v1 fact with no gross predecessor",
      ).toEqual([{ facts_version: 1, fact_reason: "initial", total: 7000 }]);
    }));

  it("06 keeps the original facts through an open dispute, release and ignored loss", () =>
    inTx(db, async () => {
      const f = await fixture();
      const first = await current(f, 1, "initial", gross);
      const id = await change(f, "dispute", 5000, "needs_response");

      const reserve = async () =>
        readRows(
          (
            await db.query(
              "select status, reserved_cents::int cents from public.gift_disputes where tenant_id=$1 and dispute_id=$2",
              [f.A.tenant, id],
            )
          ).rows,
        );

      await expect(reserve()).resolves.toEqual([
        { status: "open", cents: 5000 },
      ]);
      await expect(current(f, 1, "initial", gross)).resolves.toBe(first);
      await change(f, "dispute", 5000, "won", id);
      await change(f, "dispute", 5000, "lost", id);
      await expect(reserve()).resolves.toEqual([{ status: "won", cents: 0 }]);
      await expect(current(f, 1, "initial", gross)).resolves.toBe(first);
      await change(f, "dispute", 5000, "lost");
      await current(f, 2, "dispute", [3000, 1950, 50]);
    }));

  it("07 recognizes a partial loss and its exact inverse including fee", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await change(f, "dispute", 3000, "lost");
      const loss = await current(f, 2, "dispute", [4200, 2730, 70]);
      await change(f, "dispute", 3000, "won", id);
      const restored = await current(f, 3, "dispute", gross);
      expect(restored).not.toBe(loss);
    }));

  it("08 requires the booked win and the exact void-to-successor evidence", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await change(f, "dispute", 10_000, "lost");
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("withdrawn"),
      );
      await change(f, "dispute", 10_000, "won", id);
      await current(f, 3, "dispute", gross);
      await replica(
        db,
        "update public.gift_disputes set reinstatement_fact_id=gen_random_uuid() where donation_id=$1",
        [f.donation],
      );
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("inconsistent"),
      );
    }));

  it("09 keeps only the proved refund restoration despite duplicate and stale success", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await change(f, "refund", 10_000, "succeeded");
      await change(f, "refund", 10_000, "succeeded", id);
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("withdrawn"),
      );
      await change(f, "refund", 10_000, "failed", id);
      const restored = await current(f, 3, "refund", gross);
      await change(f, "refund", 10_000, "succeeded", id);
      await expect(current(f, 3, "refund", gross)).resolves.toBe(restored);
      await replica(
        db,
        "update private.gift_refunds set reinstates_void_id=gen_random_uuid() where donation_id=$1",
        [f.donation],
      );
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("inconsistent"),
      );
    }));

  async function copyInitial(
    s: Gift,
    patch: {
      lines_snapshot?: (ReturnType<typeof readRow> | undefined)[];
      facts_version?: number;
      fact_reason?: string;
      gift_date?: string;
      currency?: string;
      donor_id?: string;
      legal_entity_id?: string;
      issuer_tax_id?: string;
      receipt_number?: number;
      total_amount_cents?: number;
      tax_deductible_amount_cents?: number;
    },
  ) {
    await replica(
      db,
      `insert into public.gift_receipt_facts
      select (jsonb_populate_record(f,jsonb_build_object('id',$3::uuid,
        'facts_version',2,'fact_reason','correction')||$2::jsonb)).*
      from public.gift_receipt_facts f where f.posted_gift_id=$1 and f.facts_version=1`,
      [s.gift, patch, randomUUID()],
    );
  }

  async function allowDirectCorrection(f: Gift) {
    const policy = await asCaller(
      db,
      f.admin,
      "select public.set_contribution_approval_policy('one_approver','{}','{}','Reviewed test policy',true) r",
    );

    expect(policy.ok, policy.message).toBe(true);
  }

  it.each([
    ["refund", 200],
    ["dispute", 200],
    ["dispute", 100],
  ] as const)(
    "holds the correction residual after a final %s of %i exhausts captured cash",
    (kind, amount) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const f = await post(
          await stage(A, "Corrected", [{ amount: 100 }, { amount: 100 }]),
        );

        await allowDirectCorrection(f);

        const increase = await beforeOnlinePaymentLimit(db, () =>
          asCaller(
            db,
            f.admin,
            "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Correct posted amount',true) r",
            [f.gift, randomUUID(), { amountCents: 300 }],
          ),
        );

        expect(increase.rows).toMatchObject([{ r: { status: "applied" } }]);

        if (amount === 100) {
          await change(f, "refund", 100, "succeeded");
        }

        const version = amount === 100 ? 4 : 3;
        const before = amount === 100 ? [100, 100] : [150, 150];

        const reservation =
          kind === "dispute"
            ? await change(f, kind, amount, "needs_response")
            : undefined;

        const prior = amount === 100 ? "refund" : "correction";
        await current(f, version - 1, prior, before);
        const effect = kind === "refund" ? "succeeded" : "lost";
        const id = await change(f, kind, amount, effect, reservation);
        await snapshot(f, version, kind, [50, 50]);
        expect(
          (
            await db.query(
              `select d.amount::int captured, g.amount::int original,
                (g.amount+sum(e.amount_delta_cents))::int balance
           from public.posted_gifts g join public.donations d on (d.tenant_id,d.id)=(g.tenant_id,g.donation_id)
           join public.posted_gift_entries e on (e.tenant_id,e.posted_gift_id)=(g.tenant_id,g.id)
          where g.tenant_id=$1 and g.id=$2 group by d.amount,g.amount`,
              [A.tenant, f.gift],
            )
          ).rows,
        ).toEqual([{ captured: 200, original: 200, balance: 100 }]);
        await expect(source(A.tenant, f.gift)).resolves.toEqual(
          withheld("inconsistent"),
        );
        await change(f, kind, amount, kind === "refund" ? "failed" : "won", id);
        await current(f, version + 1, kind, before);
        await change(f, kind, amount, effect);
        await snapshot(f, version + 2, kind, [50, 50]);
        await expect(source(A.tenant, f.gift)).resolves.toEqual(
          withheld("inconsistent"),
        );
      }),
  );

  it("distinguishes an unpublished worker's null label from a damaged label through a full refund", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const missionary = await worker(db, A, "standard");
      await db.query(
        "update public.parties set public_alias=null, do_not_publish=true where id=(select party_id from public.missionaries where id=$1)",
        [missionary],
      );

      const fund = readRowId(
        (
          await db.query(
            `insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
        values ($1,$2,'Restricted worker fund',$3,'direct_link_only') returning id`,
            [A.tenant, A.entity, missionary],
          )
        ).rows[0],
      );

      const f = await post(
        await stage(A, "Restricted", [{ fund, amount: 2500 }]),
      );

      const decisions = [];

      for (const [version, reason, cents] of [
        [1, "initial", 2500],
        [2, "refund", 1500],
        [3, "void", 0],
      ] as const) {
        if (version > 1) {
          await change(f, "refund", version === 2 ? 1000 : 1500, "succeeded");
        }

        const id = await snapshot(f, version, reason, [cents]);

        const fact = readRow(
          (
            await db.query(
              `select lines_snapshot->0 as line, exists(select 1 from private.receipt_reissues q
          where q.previous_facts_id=f.id and q.completed_at is null) pending
          from public.gift_receipt_facts f where f.id=$1`,
              [id],
            )
          ).rows[0],
        );

        expect(fact).toMatchObject({
          line: { fund_id: fund, missionary_id: missionary, label: null },
          pending: version === 2,
        });
        decisions.push(await source(A.tenant, f.gift));

        const checkInvalidLabels = async () => {
          const firstLine = readRow(fact.line);
          const { label: _label, ...unlabeled } = firstLine;

          for (const line of [unlabeled, { ...firstLine, label: false }]) {
            await db.query("savepoint bad_label");
            await copyInitial(f, { lines_snapshot: [line] });
            await expect(source(A.tenant, f.gift)).resolves.toEqual(
              withheld("inconsistent"),
            );
            await db.query("rollback to bad_label");
          }
        };

        if (version === 1) {
          await checkInvalidLabels();
        }
      }

      expect(decisions).toEqual([
        withheld("unsafe_projection"),
        withheld("pending_reissue"),
        withheld("withdrawn"),
      ]);
    }));

  it("checks every intermediate version even when the final identity and money match the original", () =>
    inTx(db, async () => {
      const f = await fixture();
      const other = await existingDonor(db, f.A, { name: "Second Donor" });
      await current(f, 1, "initial", gross);

      const original = receiptLines(
        readRow(
          (
            await db.query(
              "select lines_snapshot from public.gift_receipt_facts where posted_gift_id=$1",
              [f.gift],
            )
          ).rows[0],
        ).lines_snapshot,
      );

      const versions = [
        null,
        { receipt_number: 87 },
        { donor_id: other },
        { legal_entity_id: f.A.otherEntity },
        { issuer_tax_id: "different" },
        { gift_date: "2010-01-01" },
        { currency: "eur" },
        { fact_reason: "initial" },
        { tax_deductible_amount_cents: 9999 },
        {
          fact_reason: "worker_restricted",
          lines_snapshot: [...original].reverse(),
        },
        {
          fact_reason: "void",
          total_amount_cents: 0,
          tax_deductible_amount_cents: 0,
          lines_snapshot: original.map((line) => ({
            ...line,
            amount_cents: 0,
          })),
        },
      ];

      for (const middle of versions) {
        await db.query("savepoint history");

        if (middle) {
          await copyInitial(f, middle);
        }

        await copyInitial(f, { facts_version: 3 });
        expect
          .soft(await source(f.A.tenant, f.gift), JSON.stringify(middle))
          .toEqual(withheld("inconsistent"));
        await db.query("rollback to history");
      }

      await copyInitial(f, {});
      await copyInitial(f, { facts_version: 3 });
      await current(f, 3, "correction", gross);
    }));

  it("10 refuses an online staff void and a fabricated positive successor past zero", () =>
    inTx(db, async () => {
      const f = await fixture();
      await allowDirectCorrection(f);

      const result = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,0,$2,'imported_void','{}','Void imported gift',true) r",
        [f.gift, randomUUID()],
      );

      expect(result).toMatchObject({ ok: false, code: "22023" });
      await change(f, "refund", 10_000, "succeeded");
      await copyInitial(f, { facts_version: 3 });
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("inconsistent"),
      );
    }));

  it("15 excludes imports before and after a replayed void, even without an outside marker", () =>
    inTx(db, async () => {
      const f = await fixture();
      await allowDirectCorrection(f);

      for (const outside of [true, false]) {
        const id = randomUUID();
        await db.query(
          `insert into public.posted_gifts
        (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,
        recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
        values($1,$2,$1::uuid::text,'import',$3,$4,1000,'usd',current_date,$5,$6,$7,$8,'import')`,
          [
            id,
            f.A.tenant,
            f.donor,
            f.A.entity,
            outside,
            outside ? randomUUID() : null,
            outside ? "recorded_outside_asym" : "eligible",
            outside ? "recorded_outside_asym" : null,
          ],
        );
        await db.query(
          `insert into public.posted_gift_lines
        (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
        values($1,$2,$3,'usd',1,$4,1000)`,
          [f.A.tenant, id, f.A.entity, f.A.fund],
        );
        await expect(source(f.A.tenant, id)).resolves.toEqual(
          withheld("out_of_scope"),
        );

        if (!outside) {
          continue;
        }

        const key = randomUUID();

        const voidGift = () =>
          asCaller(
            db,
            f.admin,
            "select public.correct_posted_gift($1,0,$2,'imported_void','{}','Void imported gift',true) r",
            [id, key],
          );

        const r = await voidGift();
        expect(r.rows).toMatchObject([{ r: { status: "applied" } }]);
        expect((await voidGift()).rows).toEqual(r.rows);
        await expect(source(f.A.tenant, id)).resolves.toEqual(
          withheld("out_of_scope"),
        );
      }
    }));

  it.each([
    "issuer_not_supported",
    "issuer_tax_id_missing",
    "donor_legal_name_missing",
  ])("16 preserves recorded %s even after a profile edit", (reason) =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const s = await stage(A, "Missing");

      if (reason === "issuer_not_supported") {
        await db.query(
          "alter table public.legal_entities drop constraint legal_entities_country_code_check",
        );
        await db.query(
          "update public.legal_entities set country_code='GB' where id=$1",
          [A.entity],
        );
      }

      if (reason === "issuer_tax_id_missing") {
        await db.query(
          "update public.legal_entities set tax_id=null where id=$1",
          [A.entity],
        );
      }

      if (reason === "donor_legal_name_missing") {
        await db.query("update public.donors set name=null where id=$1", [
          s.donor,
        ]);
      }

      const f = await post(s);
      await db.query(
        "update public.legal_entities set country_code='US',tax_id='99-0011223' where id=$1",
        [A.entity],
      );
      await db.query("update public.donors set name='Ada Giver' where id=$1", [
        s.donor,
      ]);
      await expect(source(A.tenant, f.gift)).resolves.toEqual(withheld(reason));
    }),
  );

  it("16 distinguishes missing eligible facts and a batch outside the online scope", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);

      for (const batch of [null, randomUUID()]) {
        const s = await stage(A, batch ? "Batch" : "Missing");
        const id = randomUUID();
        await replica(
          db,
          `insert into public.posted_gifts
        (id,tenant_id,donation_id,staged_gift_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
        payment_account_binding_id,amount,currency,gift_date,import_batch_id,receipt_eligibility,posted_by_mode)
        values($1,$2,$3,$4,'donation:'||$3::uuid::text,'online_intake',$5,$6,$7,10000,'usd',current_date,$8,'eligible','human')`,
          [
            id,
            A.tenant,
            s.donation,
            s.stageId,
            s.donor,
            A.entity,
            A.binding,
            batch,
          ],
        );
        await expect(source(A.tenant, id)).resolves.toEqual(
          withheld(batch ? "out_of_scope" : "missing_facts"),
        );
      }
    }));

  it("16 never searches behind a wrong donor, issuer, amount, fee, deductible or number", () =>
    inTx(db, async () => {
      const f = await fixture();
      const donor = await existingDonor(db, f.A, { name: "Other Giver" });

      const lines = receiptLines(
        readRow(
          (
            await db.query(
              "select lines_snapshot from public.gift_receipt_facts where posted_gift_id=$1",
              [f.gift],
            )
          ).rows[0],
        ).lines_snapshot,
      );

      for (const patch of [
        { donor_id: donor },
        { legal_entity_id: f.A.otherEntity },
        { issuer_tax_id: "changed" },
        { currency: "eur" },
        { receipt_number: 99 },
        { total_amount_cents: 10_001 },
        { tax_deductible_amount_cents: 9999 },
        { lines_snapshot: [{ ...lines[0], label: null }, lines[1], lines[2]] },
        {
          lines_snapshot: [
            { ...lines[0], amount_cents: 5999 },
            lines[1],
            { ...lines[2], amount_cents: 101 },
          ],
        },
        { lines_snapshot: [lines[0], lines[0], lines[2]] },
      ]) {
        await db.query("savepoint damage");
        await copyInitial(f, patch);
        await expect(
          source(f.A.tenant, f.gift),
          JSON.stringify(patch),
        ).resolves.toEqual(withheld("inconsistent"));
        await db.query("rollback to damage");
      }
    }));

  it("holds conflicting stage, donor and refund evidence instead of treating them as a full reversal", () =>
    inTx(db, async () => {
      const f = await fixture();
      const second = await stage(f.A, "Second");

      for (const patch of [
        { donor_id: second.donor },
        { donation_id: randomUUID() },
        { tenant_id: f.B.tenant },
      ]) {
        await db.query("savepoint mismatch");
        await replica(
          db,
          `update public.staged_gifts set donor_id=coalesce($2,donor_id),
        donation_id=coalesce($3,donation_id), tenant_id=coalesce($4,tenant_id) where id=$1`,
          [f.stageId, patch.donor_id, patch.donation_id, patch.tenant_id],
        );
        await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
          withheld("inconsistent"),
        );
        await db.query("rollback to mismatch");
      }

      await replica(
        db,
        "update public.donations set refund_amount=amount where id=$1",
        [f.donation],
      );
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("inconsistent"),
      );
    }));

  it("holds pending and unsafe facts independently, then accepts a safe Project label copied by a refund", () =>
    inTx(db, async () => {
      const f = await fixture(true);
      await db.query(
        "update public.parties set do_not_publish=true where id=(select party_id from public.missionaries where id=$1)",
        [f.missionary],
      );
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("pending_reissue"),
      );
      await db.query("savepoint without_task");
      await db.query(
        "delete from private.receipt_reissues where posted_gift_id=$1",
        [f.gift],
      );
      await expect(source(f.A.tenant, f.gift)).resolves.toEqual(
        withheld("unsafe_projection"),
      );
      await db.query("rollback to without_task");
      await db.query("select private.process_receipt_reissues(25)");
      await current(f, 2, "worker_restricted", gross);
      await change(f, "refund", 3000, "succeeded");
      const id = await current(f, 3, "refund", [4200, 2730, 70]);
      expect(
        (
          await db.query(
            "select lines_snapshot->1->>'label' as label from public.gift_receipt_facts where id=$1",
            [id],
          )
        ).rows,
      ).toEqual([{ label: "Project" }]);
    }));
});
