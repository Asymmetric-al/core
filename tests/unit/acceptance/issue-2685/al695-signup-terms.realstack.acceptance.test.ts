import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readRowId } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  endClean,
  inTx,
  role,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import { monthlyKit } from "./al695-signup-terms-harness";

const MIGRATION = "20270350040000_al695_monthly_signup_purpose.sql";

const LATER = "20270350080000_al695_checkout_terms.sql";

const DAY = 86_400;

const transactionBody = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest("hex");

const fundIdentity = (fund: string) => ({
  kind: "fund",
  fund_id: fund,
  missionary_id: null,
  fund_kind: "organization",
  fund_code: "wells",
  fund_name: "Clean water",
  missionary_display_name: null,
  public_note: "Wells in the north",
  external_ref: null,
});

const fundDigest = (fund: string) =>
  sha256(
    `{"kind": "fund", "fund_id": "${fund}", "fund_code": "wells", "fund_kind": "organization", "fund_name": "Clean water", "public_note": "Wells in the north", "external_ref": null, "missionary_id": null}`,
  );

const notFound = { state: "terms_version_not_found" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "what a monthly gift was for at sign-up (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = monthlyKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const wells = (side: Parameters<typeof kit.orgFund>[0]) =>
      kit.orgFund(side, {
        name: "Clean water",
        note: "Wells in the north",
        code: "wells",
      });

    const rename = (fund: string) =>
      kit.rows(
        "update public.funds set name='Clean water and schools', public_note='Schools in the south' where id=$1",
        [fund],
      );

    const restrict = (missionary: string) =>
      kit.rows(
        `update public.parties set public_alias='Second alias', security_level='restricted', security_level_source='manual'
          where id=(select party_id from public.missionaries where id=$1)`,
        [missionary],
      );

    const roundTrip = async (step: string) => {
      await role(db, null);
      await db.query("set constraints all immediate");
      await db.query(step);
      await db.query("set constraints all deferred");
    };

    const back = () => roundTrip(transactionBody(`rollback_${MIGRATION}`));

    const forward = async () => {
      await roundTrip(transactionBody(MIGRATION));
      await roundTrip(transactionBody(LATER));
    };

    const forget = () =>
      roundTrip(`
        alter table public.recurring_line_terms drop column purpose_snapshot;
        alter table public.posted_gift_successors drop column purpose_snapshot;
        delete from public.field_policies
         where record_type in ('recurring_line_terms','posted_gift_successors') and field_key='purpose_snapshot';
      `);

    const functions = () =>
      kit.rows(
        `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl
           from pg_proc p join pg_namespace n on n.oid=p.pronamespace
          where n.nspname in ('private','tenant_guard','public') and p.prokind='f'
          order by 1`,
      );

    it("both monthly gifts show the sign-up purpose after the fund was renamed and its note changed", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const line = gift.lines[0]?.id;

        await expect(kit.terms(gift.group)).resolves.toEqual([
          {
            version: 1,
            identity: fundIdentity(fund),
            identity_as_of: "signup",
            organization_fund_class: "unrestricted",
            policy_version: { state: "not_recorded", digest: fundDigest(fund) },
            coverage: { amount: 2500, currency: "usd" },
            donor_terms: {
              state: "not_captured",
              evidence: {
                kind: "designation",
                reference: {
                  recurring_group_id: gift.group,
                  recurring_line_id: line,
                  term_rev: 1,
                },
                digest: fundDigest(fund),
              },
            },
          },
        ]);

        await rename(fund);

        const [term] = await kit.rows(
          "select id from public.recurring_line_terms where group_id=$1",
          [gift.group],
        );

        const expected = {
          state: "found",
          term_id: readRowId(term),
          term_rev: 1,
          version_number: 1,
          identity: fundIdentity(fund),
          identity_as_of: "signup",
          organization_fund_class: "unrestricted",
          coverage: { amount: 2500, currency: "usd" },
          digest: fundDigest(fund),
          donor_terms: { state: "not_captured" },
        };

        const donations = [await kit.paid(gift), await kit.paid(gift)];

        for (const donation of donations) {
          await expect(kit.signupOnIntake(donation)).resolves.toEqual([
            expected,
          ]);
          const posted = await kit.post(A, admin, donation);
          await expect(kit.signupOnPosted(posted)).resolves.toEqual([expected]);
          await expect(
            kit.saved(
              "select purpose_snapshot->'identity'->>'fund_name' as v from public.posted_gift_lines where posted_gift_id=$1",
              posted,
            ),
          ).resolves.toEqual(["Clean water and schools"]);
        }
      }));

    it("a change of amount carries the purpose over with its own coverage, and a payment of the earlier terms still names them", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        await kit.paid(gift);
        await rename(fund);
        const effective = await kit.changeAmount(gift, 0, 4000);
        const [first, second] = await kit.terms(gift.group);

        expect(second).toEqual({
          ...readRow(first),
          coverage: { amount: 4000, currency: "usd" },
        });

        const early = await kit.paid(gift, {
          start: effective - DAY,
          cents: [2500],
        });

        const late = await kit.paid(gift, { start: effective + DAY });

        const named = (term_rev: number, amount: number) => ({
          state: "found",
          term_rev,
          version_number: term_rev,
          identity: fundIdentity(fund),
          identity_as_of: "signup",
          coverage: { amount, currency: "usd" },
        });

        await expect(kit.signupOnIntake(early)).resolves.toMatchObject([
          named(1, 2500),
        ]);
        await expect(kit.signupOnIntake(late)).resolves.toMatchObject([
          named(2, 4000),
        ]);
        await expect(
          kit.signupOnPosted(await kit.post(A, admin, early)),
        ).resolves.toMatchObject([named(1, 2500)]);
      }));

    it("a version whose fund is another one than before is taken that day and says so", () =>
      inTx(db, async () => {
        const { A } = await kit.world();
        const fund = await wells(A);
        const other = await kit.orgFund(A, { name: "Schools" });
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        await kit.rows(
          `insert into public.recurring_line_terms
             (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind)
           values ($1,$2,$3,2,2,$4,false,2500,'2027-02-01','staff')`,
          [A.tenant, gift.group, gift.lines[0]?.id, other],
        );
        await expect(kit.terms(gift.group)).resolves.toMatchObject([
          { identity: { fund_id: fund }, identity_as_of: "signup" },
          {
            identity: { fund_id: other, fund_name: "Schools" },
            identity_as_of: "terms_change",
          },
        ]);
      }));

    it("names each line's own terms for a fund, a worker, the fee and two lines to one fund", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const missionary = await worker(db, A, "standard");

        const gift = await kit.signUp(
          A,
          [
            { fund, cents: 2000 },
            { missionary, cents: 3000 },
            { fund, cents: 1000 },
          ],
          { coverFees: true },
        );

        const donation = await kit.paid(gift);

        const termIds = await kit.saved(
          `select t.id as v from public.recurring_line_terms t join public.recurring_lines l on l.id=t.line_id
            where t.group_id=$1 order by l.line_num`,
          gift.group,
        );

        const lines = gift.lines.map((line, index) => ({
          state: "found",
          term_id: termIds[index],
          coverage: { amount: line.cents, currency: "usd" },
        }));

        expect(lines).toHaveLength(4);
        await expect(kit.signupOnIntake(donation)).resolves.toMatchObject(
          lines,
        );
        await expect(
          kit.signupOnPosted(await kit.post(A, admin, donation)),
        ).resolves.toMatchObject(lines);
        await expect(kit.terms(gift.group)).resolves.toMatchObject([
          {},
          {},
          {},
          { donor_terms: { state: "not_applicable" } },
        ]);
      }));

    it("a payment that staff divided says so, and never guesses between two lines to one fund", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const single = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const held = await kit.charge(single, { cents: [2700] });
        expect(held).toMatchObject({ outcome: "reconciliation" });
        const donation = await kit.adopt(admin, single, held.case_id, [2700]);

        const expected = [
          {
            state: "allocated_by_staff",
            term_rev: 1,
            identity: fundIdentity(fund),
            coverage: { amount: 2500, currency: "usd" },
          },
        ];

        await expect(kit.signupOnIntake(donation)).resolves.toMatchObject(
          expected,
        );
        await expect(
          kit.signupOnPosted(await kit.post(A, admin, donation)),
        ).resolves.toMatchObject(expected);

        const double = await kit.signUp(A, [
          { fund, cents: 2000 },
          { fund, cents: 3000 },
        ]);

        const unequal = await kit.charge(double, { cents: [3000, 2500] });

        await expect(
          kit.signupOnIntake(
            await kit.adopt(admin, double, unequal.case_id, [2500, 3000]),
          ),
        ).resolves.toEqual([
          { state: "line_not_identified" },
          { state: "line_not_identified" },
        ]);
      }));

    it("a payment without a gift date, or of an unknown revision, is still a gift with an honest state", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const undated = await kit.charge(gift, { reason: "manual" });
        expect(undated).toMatchObject({ outcome: "reconciliation" });

        const first = await kit.adopt(admin, gift, undated.case_id, [2500]);

        const other = await kit.signUp(A, [{ fund, cents: 2500 }]);
        await kit.inReplica(
          `update public.recurring_occurrences set term_rev=0
            where cohort_id=(select id from public.recurring_cohorts where group_id=$1)`,
          [other.group],
        );
        const unknown = await kit.charge(other);
        expect(unknown).toMatchObject({ outcome: "reconciliation" });

        const second = await kit.adopt(admin, other, unknown.case_id, [2500]);

        for (const donation of [first, second]) {
          await expect(kit.signupOnIntake(donation)).resolves.toEqual([
            notFound,
          ]);
          await expect(
            kit.signupOnPosted(await kit.post(A, admin, donation)),
          ).resolves.toEqual([notFound]);
        }
      }));

    it("a monthly gift with no invoice, and one whose terms name another target, get an honest state", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const other = await kit.orgFund(A, { name: "Schools" });
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const donation = await kit.paid(gift);
        const orphan = await kit.paid(gift);
        await kit.inReplica(
          "update public.recurring_invoices set pi_id=null where donation_id=$1",
          [orphan],
        );
        await expect(
          kit.signupOnPosted(await kit.post(A, admin, orphan)),
        ).resolves.toEqual([notFound]);
        await expect(
          kit.saved(
            `select private.monthly_signup_terms(d.tenant_id,d.id,1,'${other}',null,false,2500) as v
               from public.donations d where d.id=$1`,
            donation,
          ),
        ).resolves.toEqual([notFound]);
      }));

    it("a quarantined monthly gift still names its terms", () =>
      inTx(db, async () => {
        const { A } = await kit.world();
        const fund = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        await kit.rows(
          "update public.recurring_cohorts set ctrl_state='quarantined' where group_id=$1",
          [gift.group],
        );
        await expect(
          kit.signupOnIntake(await kit.paid(gift)),
        ).resolves.toMatchObject([{ state: "found", term_rev: 1 }]);
      }));

    it("a parked payment that staff adopted without a checkout says when a monthly invoice has it", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        await kit.paid(gift);

        const adopted = async (linked: boolean) => {
          const stage = await kit.stage(A, admin, {
            lines: [{ amount: 2500, fund }],
          });

          await kit.inReplica(
            `insert into public.parked_provider_resolutions
               (tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
                donation_id,provider_account_ref,livemode,payment_object_id)
             select tenant_id,'event_case',gen_random_uuid(),0,'adopted','Reviewed',$2,$3,id,
                    provider_account_ref,livemode,stripe_payment_intent_id
               from public.donations where id=$1`,
            [stage.donation, admin.user, admin.assignment],
          );

          if (linked) {
            await kit.inReplica(
              `update public.recurring_invoices set pi_id=$2, donation_id=null where group_id=$1`,
              [gift.group, stage.pi],
            );
          }

          await kit.clearHolds(admin, stage.stageId);

          return (await kit.approve(stage)).posted_gift_id;
        };

        await expect(kit.signupOnPosted(await adopted(false))).resolves.toEqual(
          ["not_applicable"],
        );
        await expect(
          kit.signupOnPosted(await adopted(true)),
        ).resolves.toMatchObject([
          { state: "allocated_by_staff", identity: { fund_id: fund } },
        ]);
      }));

    it("says on the posted line that review changed the split, while the intake line keeps the terms", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const other = await kit.orgFund(A, { name: "Schools" });
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const donation = await kit.paid(gift);
        await kit.inReplica(
          "update public.staged_gift_allocations set fund_id=$2 where staged_gift_id=(select id from public.staged_gifts where donation_id=$1)",
          [donation, other],
        );
        await expect(
          kit.signupOnPosted(await kit.post(A, admin, donation)),
        ).resolves.toEqual([{ state: "changed_in_review" }]);
        await expect(kit.signupOnIntake(donation)).resolves.toMatchObject([
          { state: "found", identity: { fund_id: fund } },
        ]);
      }));

    it("a worker who was restricted after the sign-up is not named by the earlier name anywhere on the gift", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const missionary = await worker(db, A, "standard");
        const gift = await kit.signUp(A, [{ missionary, cents: 2500 }]);
        await expect(kit.terms(gift.group)).resolves.toMatchObject([
          { identity: { missionary_display_name: "Field partner" } },
        ]);
        const before = await kit.paid(gift);
        await restrict(missionary);
        const after = await kit.paid(gift);

        for (const donation of [before, after]) {
          await expect(kit.signupOnIntake(donation)).resolves.toMatchObject([
            {
              state: "found",
              identity: {
                missionary_id: missionary,
                missionary_display_name: null,
              },
            },
          ]);
          const posted = await kit.post(A, admin, donation);
          await expect(kit.signupOnPosted(posted)).resolves.toMatchObject([
            { identity: { missionary_display_name: "Second alias" } },
          ]);
          const whole = await kit.wholeLines(donation, posted);
          expect(whole).not.toContain("Field partner");
          expect(whole).not.toContain("Rest1 worker");
        }
      }));

    it("drops the sign-up texts of a fund that became a restricted worker's", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const missionary = await worker(db, A, "restricted");
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        await kit.inReplica(
          "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
          [fund, missionary],
        );
        const donation = await kit.paid(gift);

        const posted = await kit.post(A, admin, donation);
        const whole = await kit.wholeLines(donation, posted);
        expect(whole).not.toContain("Clean water");
        expect(whole).not.toContain("Wells in the north");
        await expect(kit.signupOnPosted(posted)).resolves.toMatchObject([
          { state: "found", identity: { fund_id: fund, fund_name: null } },
        ]);
      }));

    it("a fund correction saves the new fund on the successor and leaves the posted line as it was", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        await kit.directCorrections(admin);
        const fund = await kit.orgFund(A, { name: "Schools" });
        const target = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const posted = await kit.post(A, admin, await kit.paid(gift));
        const before = await kit.firstPosting(posted);

        await kit.correct(admin, posted, "designation_correction", {
          designation: "School roof",
        });
        await kit.correct(admin, posted, "fund_correction", { fundId: target });

        await expect(kit.firstPosting(posted)).resolves.toEqual(before);
        await expect(
          kit.saved(
            "select purpose_snapshot as v from public.posted_gift_successors where posted_gift_id=$1 order by revision",
            posted,
          ),
        ).resolves.toEqual([
          null,
          {
            version: 1,
            identity: fundIdentity(target),
            identity_as_of: "correction",
            organization_fund_class: "unrestricted",
            policy_version: {
              state: "not_recorded",
              digest: fundDigest(target),
            },
            coverage: { amount: 2500, currency: "usd" },
            donor_terms: {
              state: "not_applicable",
              evidence: {
                kind: "staff_correction",
                reference: {
                  posted_gift_id: posted,
                  posted_gift_line_id: await kit.lineId(posted, 1),
                  revision: 2,
                },
                digest: fundDigest(target),
              },
            },
            allocation: {
              state: "corrected_by_staff",
              donor_restriction: "unchanged",
            },
          },
        ]);
      }));

    it("never shows another organization's terms", () =>
      inTx(db, async () => {
        const { A, B, admin } = await kit.world();
        const fund = await wells(A);

        const foreign = await kit.signUp(B, [
          {
            fund: await kit.orgFund(B, { name: "Other organization" }),
            cents: 2500,
          },
        ]);

        await kit.paid(foreign);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const donation = await kit.paid(gift);
        await kit.inReplica(
          "update public.recurring_invoices set occurrence_id=(select occurrence_id from public.recurring_invoices where group_id=$2 limit 1) where donation_id=$1",
          [donation, foreign.group],
        );
        const posted = await kit.post(A, admin, donation);
        await expect(kit.signupOnPosted(posted)).resolves.toEqual([notFound]);
        await expect(kit.wholeLines(donation, posted)).resolves.not.toContain(
          "Other organization",
        );
      }));

    it("replaces a value that a caller sends", () =>
      inTx(db, async () => {
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const sent = '{"version": 1, "sent": true}';

        await kit.guard(A.tenant);

        const written = await attempt(
          db,
          `insert into public.recurring_line_terms
             (tenant_id,group_id,line_id,term_rev,version_num,fund_id,is_fee_cover,amount_cents,effective_date,by_kind,purpose_snapshot)
           values ($1,$2,$3,2,2,$4,false,2600,'2027-02-01','donor',$5::jsonb)`,
          [A.tenant, gift.group, gift.lines[0]?.id, fund, sent],
        );

        expect(written.ok, written.message).toBe(true);
        const [, second] = await kit.terms(gift.group);
        expect(second).toMatchObject({
          identity: { fund_id: fund },
          coverage: { amount: 2600 },
        });
        expect(second).not.toHaveProperty("sent");

        const posted = await kit.post(A, admin, await kit.paid(gift));
        await kit.rows(
          `insert into public.posted_gift_successors
             (tenant_id,posted_gift_id,revision,command_id,command_digest,action,is_anonymous,reason,actor_user_id,actor_assignment_id,purpose_snapshot)
           values ($1,$2,1,$3,sha256('x'),'anonymity_correction',true,'Reviewed',$4,$5,$6::jsonb)`,
          [A.tenant, posted, randomUUID(), admin.user, admin.assignment, sent],
        );
        await expect(
          kit.saved(
            "select purpose_snapshot as v from public.posted_gift_successors where posted_gift_id=$1",
            posted,
          ),
        ).resolves.toEqual([null]);
      }));

    it("refuses to change or delete saved terms, and shows them to no one but the owner", () =>
      inTx(db, async () => {
        const { A } = await kit.world();

        const gift = await kit.signUp(A, [
          { fund: await wells(A), cents: 2500 },
        ]);

        for (const change of [
          "update public.recurring_line_terms set purpose_snapshot=null where group_id=$1",
          "delete from public.recurring_line_terms where group_id=$1",
        ]) {
          for (const who of ["service_role", null]) {
            await role(db, who);
            await expect(
              attempt(db, change, [gift.group]),
            ).resolves.toMatchObject({
              ok: false,
              code: who === null ? "23514" : "42501",
            });
          }
        }

        await role(db, null);
        await expect(
          kit.rows(
            `select r.rolname, c.t from pg_roles r
              cross join (values ('recurring_line_terms'),('posted_gift_successors')) c(t)
              where r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_column_privilege(r.oid, 'public.'||c.t, 'purpose_snapshot', 'SELECT')`,
          ),
        ).resolves.toEqual([]);
        await kit.guard(A.tenant);
        await expect(
          attempt(
            db,
            `select id,tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,
                    amount_cents,effective_date,by_kind,by_user_id,created_at from public.recurring_line_terms`,
          ),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("asks a new row only for an object with a version", () =>
      inTx(db, async () => {
        await role(db, null);
        await expect(
          kit.rows(
            `select conrelid::regclass::text as t, convalidated from pg_constraint
              where conname in ('recurring_line_terms_purpose_snapshot_check','posted_gift_successors_purpose_snapshot_check') order by 1`,
          ),
        ).resolves.toEqual([
          { t: "posted_gift_successors", convalidated: false },
          { t: "recurring_line_terms", convalidated: false },
        ]);
      }));

    it("a skipped month changes nothing in the terms or in the next gift", () =>
      inTx(db, async () => {
        const { A } = await kit.world();
        const fund = await wells(A);
        const gift = await kit.signUp(A, [{ fund, cents: 2500 }]);
        await kit.paid(gift, { start: Math.floor(Date.now() / 1000) });
        const before = await kit.terms(gift.group);
        await kit.skipNext(gift);
        await expect(kit.terms(gift.group)).resolves.toEqual(before);
        await expect(
          kit.signupOnIntake(await kit.paid(gift)),
        ).resolves.toMatchObject([
          { state: "found", term_rev: 1, identity: fundIdentity(fund) },
        ]);
      }));

    it("goes back to the functions of before, and forward again with older sign-ups empty and still charged", () =>
      inTx(db, async () => {
        await role(db, null);
        const all = await functions();
        const { A, admin } = await kit.world();
        const fund = await wells(A);
        const kept = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const saved = await kit.terms(kept.group);
        await roundTrip(transactionBody(`rollback_${LATER}`));
        const after = await functions();
        await back();
        await expect(kit.terms(kept.group)).resolves.toEqual(saved);
        await expect(kit.signupOnIntake(await kit.paid(kept))).resolves.toEqual(
          ["not_recorded"],
        );
        await kit.guard(A.tenant);
        await expect(
          attempt(
            db,
            "select purpose_snapshot from public.recurring_line_terms",
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });

        await role(db, null);
        const before = await functions();
        const names = new Set(before.map((row) => row.name));
        expect(
          after.map((row) => row.name).filter((name) => !names.has(name)),
        ).toEqual([
          "private.monthly_signup_terms(uuid,uuid,integer,uuid,uuid,boolean,bigint)",
          "private.purpose_posted_gift_successor()",
          "private.purpose_recurring_line_term()",
          "private.signup_terms_of_intake_line()",
          "private.signup_terms_of_posted_line()",
        ]);
        const bodies = new Map(after.map((row) => [row.name, row]));
        expect(
          before
            .filter((row) => bodies.get(row.name)?.body !== row.body)
            .map((row) => row.name),
        ).toEqual([
          "private.recurring_gift(uuid,uuid,jsonb,bigint,text,text,uuid,text,jsonb)",
        ]);

        await forget();
        const older = await kit.signUp(A, [{ fund, cents: 2500 }]);
        const waiting = await kit.paid(older);

        const rows = await kit.rows(
          "select to_jsonb(t) as v from public.recurring_line_terms t where group_id=$1",
          [older.group],
        );

        await forward();
        await expect(functions()).resolves.toEqual(all);
        await expect(kit.terms(older.group)).resolves.toEqual([null]);
        await expect(
          kit.rows(
            "select to_jsonb(t)-'purpose_snapshot' as v from public.recurring_line_terms t where group_id=$1",
            [older.group],
          ),
        ).resolves.toEqual(rows);

        const effective = await kit.changeAmount(older, 0, 4000);
        await expect(kit.terms(older.group)).resolves.toEqual([null, null]);
        const older_state = { state: "signup_older_than_record" };
        await expect(
          kit.signupOnPosted(await kit.post(A, admin, waiting)),
        ).resolves.toEqual([older_state]);
        await expect(
          kit.signupOnIntake(await kit.paid(older, { start: effective + DAY })),
        ).resolves.toEqual([older_state]);
      }));
  },
);
