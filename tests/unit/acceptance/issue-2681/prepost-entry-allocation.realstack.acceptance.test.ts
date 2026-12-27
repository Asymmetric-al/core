import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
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
  outcomeOf,
  pay,
  replica,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Side } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  "supabase/migrations/20270177010000_al2681_prepost_entry_allocation.sql",
);

const ENTRIES_SIG =
  "private.book_gift_effect_entries(uuid,uuid,uuid,text,bigint,jsonb,text,boolean)";

const EFFECT_SIG =
  "private.book_gift_effect(uuid,uuid,uuid,text,bigint,jsonb,text,boolean)";

const FINALIZER_SIG = "private.finalize_preposted_gift_effects(uuid,uuid)";
const SOURCE_SIG = "private.current_receipt_source(uuid,uuid)";

function extractDownSql(sql: string) {
  const match = /--\s*Down begins[^\r\n]*\r?\n([\s\S]*?)--\s*Down ends\b/i.exec(
    sql,
  );

  if (match?.[1] === undefined) {
    throw new Error("Missing Down begins / Down ends block");
  }

  return match[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*--\s?/, ""))
    .join("\n")
    .trim();
}

function receiptLines(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected an array of receipt lines");
  }

  return readRows(value);
}

describe.skipIf(!ADMIN_URL)(
  "posted-gift entry allocation and pre-post finalization helpers",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const readSource = "select * from private.current_receipt_source($1,$2)";

    const source = async (tenant: string, gift: string) =>
      readRows((await db.query(readSource, [tenant, gift])).rows);

    const withheld = (decision: string) => [
      { decision, facts_id: null, facts_version: null },
    ];

    async function rpc(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );
      await role(db, "service_role");
      const r = await attempt(db, sql, args);
      await role(db, null);

      if (!r.ok) {
        throw new Error(`${r.code} ${r.message}`);
      }

      return readCommand(r.rows[0]);
    }

    async function asGuard<T>(
      tenant: string,
      fn: () => Promise<T>,
    ): Promise<T> {
      await role(db, null);
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );
      await role(db, "tenant_guard");
      let failed = false;

      try {
        await db.query("select tenant_guard.enter($1)", [tenant]);

        return await fn();
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        await (failed ? role(db, null).catch(() => undefined) : role(db, null));
      }
    }

    async function split(side: Side, missionary?: string, firstAmount = 6000) {
      return [
        { amount: firstAmount },
        { amount: 3900, missionary },
        { amount: 100, fund: await feeFund(db, side), fee: true },
      ];
    }

    async function stage(
      side: Side,
      surname: string,
      lines?: Line[],
      options?: { taxId?: string | null; donorName?: string | null },
    ) {
      const admin = await staff(db, side, "admin");
      const finance = await staff(db, side, "finance");

      const taxId =
        options && "taxId" in options ? options.taxId : "99-0011223";

      await db.query("update public.legal_entities set tax_id=$2 where id=$1", [
        side.entity,
        taxId,
      ]);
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

      if (options && "donorName" in options) {
        await db.query("update public.donors set name=$2 where id=$1", [
          donor,
          options.donorName,
        ]);
      }

      return {
        side,
        admin,
        finance,
        donor,
        pi,
        donation: intake.donationId,
        stageId: row.id,
      };
    }

    type Stage = Awaited<ReturnType<typeof stage>>;

    async function change(
      s: Stage,
      kind: "dispute" | "refund",
      amount: number,
      status: string,
      id = (kind === "refund" ? "re_" : "dp_") +
        randomUUID().replaceAll("-", ""),
      expectedOutcome?: string,
    ) {
      const refundType =
        status === "failed" ? "refund.failed" : "refund.updated";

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
        rpc("select public.defer_payment_event($1,$2) r", [
          event.id,
          c.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "deferred" });

      const claim = await rpc(`select public.claim_deferred_${kind}($1) r`, [
        event.id,
      ]);

      expect(claim.claimed).toBe(true);

      const reduced = await rpc(
        `select public.reduce_deferred_${kind}($1,$2) r`,
        [event.id, claim.attempt],
      );

      const result = { id, eventId: event.id, reduced };

      if (!expectedOutcome) {
        return result;
      }

      expect(reduced).toMatchObject({ outcome: expectedOutcome });

      return result;
    }

    async function postViaCommand(s: Stage) {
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

    async function resolveHolds(s: Stage) {
      const { rows } = await db.query(
        "select id from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2 and resolved_at is null order by id",
        [s.side.tenant, s.stageId],
      );

      for (const hold of readRows(rows)) {
        outcomeOf(
          await asCaller(
            db,
            s.finance,
            "select public.resolve_gift_hold($1,$2,$3) r",
            [s.side.tenant, hold.id, "Reviewed pre-post hold"],
          ),
        );
      }
    }

    async function insertPostedHeaderAndLines(
      s: Stage,
      eligibility:
        | "eligible"
        | "issuer_not_supported"
        | "issuer_tax_id_missing"
        | "donor_legal_name_missing" = "eligible",
    ) {
      return await asGuard(s.side.tenant, async () => {
        const { rows } = await db.query(
          `with totals as (
             select sum(a.amount)::bigint total,
                    coalesce(sum(a.amount) filter (where a.is_fee_cover),0)::bigint fee
               from public.staged_gift_allocations a
              where a.tenant_id=$1 and a.staged_gift_id=$2
           ),
           inserted as (
             insert into public.posted_gifts(
               tenant_id,donation_id,staged_gift_id,source_occurrence_key,posting_kind,
               donor_id,legal_entity_id,payment_account_binding_id,is_anonymous,
               amount,fee_cover_amount_cents,currency,gift_date,gift_date_time_zone,recorded_outside_asym,
               import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode,auto_posting_policy_version
             )
             select $1,d.id,sg.id,'donation:'||d.id::text,'online_intake',
                    sg.donor_id,sg.legal_entity_id,d.payment_account_binding_id,coalesce(d.is_anonymous,false),
                    t.total,t.fee,sg.currency,sg.gift_date,sg.gift_date_time_zone,false,
                    null,$3,case when $3='eligible' then null else $3 end,'auto',1
               from public.staged_gifts sg
               join public.donations d on d.tenant_id=sg.tenant_id and d.id=sg.donation_id
               cross join totals t
              where sg.tenant_id=$1 and sg.id=$2
              returning id
           ),
           lines as (
             insert into public.posted_gift_lines(
               tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,missionary_id,is_fee_cover,amount
             )
             select $1,i.id,sg.legal_entity_id,sg.currency,a.line_number,a.fund_id,a.missionary_id,a.is_fee_cover,a.amount
               from inserted i
               join public.staged_gifts sg on sg.tenant_id=$1 and sg.id=$2
               join public.staged_gift_allocations a on a.tenant_id=sg.tenant_id and a.staged_gift_id=sg.id
              order by a.line_number
              returning id, line_number
           )
           select i.id as gift_id,
                  (select array_agg(l.id order by l.line_number) from lines l) as line_ids
             from inserted i`,
          [s.side.tenant, s.stageId, eligibility],
        );

        const inserted = readRow(rows[0]);
        const gift = readText(inserted.gift_id);
        const ids = inserted.line_ids;

        if (ids !== null && !Array.isArray(ids)) {
          throw new TypeError("Expected posted line IDs");
        }

        return {
          gift,
          lineIds: ids === null ? null : ids.map((id: unknown) => readText(id)),
        };
      });
    }

    async function writeNetInitialFactsAndMarkPosted(
      s: Stage,
      gift: string,
      netRows: {
        line_number: number;
        net_amount_cents: number;
      }[],
      nondeductibleCents = 0,
    ) {
      return await asGuard(s.side.tenant, async () => {
        const netTotal = netRows.reduce(
          (sum, r) => sum + r.net_amount_cents,
          0,
        );

        const deductible = Math.max(0, netTotal - nondeductibleCents);

        const seq = readRow(
          (
            await db.query(
              `insert into public.legal_entity_receipt_sequences(tenant_id,legal_entity_id,next_number,updated_at)
             values($1,$2,2,pg_catalog.clock_timestamp())
             on conflict (tenant_id,legal_entity_id) do update
               set next_number=public.legal_entity_receipt_sequences.next_number+1,
                   updated_at=pg_catalog.clock_timestamp()
             returning next_number-1 as receipt_number`,
              [s.side.tenant, s.side.entity],
            )
          ).rows[0],
        ).receipt_number;

        const baseLines = receiptLines(
          readRow(
            (
              await db.query("select private.receipt_fact_lines($1,$2) lines", [
                s.side.tenant,
                s.stageId,
              ])
            ).rows[0],
          ).lines,
        );

        const byLine = new Map(
          netRows.map((r) => [r.line_number, r.net_amount_cents]),
        );

        const netLines = baseLines.map(
          ({ deductibility: _withoutAnswer, ...item }) => ({
            ...item,
            amount_cents: byLine.get(Number(item.line_number)),
          }),
        );

        const factId = readRowId(
          (
            await db.query(
              `insert into public.gift_receipt_facts(
               tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,
               facts_version,fact_reason,donor_legal_name,donor_address,
               issuer_legal_name,issuer_country_code,issuer_tax_id,currency,
               gift_date,total_amount_cents,tax_deductible_amount_cents,lines_snapshot
             )
             select $1,$2,pg.legal_entity_id,pg.donor_id,$3,
                    1,'initial',pg_catalog.btrim(dn.name),dn.address,
                    le.legal_name,le.country_code,le.tax_id,pg.currency,
                    pg.gift_date,$4,$5,$6::jsonb
               from public.posted_gifts pg
               join public.donors dn on dn.tenant_id=pg.tenant_id and dn.id=pg.donor_id
               join public.legal_entities le on le.tenant_id=pg.tenant_id and le.id=pg.legal_entity_id
              where pg.tenant_id=$1 and pg.id=$2
              returning id`,
              [
                s.side.tenant,
                gift,
                seq,
                netTotal,
                deductible,
                JSON.stringify(netLines),
              ],
            )
          ).rows[0],
        );

        await db.query(
          "update public.staged_gifts set status='posted',posted_at=pg_catalog.clock_timestamp(),updated_at=pg_catalog.clock_timestamp() where tenant_id=$1 and id=$2",
          [s.side.tenant, s.stageId],
        );

        return { factId, receiptNumber: Number(seq), netTotal, netLines };
      });
    }

    async function entriesOf(tenant: string, gift: string) {
      return readRows(
        (
          await db.query(
            `select l.line_number, e.posted_gift_line_id, e.entry_kind,
                  e.source_key, e.amount_delta_cents::int cents
             from public.posted_gift_entries e
             join public.posted_gift_lines l
               on l.tenant_id=e.tenant_id and l.id=e.posted_gift_line_id
            where e.tenant_id=$1 and e.posted_gift_id=$2
            order by e.created_at, e.entry_kind, l.line_number, e.source_key`,
            [tenant, gift],
          )
        ).rows,
      );
    }

    async function factsOf(tenant: string, gift: string) {
      return readRows(
        (
          await db.query(
            `select id, facts_version, fact_reason, receipt_number::int receipt_number,
                  total_amount_cents::int total, tax_deductible_amount_cents::int deductible,
                  lines_snapshot
             from public.gift_receipt_facts
            where tenant_id=$1 and posted_gift_id=$2
            order by facts_version`,
            [tenant, gift],
          )
        ).rows,
      );
    }

    async function functionMeta(sig: string) {
      const { rows } = await db.query(
        `select pg_get_userbyid(p.proowner) owner,
                p.prosecdef,
                p.provolatile,
                p.proparallel,
                p.proconfig,
                array_agg(pg_get_userbyid(a.grantee)::text order by pg_get_userbyid(a.grantee)) grantees
           from pg_proc p
           cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where p.oid=$1::regprocedure and a.privilege_type='EXECUTE'
          group by p.oid`,
        [sig],
      );

      return readRows(rows)[0];
    }

    it("enforces owner, volatility, search_path, and least-privilege grants on all four helpers", () =>
      inTx(db, async () => {
        await expect(functionMeta(ENTRIES_SIG)).resolves.toEqual({
          owner: "postgres",
          prosecdef: false,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["postgres", "tenant_guard"],
        });

        await expect(functionMeta(EFFECT_SIG)).resolves.toEqual({
          owner: "postgres",
          prosecdef: false,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["postgres", "tenant_guard"],
        });

        await expect(functionMeta(FINALIZER_SIG)).resolves.toEqual({
          owner: "postgres",
          prosecdef: false,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["postgres", "tenant_guard"],
        });

        await expect(functionMeta(SOURCE_SIG)).resolves.toEqual({
          owner: "postgres",
          prosecdef: false,
          provolatile: "s",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["postgres"],
        });

        const { A, B } = await seedTwoTenants(db);
        const sA = await stage(A, "Scoped");
        const sB = await stage(B, "Foreign");
        const postedA = await insertPostedHeaderAndLines(sA);
        const postedB = await insertPostedHeaderAndLines(sB);

        for (const who of ["anon", "authenticated", "service_role"]) {
          await role(db, who);
          await expect(
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [A.tenant, postedA.gift],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(
            attempt(
              db,
              "select private.book_gift_effect_entries($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                A.tenant,
                postedA.gift,
                sA.donation,
                "re_denied",
                100,
                null,
                "refund",
                false,
              ],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await role(db, null);
        }

        await asGuard(A.tenant, async () => {
          await expect(
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [B.tenant, postedB.gift],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [A.tenant, postedB.gift],
            ),
          ).resolves.toMatchObject({ ok: false, code: "P0002" });
          await expect(
            attempt(
              db,
              "select private.book_gift_effect_entries($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                B.tenant,
                postedB.gift,
                sB.donation,
                "re_foreign",
                100,
                null,
                "refund",
                false,
              ],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        });
      }));

    it("07 finalizes a pre-post split dispute loss including fee cover and restores the exact inverse on post-posting win", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const missionary = await worker(db, A, "standard");

        const control = await postViaCommand(
          await stage(B, "Control", await split(B, undefined, 7000)),
        );

        const s = await stage(A, "Disputed", await split(A, missionary));

        const disputeId = (
          await change(s, "dispute", 3500, "lost", undefined, "applied")
        ).id;

        await resolveHolds(s);

        const { gift, lineIds } = await insertPostedHeaderAndLines(s);

        if (lineIds === null) {
          throw new TypeError("Expected lines on the split gift");
        }

        const netRows = await asGuard(A.tenant, async () => {
          const { rows } = await db.query<{
            line_number: number;
            net_amount_cents: number;
            original_amount_cents: number;
            posted_gift_line_id: string;
            is_fee_cover: boolean;
            fund_id: string;
            missionary_id: string | null;
          }>(
            `select posted_gift_line_id, line_number, fund_id, missionary_id,
                    is_fee_cover, original_amount_cents::int, net_amount_cents::int
               from private.finalize_preposted_gift_effects($1,$2)`,
            [A.tenant, gift],
          );

          return rows;
        });

        expect(
          netRows.map((r) => ({
            id: r.posted_gift_line_id,
            line: r.line_number,
            fee: r.is_fee_cover,
            orig: r.original_amount_cents,
            net: r.net_amount_cents,
          })),
        ).toEqual([
          { id: lineIds[0], line: 1, fee: false, orig: 6000, net: 3900 },
          { id: lineIds[1], line: 2, fee: false, orig: 3900, net: 2535 },
          { id: lineIds[2], line: 3, fee: true, orig: 100, net: 65 },
        ]);

        expect(
          (
            await db.query(
              "select status, loss_posted from public.gift_disputes where tenant_id=$1 and dispute_id=$2",
              [A.tenant, disputeId],
            )
          ).rows,
        ).toEqual([{ status: "lost", loss_posted: true }]);

        const v1 = await writeNetInitialFactsAndMarkPosted(s, gift, netRows);
        expect(v1.netTotal).toBe(6500);
        const controlFacts = await factsOf(B.tenant, control.gift);
        expect(v1.receiptNumber).toBe(readRow(controlFacts[0]).receipt_number);
        await expect(source(A.tenant, gift)).resolves.toEqual([
          { decision: "current", facts_id: v1.factId, facts_version: 1 },
        ]);

        await expect(entriesOf(A.tenant, gift)).resolves.toEqual([
          {
            line_number: 1,
            posted_gift_line_id: lineIds[0],
            entry_kind: "dispute_reversal",
            source_key: `${disputeId}/${lineIds[0]}`,
            cents: -2100,
          },
          {
            line_number: 2,
            posted_gift_line_id: lineIds[1],
            entry_kind: "dispute_reversal",
            source_key: `${disputeId}/${lineIds[1]}`,
            cents: -1365,
          },
          {
            line_number: 3,
            posted_gift_line_id: lineIds[2],
            entry_kind: "dispute_reversal",
            source_key: `${disputeId}/${lineIds[2]}`,
            cents: -35,
          },
        ]);

        await change(s, "dispute", 3500, "won", disputeId, "applied");
        const facts = await factsOf(A.tenant, gift);
        expect(facts).toHaveLength(2);
        expect(facts[0]).toMatchObject({
          facts_version: 1,
          fact_reason: "initial",
          total: 6500,
          deductible: 6500,
        });
        expect(facts[1]).toMatchObject({
          facts_version: 2,
          fact_reason: "dispute",
          receipt_number: readRow(facts[0]).receipt_number,
          total: 10_000,
          deductible: 10_000,
        });
        expect(
          receiptLines(readRow(facts[1]).lines_snapshot).map(
            (l) => l.amount_cents,
          ),
        ).toEqual([6000, 3900, 100]);
        await expect(source(A.tenant, gift)).resolves.toEqual([
          {
            decision: "current",
            facts_id: readRow(facts[1]).id,
            facts_version: 2,
          },
        ]);

        await expect(entriesOf(A.tenant, gift)).resolves.toEqual(
          expect.arrayContaining([
            {
              line_number: 1,
              posted_gift_line_id: lineIds[0],
              entry_kind: "dispute_reinstatement",
              source_key: `${disputeId}/${lineIds[0]}`,
              cents: 2100,
            },
            {
              line_number: 2,
              posted_gift_line_id: lineIds[1],
              entry_kind: "dispute_reinstatement",
              source_key: `${disputeId}/${lineIds[1]}`,
              cents: 1365,
            },
            {
              line_number: 3,
              posted_gift_line_id: lineIds[2],
              entry_kind: "dispute_reinstatement",
              source_key: `${disputeId}/${lineIds[2]}`,
              cents: 35,
            },
          ]),
        );

        await expect(entriesOf(B.tenant, control.gift)).resolves.toEqual([]);
        await expect(factsOf(B.tenant, control.gift)).resolves.toHaveLength(1);
      }));

    it("08 refuses zero-net pre-post exhaustion and keeps post-posting full loss and booked win intact", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const sZero = await stage(A, "ZeroNet", await split(A));
        await change(sZero, "dispute", 6000, "lost", undefined, "applied");
        await change(sZero, "refund", 4000, "succeeded", undefined, "applied");
        expect((await giftOf(db, sZero.donation))?.status).toBe("voided");

        const reopenZero = () =>
          db.query(
            "update public.staged_gifts set status='needs_review', review_reason='held' where tenant_id=$1 and id=$2",
            [A.tenant, sZero.stageId],
          );

        await reopenZero();
        await resolveHolds(sZero);
        expect((await giftOf(db, sZero.donation))?.status).toBe("voided");
        await reopenZero();

        await db.query("savepoint zero_net");
        const { gift: zeroGift } = await insertPostedHeaderAndLines(sZero);

        const exhausted = await asGuard(A.tenant, () =>
          attempt(
            db,
            "select * from private.finalize_preposted_gift_effects($1,$2)",
            [A.tenant, zeroGift],
          ),
        );

        expect(exhausted).toMatchObject({ ok: false, code: "23514" });
        await db.query("rollback to savepoint zero_net");

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gifts where tenant_id=$1 and donation_id=$2",
                  [A.tenant, sZero.donation],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        expect(
          (
            await db.query(
              "select loss_posted from public.gift_disputes where tenant_id=$1 and donation_id=$2",
              [A.tenant, sZero.donation],
            )
          ).rows,
        ).toEqual([{ loss_posted: false }]);
        expect(
          (
            await db.query(
              "select posted from private.gift_refunds where tenant_id=$1 and donation_id=$2",
              [A.tenant, sZero.donation],
            )
          ).rows,
        ).toEqual([{ posted: false }]);

        const posted = await postViaCommand(
          await stage(B, "FullLoss", await split(B)),
        );

        const disputeId = (
          await change(posted, "dispute", 10_000, "lost", undefined, "applied")
        ).id;

        await expect(source(B.tenant, posted.gift)).resolves.toEqual(
          withheld("withdrawn"),
        );
        await change(posted, "dispute", 10_000, "won", disputeId, "applied");
        const facts = await factsOf(B.tenant, posted.gift);
        expect(
          facts.map((f) => [f.facts_version, f.fact_reason, f.total]),
        ).toEqual([
          [1, "initial", 10_000],
          [2, "void", 0],
          [3, "dispute", 10_000],
        ]);
        await expect(source(B.tenant, posted.gift)).resolves.toEqual([
          {
            decision: "current",
            facts_id: readRow(facts[2]).id,
            facts_version: 3,
          },
        ]);
      }));

    it("09 restores exact lines and donation refund_amount when a pre-post confirmed refund fails after posting", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);

        const control = await postViaCommand(
          await stage(B, "ControlNine", await split(B)),
        );

        const s = await stage(A, "RefundFail", await split(A));

        const refund = await change(
          s,
          "refund",
          3000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );

        const obsBefore = (
          await db.query(
            "select id, effect_kind, amount::int from public.payment_observations where tenant_id=$1 and donation_id=$2 order by id",
            [A.tenant, s.donation],
          )
        ).rows;

        const { gift, lineIds } = await insertPostedHeaderAndLines(s);

        if (lineIds === null) {
          throw new TypeError("Expected lines on the split gift");
        }

        const netRows = await asGuard(
          A.tenant,
          async () =>
            (
              await db.query<{
                line_number: number;
                net_amount_cents: number;
                original_amount_cents: number;
                posted_gift_line_id: string;
              }>(
                "select posted_gift_line_id, line_number, original_amount_cents::int, net_amount_cents::int from private.finalize_preposted_gift_effects($1,$2)",
                [A.tenant, gift],
              )
            ).rows,
        );

        expect(netRows.map((r) => r.net_amount_cents)).toEqual([
          4200, 2730, 70,
        ]);

        const v1 = await writeNetInitialFactsAndMarkPosted(
          s,
          gift,
          netRows,
          500,
        );

        expect(v1.netTotal).toBe(7000);
        expect(
          (
            await db.query(
              "select refund_amount::int cents from public.donations where tenant_id=$1 and id=$2",
              [A.tenant, s.donation],
            )
          ).rows,
        ).toEqual([{ cents: 3000 }]);
        expect(
          (
            await db.query(
              "select id, effect_kind, amount::int from public.payment_observations where tenant_id=$1 and donation_id=$2 order by id",
              [A.tenant, s.donation],
            )
          ).rows,
        ).toEqual(obsBefore);

        await change(s, "refund", 3000, "failed", refund.id, "applied");
        await change(s, "refund", 3000, "succeeded", refund.id, "applied");

        const facts = await factsOf(A.tenant, gift);
        expect(
          facts.map((f) => [
            f.facts_version,
            f.fact_reason,
            f.total,
            f.deductible,
          ]),
        ).toEqual([
          [1, "initial", 7000, 6500],
          [2, "refund", 10_000, 9500],
        ]);
        expect(
          receiptLines(readRow(facts[1]).lines_snapshot).map(
            (l) => l.amount_cents,
          ),
        ).toEqual([6000, 3900, 100]);
        expect(
          (
            await db.query(
              "select refund_amount::int cents from public.donations where tenant_id=$1 and id=$2",
              [A.tenant, s.donation],
            )
          ).rows,
        ).toEqual([{ cents: 0 }]);
        await expect(entriesOf(A.tenant, gift)).resolves.toEqual(
          expect.arrayContaining([
            {
              line_number: 1,
              posted_gift_line_id: lineIds[0],
              entry_kind: "refund_reinstatement",
              source_key: `${refund.id}/${lineIds[0]}`,
              cents: 1800,
            },
            {
              line_number: 2,
              posted_gift_line_id: lineIds[1],
              entry_kind: "refund_reinstatement",
              source_key: `${refund.id}/${lineIds[1]}`,
              cents: 1170,
            },
            {
              line_number: 3,
              posted_gift_line_id: lineIds[2],
              entry_kind: "refund_reinstatement",
              source_key: `${refund.id}/${lineIds[2]}`,
              cents: 30,
            },
          ]),
        );
        await expect(source(A.tenant, gift)).resolves.toEqual([
          {
            decision: "current",
            facts_id: readRow(facts[1]).id,
            facts_version: 2,
          },
        ]);
        await expect(factsOf(B.tenant, control.gift)).resolves.toHaveLength(1);
      }));

    it("10 rejects unproved earlier void transitions even when the head itself is void or withdrawn", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);

        const f = await postViaCommand(
          await stage(A, "DoubleVoid", await split(A)),
        );

        const disputeId = (
          await change(f, "dispute", 10_000, "lost", undefined, "applied")
        ).id;

        await expect(source(A.tenant, f.gift)).resolves.toEqual(
          withheld("withdrawn"),
        );

        await db.query("savepoint consecutive_void");
        await replica(
          db,
          `insert into public.gift_receipt_facts
           select (jsonb_populate_record(v, jsonb_build_object('id', $2::uuid, 'facts_version', 3))).*
             from public.gift_receipt_facts v
            where v.tenant_id=$1 and v.posted_gift_id=$3 and v.facts_version=2`,
          [A.tenant, randomUUID(), f.gift],
        );
        await expect(source(A.tenant, f.gift)).resolves.toEqual(
          withheld("inconsistent"),
        );
        await db.query("rollback to savepoint consecutive_void");

        await db.query("savepoint unproved_bridge_then_void");
        await replica(
          db,
          `insert into public.gift_receipt_facts
           select (jsonb_populate_record(i, jsonb_build_object('id', $2::uuid, 'facts_version', 3, 'fact_reason', 'correction'))).*
             from public.gift_receipt_facts i
            where i.tenant_id=$1 and i.posted_gift_id=$3 and i.facts_version=1`,
          [A.tenant, randomUUID(), f.gift],
        );
        await replica(
          db,
          `insert into public.gift_receipt_facts
           select (jsonb_populate_record(v, jsonb_build_object('id', $2::uuid, 'facts_version', 4))).*
             from public.gift_receipt_facts v
            where v.tenant_id=$1 and v.posted_gift_id=$3 and v.facts_version=2`,
          [A.tenant, randomUUID(), f.gift],
        );
        await expect(source(A.tenant, f.gift)).resolves.toEqual(
          withheld("inconsistent"),
        );
        await db.query("rollback to savepoint unproved_bridge_then_void");

        await change(f, "dispute", 10_000, "won", disputeId, "applied");
        await change(f, "refund", 10_000, "succeeded", undefined, "applied");
        await expect(source(A.tenant, f.gift)).resolves.toEqual(
          withheld("withdrawn"),
        );

        await replica(
          db,
          "update public.gift_disputes set reinstatement_fact_id=gen_random_uuid() where tenant_id=$1 and dispute_id=$2",
          [A.tenant, disputeId],
        );
        await expect(source(A.tenant, f.gift)).resolves.toEqual(
          withheld("inconsistent"),
        );
      }));

    it("11 processes multiple pre-post returns in deterministic trigger order with cent ties, fee cover, zeroed lines, and parity with book_gift_effect", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const feeA = await feeFund(db, A);
        const feeB = await feeFund(db, B);

        const sTie = await stage(A, "CentTie", [
          { amount: 2 },
          { amount: 2 },
          { amount: 1, fund: feeA, fee: true },
        ]);

        const sParity = await stage(B, "Parity", [
          { amount: 2 },
          { amount: 2 },
          { amount: 1, fund: feeB, fee: true },
        ]);

        const dpA = (
          await change(sTie, "dispute", 2, "lost", undefined, "applied")
        ).id;

        const reA1 = (
          await change(
            sTie,
            "refund",
            1,
            "succeeded",
            undefined,
            "awaiting_staff_posting",
          )
        ).id;

        const reA2 = (
          await change(
            sTie,
            "refund",
            1,
            "succeeded",
            undefined,
            "awaiting_staff_posting",
          )
        ).id;

        await resolveHolds(sTie);

        await change(sParity, "dispute", 2, "lost", undefined, "applied");
        await change(
          sParity,
          "refund",
          1,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );
        await change(
          sParity,
          "refund",
          1,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );
        await resolveHolds(sParity);

        const { gift: tieGift } = await insertPostedHeaderAndLines(sTie);

        const tieNet = await asGuard(
          A.tenant,
          async () =>
            (
              await db.query<{
                line_number: number;
                net_amount_cents: number;
                original_amount_cents: number;
                is_fee_cover: boolean;
              }>(
                "select line_number, is_fee_cover, original_amount_cents::int, net_amount_cents::int from private.finalize_preposted_gift_effects($1,$2)",
                [A.tenant, tieGift],
              )
            ).rows,
        );

        const parityPosted = await postViaCommand(sParity);

        const parityBalances = (
          await db.query(
            "select line_number, cents::int from private.posted_refundable_balances($1,$2) order by line_number",
            [B.tenant, parityPosted.gift],
          )
        ).rows;

        expect(tieNet).toEqual([
          {
            line_number: 1,
            is_fee_cover: false,
            original_amount_cents: 2,
            net_amount_cents: 0,
          },
          {
            line_number: 2,
            is_fee_cover: false,
            original_amount_cents: 2,
            net_amount_cents: 0,
          },
          {
            line_number: 3,
            is_fee_cover: true,
            original_amount_cents: 1,
            net_amount_cents: 1,
          },
        ]);
        expect(parityBalances).toEqual(
          tieNet.map((r) => ({
            line_number: r.line_number,
            cents: r.net_amount_cents,
          })),
        );

        const tieEntries = await entriesOf(A.tenant, tieGift);
        const parityEntries = await entriesOf(B.tenant, parityPosted.gift);
        expect(
          tieEntries.map((e) => [e.line_number, e.entry_kind, e.cents]),
        ).toEqual(
          parityEntries.map((e) => [e.line_number, e.entry_kind, e.cents]),
        );

        const v1 = await writeNetInitialFactsAndMarkPosted(
          sTie,
          tieGift,
          tieNet,
        );

        expect(v1.netTotal).toBe(1);
        expect(v1.netLines.map((l) => l.amount_cents)).toEqual([0, 0, 1]);
        await expect(source(A.tenant, tieGift)).resolves.toEqual([
          { decision: "current", facts_id: v1.factId, facts_version: 1 },
        ]);

        expect(
          (
            await db.query(
              "select loss_posted from public.gift_disputes where tenant_id=$1 and dispute_id=$2",
              [A.tenant, dpA],
            )
          ).rows,
        ).toEqual([{ loss_posted: true }]);
        expect(
          (
            await db.query(
              "select refund_id, posted from private.gift_refunds where tenant_id=$1 and donation_id=$2 order by refund_id",
              [A.tenant, sTie.donation],
            )
          ).rows,
        ).toEqual(
          [reA1, reA2].sort().map((refund_id) => ({ refund_id, posted: true })),
        );

        const sNamed = await stage(A, "NamedLine", [
          { amount: 6000 },
          { amount: 3900 },
          { amount: 100, fund: feeA, fee: true },
        ]);

        const namedRefund = await change(
          sNamed,
          "refund",
          6000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );

        const { gift: namedGift, lineIds: namedLineIds } =
          await insertPostedHeaderAndLines(sNamed);

        if (namedLineIds === null) {
          throw new TypeError("Expected named lines");
        }

        await db.query(
          "update private.gift_refunds set named_lines=$2 where tenant_id=$1 and refund_id=$3",
          [A.tenant, { [String(namedLineIds[0])]: 6000 }, namedRefund.id],
        );

        const namedNet = await asGuard(
          A.tenant,
          async () =>
            (
              await db.query<{
                line_number: number;
                net_amount_cents: number;
                original_amount_cents: number;
                posted_gift_line_id: string;
                is_fee_cover: boolean;
              }>(
                "select posted_gift_line_id, line_number, is_fee_cover, original_amount_cents::int, net_amount_cents::int from private.finalize_preposted_gift_effects($1,$2)",
                [A.tenant, namedGift],
              )
            ).rows,
        );

        expect(namedNet).toEqual([
          {
            posted_gift_line_id: namedLineIds[0],
            line_number: 1,
            is_fee_cover: false,
            original_amount_cents: 6000,
            net_amount_cents: 0,
          },
          {
            posted_gift_line_id: namedLineIds[1],
            line_number: 2,
            is_fee_cover: false,
            original_amount_cents: 3900,
            net_amount_cents: 3900,
          },
          {
            posted_gift_line_id: namedLineIds[2],
            line_number: 3,
            is_fee_cover: true,
            original_amount_cents: 100,
            net_amount_cents: 100,
          },
        ]);

        const namedV1 = await writeNetInitialFactsAndMarkPosted(
          sNamed,
          namedGift,
          namedNet,
        );

        expect(namedV1.netTotal).toBe(4000);
        expect(namedV1.netLines.map((l) => l.amount_cents)).toEqual([
          0, 3900, 100,
        ]);
        await expect(source(A.tenant, namedGift)).resolves.toEqual([
          { decision: "current", facts_id: namedV1.factId, facts_version: 1 },
        ]);
      }));

    it("11 handles ineligible postings, pre-post gates, rollback atomicity, and rejects missing initial receipt in book_gift_effect", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);

        const sInelig = await stage(A, "NoTaxId", await split(A), {
          taxId: null,
        });

        await change(
          sInelig,
          "refund",
          2500,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );
        await db.query(
          "update public.donations set refund_amount=0, refunded_at=null where tenant_id=$1 and id=$2",
          [A.tenant, sInelig.donation],
        );

        const { gift: ineligGift } = await insertPostedHeaderAndLines(
          sInelig,
          "issuer_tax_id_missing",
        );

        const ineligNet = await asGuard(A.tenant, async () =>
          readRows(
            (
              await db.query(
                "select line_number, net_amount_cents::int from private.finalize_preposted_gift_effects($1,$2)",
                [A.tenant, ineligGift],
              )
            ).rows,
          ),
        );

        expect(ineligNet).toEqual([
          { line_number: 1, net_amount_cents: 4500 },
          { line_number: 2, net_amount_cents: 2925 },
          { line_number: 3, net_amount_cents: 75 },
        ]);
        expect(
          (
            await db.query(
              "select refund_amount::int cents from public.donations where tenant_id=$1 and id=$2",
              [A.tenant, sInelig.donation],
            )
          ).rows,
        ).toEqual([{ cents: 2500 }]);
        await expect(factsOf(A.tenant, ineligGift)).resolves.toEqual([]);
        await expect(source(A.tenant, ineligGift)).resolves.toEqual(
          withheld("issuer_tax_id_missing"),
        );

        await expect(
          asGuard(A.tenant, () =>
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [A.tenant, ineligGift],
            ),
          ),
        ).resolves.toMatchObject({ ok: false, code: "55000" });

        const sGated = await stage(B, "Gated", await split(B));
        const { gift: gatedGift } = await insertPostedHeaderAndLines(sGated);

        await expect(
          asGuard(B.tenant, () =>
            attempt(
              db,
              "select private.book_gift_effect($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                B.tenant,
                gatedGift,
                sGated.donation,
                "re_no_facts",
                1000,
                null,
                "refund",
                false,
              ],
            ),
          ),
        ).resolves.toMatchObject({
          ok: false,
          code: "55000",
          message: "Missing initial receipt",
        });

        await db.query("savepoint open_dispute");
        await change(
          sGated,
          "dispute",
          1000,
          "needs_response",
          undefined,
          "applied",
        );
        await expect(
          asGuard(B.tenant, () =>
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [B.tenant, gatedGift],
            ),
          ),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
        await db.query("rollback to savepoint open_dispute");

        await db.query("savepoint pending_refund");
        await change(sGated, "refund", 1000, "pending", undefined, "applied");
        await expect(
          asGuard(B.tenant, () =>
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [B.tenant, gatedGift],
            ),
          ),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
        await db.query("rollback to savepoint pending_refund");

        await db.query("savepoint unresolved_hold");
        await asGuard(B.tenant, async () => {
          await db.query(
            `insert into public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
             values($1,$2,$3,$4,'large_gift','{}'::jsonb)`,
            [B.tenant, sGated.stageId, sGated.donation, B.entity],
          );
          await expect(
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [B.tenant, gatedGift],
            ),
          ).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "staged_gift_held",
          });
        });
        await db.query("rollback to savepoint unresolved_hold");

        await db.query("savepoint refund_reservation");
        const sRes = await stage(B, "ReservedRefund", await split(B));
        await rpc(
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,$3,$4) a",
          [B.tenant, sRes.donation, 1000, randomUUID()],
        );
        const { gift: resGift } = await insertPostedHeaderAndLines(sRes);
        await expect(
          asGuard(B.tenant, () =>
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [B.tenant, resGift],
            ),
          ),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refund_reserved",
        });
        await db.query("rollback to savepoint refund_reservation");

        await db.query("savepoint unmatched_refund_total");
        await db.query(
          "update public.donations set refund_amount=1500 where tenant_id=$1 and id=$2",
          [B.tenant, sGated.donation],
        );
        await expect(
          asGuard(B.tenant, () =>
            attempt(
              db,
              "select * from private.finalize_preposted_gift_effects($1,$2)",
              [B.tenant, gatedGift],
            ),
          ),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
        await db.query("rollback to savepoint unmatched_refund_total");

        await db.query("savepoint entries_validation");
        await asGuard(B.tenant, async () => {
          await expect(
            attempt(
              db,
              "select private.book_gift_effect_entries($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                B.tenant,
                gatedGift,
                sGated.donation,
                "re_bad",
                100,
                null,
                "bogus",
                false,
              ],
            ),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
          await expect(
            attempt(
              db,
              "select private.book_gift_effect_entries($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                B.tenant,
                gatedGift,
                sGated.donation,
                "re_missing",
                100,
                null,
                "refund",
                true,
              ],
            ),
          ).resolves.toMatchObject({ ok: false, code: "55000" });

          const booked = await attempt(
            db,
            "select private.book_gift_effect_entries($1,$2,$3,$4,$5,$6,$7,$8) changes",
            [
              B.tenant,
              gatedGift,
              sGated.donation,
              "re_direct",
              1000,
              null,
              "refund",
              false,
            ],
          );

          expect(booked.ok, booked.message).toBe(true);
          await expect(
            attempt(
              db,
              "select private.book_gift_effect_entries($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                B.tenant,
                gatedGift,
                sGated.donation,
                "re_direct",
                1000,
                null,
                "refund",
                false,
              ],
            ),
          ).resolves.toMatchObject({ ok: false, code: "23505" });
          await expect(
            attempt(
              db,
              "select private.book_gift_effect_entries($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                B.tenant,
                gatedGift,
                sGated.donation,
                "re_direct",
                999,
                null,
                "refund",
                true,
              ],
            ),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        });
        await db.query("rollback to savepoint entries_validation");

        const sRoll = await stage(B, "RollbackAtom", await split(B));
        await change(
          sRoll,
          "refund",
          2000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );
        await db.query("savepoint rollback_atomicity");
        const { gift: rollGift } = await insertPostedHeaderAndLines(sRoll);

        const rolled = await asGuard(B.tenant, async () =>
          readRows(
            (
              await db.query(
                "select net_amount_cents::int from private.finalize_preposted_gift_effects($1,$2)",
                [B.tenant, rollGift],
              )
            ).rows,
          ),
        );

        expect(rolled.map((r) => r.net_amount_cents)).toEqual([4800, 3120, 80]);
        await db.query("rollback to savepoint rollback_atomicity");

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gifts where tenant_id=$1 and donation_id=$2",
                  [B.tenant, sRoll.donation],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        expect(
          (
            await db.query(
              "select posted from private.gift_refunds where tenant_id=$1 and donation_id=$2",
              [B.tenant, sRoll.donation],
            )
          ).rows,
        ).toEqual([{ posted: false }]);
      }));

    it("restores exact prior definitions and drops new helpers when Down SQL runs in a rolled-back transaction", () =>
      inTx(db, async () => {
        const downSql = extractDownSql(readFileSync(MIGRATION_PATH, "utf-8"));
        const { A } = await seedTwoTenants(db);

        const f = await postViaCommand(
          await stage(A, "RollbackCheck", await split(A)),
        );

        await db.query("savepoint verify_down");
        await db.query(downSql);

        expect(
          (
            await db.query(
              "select to_regprocedure($1) e, to_regprocedure($2) f",
              [ENTRIES_SIG, FINALIZER_SIG],
            )
          ).rows[0],
        ).toEqual({ e: null, f: null });

        await expect(functionMeta(EFFECT_SIG)).resolves.toEqual({
          owner: "postgres",
          prosecdef: false,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["postgres", "tenant_guard"],
        });

        await expect(functionMeta(SOURCE_SIG)).resolves.toEqual({
          owner: "postgres",
          prosecdef: false,
          provolatile: "s",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["postgres"],
        });

        const effectDef = readText(
          readRow(
            (
              await db.query(
                "select pg_get_functiondef($1::regprocedure) def",
                [EFFECT_SIG],
              )
            ).rows[0],
          ).def,
        );

        expect(effectDef).not.toContain("book_gift_effect_entries");

        await change(f, "refund", 1000, "succeeded", undefined, "applied");
        expect((await factsOf(A.tenant, f.gift)).map((r) => r.total)).toEqual([
          10_000, 9000,
        ]);

        await db.query("rollback to savepoint verify_down");
      }));
  },
);
