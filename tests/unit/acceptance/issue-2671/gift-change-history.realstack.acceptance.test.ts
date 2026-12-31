import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readBoolean,
  readCommand,
  readDeferredOutcome,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";
import { beforeOnlinePaymentLimit } from "../issue-2681/gift-payment-migration";
import { loadStaffPostedContributionRows } from "../../../../packages/api/src/admin/contribution-shared/posted-rows";
import { buildSharedContributionRowFields } from "../../../../packages/api/src/admin/contribution-shared/row-contract";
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
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import type { Line, Side, Staff } from "../issue-2681/wp8a-rest1-harness";
import {
  CLOSE_DIRECT_READS,
  REOPEN_DIRECT_READS,
} from "../issue-2678/close-direct-reads";

const MIGRATION =
  "supabase/migrations/20270329010000_al2671_r30c_gift_change_history.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270329010000_al2671_r30c_gift_change_history.sql";

const LATER_MIGRATION =
  "supabase/migrations/20270356710000_al2896_second_approver_amount.sql";

const LATER_ROLLBACK =
  "supabase/migrations/rollback_20270356710000_al2896_second_approver_amount.sql";

const NEWEST_MIGRATION =
  "supabase/migrations/20270357365800_al2671_r74_correction_requests.sql";

const NEWEST_ROLLBACK =
  "supabase/migrations/rollback_20270357365800_al2671_r74_correction_requests.sql";

const READER =
  "tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)";

const HISTORY = "private.posted_gift_change_history(uuid,uuid)";
const CORRECTED = "private.posted_gift_is_corrected(uuid,uuid)";

const RESTRICTED_COLUMNS = [
  "entry_reason",
  "actor_user_id",
  "actor_assignment_id",
];

const GRANTS_BEFORE = {
  table_acl:
    "{postgres=arwdDxtm/postgres,authenticated=r/postgres,service_role=r/postgres,tenant_guard=ar/postgres}",
  column_acl: null,
};

const ITEM_KEYS = [
  "anonymous",
  "at",
  "author",
  "deltaCents",
  "designation",
  "fromFund",
  "id",
  "kind",
  "lineNumber",
  "reason",
  "toFund",
];

const ANY_TEXT: unknown = expect.any(String);

const FUND_KEYS = { fromFund: null, toFund: null };

const NOTHING_ELSE = {
  ...FUND_KEYS,
  deltaCents: null,
  lineNumber: null,
  designation: null,
  anonymous: null,
};

const providerId = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

