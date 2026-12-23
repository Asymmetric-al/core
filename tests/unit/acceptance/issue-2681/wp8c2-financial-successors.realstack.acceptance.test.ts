import { z } from "zod";
import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  endClean,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  pay,
  inTx,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest1-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest1-harness";
import { blockedBy, pidOf } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const signature =
  "private.append_posted_gift_successor(uuid,integer,uuid,text,jsonb,text,boolean)";

const call = "select pg_temp.apply_successor($1,$2,$3,$4,$5,$6,true) as id";

async function installCaller(db: Client) {
  await db.query(`create function pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean)
    returns uuid language plpgsql security definer set search_path='' as $$
    begin return private.append_posted_gift_successor($1,$2,$3,$4,$5,$6,$7); end $$;
    grant execute on function pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean) to authenticated`);
}

async function gift(db: Client, side: Side, imported = false) {
  const donor = await existingDonor(db, side, { name: "Donor fixture" });
  const id = randomUUID();
  await db.query("set constraints all deferred");
  await db.query(
    `insert into public.posted_gifts
    (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,
     recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
    values ($1::uuid,$2,$1::uuid::text,$3,$4,$5,1000+$11::bigint,$11::bigint,'usd',current_date,$6,$7,$8,$9,$10)`,
    [
      id,
      side.tenant,
      imported ? "import" : "manual",
      donor,
      side.entity,
      imported,
      imported ? randomUUID() : null,
      imported ? "recorded_outside_asym" : "eligible",
      imported ? "recorded_outside_asym" : null,
      imported ? "import" : "human",
      imported ? 50 : 0,
    ],
  );

  const line = readRowId(
    (
      await db.query(
        `insert into public.posted_gift_lines
    (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
    values ($1,$2,$3,'usd',1,$4,1000) returning id`,
        [side.tenant, id, side.entity, side.fund],
      )
    ).rows[0],
  );

  if (imported) {
    await db.query(
      `insert into public.posted_gift_lines
      (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover)
      values ($1,$2,$3,'usd',2,$4,50,true)`,
      [side.tenant, id, side.entity, await feeFund(db, side)],
    );
  }

  if (!imported) {
    await db.query(
      `insert into public.gift_receipt_facts
    (tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,fact_reason,donor_legal_name,
     issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,total_amount_cents,
     tax_deductible_amount_cents,lines_snapshot)
    values ($1,$2,$3,$4,1,'initial','Fixture donor','Fixture issuer','US','fixture','usd',current_date,1000,1000,
      jsonb_build_array(jsonb_build_object('line_number',1,'amount_cents',1000,'fund_id',$5::uuid,'is_fee_cover',false,'label','Initial label')))`,
      [side.tenant, id, side.entity, donor, side.fund],
    );
  }

  await db.query("set constraints all immediate");

  return { id, donor, line };
}

const copyReceiptFacts = (
  lines: string,
) => `insert into public.gift_receipt_facts
  (tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,fact_reason,donor_legal_name,
   issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,total_amount_cents,tax_deductible_amount_cents,lines_snapshot)
  select tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version+1,$2,donor_legal_name,
   issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,$3,$3,
   ${lines} from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version desc limit 1`;

const factsCopy = copyReceiptFacts(`CASE WHEN $2 = 'void' THEN
  (SELECT jsonb_agg(line || '{"amount_cents":0}' ORDER BY n) FROM jsonb_array_elements(lines_snapshot) WITH ORDINALITY a(line,n))
  ELSE jsonb_set(lines_snapshot,'{0,label}','"Safe label"') END`);

