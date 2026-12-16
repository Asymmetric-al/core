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
  "supabase/migrations/20270181010000_al2681_net_initial_receipt_posting.sql",
);

const AUTO_POST_SIG = "tenant_guard.auto_post_staged_gift(uuid,uuid)";

const APPROVE_POST_SIG =
  "tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)";

const RETIRED_TRIGGERS = [
  "staged_gifts_finish_disputes",
  "staged_gifts_finish_preposted_refunds",
] as const;

const LEGACY_TRIGGER_FNS = [
  "private.post_preposted_dispute_loss()",
  "private.finish_preposted_refunds()",
] as const;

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
  "net initial receipt posting and retirement of duplicate stage finalizer triggers",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const source = async (tenant: string, gift: string) =>
      readRows(
        (
          await db.query(
            "select * from private.current_receipt_source($1,$2)",
            [tenant, gift],
          )
        ).rows,
      );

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
        if (failed) {
          await role(db, null).catch(() => undefined);
        } else {
          await role(db, null);
        }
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
      options?: {
        taxId?: string | null;
        country?: string;
        donorName?: string | null;
        autoPost?: boolean;
        anonymous?: boolean;
      },
    ) {
      const admin = await staff(db, side, "admin");
      const finance = await staff(db, side, "finance");

      const taxId =
        options && "taxId" in options ? options.taxId : "99-0011223";

      const country = options?.country ?? "US";

      if (country !== "US") {
        await db.query(
          "alter table public.legal_entities drop constraint if exists legal_entities_country_code_check",
        );
      }

      await db.query(
        "update public.legal_entities set tax_id=$2, country_code=$3 where id=$1",
        [side.entity, taxId, country],
      );

      if (options?.autoPost !== undefined) {
        outcomeOf(
          await asCaller(
            db,
            admin,
            "select public.set_auto_posting_enabled($1,$2,$3) r",
            [side.tenant, options.autoPost, "Configure posting lane"],
          ),
        );
      }

      const email = `${randomUUID()}@example.test`;

      const donor = await existingDonor(db, side, {
        name: `Ada ${surname}`,
        email,
      });

      const intake = await giftIntake(db, side, {
        lines: lines ?? (await split(side)),
        contact: { email, first: "Ada", last: surname },
        anonymous: options?.anonymous,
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
      const type =
        kind === "dispute"
          ? "charge.dispute.updated"
          : status === "failed"
            ? "refund.failed"
            : "refund.updated";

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

      if (expectedOutcome) {
        expect(reduced).toMatchObject({ outcome: expectedOutcome });
      }

      return { id, eventId: event.id, reduced };
    }

    async function revisionOf(stageId: string) {
      return readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [stageId],
            )
          ).rows[0],
        ).rev,
      );
    }

    async function approvePost(
      s: Stage,
      key = randomUUID(),
      reason = "Post net receipt fixture",
      expectedRevision?: string,
    ) {
      const rev = expectedRevision ?? (await revisionOf(s.stageId));

      return {
        key,
        rev,
        reason,
        result: await asCaller(
          db,
          s.finance,
          "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
          [s.side.tenant, s.stageId, rev, key, reason],
        ),
      };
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

    async function factsOf(tenant: string, gift: string) {
      return readRows(
        (
          await db.query(
            `select id, facts_version, fact_reason, receipt_number::int receipt_number,
                  total_amount_cents::int total, tax_deductible_amount_cents::int deductible,
                  currency, donor_legal_name, lines_snapshot
             from public.gift_receipt_facts
            where tenant_id=$1 and posted_gift_id=$2
            order by facts_version`,
            [tenant, gift],
          )
        ).rows,
      );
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

    async function nextReceiptNumber(tenant: string, entity: string) {
      const { rows } = await db.query(
        "select next_number::int n from public.legal_entity_receipt_sequences where tenant_id=$1 and legal_entity_id=$2",
        [tenant, entity],
      );

      return readRows(rows)[0]?.n ?? null;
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

    async function stageTriggers(names: readonly string[]) {
      const { rows } = await db.query(
        `select t.tgname, pg_get_triggerdef(t.oid) def
           from pg_trigger t
          where t.tgrelid='public.staged_gifts'::regclass
            and not t.tgisinternal
            and t.tgname=any($1::text[])
          order by t.tgname`,
        [names],
      );

      return readRows(rows);
    }

    it("preserves exact catalog marks on both posting functions and retires both duplicate stage AFTER triggers", () =>
      inTx(db, async () => {
        await expect(functionMeta(AUTO_POST_SIG)).resolves.toEqual({
          owner: "tenant_guard",
          prosecdef: true,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["service_role", "tenant_guard"],
        });

        await expect(functionMeta(APPROVE_POST_SIG)).resolves.toEqual({
          owner: "tenant_guard",
          prosecdef: true,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["authenticated", "tenant_guard"],
        });

        await expect(
          stageTriggers(RETIRED_TRIGGERS),
          "both duplicate stage AFTER triggers must be retired atomically with posting cutover",
        ).resolves.toEqual([]);

        for (const fn of LEGACY_TRIGGER_FNS) {
          expect(
            readRow(
              (await db.query("select to_regprocedure($1) oid", [fn])).rows[0],
            ).oid,
            `${fn} remains intact for expand-only contract safety`,
          ).not.toBeNull();
        }
      }));

    it.each(["auto_post", "approve_and_post"] as const)(
      "writes one net initial v1 receipt fact for a pre-post partial refund via %s with exact inverse on later failure or void",
      (lane) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const missionary = await worker(db, A, "standard");

          const controlStage = await stage(
            B,
            "ControlTenant",
            await split(B, undefined, 7000),
            { autoPost: false },
          );

          const controlPost = await approvePost(controlStage);
          expect(controlPost.result.ok, controlPost.result.message).toBe(true);

          const controlGift = readText(
            readCommand(controlPost.result.rows[0]).posted_gift_id,
          );

          const s = await stage(
            A,
            `Partial_${lane}`,
            await split(A, missionary),
            {
              autoPost: false,
            },
          );

          const refund = await change(
            s,
            "refund",
            3000,
            "succeeded",
            undefined,
            "awaiting_staff_posting",
          );

          let postedGiftId: string;
          let returnedFactId: string;
          let returnedNumber: number;

          if (lane === "auto_post") {
            outcomeOf(
              await asCaller(
                db,
                s.admin,
                "select public.set_auto_posting_enabled($1,true,$2) r",
                [A.tenant, "Enable auto posting for net v1 check"],
              ),
            );

            const autoRes = await rpc(
              "select public.auto_post_staged_gift($1) r",
              [s.stageId],
            );

            expect(autoRes).toMatchObject({
              outcome: "posted",
              tenant_id: A.tenant,
              staged_gift_id: s.stageId,
              receipt_eligibility: "eligible",
            });
            postedGiftId = readText(autoRes.posted_gift_id);
            returnedFactId = readText(autoRes.receipt_fact_id);
            returnedNumber = Number(autoRes.receipt_number);
          } else {
            const approved = await approvePost(s);
            expect(approved.result.ok, approved.result.message).toBe(true);
            const body = readCommand(approved.result.rows[0]);
            expect(body).toMatchObject({
              tenant_id: A.tenant,
              staged_gift_id: s.stageId,
              receipt_eligibility: "eligible",
              duplicate: false,
            });
            postedGiftId = readText(body.posted_gift_id);
            returnedFactId = readText(body.receipt_fact_id);
            returnedNumber = Number(body.receipt_number);
          }

          const postedRow = readRows(
            (
              await db.query(
                "select amount::int, fee_cover_amount_cents::int fee, receipt_eligibility from public.posted_gifts where tenant_id=$1 and id=$2",
                [A.tenant, postedGiftId],
              )
            ).rows,
          )[0];

          expect(postedRow).toEqual({
            amount: 10_000,
            fee: 100,
            receipt_eligibility: "eligible",
          });

          const lineRows = readRows(
            (
              await db.query(
                "select id, line_number, is_fee_cover, amount::int from public.posted_gift_lines where tenant_id=$1 and posted_gift_id=$2 order by line_number",
                [A.tenant, postedGiftId],
              )
            ).rows,
          );

          expect(
            lineRows.map((l) => [l.line_number, l.is_fee_cover, l.amount]),
          ).toEqual([
            [1, false, 6000],
            [2, false, 3900],
            [3, true, 100],
          ]);
          const firstLineId = readRowId(lineRows[0]);
          const secondLineId = readRowId(lineRows[1]);
          const feeLineId = readRowId(lineRows[2]);

          await expect(entriesOf(A.tenant, postedGiftId)).resolves.toEqual([
            {
              line_number: 1,
              posted_gift_line_id: firstLineId,
              entry_kind: "refund_reversal",
              source_key: `${refund.id}/${firstLineId}`,
              cents: -1800,
            },
            {
              line_number: 2,
              posted_gift_line_id: secondLineId,
              entry_kind: "refund_reversal",
              source_key: `${refund.id}/${secondLineId}`,
              cents: -1170,
            },
            {
              line_number: 3,
              posted_gift_line_id: feeLineId,
              entry_kind: "refund_reversal",
              source_key: `${refund.id}/${feeLineId}`,
              cents: -30,
            },
          ]);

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
                "select state, posted from private.gift_refunds where tenant_id=$1 and refund_id=$2",
                [A.tenant, refund.id],
              )
            ).rows,
          ).toEqual([{ state: "confirmed", posted: true }]);

          const facts = await factsOf(A.tenant, postedGiftId);
          expect(
            facts,
            "pre-post partial refund must issue exactly one net initial v1 fact, never gross v1 plus refund v2",
          ).toHaveLength(1);
          expect(facts[0]).toMatchObject({
            id: returnedFactId,
            facts_version: 1,
            fact_reason: "initial",
            receipt_number: returnedNumber,
            total: 7000,
            deductible: 7000,
            currency: "usd",
            donor_legal_name: `Ada Partial_${lane}`,
          });
          expect(
            receiptLines(readRow(facts[0]).lines_snapshot).map((l) => [
              l.line_number,
              l.amount_cents,
              l.is_fee_cover,
            ]),
          ).toEqual([
            [1, 4200, false],
            [2, 2730, false],
            [3, 70, true],
          ]);

          const controlFacts = await factsOf(B.tenant, controlGift);
          expect(returnedNumber).toBe(readRow(controlFacts[0]).receipt_number);
          await expect(nextReceiptNumber(A.tenant, A.entity)).resolves.toBe(2);

          expect(
            (
              await db.query(
                `select rf.facts_id
                   from public.gift_receipt_files rf
                   join public.gift_receipt_facts f
                     on f.tenant_id=rf.tenant_id and f.id=rf.facts_id
                  where rf.tenant_id=$1 and f.posted_gift_id=$2`,
                [A.tenant, postedGiftId],
              )
            ).rows,
          ).toEqual([{ facts_id: returnedFactId }]);

          expect(
            (
              await db.query(
                "select details->>'receipt_fact_id' fact_id, (details->>'receipt_number')::int num from public.audit_logs where tenant_id=$1 and action='staged_gift_posted' and resource_id=$2",
                [A.tenant, postedGiftId],
              )
            ).rows,
          ).toEqual([{ fact_id: returnedFactId, num: returnedNumber }]);

          await expect(source(A.tenant, postedGiftId)).resolves.toEqual([
            { decision: "current", facts_id: returnedFactId, facts_version: 1 },
          ]);

          await change(s, "refund", 3000, "failed", refund.id, "applied");
          const afterRestore = await factsOf(A.tenant, postedGiftId);
          expect(
            afterRestore.map((f) => [
              f.facts_version,
              f.fact_reason,
              f.receipt_number,
              f.total,
              f.deductible,
            ]),
          ).toEqual([
            [1, "initial", returnedNumber, 7000, 7000],
            [2, "refund", returnedNumber, 10_000, 10_000],
          ]);
          expect(
            receiptLines(readRow(afterRestore[1]).lines_snapshot).map(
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
          await expect(entriesOf(A.tenant, postedGiftId)).resolves.toEqual(
            expect.arrayContaining([
              {
                line_number: 1,
                posted_gift_line_id: firstLineId,
                entry_kind: "refund_reinstatement",
                source_key: `${refund.id}/${firstLineId}`,
                cents: 1800,
              },
              {
                line_number: 2,
                posted_gift_line_id: secondLineId,
                entry_kind: "refund_reinstatement",
                source_key: `${refund.id}/${secondLineId}`,
                cents: 1170,
              },
              {
                line_number: 3,
                posted_gift_line_id: feeLineId,
                entry_kind: "refund_reinstatement",
                source_key: `${refund.id}/${feeLineId}`,
                cents: 30,
              },
            ]),
          );
          await expect(source(A.tenant, postedGiftId)).resolves.toEqual([
            {
              decision: "current",
              facts_id: readRow(afterRestore[1]).id,
              facts_version: 2,
            },
          ]);

          const s2 = await stage(A, `LaterVoid_${lane}`, await split(A), {
            autoPost: true,
          });

          await change(s2, "refund", 3000, "succeeded", undefined, "applied");

          const s2Gift = readRowId(
            (
              await db.query(
                "select id from public.posted_gifts where tenant_id=$1 and donation_id=$2",
                [A.tenant, s2.donation],
              )
            ).rows[0],
          );

          const s2Before = await factsOf(A.tenant, s2Gift);
          expect(s2Before).toHaveLength(1);
          expect(s2Before[0]).toMatchObject({
            facts_version: 1,
            fact_reason: "initial",
            total: 7000,
            deductible: 7000,
          });

          await change(s2, "refund", 7000, "succeeded", undefined, "applied");
          const s2After = await factsOf(A.tenant, s2Gift);
          expect(
            s2After.map((f) => [
              f.facts_version,
              f.fact_reason,
              f.total,
              f.deductible,
            ]),
          ).toEqual([
            [1, "initial", 7000, 7000],
            [2, "void", 0, 0],
          ]);
          await expect(source(A.tenant, s2Gift)).resolves.toEqual(
            withheld("withdrawn"),
          );

          await expect(entriesOf(B.tenant, controlGift)).resolves.toEqual([]);
          await expect(factsOf(B.tenant, controlGift)).resolves.toHaveLength(1);
        }),
    );

    it("refuses full pre-post refunds, zero-net combined reversals, and mismatched refund_amount before allocating any receipt number", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);

        const sFull = await stage(A, "FullPrepost", await split(A), {
          autoPost: true,
        });

        const fullRef = await change(
          sFull,
          "refund",
          10_000,
          "succeeded",
          undefined,
          "applied",
        );

        expect((await giftOf(db, sFull.donation))?.status).toBe("refunded");
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [sFull.stageId]),
        ).resolves.toMatchObject({
          outcome: "refused",
          refusal: "staged_gift_refunded_or_closed",
        });

        const fullApprove = await approvePost(sFull);
        expect(fullApprove.result).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refunded_or_closed",
        });
        await expect(nextReceiptNumber(A.tenant, A.entity)).resolves.toBeNull();

        await change(sFull, "refund", 10_000, "failed", fullRef.id, "applied");
        expect((await giftOf(db, sFull.donation))?.status).toBe("needs_review");
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gifts where tenant_id=$1 and donation_id=$2",
                  [A.tenant, sFull.donation],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);

        const sZeroHuman = await stage(A, "ZeroHuman", await split(A), {
          autoPost: false,
        });

        await change(sZeroHuman, "dispute", 6000, "lost", undefined, "applied");
        await change(
          sZeroHuman,
          "refund",
          4000,
          "succeeded",
          undefined,
          "applied",
        );
        expect((await giftOf(db, sZeroHuman.donation))?.status).toBe("voided");

        const zeroHolds = readRows(
          (
            await db.query(
              "select id from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2 and resolved_at is null",
              [A.tenant, sZeroHuman.stageId],
            )
          ).rows,
        );

        expect(zeroHolds).toHaveLength(1);
        await expect(
          asCaller(
            db,
            sZeroHuman.finance,
            "select public.resolve_gift_hold($1,$2,$3) r",
            [A.tenant, readRowId(zeroHolds[0]), "Reviewed pre-post hold"],
          ),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refunded_or_closed",
        });
        expect((await approvePost(sZeroHuman)).result).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refunded_or_closed",
        });

        const reopenZeroHuman = () =>
          db.query(
            "update public.staged_gifts set status='needs_review', review_reason='held' where tenant_id=$1 and id=$2",
            [A.tenant, sZeroHuman.stageId],
          );

        await reopenZeroHuman();
        await resolveHolds(sZeroHuman);
        expect((await giftOf(db, sZeroHuman.donation))?.status).toBe("voided");

        await reopenZeroHuman();
        const zeroHumanApprove = await approvePost(sZeroHuman);
        expect(zeroHumanApprove.result).toMatchObject({
          ok: false,
          code: "23514",
          message: "Pre-posted reversals exhaust gift balance.",
        });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gifts where tenant_id=$1 and donation_id=$2",
                  [A.tenant, sZeroHuman.donation],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.gift_receipt_facts where tenant_id=$1",
                  [A.tenant],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        await expect(nextReceiptNumber(A.tenant, A.entity)).resolves.toBeNull();
        expect(
          (
            await db.query(
              "select loss_posted from public.gift_disputes where tenant_id=$1 and donation_id=$2",
              [A.tenant, sZeroHuman.donation],
            )
          ).rows,
        ).toEqual([{ loss_posted: false }]);
        expect(
          (
            await db.query(
              "select posted from private.gift_refunds where tenant_id=$1 and donation_id=$2",
              [A.tenant, sZeroHuman.donation],
            )
          ).rows,
        ).toEqual([{ posted: false }]);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.crm_command_logs where tenant_id=$1 and resource_id=$2",
                  [A.tenant, sZeroHuman.stageId],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);

        const sZeroAuto = await stage(B, "ZeroAuto", await split(B), {
          autoPost: false,
        });

        await change(
          sZeroAuto,
          "refund",
          6000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );
        await change(
          sZeroAuto,
          "refund",
          4000,
          "succeeded",
          undefined,
          "applied",
        );
        await db.query(
          "update public.staged_gifts set status='needs_review' where tenant_id=$1 and id=$2",
          [B.tenant, sZeroAuto.stageId],
        );
        await db.query(
          "update public.donations set refund_amount=0, refunded_at=null where tenant_id=$1 and id=$2",
          [B.tenant, sZeroAuto.donation],
        );
        outcomeOf(
          await asCaller(
            db,
            sZeroAuto.admin,
            "select public.set_auto_posting_enabled($1,true,$2) r",
            [B.tenant, "Enable auto post for zero-net check"],
          ),
        );

        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [sZeroAuto.stageId]),
        ).resolves.toMatchObject({
          outcome: "refused",
          refusal: "staged_gift_refunded_or_closed",
        });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gifts where tenant_id=$1 and donation_id=$2",
                  [B.tenant, sZeroAuto.donation],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2",
                  [B.tenant, sZeroAuto.stageId],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        await expect(nextReceiptNumber(B.tenant, B.entity)).resolves.toBeNull();

        const sMismatch = await stage(A, "Mismatch", await split(A), {
          autoPost: false,
        });

        await change(
          sMismatch,
          "refund",
          3000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );
        await db.query(
          "update public.donations set refund_amount=1500 where tenant_id=$1 and id=$2",
          [A.tenant, sMismatch.donation],
        );

        const mismatchApprove = await approvePost(sMismatch);
        expect(mismatchApprove.result).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refunded_or_closed",
        });
        expect(
          (
            await db.query(
              "select posted from private.gift_refunds where tenant_id=$1 and donation_id=$2",
              [A.tenant, sMismatch.donation],
            )
          ).rows,
        ).toEqual([{ posted: false }]);

        await db.query(
          "update public.donations set refund_amount=0, refunded_at=null where tenant_id=$1 and id=$2",
          [A.tenant, sMismatch.donation],
        );

        const zeroRefundColApprove = await approvePost(sMismatch);
        expect(
          zeroRefundColApprove.result.ok,
          zeroRefundColApprove.result.message,
        ).toBe(true);

        const reconciledGift = readText(
          readCommand(zeroRefundColApprove.result.rows[0]).posted_gift_id,
        );

        expect(
          (
            await db.query(
              "select refund_amount::int cents from public.donations where tenant_id=$1 and id=$2",
              [A.tenant, sMismatch.donation],
            )
          ).rows,
        ).toEqual([{ cents: 3000 }]);
        expect(
          (await factsOf(A.tenant, reconciledGift)).map((f) => f.total),
        ).toEqual([7000]);
      }));

    it("combines pre-post dispute loss and refunds with zeroed lines, preserves worker publication rules, and keeps pre-post waiting gates", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const feeA = await feeFund(db, A);

        const sTie = await stage(
          A,
          "CombinedZeroLine",
          [{ amount: 2 }, { amount: 2 }, { amount: 1, fund: feeA, fee: true }],
          { autoPost: false },
        );

        const dpId = (
          await change(sTie, "dispute", 2, "lost", undefined, "applied")
        ).id;

        const re1 = (
          await change(
            sTie,
            "refund",
            1,
            "succeeded",
            undefined,
            "awaiting_staff_posting",
          )
        ).id;

        const re2 = (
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

        const postedTie = await approvePost(sTie);
        expect(postedTie.result.ok, postedTie.result.message).toBe(true);

        const tieGift = readText(
          readCommand(postedTie.result.rows[0]).posted_gift_id,
        );

        const tieFacts = await factsOf(A.tenant, tieGift);
        expect(tieFacts).toHaveLength(1);
        expect(tieFacts[0]).toMatchObject({
          facts_version: 1,
          fact_reason: "initial",
          total: 1,
          deductible: 1,
        });
        expect(
          receiptLines(readRow(tieFacts[0]).lines_snapshot).map((l) => [
            l.line_number,
            l.amount_cents,
            l.is_fee_cover,
          ]),
        ).toEqual([
          [1, 0, false],
          [2, 0, false],
          [3, 1, true],
        ]);
        await expect(source(A.tenant, tieGift)).resolves.toEqual([
          {
            decision: "current",
            facts_id: readRow(tieFacts[0]).id,
            facts_version: 1,
          },
        ]);
        expect(
          (
            await db.query(
              "select loss_posted from public.gift_disputes where tenant_id=$1 and dispute_id=$2",
              [A.tenant, dpId],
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
          [re1, re2].sort().map((refund_id) => ({ refund_id, posted: true })),
        );

        const restrictedWorker = await worker(db, A, "restricted");

        const sRestricted = await stage(
          A,
          "RestrictedPub",
          await split(A, restrictedWorker),
          { autoPost: false },
        );

        await change(
          sRestricted,
          "refund",
          3000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );

        await resolveHolds(sRestricted);

        const postedRestricted = await approvePost(sRestricted);
        expect(
          postedRestricted.result.ok,
          postedRestricted.result.message,
        ).toBe(true);

        const restrictedGift = readText(
          readCommand(postedRestricted.result.rows[0]).posted_gift_id,
        );

        const restrictedFacts = await factsOf(A.tenant, restrictedGift);
        expect(restrictedFacts).toHaveLength(1);
        expect(restrictedFacts[0]).toMatchObject({
          facts_version: 1,
          fact_reason: "initial",
          total: 7000,
          deductible: 7000,
        });
        expect(
          receiptLines(readRow(restrictedFacts[0]).lines_snapshot)[1],
        ).toMatchObject({
          line_number: 2,
          amount_cents: 2730,
          label: "Field partner",
        });
        await expect(source(A.tenant, restrictedGift)).resolves.toEqual([
          {
            decision: "current",
            facts_id: readRow(restrictedFacts[0]).id,
            facts_version: 1,
          },
        ]);

        const sGate = await stage(B, "GateChecks", await split(B), {
          autoPost: true,
        });

        await db.query("savepoint gate_reservation");
        await rpc(
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,$3,$4) a",
          [B.tenant, sGate.donation, 1000, randomUUID()],
        );
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [sGate.stageId]),
        ).resolves.toMatchObject({
          outcome: "waiting",
          waiting_on: "refund_reserved",
        });
        expect((await approvePost(sGate)).result).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refund_reserved",
        });
        await db.query("rollback to savepoint gate_reservation");

        await db.query("savepoint gate_pending_refund");
        await change(sGate, "refund", 1000, "pending", undefined, "applied");
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [sGate.stageId]),
        ).resolves.toMatchObject({
          outcome: "waiting",
          waiting_on: "deferred_event",
        });
        expect((await approvePost(sGate)).result).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_deferred_event",
        });

        await db.query(
          `update public.mission_control_tasks t
              set status='completed', completed_at=now()
             from public.mission_control_task_links l
            where l.tenant_id=$1 and l.record_type='donation' and l.record_id=$2
              and t.tenant_id=l.tenant_id and t.id=l.task_id`,
          [B.tenant, sGate.donation],
        );
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [sGate.stageId]),
        ).resolves.toMatchObject({
          outcome: "waiting",
          waiting_on: "refund_reserved",
        });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2",
                  [B.tenant, sGate.stageId],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        expect((await approvePost(sGate)).result).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refund_reserved",
        });
        await db.query("rollback to savepoint gate_pending_refund");

        await db.query("savepoint gate_open_dispute");
        await change(
          sGate,
          "dispute",
          1000,
          "needs_response",
          undefined,
          "applied",
        );
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [sGate.stageId]),
        ).resolves.toMatchObject({
          outcome: "waiting",
          waiting_on: "dispute_reserved",
        });
        expect((await approvePost(sGate)).result).toMatchObject({
          ok: false,
          code: "23514",
          message: "Posting waits for the open dispute.",
        });
        await db.query("rollback to savepoint gate_open_dispute");

        await db.query("savepoint gate_hold");
        await asGuard(B.tenant, async () => {
          await db.query(
            `insert into public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
             values($1,$2,$3,$4,'large_gift','{}'::jsonb)`,
            [B.tenant, sGate.stageId, sGate.donation, B.entity],
          );
        });
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [sGate.stageId]),
        ).resolves.toMatchObject({ outcome: "held" });
        expect((await approvePost(sGate)).result).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_held",
        });
        await db.query("rollback to savepoint gate_hold");
      }));

    it.each([
      {
        reason: "issuer_tax_id_missing",
        options: { taxId: null as string | null, country: "US" },
      },
      {
        reason: "issuer_not_supported",
        options: { taxId: "99-0011223", country: "CA" },
      },
      {
        reason: "donor_legal_name_missing",
        options: {
          taxId: "99-0011223",
          country: "US",
          donorName: "   ",
          anonymous: true,
        },
      },
    ])(
      "records pre-post ledger effects for ineligible posting ($reason) without allocating receipt numbers, facts, or files",
      ({ reason, options }) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);

          const s = await stage(A, `Inelig_${reason}`, await split(A), {
            ...options,
            autoPost: false,
          });

          const ref = await change(
            s,
            "refund",
            2500,
            "succeeded",
            undefined,
            "awaiting_staff_posting",
          );

          const posted = await approvePost(s);
          expect(posted.result.ok, posted.result.message).toBe(true);
          const body = readCommand(posted.result.rows[0]);
          expect(body).toMatchObject({
            receipt_eligibility: reason,
            receipt_fact_id: null,
            receipt_number: null,
            duplicate: false,
          });
          const gift = readText(body.posted_gift_id);

          expect(
            (await entriesOf(A.tenant, gift)).map((e) => [
              e.line_number,
              e.entry_kind,
              e.cents,
            ]),
          ).toEqual([
            [1, "refund_reversal", -1500],
            [2, "refund_reversal", -975],
            [3, "refund_reversal", -25],
          ]);
          expect(
            (
              await db.query(
                "select refund_amount::int cents from public.donations where tenant_id=$1 and id=$2",
                [A.tenant, s.donation],
              )
            ).rows,
          ).toEqual([{ cents: 2500 }]);
          expect(
            (
              await db.query(
                "select posted from private.gift_refunds where tenant_id=$1 and refund_id=$2",
                [A.tenant, ref.id],
              )
            ).rows,
          ).toEqual([{ posted: true }]);
          await expect(
            nextReceiptNumber(A.tenant, A.entity),
          ).resolves.toBeNull();
          await expect(factsOf(A.tenant, gift)).resolves.toEqual([]);
          expect(
            readInteger(
              readRow(
                (
                  await db.query(
                    "select count(*)::int n from public.gift_receipt_files where tenant_id=$1",
                    [A.tenant],
                  )
                ).rows[0],
              ).n,
            ),
          ).toBe(0);
          await expect(source(A.tenant, gift)).resolves.toEqual(
            withheld(reason),
          );

          if (reason === "issuer_tax_id_missing") {
            const sAuto = await stage(A, "IneligAutoTax", await split(A), {
              ...options,
              autoPost: false,
            });

            const autoRef = await change(
              sAuto,
              "refund",
              2500,
              "succeeded",
              undefined,
              "awaiting_staff_posting",
            );

            outcomeOf(
              await asCaller(
                db,
                sAuto.admin,
                "select public.set_auto_posting_enabled($1,true,$2) r",
                [A.tenant, "Enable auto post for ineligible check"],
              ),
            );

            const autoPosted = await rpc(
              "select public.auto_post_staged_gift($1) r",
              [sAuto.stageId],
            );

            expect(autoPosted).toMatchObject({
              outcome: "posted",
              receipt_eligibility: "issuer_tax_id_missing",
              receipt_fact_id: null,
              receipt_number: null,
            });
            const autoGift = readText(autoPosted.posted_gift_id);
            expect(
              (await entriesOf(A.tenant, autoGift)).map((e) => [
                e.line_number,
                e.entry_kind,
                e.cents,
              ]),
            ).toEqual([
              [1, "refund_reversal", -1500],
              [2, "refund_reversal", -975],
              [3, "refund_reversal", -25],
            ]);
            expect(
              (
                await db.query(
                  "select posted from private.gift_refunds where tenant_id=$1 and refund_id=$2",
                  [A.tenant, autoRef.id],
                )
              ).rows,
            ).toEqual([{ posted: true }]);
            await expect(
              nextReceiptNumber(A.tenant, A.entity),
            ).resolves.toBeNull();
            await expect(factsOf(A.tenant, autoGift)).resolves.toEqual([]);
            expect(
              readInteger(
                readRow(
                  (
                    await db.query(
                      "select count(*)::int n from public.gift_receipt_files where tenant_id=$1",
                      [A.tenant],
                    )
                  ).rows[0],
                ).n,
              ),
            ).toBe(0);
          }
        }),
    );

    it("preserves command replay idempotency, ordinary post-posting reversals, and missing-initial-fact refusal with no bypass", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);

        const s = await stage(A, "ReplayNet", await split(A), {
          autoPost: false,
        });

        await change(
          s,
          "refund",
          3000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );

        const first = await approvePost(s);
        expect(first.result.ok, first.result.message).toBe(true);
        const firstBody = readCommand(first.result.rows[0]);
        const gift = readText(firstBody.posted_gift_id);
        const v1FactId = readText(firstBody.receipt_fact_id);
        const receiptNumber = Number(firstBody.receipt_number);
        await expect(nextReceiptNumber(A.tenant, A.entity)).resolves.toBe(2);

        await change(s, "refund", 1000, "succeeded", undefined, "applied");
        const afterSecondRefund = await factsOf(A.tenant, gift);
        expect(
          afterSecondRefund.map((f) => [
            f.facts_version,
            f.fact_reason,
            f.receipt_number,
            f.total,
          ]),
        ).toEqual([
          [1, "initial", receiptNumber, 7000],
          [2, "refund", receiptNumber, 6000],
        ]);

        const replay = await approvePost(s, first.key, first.reason, first.rev);
        expect(replay.result.ok, replay.result.message).toBe(true);
        expect(readRow(replay.result.rows[0]).r).toEqual({
          tenant_id: A.tenant,
          staged_gift_id: s.stageId,
          posted_gift_id: gift,
          receipt_eligibility: "eligible",
          receipt_fact_id: v1FactId,
          receipt_number: receiptNumber,
          duplicate: true,
        });
        await expect(nextReceiptNumber(A.tenant, A.entity)).resolves.toBe(2);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.crm_command_logs where tenant_id=$1 and idempotency_key=$2",
                  [A.tenant, first.key],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.audit_logs where tenant_id=$1 and action='staged_gift_posted' and resource_id=$2",
                  [A.tenant, gift],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);

        outcomeOf(
          await asCaller(
            db,
            s.admin,
            "select public.set_auto_posting_enabled($1,true,$2) r",
            [A.tenant, "Check auto_post replay on already posted gift"],
          ),
        );
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [s.stageId]),
        ).resolves.toMatchObject({ outcome: "already_posted" });
        await expect(nextReceiptNumber(A.tenant, A.entity)).resolves.toBe(2);

        const sOrdinary = await stage(B, "OrdinaryPost", await split(B), {
          autoPost: true,
        });

        const ordRes = await rpc("select public.auto_post_staged_gift($1) r", [
          sOrdinary.stageId,
        ]);

        expect(ordRes).toMatchObject({ outcome: "posted" });
        const ordGift = readText(ordRes.posted_gift_id);

        const dpId = (
          await change(sOrdinary, "dispute", 2000, "lost", undefined, "applied")
        ).id;

        await change(sOrdinary, "dispute", 2000, "won", dpId, "applied");
        expect(
          (await factsOf(B.tenant, ordGift)).map((f) => [
            f.facts_version,
            f.fact_reason,
            f.total,
          ]),
        ).toEqual([
          [1, "initial", 10_000],
          [2, "dispute", 8000],
          [3, "dispute", 10_000],
        ]);

        const sMissing = await stage(B, "MissingPriorFact", await split(B), {
          autoPost: false,
        });

        const syntheticGift = await asGuard(B.tenant, async () => {
          const { rows } = await db.query(
            `with inserted as (
               insert into public.posted_gifts(
                 tenant_id,donation_id,staged_gift_id,source_occurrence_key,posting_kind,
                 donor_id,legal_entity_id,payment_account_binding_id,is_anonymous,
                 amount,fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,
                 import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode,auto_posting_policy_version
               )
               select $1,d.id,sg.id,'donation:'||d.id::text,'online_intake',
                      sg.donor_id,sg.legal_entity_id,d.payment_account_binding_id,false,
                      10000,100,sg.currency,coalesce(d.gift_date,(d.created_at at time zone 'UTC')::date),false,
                      null,'eligible',null,'auto',1
                 from public.staged_gifts sg
                 join public.donations d on d.tenant_id=sg.tenant_id and d.id=sg.donation_id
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
             )
             select id from inserted`,
            [B.tenant, sMissing.stageId],
          );

          return readRowId(rows[0]);
        });

        await expect(
          asGuard(B.tenant, () =>
            attempt(
              db,
              "select private.book_gift_effect($1,$2,$3,$4,$5,$6,$7,$8)",
              [
                B.tenant,
                syntheticGift,
                sMissing.donation,
                "re_missing_prior",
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
      }));

    it("restores predecessor posting functions and both stage AFTER triggers when Down SQL runs in a rolled-back transaction", () =>
      inTx(db, async () => {
        const downSql = extractDownSql(readFileSync(MIGRATION_PATH, "utf-8"));
        const { A } = await seedTwoTenants(db);

        const s = await stage(A, "DownRollback", await split(A), {
          autoPost: false,
        });

        await change(
          s,
          "refund",
          3000,
          "succeeded",
          undefined,
          "awaiting_staff_posting",
        );

        await db.query("savepoint verify_down");
        await db.query(downSql);

        await expect(functionMeta(AUTO_POST_SIG)).resolves.toEqual({
          owner: "tenant_guard",
          prosecdef: true,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["service_role", "tenant_guard"],
        });

        await expect(functionMeta(APPROVE_POST_SIG)).resolves.toEqual({
          owner: "tenant_guard",
          prosecdef: true,
          provolatile: "v",
          proparallel: "u",
          proconfig: ['search_path=""'],
          grantees: ["authenticated", "tenant_guard"],
        });

        const autoDef = readText(
          readRow(
            (
              await db.query(
                "select pg_get_functiondef($1::regprocedure) def",
                [AUTO_POST_SIG],
              )
            ).rows[0],
          ).def,
        );

        const approveDef = readText(
          readRow(
            (
              await db.query(
                "select pg_get_functiondef($1::regprocedure) def",
                [APPROVE_POST_SIG],
              )
            ).rows[0],
          ).def,
        );

        expect(autoDef).not.toContain("finalize_preposted_gift_effects");
        expect(approveDef).not.toContain("finalize_preposted_gift_effects");

        const restoredTriggers = await stageTriggers(RETIRED_TRIGGERS);
        expect(restoredTriggers.map((t) => t.tgname)).toEqual([
          "staged_gifts_finish_disputes",
          "staged_gifts_finish_preposted_refunds",
        ]);
        expect(readRow(restoredTriggers[0]).def).toContain(
          "private.post_preposted_dispute_loss()",
        );
        expect(readRow(restoredTriggers[1]).def).toContain(
          "private.finish_preposted_refunds()",
        );

        const postedDown = await approvePost(s);
        expect(postedDown.result.ok, postedDown.result.message).toBe(true);

        const downGift = readText(
          readCommand(postedDown.result.rows[0]).posted_gift_id,
        );

        expect(
          (await factsOf(A.tenant, downGift)).map((f) => [
            f.facts_version,
            f.fact_reason,
            f.total,
          ]),
        ).toEqual([
          [1, "initial", 10_000],
          [2, "refund", 7000],
        ]);

        await db.query("rollback to savepoint verify_down");
      }));
  },
);