function transactionBody(file: string) {
  const sql = readFileSync(file, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the gift change history database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: finance reads what changed on a posted gift, when, why and by whom; other staff learn only that it changed",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function named(who: Staff, first: string, last: string) {
      await db.query(
        "update public.profiles set first_name=$2, last_name=$3 where user_id=$1",
        [who.user, first, last],
      );

      return who;
    }

    async function enrol(
      user: Staff["user"],
      tenant: string,
      staffRole: string,
    ) {
      await role(db, null);

      const assignment = readRowId(
        (
          await db.query(
            `insert into authz.memberships(user_id,tenant_id,role,staff_role,is_active,is_tenant_admin)
             values($1,$2,'staff',$3,true,false) returning id`,
            [user, tenant, staffRole],
          )
        ).rows[0],
      );

      return { user, assignment, tenant };
    }

    async function mobilizerOf(side: Side) {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
        [user, uniqueEmail("mobilizer")],
      );

      return await enrol(user, side.tenant, "mobilizer");
    }

    async function fund(side: Side, name: string, missionary?: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
             values($1,$2,$3,$4,'direct_link_only') returning id`,
            [side.tenant, side.entity, name, missionary ?? null],
          )
        ).rows[0],
      );
    }

    async function linesOf(gift: string) {
      const result = await db.query(
        "select id from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [gift],
      );

      return result.rows.map((row) => readRowId(row));
    }

    async function postGift(side: Side, admin: Staff, lines: Line[]) {
      await role(db, null);
      await db.query(
        "update public.legal_entities set tax_id='99-0011223' where id=$1",
        [side.entity],
      );
      const intake = await giftIntake(db, side, { lines });
      const { pi } = await pay(db, intake);
      const stage = readStagedGift(await giftOf(db, intake.donationId));

      const revision = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [stage.id],
            )
          ).rows[0],
        ).rev,
      );

      const posted = await asCaller(
        db,
        admin,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [side.tenant, stage.id, revision, randomUUID(), "Post test gift"],
      );

      expect(posted.ok, posted.message).toBe(true);
      const id = readText(readCommand(posted.rows[0]).posted_gift_id);

      return {
        id,
        pi,
        side,
        donationId: intake.donationId,
        donor: readText(stage.donor_id),
        lines: await linesOf(id),
      };
    }

    type PostedGift = Awaited<ReturnType<typeof postGift>>;

    async function importedGift(side: Side) {
      const donor = await existingDonor(db, side, { name: "Imported Donor" });
      const id = randomUUID();
      await db.query("set constraints all deferred");
      await db.query(
        `insert into public.posted_gifts
          (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,fee_cover_amount_cents,
           currency,gift_date,recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         values($1::uuid,$2,$1::uuid::text,'import',$3,$4,1050,50,'usd',current_date,true,$5,
           'recorded_outside_asym','recorded_outside_asym','import')`,
        [id, side.tenant, donor, side.entity, randomUUID()],
      );
      await db.query(
        `insert into public.posted_gift_lines
          (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover)
         values($1,$2,$3,'usd',1,$4,1000,false),($1,$2,$3,'usd',2,$5,50,true)`,
        [side.tenant, id, side.entity, side.fund, await feeFund(db, side)],
      );
      await db.query("set constraints all immediate");

      return id;
    }

    async function world(amounts = [6000, 4000]) {
      const { A, B } = await seedTwoTenants(db);
      const admin = await named(await staff(db, A, "admin"), "Ada", "Admin");

      const finance = await named(
        await staff(db, A, "finance"),
        "Fay",
        "Ledger",
      );

      const mobilizer = await named(await mobilizerOf(A), "Moe", "Field");

      const foreign = await named(
        await staff(db, B, "finance"),
        "Bo",
        "Elsewhere",
      );

      const policy = await asCaller(
        db,
        admin,
        "select public.set_contribution_approval_policy('no_approval_required','{}','{}','Finance policy',true) r",
      );

      expect(policy.ok, policy.message).toBe(true);

      const gift = await postGift(
        A,
        admin,
        amounts.map((amount) => ({ amount })),
      );

      return { A, B, admin, finance, mobilizer, foreign, gift };
    }

    async function correct(
      who: Staff,
      gift: string,
      action: string,
      proposal: JsonObject,
      reason: string,
    ) {
      await role(db, null);

      const revision = readInteger(
        readRow(
          (
            await db.query(
              "select coalesce(max(revision),0)::int n from public.posted_gift_successors where posted_gift_id=$1",
              [gift],
            )
          ).rows[0],
        ).n,
      );

      const result = await asCaller(
        db,
        who,
        "select public.correct_posted_gift($1,$2,$3,$4,$5,$6,true) r",
        [gift, revision, randomUUID(), action, proposal, reason],
      );

      expect(result.ok, result.message).toBe(true);
      expect(readCommand(result.rows[0]).status).toBe("applied");
    }

    const readAs = (who: Staff, gift: string) =>
      asCaller(
        db,
        who,
        "select public.read_contribution_change_approvals($1,false) r",
        [gift],
      );

    async function changesFor(who: Staff, gift: string) {
      const result = await readAs(who, gift);
      expect(result.ok, result.message).toBe(true);

      return readCommand(result.rows[0]);
    }

    async function historyFor(who: Staff, gift: string) {
      const { history } = await changesFor(who, gift);

      if (!Array.isArray(history)) {
        throw new TypeError(
          `Expected a change history, got ${JSON.stringify(history)}`,
        );
      }

      return readRows(history);
    }

    async function machine(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query("select set_config('app.current_tenant_id','',true)");
      await role(db, "service_role");
      const result = await attempt(db, sql, args);
      await role(db, null);
      expect(result.ok, result.message).toBe(true);

      return readRow(result.rows[0]).r;
    }

    async function provider(
      gift: PostedGift,
      kind: "refund" | "dispute",
      id: string,
      status: string,
      amount: number,
    ) {
      const refundType =
        status === "failed" ? "refund.failed" : "refund.updated";

      const event = await storeEvent(db, gift.side, {
        type: kind === "dispute" ? "charge.dispute.updated" : refundType,
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: kind,
              id,
              status,
              amount,
              currency: "usd",
              livemode: false,
              payment_intent: gift.pi,
            },
          },
        }),
      });

      const claimed = await claimEvent(db, event.id);
      await machine("select public.defer_payment_event($1,$2) r", [
        event.id,
        claimed.attempt,
      ]);

      const job = readRow(
        await machine(`select public.claim_deferred_${kind}($1) r`, [event.id]),
      );

      const answer = readDeferredOutcome(
        await machine(`select public.reduce_deferred_${kind}($1,$2) r`, [
          event.id,
          job.attempt,
        ]),
      );

      expect(answer.outcome).toBe("applied");
    }

    it("shows one item for each kind of correction, newest first, with its change, reason and author", () =>
      inTx(db, async () => {
        const w = await world();
        const education = await fund(w.A, "Education");
        const imported = await importedGift(w.A);

        await expect(changesFor(w.finance, w.gift.id)).resolves.toMatchObject({
          history: [],
          historyTruncated: false,
          corrected: false,
          originalAmountCents: 10_000,
        });

        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents: 9437 },
          "Bank showed 94.37",
        );
        await correct(
          w.admin,
          w.gift.id,
          "fund_correction",
          { fundId: education, lineId: w.gift.lines[0] ?? null },
          "Donor chose Education",
        );
        await correct(
          w.finance,
          w.gift.id,
          "designation_correction",
          { designation: "School roof", lineId: w.gift.lines[1] ?? null },
          "Memo named the roof",
        );
        await correct(
          w.admin,
          w.gift.id,
          "anonymity_correction",
          { anonymous: true },
          "Donor asked to be unnamed",
        );
        await correct(
          w.finance,
          imported,
          "imported_void",
          {},
          "Imported twice",
        );

        const answer = await changesFor(w.finance, w.gift.id);
        expect(answer).toMatchObject({
          historyTruncated: false,
          corrected: true,
          originalAmountCents: 10_000,
        });

        const history = await historyFor(w.finance, w.gift.id);
        expect(history.map((item) => Object.keys(item).toSorted())).toEqual(
          Array.from({ length: 4 }, () => ITEM_KEYS),
        );
        expect(history).toEqual([
          {
            ...NOTHING_ELSE,
            id: ANY_TEXT,
            at: ANY_TEXT,
            kind: "anonymity_correction",
            anonymous: true,
            reason: "Donor asked to be unnamed",
            author: "Ada Admin",
          },
          {
            ...NOTHING_ELSE,
            id: ANY_TEXT,
            at: ANY_TEXT,
            kind: "designation_correction",
            lineNumber: 2,
            designation: "School roof",
            reason: "Memo named the roof",
            author: "Fay Ledger",
          },
          {
            ...NOTHING_ELSE,
            id: ANY_TEXT,
            at: ANY_TEXT,
            kind: "fund_correction",
            lineNumber: 1,
            fromFund: "R1a fund",
            toFund: "Education",
            reason: "Donor chose Education",
            author: "Ada Admin",
          },
          {
            ...NOTHING_ELSE,
            id: ANY_TEXT,
            at: ANY_TEXT,
            kind: "amount_correction",
            deltaCents: -563,
            reason: "Bank showed 94.37",
            author: "Fay Ledger",
          },
        ]);

        const text = JSON.stringify(history);

        for (const secret of [
          w.gift.donor,
          w.gift.pi,
          w.gift.donationId,
          w.finance.user,
          w.finance.assignment,
          w.admin.user,
          w.admin.assignment,
          ...w.gift.lines,
          education,
        ]) {
          expect(text).not.toContain(secret);
        }

        await expect(historyFor(w.admin, w.gift.id)).resolves.toEqual(history);

        const voided = await changesFor(w.finance, imported);
        expect(voided).toMatchObject({
          corrected: true,
          originalAmountCents: 1050,
          history: [
            {
              ...NOTHING_ELSE,
              kind: "imported_void",
              deltaCents: -1050,
              reason: "Imported twice",
              author: "Fay Ledger",
            },
          ],
        });
      }));

    it("names an author only through a membership in this organization", () =>
      inTx(db, async () => {
        const w = await world();
        await correct(
          w.finance,
          w.gift.id,
          "anonymity_correction",
          { anonymous: true },
          "First author",
        );
        const outsider = w.foreign;
        await db.query(
          `insert into public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,command_digest,
             action,is_anonymous,reason,actor_user_id,actor_assignment_id,created_at)
           select tenant_id,posted_gift_id,2,id,gen_random_uuid(),command_digest,action,false,'Second author',$2,$3,
             created_at+interval '1 second'
             from public.posted_gift_successors where posted_gift_id=$1`,
          [w.gift.id, outsider.user, outsider.assignment],
        );
        await expect(historyFor(w.finance, w.gift.id)).resolves.toMatchObject([
          { reason: "Second author", author: null },
          { reason: "First author", author: "Fay Ledger" },
        ]);

        await db.query(
          "update authz.memberships set is_active=false, revoked_at=now() where id=$1",
          [w.finance.assignment],
        );
        await expect(historyFor(w.admin, w.gift.id)).resolves.toMatchObject([
          { reason: "Second author", author: null },
          { reason: "First author", author: "Fay Ledger" },
        ]);
      }));

    it("totals an older gift-level amount entry and a current per-allocation one", () =>
      inTx(db, async () => {
        const w = await world([6001, 3999]);
        await db.query(
          "alter table public.posted_gift_entries drop constraint if exists posted_gift_entries_line_required",
        );

        const older = readRowId(
          (
            await db.query(
              `insert into public.posted_gift_successors(tenant_id,posted_gift_id,revision,command_id,command_digest,
                 action,reason,actor_user_id,actor_assignment_id)
               values($1,$2,1,gen_random_uuid(),sha256('older'),'amount_correction','Older correction',$3,$4) returning id`,
              [w.A.tenant, w.gift.id, w.finance.user, w.finance.assignment],
            )
          ).rows[0],
        );

        await db.query(
          `insert into public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,
             amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
           values($1,$2,$3,'usd','correction_delta',-307,$4,$5,$6,'Older correction')`,
          [
            w.A.tenant,
            w.gift.id,
            w.A.entity,
            older,
            w.finance.user,
            w.finance.assignment,
          ],
        );
        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents: 9011 },
          "Current correction",
        );

        const entries = await db.query(
          "select count(*)::int n from public.posted_gift_entries where posted_gift_id=$1 and entry_kind='correction_delta'",
          [w.gift.id],
        );

        expect(readRow(entries.rows[0]).n).toBeGreaterThanOrEqual(3);
        const history = await historyFor(w.finance, w.gift.id);
        expect(history).toMatchObject([
          { reason: "Current correction", deltaCents: 9011 - (10_000 - 307) },
          { reason: "Older correction", deltaCents: -307 },
        ]);
      }));

    it("shows money no correction or provider event explains, so the amounts always add up", () =>
      inTx(db, async () => {
        const w = await world();
        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents: 9437 },
          "Bank showed 94.37",
        );
        await db.query(
          `insert into public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,
             entry_kind,amount_delta_cents,source_key)
           select tenant_id,posted_gift_id,id,legal_entity_id,currency,'correction_delta',-11*line_number,'ledger-repair/'||id
             from public.posted_gift_lines where posted_gift_id=$1`,
          [w.gift.id],
        );

        const history = await historyFor(w.finance, w.gift.id);
        expect(history).toHaveLength(2);
        expect(history).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "correction_delta",
              deltaCents: -33,
              reason: null,
              author: null,
            }),
            expect.objectContaining({
              kind: "amount_correction",
              deltaCents: -563,
            }),
          ]),
        );

        const ledger = await db.query(
          "select sum(amount_delta_cents)::int cents from public.posted_gift_entries where posted_gift_id=$1",
          [w.gift.id],
        );

        expect(
          history.reduce((sum, item) => sum + readInteger(item.deltaCents), 0),
        ).toBe(readRow(ledger.rows[0]).cents);
      }));

    it("shows a refund, a returned refund and a lost dispute as one item each, with no author or reason", () =>
      inTx(db, async () => {
        const w = await world();
        const returned = providerId("re");
        await provider(w.gift, "refund", providerId("re"), "succeeded", 2050);
        await provider(w.gift, "refund", returned, "succeeded", 1507);
        await provider(w.gift, "refund", returned, "failed", 1507);
        await provider(w.gift, "dispute", providerId("du"), "lost", 3111);

        const entries = await db.query(
          "select count(*)::int n from public.posted_gift_entries where posted_gift_id=$1",
          [w.gift.id],
        );

        expect(readRow(entries.rows[0]).n).toBe(8);
        const answer = await changesFor(w.finance, w.gift.id);
        expect(answer).toMatchObject({
          corrected: false,
          originalAmountCents: 10_000,
        });
        const history = await historyFor(w.finance, w.gift.id);

        const item = (kind: string, deltaCents: number) => ({
          ...NOTHING_ELSE,
          id: ANY_TEXT,
          at: ANY_TEXT,
          kind,
          deltaCents,
          reason: null,
          author: null,
        });

        expect(
          history.toSorted(
            (a, b) => readInteger(a.deltaCents) - readInteger(b.deltaCents),
          ),
        ).toEqual([
          item("dispute_reversal", -3111),
          item("refund_reversal", -2050),
          item("refund_reversal", -1507),
          item("refund_reinstatement", 1507),
        ]);
        expect(JSON.stringify(history)).not.toMatch(/re_|du_|pi_/u);
      }));

    const refundLabelOf = async (w: Awaited<ReturnType<typeof world>>) => {
      const rows = await loadStaffPostedContributionRows(
        async (args) => {
          const answer = await asCaller(
            db,
            w.finance,
            "select * from public.staff_posted_contribution_rows($1,$2)",
            [args.p_tenant_id, args.p_donation_ids],
          );

          return {
            data: answer.rows,
            error: answer.ok ? null : { message: answer.message },
          };
        },
        w.A.tenant,
        [w.gift.donationId],
      );

      const posted = rows.get(w.gift.donationId);

      const charge = readRow(
        (
          await db.query(
            "select amount::int, refund_amount::int refunded from public.donations where id=$1",
            [w.gift.donationId],
          )
        ).rows[0],
      );

      const left = (posted?.lines ?? []).reduce(
        (sum, line) => sum + line.amount,
        0,
      );

      const row = buildSharedContributionRowFields({
        donation: {
          id: w.gift.donationId,
          donor_id: null,
          missionary_id: null,
          fund_id: null,
          amount: left,
          currency: "usd",
          status: "completed",
          gift_date: "2026-01-01",
          refund_amount: readInteger(charge.refunded),
          refunded_at: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          is_recurring: false,
          recurring_interval: null,
          pledge_id: null,
          intake_format: "line_based",
        },
        donor: null,
        profile: null,
        fund: null,
        missionary: null,
        stagedGift: null,
        isPosted: true,
        refundBasis: {
          originalAmountCents: readInteger(charge.amount),
          correctionCents: posted?.correctionCents,
        },
      });

      expect(readInteger(charge.amount)).toBe(10_000);

      return {
        left,
        refundState: row.refundState,
        paymentStatus: row.paymentStatus,
      };
    };

    const voidOfToday = async (w: Awaited<ReturnType<typeof world>>) => {
      const change = randomUUID();

      const voided = await db.query(
        `insert into public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,
           entry_kind,amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
         select $1,$2,v.posted_gift_line_id,$3,'usd','void',-v.effective_amount_cents,
                $4::text||':'||v.posted_gift_line_id,$5,$6,'Void'
           from private.posted_gift_current_lines v
          where v.tenant_id=$1 and v.posted_gift_id=$2 and v.effective_amount_cents<>0`,
        [
          w.A.tenant,
          w.gift.id,
          w.A.entity,
          change,
          w.finance.user,
          w.finance.assignment,
        ],
      );

      expect(voided.rowCount).toBe(2);
      await db.query(
        `insert into public.posted_gift_successors(id,tenant_id,posted_gift_id,revision,command_id,command_digest,
           action,reason,actor_user_id,actor_assignment_id)
         values($1,$2,$3,1,gen_random_uuid(),sha256('void'),'imported_void','Void',$4,$5)`,
        [change, w.A.tenant, w.gift.id, w.finance.user, w.finance.assignment],
      );
    };

    const olderChange = async (
      w: Awaited<ReturnType<typeof world>>,
      action: string,
      cents: number,
    ) => {
      await db.query(
        "alter table public.posted_gift_entries drop constraint if exists posted_gift_entries_line_required",
      );

      const change = readRowId(
        (
          await db.query(
            `insert into public.posted_gift_successors(tenant_id,posted_gift_id,revision,command_id,command_digest,
               action,reason,actor_user_id,actor_assignment_id)
             values($1,$2,1,gen_random_uuid(),sha256('older'),$3,'Older change',$4,$5) returning id`,
            [
              w.A.tenant,
              w.gift.id,
              action,
              w.finance.user,
              w.finance.assignment,
            ],
          )
        ).rows[0],
      );

      await db.query(
        `insert into public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,
           amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
         values($1,$2,$3,'usd','correction_delta',$4,$5,$6,$7,'Older change')`,
        [
          w.A.tenant,
          w.gift.id,
          w.A.entity,
          cents,
          change,
          w.finance.user,
          w.finance.assignment,
        ],
      );
    };

    it.each([
      {
        name: "lowered to 80.00 and refunded 80.00 (red on develop: Reversed and Partially refunded)",
        corrected: 8000,
        refund: 8000,
        dispute: null,
        shown: { left: 0, refundState: "refunded", paymentStatus: "refunded" },
      },
      {
        name: "raised to 120.00 and refunded 100.00 (red on develop: Refunded, with 20.00 left)",
        corrected: 12_000,
        refund: 10_000,
        dispute: null,
        shown: {
          left: 2000,
          refundState: "partial_refund",
          paymentStatus: "completed",
        },
      },
      {
        name: "lowered to 80.00, refunded 50.00, with the rest lost in a dispute",
        corrected: 8000,
        refund: 5000,
        dispute: 3000,
        shown: {
          left: 0,
          refundState: "partial_refund",
          paymentStatus: "reversed",
        },
      },
    ])(
      "FR-144: judges a refund by the corrected amount: a gift of 100.00 $name",
      ({ corrected, refund, dispute, shown }) =>
        inTx(db, async () => {
          const w = await world();

          const apply = () =>
            correct(
              w.finance,
              w.gift.id,
              "amount_correction",
              { amountCents: corrected },
              "The bank showed another amount",
            );

          await (corrected > 10_000
            ? beforeOnlinePaymentLimit(db, apply)
            : apply());

          await provider(
            w.gift,
            "refund",
            providerId("re"),
            "succeeded",
            refund,
          );

          if (dispute !== null) {
            await provider(
              w.gift,
              "dispute",
              providerId("du"),
              "lost",
              dispute,
            );
          }

          await expect(refundLabelOf(w)).resolves.toEqual(shown);
        }),
    );

    const older =
      (action: string, cents: number) =>
      async (w: Awaited<ReturnType<typeof world>>) => {
        await olderChange(w, action, cents);
      };

    const correctedTo =
      (amountCents: number) => async (w: Awaited<ReturnType<typeof world>>) => {
        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents },
          "The bank showed another amount",
        );
      };

    const refunded =
      (cents: number) => async (w: Awaited<ReturnType<typeof world>>) => {
        await provider(w.gift, "refund", providerId("re"), "succeeded", cents);
      };

    it.each([
      {
        name: "raised to 150.00 for the whole gift, then lowered to 95.00 on its lines, and refunded 90.00",
        steps: [
          older("amount_correction", 5000),
          correctedTo(9500),
          refunded(9000),
        ],
        shown: {
          left: 500,
          refundState: "partial_refund",
          paymentStatus: "completed",
        },
      },
      {
        name: "lowered to 80.00 for the whole gift and refunded 80.00",
        steps: [older("amount_correction", -2000), refunded(8000)],
        shown: { left: 0, refundState: "refunded", paymentStatus: "refunded" },
      },
      {
        name: "with two lines lowered to 80.00 for the whole gift and refunded 60.00",
        steps: [older("amount_correction", -2000), refunded(6000)],
        shown: {
          left: 2000,
          refundState: "partial_refund",
          paymentStatus: "completed",
        },
      },
      {
        name: "refunded 30.00 and then voided line by line, as a void is stored today",
        steps: [refunded(3000), voidOfToday],
        shown: {
          left: 0,
          refundState: "partial_refund",
          paymentStatus: "reversed",
        },
      },
      {
        name: "refunded 30.00 and then voided, which is no correction of its amount",
        steps: [refunded(3000), older("imported_void", -7000)],
        shown: {
          left: 0,
          refundState: "partial_refund",
          paymentStatus: "reversed",
        },
      },
    ])(
      "FR-144: counts an older change that names no gift line once, and no void: a gift of 100.00 $name",
      ({ steps, shown }) =>
        inTx(db, async () => {
          const w = await world([6001, 3999]);

          for (const step of steps) {
            await step(w);
          }

          await expect(refundLabelOf(w)).resolves.toEqual(shown);
        }),
    );

    async function datedByTheStartOfItsTransaction(gift: string) {
      await db.query("set constraints all immediate");
      await db.query(
        "alter table public.posted_gift_entries disable trigger posted_gift_entries_no_mutate",
      );
      await db.query(
        "update public.posted_gift_entries set created_at=now() where posted_gift_id=$1 and entry_kind='refund_reversal'",
        [gift],
      );
      await db.query(
        "alter table public.posted_gift_entries enable always trigger posted_gift_entries_no_mutate",
      );
      await db.query("set constraints all deferred");
    }

    it("keeps the order money moved in when an older entry of a provider event began before the correction it waited for", () =>
      inTx(db, async () => {
        const w = await world();
        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents: 9437 },
          "Bank showed 94.37",
        );
        await provider(w.gift, "refund", providerId("re"), "succeeded", 2050);
        await datedByTheStartOfItsTransaction(w.gift.id);

        const stamps = await db.query(
          `select (select max(e.created_at) from public.posted_gift_entries e
                    where e.posted_gift_id=$1 and e.entry_kind='refund_reversal')
                < (select min(s.created_at) from public.posted_gift_successors s where s.posted_gift_id=$1) r`,
          [w.gift.id],
        );

        expect(readBoolean(readRow(stamps.rows[0]).r)).toBe(true);
        const history = await historyFor(w.finance, w.gift.id);

        expect(
          history.map(({ kind, deltaCents }) => [kind, deltaCents]),
        ).toEqual([
          ["refund_reversal", -2050],
          ["amount_correction", -563],
        ]);
      }));

    it("tells a mobilizer who asked for a correction that the gift changed, not why or by whom", () =>
      inTx(db, async () => {
        const w = await world();

        const asked = await asCaller(
          db,
          w.mobilizer,
          "select public.request_contribution_change($1,'amount_correction',$2,$3,true,$4,false) r",
          [
            w.gift.id,
            { amountCents: 9000, reviewedRevision: 0 },
            "Donor told me 90",
            randomUUID(),
          ],
        );

        expect(asked.ok, asked.message).toBe(true);
        await expect(changesFor(w.mobilizer, w.gift.id)).resolves.toMatchObject(
          { history: null, historyTruncated: null, corrected: false },
        );

        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents: 9000 },
          "Checked the bank statement",
        );

        const answer = await changesFor(w.mobilizer, w.gift.id);
        expect(answer).toMatchObject({
          history: null,
          historyTruncated: null,
          corrected: true,
          requests: [
            { action: "amount_correction", reason: "Donor told me 90" },
          ],
        });
        const text = JSON.stringify(answer);
        expect(text).not.toContain("Checked the bank statement");
        expect(text).not.toContain("Ledger");
        expect(text).not.toContain(w.finance.user);
      }));

    it("judges the reader by the assignment in use, not by another organization's", () =>
      inTx(db, async () => {
        const w = await world();
        await correct(
          w.finance,
          w.gift.id,
          "anonymity_correction",
          { anonymous: true },
          "Donor asked",
        );

        const elsewhere = await enrol(
          w.foreign.user,
          w.A.tenant,
          "development",
        );

        await expect(changesFor(elsewhere, w.gift.id)).resolves.toMatchObject({
          history: null,
          corrected: true,
        });
        await expect(readAs(w.foreign, w.gift.id)).resolves.toMatchObject({
          ok: false,
          code: "P0002",
        });

        await db.query(
          `create function pg_temp.history_probe(uuid,uuid) returns jsonb
             language sql security definer set search_path='' as
             $$ select jsonb_build_object('history',private.posted_gift_change_history($1,$2),
                  'corrected',private.posted_gift_is_corrected($1,$2)) $$`,
        );

        await db.query(
          "grant execute on function pg_temp.history_probe(uuid,uuid) to authenticated",
        );

        const probe = async (who: Staff, tenant: string) => {
          const result = await asCaller(
            db,
            who,
            "select pg_temp.history_probe($1,$2) r",
            [tenant, w.gift.id],
          );

          expect(result.ok, result.message).toBe(true);

          return readCommand(result.rows[0]);
        };

        await expect(probe(w.foreign, w.A.tenant)).resolves.toEqual({
          history: null,
          corrected: false,
        });
        await expect(probe(w.foreign, w.B.tenant)).resolves.toEqual({
          history: { history: [], historyTruncated: false },
          corrected: false,
        });
        await expect(probe(w.finance, w.A.tenant)).resolves.toMatchObject({
          history: { history: [{ reason: "Donor asked" }] },
          corrected: true,
        });
      }));

    it("keeps the reason and author columns of the entries out of signed-in reads, while the money screens still answer", () =>
      inTx(db, async () => {
        const w = await world();
        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents: 9437 },
          "Private finance reason",
        );

        for (const who of [w.mobilizer, w.finance]) {
          for (const column of RESTRICTED_COLUMNS) {
            const refused = await asCaller(
              db,
              who,
              `select ${column} from public.posted_gift_entries where posted_gift_id=$1`,
              [w.gift.id],
            );

            expect(refused, column).toMatchObject({ ok: false, code: "42501" });
          }

          const everything = await asCaller(
            db,
            who,
            "select * from public.posted_gift_entries where posted_gift_id=$1",
            [w.gift.id],
          );

          expect(everything).toMatchObject({ ok: false, code: "42501" });
        }

        const amounts = await asCaller(
          db,
          w.mobilizer,
          "select sum(amount_delta_cents)::int cents, count(created_at)::int n, array_agg(entry_number order by entry_number) numbers from public.posted_gift_entries where posted_gift_id=$1",
          [w.gift.id],
        );

        expect(amounts.rows).toEqual([{ cents: -563, n: 2, numbers: [1, 2] }]);

        const answers = async (sql: string, args: unknown[] = []) => {
          const result = await asCaller(db, w.mobilizer, sql, args);
          expect(result.ok, `${sql}: ${result.message}`).toBe(true);

          return JSON.stringify(result.rows);
        };

        await expect(
          answers("select id from public.staff_filtered_contributions()"),
        ).resolves.toContain(w.gift.donationId);
        await expect(
          answers(
            "select * from public.staff_posted_contribution_rows($1,$2)",
            [w.A.tenant, [w.gift.donationId]],
          ),
        ).resolves.toMatch(/"amount":5662.*"amount":3775/u);
        await expect(
          answers(
            "select public.staff_giving_report_snapshot('funds',null,null) r",
          ),
        ).resolves.toContain("9437");
        await expect(
          answers("select * from public.staff_contributions_summary()"),
        ).resolves.toContain("9437");
        await expect(
          answers(
            "select sum(effective_amount_cents)::int cents from public.posted_gift_effective_lines_for_staff($1)",
            [w.gift.donor],
          ),
        ).resolves.toContain("9437");
        await expect(
          answers("select * from public.staff_posted_lines_page($1)", [
            w.gift.donor,
          ]),
        ).resolves.toContain(w.gift.id);
      }));

    it("shows a restricted worker's public name in place of a fund name or a designation", () =>
      inTx(db, async () => {
        const w = await world();
        const restricted = await worker(db, w.A, "restricted");

        const support = await fund(w.A, "Rest1 worker support", restricted);

        const open = await worker(db, w.A, "standard");
        const known = await fund(w.A, "Known worker support", open);
        const line = w.gift.lines[0] ?? null;

        const move = (to: string, reason: string) =>
          correct(
            w.finance,
            w.gift.id,
            "fund_correction",
            { fundId: to, lineId: line },
            reason,
          );

        await correct(
          w.finance,
          w.gift.id,
          "designation_correction",
          { designation: "For the Rest1 worker family", lineId: line },
          "Memo before the move",
        );
        await move(support, "To the worker");
        await move(known, "To another worker");
        await correct(
          w.finance,
          w.gift.id,
          "designation_correction",
          { designation: "School books", lineId: w.gift.lines[1] ?? null },
          "Other allocation",
        );

        const history = await historyFor(w.finance, w.gift.id);
        expect(history).toMatchObject([
          { lineNumber: 2, designation: "School books" },
          { fromFund: "Field partner", toFund: "Known worker support" },
          { fromFund: "R1a fund", toFund: "Field partner" },
          { lineNumber: 1, designation: "Field partner" },
        ]);
        expect(JSON.stringify(history)).not.toContain("Rest1 worker");

        await db.query(
          "update public.parties p set security_level='standard', do_not_publish=true, public_alias=null from public.missionaries m where m.id=$1 and p.id=m.party_id",
          [restricted],
        );

        const unnamed = await historyFor(w.finance, w.gift.id);
        expect(unnamed).toMatchObject([
          { designation: "School books" },
          { fromFund: null, toFund: "Known worker support" },
          { fromFund: "R1a fund", toFund: null },
          { designation: null },
        ]);
        expect(JSON.stringify(unnamed)).not.toContain("Rest1 worker");
      }));

    it("shows the public name of the worker a gift was first given to, once that worker is restricted", () =>
      inTx(db, async () => {
        const w = await world();
        const first = await worker(db, w.A, "standard");
        const education = await fund(w.A, "Education");

        const direct = await postGift(w.A, w.admin, [
          { amount: 2511, missionary: first },
        ]);

        await correct(
          w.finance,
          direct.id,
          "designation_correction",
          { designation: "For the Rest1 worker family" },
          "Memo named the family",
        );
        await correct(
          w.finance,
          direct.id,
          "fund_correction",
          { fundId: education },
          "Donor chose Education",
        );
        await db.query(
          "update public.parties p set security_level='restricted' from public.missionaries m where m.id=$1 and p.id=m.party_id",
          [first],
        );

        const history = await historyFor(w.finance, direct.id);
        expect(history).toMatchObject([
          { fromFund: "Field partner", toFund: "Education", lineNumber: 1 },
          { designation: "Field partner", lineNumber: 1 },
        ]);
        expect(JSON.stringify(history)).not.toContain("Rest1 worker");
      }));

    it("returns the newest hundred changes and says when there are more", () =>
      inTx(db, async () => {
        const w = await world();

        const changes = async (from: number, to: number) => {
          await db.query(
            `insert into public.posted_gift_successors(tenant_id,posted_gift_id,revision,command_id,command_digest,
               action,is_anonymous,reason,actor_user_id,actor_assignment_id,created_at)
             select $1,$2,n,gen_random_uuid(),sha256('many'),'anonymity_correction',n%2=1,'Change '||n,$3,$4,
               now()+n*interval '1 second'
               from generate_series($5::int,$6::int) n`,
            [
              w.A.tenant,
              w.gift.id,
              w.finance.user,
              w.finance.assignment,
              from,
              to,
            ],
          );
        };

        await changes(1, 100);
        const full = await changesFor(w.finance, w.gift.id);
        expect(full.historyTruncated).toBe(false);
        await expect(historyFor(w.finance, w.gift.id)).resolves.toHaveLength(
          100,
        );

        await changes(101, 101);
        const more = await changesFor(w.finance, w.gift.id);
        expect(more.historyTruncated).toBe(true);
        const history = await historyFor(w.finance, w.gift.id);
        expect(history).toHaveLength(100);
        expect(history[0]?.reason).toBe("Change 101");
        expect(history.at(-1)?.reason).toBe("Change 2");
      }));

    async function catalogState() {
      await role(db, null);

      const functions = await db.query(
        `select p.oid::regprocedure::text name, pg_get_functiondef(p.oid) body, p.proowner::regrole::text owner,
                p.proacl::text acl
           from pg_proc p where p.oid = any(array[to_regprocedure($1),to_regprocedure($2),to_regprocedure($3)]::oid[])
          order by 1`,
        [READER, HISTORY, CORRECTED],
      );

      const grants = await db.query(
        `select c.relacl::text table_acl,
                (select jsonb_object_agg(a.attname,a.attacl::text) from pg_attribute a
                  where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.attacl is not null) column_acl
           from pg_class c where c.oid='public.posted_gift_entries'::regclass`,
      );

      const temporary = await db.query(
        "select has_schema_privilege('tenant_guard','tenant_guard','create') r",
      );

      return {
        functions: readRows(functions.rows),
        grants: readRow(grants.rows[0]),
        canCreate: readBoolean(readRow(temporary.rows[0]).r),
      };
    }

    it("lets only the command lane run the two readers", () =>
      inTx(db, async () => {
        const { functions, canCreate } = await catalogState();
        expect(functions.map(({ name, acl }) => [name, acl])).toEqual([
          [HISTORY, "{postgres=X/postgres,tenant_guard=X/postgres}"],
          [CORRECTED, "{postgres=X/postgres,tenant_guard=X/postgres}"],
          [
            READER,
            "{tenant_guard=X/tenant_guard,authenticated=X/tenant_guard}",
          ],
        ]);
        expect(canCreate).toBe(false);
      }));

    it("rolls back to the earlier answer and column access, and applies again unchanged", () =>
      inTx(db, async () => {
        const w = await world();
        await correct(
          w.finance,
          w.gift.id,
          "amount_correction",
          { amountCents: 9437 },
          "Bank showed 94.37",
        );
        const current = await catalogState();
        await beforeOnlinePaymentLimit(db, async () => {
          await db.query(transactionBody(REOPEN_DIRECT_READS));
          await db.query(transactionBody(NEWEST_ROLLBACK));
          await db.query(transactionBody(LATER_ROLLBACK));
          const applied = await catalogState();
          const answer = await changesFor(w.finance, w.gift.id);

          await db.query(transactionBody(ROLLBACK));
          const before = await changesFor(w.finance, w.gift.id);

          for (const key of [
            "history",
            "historyTruncated",
            "corrected",
            "originalAmountCents",
          ]) {
            expect(before).not.toHaveProperty(key);
            expect(answer).toHaveProperty(key);
          }

          expect(answer).toMatchObject(before);

          const reasons = await asCaller(
            db,
            w.mobilizer,
            "select distinct entry_reason from public.posted_gift_entries where posted_gift_id=$1",
            [w.gift.id],
          );

          expect(reasons.rows).toEqual([{ entry_reason: "Bank showed 94.37" }]);
          const undone = await catalogState();
          expect(undone.functions.map(({ name }) => name)).toEqual([READER]);
          expect(undone.canCreate).toBe(false);
          expect(undone.grants).toEqual(GRANTS_BEFORE);

          await db.query(transactionBody(MIGRATION));
          await expect(catalogState()).resolves.toEqual(applied);
          await db.query(transactionBody(MIGRATION));
          await expect(catalogState()).resolves.toEqual(applied);
          await expect(changesFor(w.finance, w.gift.id)).resolves.toEqual(
            answer,
          );
          await db.query(transactionBody(LATER_MIGRATION));
          await db.query(transactionBody(NEWEST_MIGRATION));
          await db.query(transactionBody(CLOSE_DIRECT_READS));
        });
        await expect(catalogState()).resolves.toEqual(current);
      }));
  },
);