describe.skipIf(!ADMIN_URL)("posted gift financial successors", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let fx: Fixture;
  let finance: Staff;
  let other: Staff;
  let viewer: Staff;

  let original: Awaited<ReturnType<typeof gift>>;
  let foreign: typeof original;
  let imported: typeof original;

  let workerId: string;
  let newFund: string;
  beforeAll(async () => {
    await db.connect();
    await installCaller(db);
    await db.query("begin");

    try {
      fx = await seedTwoTenants(db);
      finance = await staff(db, fx.A, "finance");
      viewer = await staff(db, fx.A, "development");

      const otherAssignment = readRowId(
        (
          await db.query(
            `insert into authz.memberships(user_id,tenant_id,role,staff_role,is_active,is_tenant_admin)
        values ($1,$2,'staff','finance',true,false) returning id`,
            [finance.user, fx.B.tenant],
          )
        ).rows[0],
      );

      other = { ...finance, tenant: fx.B.tenant, assignment: otherAssignment };
      original = await gift(db, fx.A);
      foreign = await gift(db, fx.B);
      imported = await gift(db, fx.A, true);
      workerId = await worker(db, fx.A, "standard");
      newFund = readRowId(
        (
          await db.query(
            `insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
        values($1,$2,'Worker fund',$3,'direct_link_only') returning id`,
            [fx.A.tenant, fx.A.entity, workerId],
          )
        ).rows[0],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  });

  afterAll(() => endClean(db));

  const write = (
    action: string,
    proposal: JsonObject,
    rev = 0,
    key: string = randomUUID(),
    giftId: string = original.id,
    who = finance,
    reason = "Reviewed correction",
  ) => asCaller(db, who, call, [giftId, rev, key, action, proposal, reason]);

  it("keeps the writer off all API roles and checks staff authority inside", () =>
    inTx(db, async () => {
      const grants = await db.query(
        `select rolname from pg_roles where rolname in ('anon','authenticated','service_role')
      and has_function_privilege(oid,$1,'execute')`,
        [signature],
      );

      expect(grants.rows).toEqual([]);
      await expect(
        write(
          "amount_correction",
          { amountCents: 900 },
          0,
          randomUUID(),
          original.id,
          viewer,
        ),
      ).resolves.toMatchObject({ ok: false, code: "42501" });
    }));

  it("returns one successor on identical replay and refuses a changed digest or stale revision", () =>
    inTx(db, async () => {
      const priorFacts = async () =>
        readRow(
          readRow(
            (
              await db.query(
                "select to_jsonb(f) as facts from public.gift_receipt_facts f where posted_gift_id=$1 and facts_version=1",
                [original.id],
              )
            ).rows[0],
          ).facts,
        );

      const issued = await priorFacts();

      const fileTable = await db.query(
        "select to_regclass('public.gift_receipt_files') is not null as installed",
      );

      const file = async () =>
        readRow(
          (
            await db.query(
              "select to_jsonb(r) as frozen from public.gift_receipt_files r where facts_id=$1",
              [issued.id],
            )
          ).rows[0],
        ).frozen;

      const installed = readBoolean(readRow(fileTable.rows[0]).installed);

      const ready = installed
        ? await db.query(
            `update public.gift_receipt_files set status='ready',pending_reason=null,
          rendered_at=now(),sha256=encode(sha256(convert_to('fixture PDF bytes','UTF8')),'hex'),byte_size=17
          where facts_id=$1`,
            [issued.id],
          )
        : undefined;

      expect(ready?.rowCount).toBe(installed ? 1 : undefined);
      const issuedFile = installed ? readRow(await file()) : undefined;

      const key = randomUUID();

      const first = await write(
        "amount_correction",
        { amountCents: 800 },
        0,
        key,
      );

      expect(first.ok, first.message).toBe(true);
      expect(
        (await write("amount_correction", { amountCents: 800 }, 0, key)).rows,
      ).toEqual(first.rows);
      await expect(
        write("amount_correction", { amountCents: 700 }, 0, key),
      ).resolves.toMatchObject({ ok: false, code: "23505" });
      await expect(
        write("amount_correction", { amountCents: 700 }),
      ).resolves.toMatchObject({ ok: false, code: "40001" });
      await expect(priorFacts()).resolves.toEqual(issued);

      const afterReplay = installed ? readRow(await file()) : undefined;
      expect(afterReplay).toEqual(issuedFile);

      expect(
        (
          await db.query(
            "select facts_version,total_amount_cents from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version",
            [original.id],
          )
        ).rows,
      ).toEqual([
        { facts_version: 1, total_amount_cents: "1000" },
        { facts_version: 2, total_amount_cents: "800" },
      ]);
      expect(
        (
          await db.query(
            "select count(*)::int as n from public.posted_gift_successors where posted_gift_id=$1",
            [original.id],
          )
        ).rows,
      ).toEqual([{ n: 1 }]);
    }));

  it("moves the allocation and worker total together and balances its transfer entries", () =>
    inTx(db, async () => {
      const r = await write("fund_correction", {
        fundId: newFund,
        lineId: original.line,
      });

      expect(r.ok, r.message).toBe(true);
      expect(
        (
          await db.query(
            "select fund_id,missionary_id,effective_amount_cents from public.posted_gift_effective_lines where posted_gift_id=$1",
            [original.id],
          )
        ).rows,
      ).toEqual([
        {
          fund_id: newFund,
          missionary_id: workerId,
          effective_amount_cents: "1000",
        },
      ]);
      expect(
        (
          await db.query(
            "select amount_delta_cents from public.posted_gift_entries where posted_gift_id=$1 order by 1",
            [original.id],
          )
        ).rows,
      ).toEqual([
        { amount_delta_cents: "-1000" },
        { amount_delta_cents: "1000" },
      ]);

      const next = await write(
        "designation_correction",
        { designation: "Training", lineId: original.line },
        1,
      );

      expect(next.ok, next.message).toBe(true);
      expect(
        readRow(
          (
            await db.query(
              "select previous_id from public.posted_gift_successors where id=$1",
              [readRow(next.rows[0]).id],
            )
          ).rows[0],
        ).previous_id,
      ).toBe(readRow(r.rows[0]).id);
    }));

  it("masks a newly anonymous donor on worker reads and retains the donor's scoped money", () =>
    inTx(db, async () => {
      const r = await write("anonymity_correction", { anonymous: true });
      expect(r.ok, r.message).toBe(true);

      const scoped = await asCaller(
        db,
        viewer,
        "select donor_id from public.posted_gift_effective_lines_for_staff() where posted_gift_id=$1",
        [original.id],
      );

      expect(scoped.rows).toEqual([{ donor_id: null }]);

      const own = (
        await db.query(
          "select * from public.posted_gift_effective_lines_for_tenant($1,$2) where posted_gift_id=$3",
          [fx.A.tenant, original.donor, original.id],
        )
      ).rows;

      expect(own).toMatchObject([
        {
          is_anonymous: true,
          donor_id: original.donor,
          effective_amount_cents: "1000",
        },
      ]);
      expect(Object.keys(readRow(own[0]))).not.toContain("reason");
      expect(Object.keys(readRow(own[0]))).not.toContain(
        "provider_account_ref",
      );
    }));

  it("withholds the donor identifier and donor filter on an anonymous worker-scoped read", () =>
    inTx(db, async () => {
      const transfer = await write("fund_correction", {
        lineId: original.line,
        fundId: newFund,
      });

      expect(transfer.ok, transfer.message).toBe(true);

      const hidden = await write(
        "anonymity_correction",
        { anonymous: true },
        1,
      );

      expect(hidden.ok, hidden.message).toBe(true);

      const read =
        "select donor_id,effective_amount_cents from public.posted_gift_effective_lines_for_tenant($1,$2,null,$3) where posted_gift_id=$4";

      expect(
        (await db.query(read, [fx.A.tenant, null, workerId, original.id])).rows,
      ).toEqual([{ donor_id: null, effective_amount_cents: "1000" }]);
      expect(
        (
          await db.query(read, [
            fx.A.tenant,
            original.donor,
            workerId,
            original.id,
          ])
        ).rows,
      ).toEqual([]);
    }));

  it("keeps a reissue on the existing money and prevents a restriction from reviving a void", () =>
    inTx(db, async () => {
      await expect(
        attempt(db, factsCopy, [original.id, "worker_restricted", 2000]),
      ).resolves.toMatchObject({ ok: false, code: "23514" });
      await expect(
        attempt(db, factsCopy, [original.id, "void", 0]),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        attempt(db, factsCopy, [original.id, "worker_restricted", 1000]),
      ).resolves.toMatchObject({ ok: false, code: "23514" });
    }));

  it("withholds a pre-P1 worker fund snapshot without a missionary_id", () =>
    inTx(db, async () => {
      const legacy = factsCopy.replace(
        "jsonb_set(lines_snapshot,'{0,label}',",
        "jsonb_set(jsonb_set(lines_snapshot,'{0,fund_id}',to_jsonb($4::uuid)),'{0,label}',",
      );

      expect(
        (await attempt(db, legacy, [original.id, "correction", 1000, newFund]))
          .ok,
      ).toBe(true);
      expect(
        (
          await db.query(
            "update public.parties p set security_level='restricted',public_alias='Restricted alias' from public.missionaries m where m.tenant_id=$1 and m.id=$2 and p.tenant_id=m.tenant_id and p.id=m.party_id",
            [fx.A.tenant, workerId],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        readRow(
          (
            await db.query(
              "select private.posted_receipt_claim_current(tenant_id,id) admitted from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version desc limit 1",
              [original.id],
            )
          ).rows[0],
        ).admitted,
      ).toBe(false);
    }));

  it("keeps anonymity-only changes out of receipt history", () =>
    inTx(db, async () => {
      const result = await write("anonymity_correction", { anonymous: true });
      expect(result.ok, result.message).toBe(true);
      expect(
        (
          await db.query(
            "select facts_version from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version",
            [original.id],
          )
        ).rows,
      ).toEqual([{ facts_version: 1 }]);
    }));

  it("rejects a malformed target fund as a proposal error", () =>
    inTx(db, async () => {
      expect(
        (
          await write("fund_correction", {
            fundId: "not-a-fund",
            lineId: original.line,
          })
        ).code,
      ).toBe("22023");
    }));

  it("keeps a positive historic gift-level residual on its original designated line", () =>
    inTx(db, async () => {
      await allowOlderEntriesWithoutLine(db);
      await db.query(
        "insert into public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,source_key,posted_gift_line_id,amount_delta_cents) values ($1,$2,$3,'usd','correction_delta','historic-adjustment',NULL,200),($1,$2,$3,'usd','refund_reversal','historic-refund',$4,-1000)",
        [fx.A.tenant, original.id, fx.A.entity, original.line],
      );
      expect(
        (
          await db.query(
            "select effective_amount_cents::int cents from private.posted_gift_current_lines where posted_gift_id=$1",
            [original.id],
          )
        ).rows,
      ).toEqual([{ cents: 200 }]);
    }));

  it("distributes the final cent using the exact quotient", () =>
    inTx(db, async () => {
      const id = randomUUID();
      await db.query("set constraints all deferred");
      await db.query(
        `insert into public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,
      recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
      values($1,$2,$1::uuid::text,'import',$3,$4,1000000000001,'usd',current_date,true,$5,'recorded_outside_asym','recorded_outside_asym','import')`,
        [id, fx.A.tenant, imported.donor, fx.A.entity, randomUUID()],
      );
      await db.query(
        `insert into public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
      select $1,$2,$3,'usd',n,$4,amount from (values(1,999999999999::bigint),(2,1),(3,1)) l(n,amount)`,
        [fx.A.tenant, id, fx.A.entity, fx.A.fund],
      );

      const result = await write(
        "amount_correction",
        { amountCents: 500_000_000_001 },
        0,
        randomUUID(),
        id,
      );

      expect(result.ok, result.message).toBe(true);
      expect(
        (
          await db.query(
            "select effective_amount_cents::text cents from private.posted_gift_current_lines where posted_gift_id=$1 order by line_number",
            [id],
          )
        ).rows.map((r) => readRow(r).cents),
      ).toEqual(["500000000000", "1", "0"]);
    }));

  it("voids an imported gift once without originating an intake or an official receipt", () =>
    inTx(db, async () => {
      await expect(
        write("imported_void", {}, 0, randomUUID(), imported.id, finance, " "),
      ).resolves.toMatchObject({ ok: false, code: "22023" });
      const key = randomUUID();
      const r = await write("imported_void", {}, 0, key, imported.id);
      expect(
        (await write("imported_void", {}, 0, key, imported.id)).rows,
      ).toEqual(r.rows);
      expect(
        (await write("imported_void", {}, 1, randomUUID(), imported.id)).code,
      ).toBe("55000");
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.posted_gift_successors where posted_gift_id=$1",
                [imported.id],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(1);
      expect(r.ok, r.message).toBe(true);
      expect(
        (
          await db.query(
            `select g.donation_id,g.payment_account_binding_id,v.effective_amount_cents,v.is_void,
       g.amount+(select sum(e.amount_delta_cents) from public.posted_gift_entries e where e.tenant_id=g.tenant_id and e.posted_gift_id=g.id) as ledger_balance,
       (select count(*)::int from public.gift_receipt_facts f where f.posted_gift_id=g.id) facts
       from public.posted_gifts g join private.posted_gift_current_lines v on v.posted_gift_id=g.id where g.id=$1`,
            [imported.id],
          )
        ).rows,
      ).toEqual([
        {
          donation_id: null,
          payment_account_binding_id: null,
          effective_amount_cents: "0",
          is_void: true,
          ledger_balance: "0",
          facts: 0,
        },
      ]);
    }));

  it("requires a numeric zero on every void receipt line, including the last one", () =>
    inTx(db, async () => {
      const insert = copyReceiptFacts("$4::jsonb");
      const first = { line_number: 1, amount_cents: 0 };

      for (const last of [{ amount_cents: 1 }, {}, { amount_cents: null }]) {
        await expect(
          attempt(db, insert, [
            original.id,
            "void",
            0,
            JSON.stringify([first, { line_number: 2, ...last }]),
          ]),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
      }

      const lines = [first, { line_number: 2, amount_cents: 0 }];
      expect(
        (
          await db.query(`${insert} returning lines_snapshot`, [
            original.id,
            "void",
            0,
            JSON.stringify(lines),
          ])
        ).rows,
      ).toEqual([{ lines_snapshot: lines }]);
    }));

  it("allows a zero receipt total only on void facts", () =>
    inTx(db, async () => {
      await expect(
        attempt(db, factsCopy, [original.id, "void", 1000]),
      ).resolves.toMatchObject({ ok: false, code: "23514" });
      await expect(
        attempt(db, factsCopy, [original.id, "correction", 0]),
      ).resolves.toMatchObject({ ok: false, code: "23514" });
      await expect(
        attempt(db, factsCopy, [original.id, "void", 0]),
      ).resolves.toMatchObject({ ok: true });
    }));

  it("admits only the latest non-void facts and holds an unsafe worker label", () =>
    inTx(db, async () => {
      const current = async () =>
        readRows(
          (
            await db.query(
              `select facts_version, private.posted_receipt_claim_current(tenant_id,id) as admitted
          from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version`,
              [original.id],
            )
          ).rows,
        );

      await expect(current()).resolves.toEqual([
        { facts_version: 1, admitted: true },
      ]);

      const moved = await write("fund_correction", {
        fundId: newFund,
        lineId: original.line,
      });

      expect(moved.ok, moved.message).toBe(true);
      await expect(current()).resolves.toEqual([
        { facts_version: 1, admitted: false },
        { facts_version: 2, admitted: true },
      ]);

      const changed = await db.query(
        `update public.parties p set security_level='restricted',public_alias='New safe alias' from public.missionaries m
        where p.id=m.party_id and m.tenant_id=$1 and m.id=$2`,
        [fx.A.tenant, workerId],
      );

      expect(changed.rowCount).toBe(1);
      expect((await current()).at(-1)?.admitted).toBe(false);
      await expect(
        attempt(db, factsCopy, [original.id, "void", 0]),
      ).resolves.toMatchObject({ ok: true });
      expect((await current()).at(-1)?.admitted).toBe(false);
    }));

  it("projects a corrected designation for a publishable worker and normalizes its whitespace", () =>
    inTx(db, async () => {
      const transfer = await write("fund_correction", {
        fundId: newFund,
        lineId: original.line,
      });

      expect(transfer.ok, transfer.message).toBe(true);
      await expect(
        write("designation_correction", { designation: "\u0085\u3000" }, 1),
      ).resolves.toMatchObject({ ok: false, code: "22023" });

      const result = await write(
        "designation_correction",
        { designation: "\u0085Training\u3000" },
        1,
      );

      expect(result.ok, result.message).toBe(true);
      expect(
        (
          await db.query(
            "select designation from private.posted_gift_current_lines where posted_gift_id=$1",
            [original.id],
          )
        ).rows,
      ).toEqual([{ designation: "Training" }]);

      const facts = await db.query(
        `select lines_snapshot->0->>'label' as label,
        private.posted_receipt_claim_current(tenant_id,id) as admitted from public.gift_receipt_facts
        where posted_gift_id=$1 order by facts_version desc limit 1`,
        [original.id],
      );

      expect(facts.rows).toEqual([{ label: "Training", admitted: true }]);
    }));

  async function postWorkerGift() {
    const { A } = await seedTwoTenants(db);
    const actor = await staff(db, A, "finance");
    const beneficiary = await worker(db, A, "standard");
    expect(
      (
        await db.query(
          "UPDATE public.legal_entities SET tax_id='fixture' WHERE id=$1",
          [A.entity],
        )
      ).rowCount,
    ).toBe(1);

    const intake = await giftIntake(db, A, {
      lines: [{ missionary: beneficiary, amount: 1000 }],
    });

    await pay(db, intake);
    const stage = readStagedGift(await giftOf(db, intake.donationId));

    const revision = readText(
      readRow(
        (
          await db.query(
            "select updated_at::text from public.staged_gifts where id=$1",
            [stage.id],
          )
        ).rows[0],
      ).updated_at,
    );

    const posted = await asCaller(
      db,
      actor,
      "select posted, posted->>'posted_gift_id' as id from public.approve_and_post_staged_gift($1,$2,$3,$4,$5) as posted",
      [A.tenant, stage.id, revision, randomUUID(), "Post eligible gift"],
    );

    expect(posted.ok, posted.message).toBe(true);
    const receiptFactId: unknown = expect.any(String);

    expect(posted.rows[0]?.posted).toMatchObject({
      receipt_fact_id: receiptFactId,
    });
    const parsedId = z.string().safeParse(posted.rows[0]?.id);

    if (!parsedId.success) {
      throw new Error("Posting returned no gift ID");
    }

    return { A, actor, beneficiary, intake, stage, postedId: parsedId.data };
  }

  it("withholds a legacy corrected receipt claim when its posted worker label becomes unsafe", () =>
    inTx(db, async () => {
      const { A, beneficiary, intake, stage } = await postWorkerGift();

      const snapshot = readRowId(
        (
          await db.query(
            "insert into public.contribution_receipt_snapshots(tenant_id,donation_id,kind) values($1,$2,'email') returning id",
            [A.tenant, intake.donationId],
          )
        ).rows[0],
      );

      const current = async () =>
        readRow(
          (
            await db.query(
              "select public.check_correction_receipt_claim_current($1,$2,null,$3) as current",
              [A.tenant, intake.donationId, snapshot],
            )
          ).rows[0],
        ).current;

      await expect(current()).resolves.toBe(true);

      const claimSnapshot = async () => {
        const log = await db.query(
          `insert into public.email_send_logs
          (tenant_id,idempotency_key,correlation_id,purpose,source_kind,source_id,staged_gift_id,recipient_kind,
           recipient_id,status,consent,request_digest)
          select g.tenant_id,$1::text,$1::text,'updated_receipt','receipt_snapshot',$2,$3,'donor',
                 g.donor_id,'pending','{"allowed":true}',repeat('a',64) from public.posted_gifts g
           where g.tenant_id=$4 and g.donation_id=$5 returning id`,
          [
            randomUUID(),
            snapshot,
            readStagedGift(stage).id,
            A.tenant,
            intake.donationId,
          ],
        );

        expect(log.rowCount).toBe(1);
        await db.query("set local role service_role");

        const claim = await db.query(
          "select public.mail_delivery_claim($1,$2,repeat('a',64)) as result",
          [A.tenant, readRow(log.rows[0]).id],
        );

        await db.query("reset role");

        return readRow(claim.rows[0]).result;
      };

      await expect(claimSnapshot()).resolves.toMatchObject({
        claimed: true,
        status: "submitting",
      });

      const change = await db.query(
        `update public.parties p set security_level='restricted',public_alias='Safe alias' from public.missionaries m
      where p.tenant_id=m.tenant_id and p.id=m.party_id and m.tenant_id=$1 and m.id=$2`,
        [A.tenant, beneficiary],
      );

      expect(change.rowCount).toBe(1);
      await expect(current()).resolves.toBe(false);
      await expect(claimSnapshot()).resolves.toMatchObject({
        claimed: false,
        withheld: true,
        status: "not_sent",
        error_code: "receipt_superseded",
      });
      expect(
        (
          await db.query(
            "select id from public.contribution_receipt_snapshots where donation_id=$1",
            [intake.donationId],
          )
        ).rows,
      ).toEqual([{ id: snapshot }]);
    }));

  it("withholds a fresh email snapshot without a recorded correction after a label-only reissue", () =>
    inTx(db, async () => {
      const { A, beneficiary, intake, postedId } = await postWorkerGift();
      expect(
        (
          await db.query(
            `update public.parties p set do_not_publish=true from public.missionaries m
          where p.tenant_id=m.tenant_id and p.id=m.party_id and m.tenant_id=$1 and m.id=$2`,
            [A.tenant, beneficiary],
          )
        ).rowCount,
      ).toBe(1);
      await db.query("select public.gift_receipt_file_claim(25)");

      const sealed = await db.query(
        `insert into public.contribution_receipt_snapshots(tenant_id,donation_id,kind,created_at)
         values($1,$2,'email',clock_timestamp()) returning id`,
        [A.tenant, intake.donationId],
      );

      expect(sealed.rowCount).toBe(1);

      const proof = await db.query(
        `select s.adjustment_id, s.created_at > r.completed_at as fresh,
                public.check_correction_receipt_claim_current(s.tenant_id,s.donation_id,s.adjustment_id,s.id) as current
           from public.contribution_receipt_snapshots s
           join private.receipt_reissues r on r.tenant_id=s.tenant_id and r.posted_gift_id=$3
           join public.gift_receipt_facts f on f.tenant_id=r.tenant_id and f.id=r.successor_facts_id
          where s.tenant_id=$1 and s.id=$2 and f.fact_reason='worker_restricted'`,
        [A.tenant, readRowId(sealed.rows[0]), postedId],
      );

      expect(proof.rows).toEqual([
        { adjustment_id: null, fresh: true, current: false },
      ]);
    }));

  it("admits a later correction after a label-only reissue and still withholds a financially superseded claim", () =>
    inTx(db, async () => {
      const { A, actor, beneficiary, intake, postedId } =
        await postWorkerGift();

      const ids = [A.tenant, intake.donationId];

      const makeCorrection = async (age: string) =>
        readRowId(
          (
            await db.query(
              `insert into public.contribution_adjustments(tenant_id,donation_id,adjustment_type,status,effective_values,reason,source_surface,created_at)
           values($1,$2,'amount_correction','applied','{"amountCents":1000}','Receipt correction','contribution_hub',clock_timestamp()-$3::interval)
           returning id`,
              [...ids, age],
            )
          ).rows[0],
        );

      const seal = async (adjustment: string) =>
        readRow(
          (
            await db.query(
              "select outcome,snapshot_id from public.claim_correction_receipt_snapshot($1,$2,$3,'email','{}',true,0)",
              [...ids, adjustment],
            )
          ).rows[0],
        );

      const current = async (adjustment: string, snapshot: string) =>
        readRow(
          (
            await db.query(
              "select public.check_correction_receipt_claim_current($1,$2,$3,$4) as current",
              [...ids, adjustment, snapshot],
            )
          ).rows[0],
        ).current;

      const earlier = await makeCorrection("1 minute");
      const originalSnapshot = await seal(earlier);
      expect(originalSnapshot.outcome).toBe("proceed");
      await expect(
        current(earlier, readText(originalSnapshot.snapshot_id)),
      ).resolves.toBe(true);

      expect(
        (
          await db.query(
            `update public.parties p set do_not_publish=true from public.missionaries m
          where p.tenant_id=m.tenant_id and p.id=m.party_id and m.tenant_id=$1 and m.id=$2`,
            [A.tenant, beneficiary],
          )
        ).rowCount,
      ).toBe(1);
      await db.query("select public.gift_receipt_file_claim(25)");
      expect(
        (
          await db.query(
            `select f.facts_version,f.fact_reason,s.successor_id,private.posted_receipt_claim_current(f.tenant_id,f.id) as safe
           from private.posted_gift_revision_state s join public.gift_receipt_facts f on f.id=s.current_facts_id
          where s.tenant_id=$1 and s.posted_gift_id=$2`,
            [A.tenant, postedId],
          )
        ).rows,
      ).toEqual([
        {
          facts_version: 2,
          fact_reason: "worker_restricted",
          successor_id: null,
          safe: true,
        },
      ]);
      await expect(
        current(earlier, readText(originalSnapshot.snapshot_id)),
      ).resolves.toBe(false);
      await expect(seal(earlier)).resolves.toEqual(originalSnapshot);
      expect(
        (
          await db.query(
            `select a.created_at < r.completed_at as earlier_correction,
                s.created_at > r.completed_at as retried_after_reissue
           from public.contribution_receipt_snapshots s
           join public.contribution_adjustments a on a.tenant_id=s.tenant_id and a.id=s.adjustment_id
           join private.receipt_reissues r on r.tenant_id=s.tenant_id and r.posted_gift_id=$3 and r.previous_facts_id is not null
          where s.tenant_id=$1 and s.id=$2`,
            [A.tenant, originalSnapshot.snapshot_id, postedId],
          )
        ).rows,
      ).toEqual([{ earlier_correction: true, retried_after_reissue: true }]);
      await expect(
        current(earlier, readText(originalSnapshot.snapshot_id)),
      ).resolves.toBe(false);

      const later = await makeCorrection("0 seconds");
      const updated = await seal(later);
      expect(updated.outcome).toBe("proceed");
      await expect(current(later, readText(updated.snapshot_id))).resolves.toBe(
        true,
      );

      await db.query("savepoint before_provider_refund");
      await db.query(
        copyReceiptFacts(
          "jsonb_set(lines_snapshot,'{0,amount_cents}',to_jsonb($3::bigint))",
        ),
        [postedId, "refund", 800],
      );
      await expect(current(later, readText(updated.snapshot_id))).resolves.toBe(
        false,
      );
      await db.query("rollback to savepoint before_provider_refund");

      const financial = await write(
        "amount_correction",
        { amountCents: 750 },
        1,
        randomUUID(),
        postedId,
        actor,
      );

      expect(financial.ok, financial.message).toBe(true);
      await expect(current(later, readText(updated.snapshot_id))).resolves.toBe(
        false,
      );
    }));

  it("keeps CRM totals on the effective view when a receipt records a void", () =>
    inTx(db, async () => {
      const summarize = async () =>
        (
          await asCaller(
            db,
            finance,
            "select posted_cents from public.crm_donor_posted_summaries($1,$2)",
            [fx.A.tenant, [original.donor]],
          )
        ).rows;

      await expect(summarize()).resolves.toEqual([{ posted_cents: "1000" }]);
      await expect(
        attempt(db, factsCopy, [original.id, "void", 0]),
      ).resolves.toMatchObject({ ok: true });
      await expect(summarize()).resolves.toEqual([{ posted_cents: "1000" }]);
    }));

  it("moves the worker's full net to the second worker and limits successor history to the selected finance tenant", () =>
    inTx(db, async () => {
      const first = await write("fund_correction", { fundId: newFund });
      expect(first.ok, first.message).toBe(true);
      const laterWorker = await worker(db, fx.A, "standard");

      const laterFund = readRowId(
        (
          await db.query(
            `insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
      values ($1,$2,'Second worker fund',$3,'direct_link_only') returning id`,
            [fx.A.tenant, fx.A.entity, laterWorker],
          )
        ).rows[0],
      );

      const total = async (beneficiaryId: string) =>
        readInteger(
          readRow(
            (
              await db.query(
                `select coalesce(sum(effective_amount_cents),0)::int as cents
      from public.posted_gift_effective_lines_for_tenant($1,null,null,$2) where posted_gift_id=$3`,
                [fx.A.tenant, beneficiaryId, original.id],
              )
            ).rows[0],
          ).cents,
        );

      await expect(total(workerId)).resolves.toBe(1000);
      await expect(total(laterWorker)).resolves.toBe(0);
      const next = await write("fund_correction", { fundId: laterFund }, 1);
      expect(next.ok, next.message).toBe(true);
      await expect(total(workerId)).resolves.toBe(0);
      await expect(total(laterWorker)).resolves.toBe(1000);

      const read =
        "select id from public.posted_gift_successors where posted_gift_id=$1 order by revision";

      const own = await asCaller(db, finance, read, [original.id]);
      expect(own.rows.map((row) => row.id)).toEqual([
        readRow(first.rows[0]).id,
        readRow(next.rows[0]).id,
      ]);
      await expect(
        asCaller(db, other, read, [original.id]),
      ).resolves.toMatchObject({
        ok: true,
        rows: [],
      });
      await expect(
        asCaller(db, viewer, read, [original.id]),
      ).resolves.toMatchObject({
        ok: true,
        rows: [],
      });
    }));

  it.each(["origin", "replica"])(
    "refuses update, delete and truncate in %s",
    (mode) =>
      inTx(db, async () => {
        const r = await write("amount_correction", { amountCents: 800 });
        expect(r.ok, r.message).toBe(true);
        await db.query(`set local session_replication_role=${mode}`);

        for (const sql of [
          "update public.posted_gift_successors set reason='Changed' where id=$1",
          "delete from public.posted_gift_successors where id=$1",
          "truncate table public.posted_gift_successors",
        ]) {
          await expect(
            attempt(db, sql, sql.includes("$1") ? [readRow(r.rows[0]).id] : []),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        }
      }),
  );

  it("keeps a dual member inside the selected organization", () =>
    inTx(db, async () => {
      const tryForeign = await write(
        "amount_correction",
        { amountCents: 900 },
        0,
        randomUUID(),
        foreign.id,
      );

      expect(tryForeign).toMatchObject({ ok: false, code: "P0002" });
      await expect(
        write(
          "amount_correction",
          { amountCents: 900 },
          0,
          randomUUID(),
          randomUUID(),
        ),
      ).resolves.toMatchObject({ ok: false, code: tryForeign.code });
      expect(
        (
          await db.query(
            "select count(*)::int as n from public.posted_gift_successors where posted_gift_id=$1",
            [foreign.id],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
      await expect(
        write(
          "amount_correction",
          { amountCents: 900 },
          0,
          randomUUID(),
          foreign.id,
          other,
        ),
      ).resolves.toMatchObject({ ok: true });
    }));

  it("refuses a stale restriction blocked behind a financial write and reissues the new amount", async () => {
    const peer = new Client({ connectionString: ADMIN_URL });
    await peer.connect();

    try {
      await db.query("begin");
      await peer.query("begin");

      const financial = await write(
        "amount_correction",
        { amountCents: 720 },
        0,
        randomUUID(),
        foreign.id,
        other,
      );

      expect(financial.ok, financial.message).toBe(true);
      const waitingPid = await pidOf(peer);

      const waiting = attempt(peer, factsCopy, [
        foreign.id,
        "worker_restricted",
        1000,
      ]);

      await expect(blockedBy(db, waitingPid)).resolves.toBe(true);
      await db.query("commit");
      const stale = await waiting;
      expect(stale).toMatchObject({ ok: false, code: "40001" });

      const retry = await attempt(peer, factsCopy, [
        foreign.id,
        "worker_restricted",
        720,
      ]);

      expect(retry.ok, retry.message).toBe(true);
      expect(
        (
          await peer.query(
            "select facts_version,fact_reason,total_amount_cents from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version",
            [foreign.id],
          )
        ).rows,
      ).toEqual([
        {
          facts_version: 1,
          fact_reason: "initial",
          total_amount_cents: "1000",
        },
        {
          facts_version: 2,
          fact_reason: "correction",
          total_amount_cents: "720",
        },
        {
          facts_version: 3,
          fact_reason: "worker_restricted",
          total_amount_cents: "720",
        },
      ]);
    } finally {
      await db.query("rollback");
      await peer.query("rollback");
      await peer.end();
    }
  });

  it("serializes a restriction with a financial revision and preserves the restricted labels", async () => {
    const peer = new Client({ connectionString: ADMIN_URL });
    await peer.connect();
    await installCaller(peer);

    try {
      await db.query("begin");
      await peer.query("begin");

      const restriction = await attempt(db, factsCopy, [
        original.id,
        "worker_restricted",
        1000,
      ]);

      expect(restriction.ok, restriction.message).toBe(true);
      const waiter = await pidOf(peer);

      const pending = asCaller(peer, finance, call, [
        original.id,
        0,
        randomUUID(),
        "amount_correction",
        { amountCents: 750 },
        "Concurrent correction",
      ]);

      await expect(blockedBy(db, waiter)).resolves.toBe(true);
      await db.query("commit");
      await expect(pending).resolves.toMatchObject({
        ok: false,
        code: "40001",
      });

      const valid = await asCaller(peer, finance, call, [
        original.id,
        1,
        randomUUID(),
        "amount_correction",
        { amountCents: 750 },
        "Current revision",
      ]);

      expect(valid.ok, valid.message).toBe(true);
      expect(
        (
          await peer.query(
            "select fact_reason,lines_snapshot->0->>'label' as label from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version",
            [original.id],
          )
        ).rows,
      ).toEqual([
        { fact_reason: "initial", label: "Initial label" },
        { fact_reason: "worker_restricted", label: "Safe label" },
        { fact_reason: "correction", label: "Safe label" },
      ]);
    } finally {
      await db.query("rollback");
      await peer.query("rollback");
      await peer.end();
    }
  });
});
