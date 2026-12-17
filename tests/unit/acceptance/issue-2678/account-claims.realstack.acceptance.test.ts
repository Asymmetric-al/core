import type { Caller } from "./harness";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  backendPid,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
  settlesWithoutWaiting,
  waitsOn,
  readPgFailure,
} from "./harness";
import {
  readColumn,
  readInteger,
  readRowId,
  readText,
  readRequiredRow,
  readRow,
} from "../../../fixtures/pg-results";
import { readLinkCounts } from "./fixture-counts";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const token = () => randomBytes(32).toString("base64url");
const digest = (t: string) => createHash("sha256").update(t, "utf-8").digest();

const LANE =
  "tenant_guard: request tenant scope is required and must match command tenant";

const STAFF_PROOF =
  "update private.donor_email_provenance set email_source = 'staff' where tenant_id = $1 and donor_id = $2";

const CLAIM_REVISION =
  "(select p.email_revision from private.donor_email_provenance p where p.tenant_id = $1 and p.donor_id = $2)";

async function insertProvenDonor(
  admin: Client,
  donor: string,
  tenant: string,
  name: string,
  mail: string,
) {
  await admin.query(
    "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $2, public.donor_party_for_insert($2, null, $3, $4), $3, $4)",
    [donor, tenant, name, mail],
  );
  await admin.query(STAFF_PROOF, [tenant, donor]);
}

describe.skipIf(!ADMIN_URL)(
  "AL-2678 account claims (plan WP5 lines 1000-1001, rulings W5-R4 and W5-R5, record line 582)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const id = {
      ...fixtureIds(),
      UCL: randomUUID(),
      UOT: randomUUID(),
      UUN: randomUUID(),
      ULK: randomUUID(),
      dCL: randomUUID(),
      dUN: randomUUID(),
      TS: randomUUID(),
      UX: randomUUID(),
      dX: randomUUID(),
      UOP: randomUUID(),
      dOP: randomUUID(),
      UGO: randomUUID(),
      dGO: randomUUID(),
      URV: randomUUID(),
      dRV: randomUUID(),
      mRV: randomUUID(),
      USU: randomUUID(),
      dSU: randomUUID(),
      UQ1: randomUUID(),
      dQ1: randomUUID(),
      UQ2: randomUUID(),
      UQ4: randomUUID(),
      dQ4: randomUUID(),
      pQ4: randomUUID(),
      UQ5: randomUUID(),
      dQ5: randomUUID(),
      UQ6: randomUUID(),
      dQ6: randomUUID(),
      UY: randomUUID(),
      dY: randomUUID(),
    };

    type Key = keyof typeof id;

    const email = (k: Key) => `acc2678-claim-${id[k]}@example.test`;
    const queryAs = asRole(db, id);
    const act = keepAs(db, id);

    const inTenant = (sub: Key, tenant: Key = "TA") => ({
      sub,
      headers: { "x-asym-tenant": id[tenant] },
    });

    const claimant = inTenant("UCL");
    const other = inTenant("UOT");
    const staff = caller(id, "US", "mS", "TA");

    async function login(user: Key, confirmed = true) {
      await db.query(
        `insert into auth.users (id, email, email_confirmed_at) values ($1, $2, ${confirmed ? "now()" : "null"})`,
        [id[user], email(user)],
      );
      await db.query("delete from authz.memberships where user_id = $1", [
        id[user],
      ]);
    }

    async function proveAddress(donor: Key, tenant: Key = "TA") {
      await db.query(STAFF_PROOF, [id[tenant], id[donor]]);
    }

    async function unclaimedDonor(donor: Key, user: Key, tenant: Key = "TA") {
      await db.query(
        "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $2, public.donor_party_for_insert($2, null, 'Claimable', $3), 'Claimable', $3)",
        [id[donor], id[tenant], email(user)],
      );
      await proveAddress(donor, tenant);
    }

    async function plantedClaim(user: Key, donor: Key, tenant: Key = "TA") {
      const t = token();

      const claim = await db.query(
        `insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at, donor_email_at_issue, donor_email_revision_at_issue)
         values ($1, $2, $3, $4, $5, now() + interval '1 hour', $3, ${CLAIM_REVISION}) returning id`,
        [id[tenant], id[donor], email(user), id[user], digest(t)],
      );

      return { claim: readRowId(claim.rows[0]), t };
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        `insert into auth.users (id, email, email_confirmed_at) values
           ($1, $5, now()), ($2, $6, now()), ($3, $7, null), ($4, $8, now())`,
        [
          id.UCL,
          id.UOT,
          id.UUN,
          id.ULK,
          email("UCL"),
          email("UOT"),
          email("UUN"),
          email("dA"),
        ],
      );
      await db.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [[id.UCL, id.UOT, id.UUN, id.ULK]],
      );
      await db.query(
        `insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $3, public.donor_party_for_insert($3, null, 'Claimable', $4), 'Claimable', $4), ($2, $3, public.donor_party_for_insert($3, null, 'Unconfirmed', $5), 'Unconfirmed', $5)`,
        [id.dCL, id.dUN, id.TA, email("UCL").toUpperCase(), email("UUN")],
      );
      await db.query("update public.donors set email = $2 where id = $1", [
        id.dA,
        email("dA"),
      ]);

      for (const donor of ["dCL", "dUN", "dA"] as const) {
        await proveAddress(donor);
      }
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const start = (who: Caller, tenant: Key = "TA") =>
      act(
        "authenticated",
        who,
        `select public.start_account_claim('${id[tenant]}') as r`,
      );

    const redeem = (who: Caller, t: string, tenant: Key = "TA") =>
      act(
        "authenticated",
        who,
        `select public.redeem_account_claim('${id[tenant]}', '${t}') as r`,
      );

    const status = async (who: Caller, tenant: Key = "TA") => {
      const read = await queryAs(
        "authenticated",
        who,
        `select * from public.account_claim_status('${id[tenant]}')`,
      );

      expect(
        read.code,
        `the status read answers without an error (D-16): ${read.message}`,
      ).toBeNull();

      return read;
    };

    const directRead = async (who: Caller) => {
      const read = await queryAs(
        "authenticated",
        who,
        "select * from public.account_claim_requests",
      );

      expect(
        read.code,
        `the direct read answers without an error: ${read.message}`,
      ).toBeNull();

      return read.rows;
    };

    const claimOf = async (user: string, tenant: string = id.TA) =>
      (
        await db.query<{
          id: string;
          status: string;
          token_sha256: Buffer | null;
          token_redeemed_at: Date | null;
          resolved_at: Date | null;
        }>(
          "select * from public.account_claim_requests where tenant_id = $1 and requested_by = $2",
          [tenant, user],
        )
      ).rows;

    const issue = async (claim: string, t: string) => {
      const issued = await db.query(
        "select public.issue_account_claim_token($1, $2) as r",
        [claim, digest(t)],
      );

      await db.query("select set_config('app.current_tenant_id', '', true)");

      return readRow(readColumn(issued.rows[0], "r"));
    };

    const audit = async (action: string, user: string) =>
      (
        await db.query(
          "select coalesce(details->>'reason', details->>'outcome') why from public.audit_logs where tenant_id = $1 and action = $2 and user_id = $3 order by created_at, why",
          [id.TA, action, user],
        )
      ).rows.map((r) => readColumn(r, "why"));

    const linked = async (user: string, tenant: string = id.TA) =>
      readLinkCounts(
        (
          await db.query(
            `select (select count(*) from public.account_links where tenant_id = $1 and user_id = $2) links,
                  (select count(*) from authz.memberships where tenant_id = $1 and user_id = $2 and is_active) memberships`,
            [tenant, user],
          )
        ).rows[0],
      );

    async function inSavepoint(fn: () => Promise<void>) {
      await db.query("savepoint s");

      try {
        await fn();
      } finally {
        await db.query("rollback to savepoint s");
      }
    }

    it("returns only the caller's donor history across organizations without a selected tenant", () =>
      inSavepoint(async () => {
        const history = async (sub: Key) => {
          const answer = await queryAs(
            "authenticated",
            { sub },
            "select public.caller_has_donor_history() as seen",
          );

          expect(answer.code).toBeNull();

          return answer.rows;
        };

        await expect(history("UCL")).resolves.toEqual([{ seen: false }]);
        await db.query(
          "insert into authz.memberships (user_id,tenant_id,role,is_active,revoked_at) values ($1,$2,'donor',false,now())",
          [id.UOT, id.TB],
        );
        await expect(history("UOT")).resolves.toEqual([{ seen: true }]);
        await expect(history("UCL")).resolves.toEqual([{ seen: false }]);
        await db.query(
          "insert into public.account_links (tenant_id,user_id,party_id,linked_via) select tenant_id,$2,party_id,'account_claim' from public.donors where id=$1",
          [id.dCL, id.UCL],
        );
        await expect(history("UCL")).resolves.toEqual([{ seen: true }]);
        await expect(history("UUN")).resolves.toEqual([{ seen: false }]);
      }));

    it("starting a claim answers the same for a match, no match, an unconfirmed email and an already linked donor; only the match opens a claim, and none links or grants anything", async () => {
      const answers = [];

      for (const who of [claimant, other, inTenant("UUN"), inTenant("ULK")]) {
        const result = await start(who);
        expect(result.code, result.message).toBeNull();
        answers.push(result.rows);
      }

      for (const answer of answers) {
        expect(answer).toEqual([{ r: { status: "received" } }]);
      }

      await expect(audit("account_claim_started", id.UCL)).resolves.toEqual([
        "claim_opened",
      ]);
      await expect(audit("account_claim_started", id.UOT)).resolves.toEqual([
        "no_matching_donor",
      ]);
      await expect(audit("account_claim_started", id.UUN)).resolves.toEqual([
        "email_not_confirmed",
      ]);
      await expect(audit("account_claim_started", id.ULK)).resolves.toEqual([
        "donor_already_linked",
      ]);
      const claims = await claimOf(id.UCL);
      expect(claims).toHaveLength(1);
      expect(claims[0]).toMatchObject({
        donor_id: id.dCL,
        status: "pending",
        token_sha256: null,
      });

      for (const user of [id.UOT, id.UUN, id.ULK]) {
        await expect(claimOf(user)).resolves.toEqual([]);
      }

      for (const user of [id.UCL, id.UOT, id.UUN, id.ULK]) {
        await expect(linked(user)).resolves.toEqual({
          links: "0",
          memberships: "0",
        });
      }

      await inSavepoint(async () => {
        expect((await start(claimant)).rows).toEqual([
          { r: { status: "received" } },
        ]);
        expect(
          (await claimOf(id.UCL))
            .map(
              (c) =>
                `${c.id === readRowId(claims[0]) ? "first" : "new"} ${c.status}`,
            )
            .sort(),
        ).toEqual(["first expired", "new pending"]);
      });
      await expect(claimOf(id.UCL)).resolves.toHaveLength(1);
    });

    it("a matching email with no proof is refused: no token, a guessed token or another claim's token links nothing", async () => {
      for (const t of [token(), "", "x"]) {
        expect((await redeem(claimant, t)).rows).toEqual([
          { r: { status: "refused" } },
        ]);
      }

      await expect(linked(id.UCL)).resolves.toEqual({
        links: "0",
        memberships: "0",
      });
    });

    it("the issued token is stored as its 32-byte SHA-256 only and lives one hour, the longest a claim's link may live (24 hours before WP5 claim B)", async () => {
      const claim = readRequiredRow((await claimOf(id.UCL))[0]);
      const t = token();
      await db.query("savepoint s");

      try {
        const issued = await issue(claim.id, t);
        expect(issued).toMatchObject({
          issued: true,
          claim_id: claim.id,
          email: email("UCL").toUpperCase(),
        });

        const row = readRow(
          (
            await db.query(
              `select token_sha256, octet_length(token_sha256) len, round(extract(epoch from token_expires_at - now()) / 3600) hours, donor_email_at_issue,
                    to_jsonb(c)::text as whole from public.account_claim_requests c where id = $1`,
              [claim.id],
            )
          ).rows[0],
        );

        if (!Buffer.isBuffer(row.token_sha256)) {
          throw new TypeError("Expected a claim token digest");
        }

        expect(Buffer.from(row.token_sha256)).toEqual(digest(t));
        expect([row.len, row.hours, row.donor_email_at_issue]).toEqual([
          32,
          "1",
          email("UCL"),
        ]);
        expect(row.whole).not.toContain(t);
        expect(
          (await db.query("select private.account_claim_token_lifetime() l"))
            .rows,
        ).toEqual([{ l: { hours: 1 } }]);
        await expect(
          issue(claim.id, token()),
          "one token per claim",
        ).resolves.toMatchObject({
          issued: false,
        });
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("a claim link is refused, with one answer, for another person, after it expires, after the contact changed, and after it was used; the audit log holds each reason", async () => {
      const claim = readRequiredRow((await claimOf(id.UCL))[0]);
      const t = token();
      await issue(claim.id, t);
      const refused = [{ r: { status: "refused" } }];
      expect((await redeem(other, t)).rows).toEqual(refused);
      await db.query("savepoint s");
      await db.query(
        "update public.account_claim_requests set token_expires_at = now() - interval '1 second' where id = $1",
        [claim.id],
      );
      expect((await redeem(claimant, t)).rows).toEqual(refused);
      await expect(audit("account_claim_refused", id.UCL)).resolves.toContain(
        "expired",
      );
      await db.query("rollback to savepoint s");
      await db.query("savepoint s");
      await db.query(
        "update public.donors set email = 'changed-' || email where id = $1",
        [id.dCL],
      );
      expect((await redeem(claimant, t)).rows).toEqual(refused);
      await expect(audit("account_claim_refused", id.UCL)).resolves.toContain(
        "contact_changed",
      );
      await db.query("rollback to savepoint s");
      expect((await redeem(claimant, t)).rows).toEqual([
        { r: { status: "linked" } },
      ]);
      expect((await redeem(claimant, t)).rows).toEqual(refused);
      await expect(audit("account_claim_refused", id.UOT)).resolves.toEqual([
        "wrong_user",
      ]);
      await expect(audit("account_claim_refused", id.UCL)).resolves.toEqual(
        expect.arrayContaining(["unknown_token", "already_redeemed"]),
      );

      const link = await db.query(
        "select al.linked_via, al.party_id = d.party_id same_party, d.profile_id from public.account_links al join public.donors d on d.id = $3 where al.tenant_id = $1 and al.user_id = $2",
        [id.TA, id.UCL, id.dCL],
      );

      expect(link.rows).toEqual([
        { linked_via: "account_claim", same_party: true, profile_id: null },
      ]);
      await expect(linked(id.UCL)).resolves.toEqual({
        links: "1",
        memberships: "1",
      });
      const after = readRequiredRow((await claimOf(id.UCL))[0]);
      expect(after.status).toBe("verified");
      expect(after.token_redeemed_at).not.toBeNull();
    });

    it("the claimant sees a request only after proving the address: one verified row of their own, with status and three dates; the direct read returns nothing to them and tenant staff still read the table", async () => {
      const policies = await db.query(
        "select policyname from pg_policies where schemaname = 'public' and tablename = 'account_claim_requests' and 'authenticated' = any(roles) order by 1",
      );

      expect(policies.rows).toEqual([
        { policyname: "account_claim_requests_staff_select" },
      ]);
      expect(
        (
          await db.query(
            "select has_table_privilege('authenticated', 'public.account_claim_requests', 'SELECT') s",
          )
        ).rows,
      ).toEqual([{ s: true }]);
      await expect(directRead(claimant)).resolves.toEqual([]);
      const own = await status(claimant);
      expect(own.code, own.message).toBeNull();
      expect(own.rows).toHaveLength(1);
      expect(readColumn(own.rows[0], "status")).toBe("verified");
      expect(Object.keys(readRequiredRow(own.rows[0])).sort()).toEqual([
        "created_at",
        "resolved_at",
        "status",
        "updated_at",
      ]);
      expect((await status(other)).rows).toEqual([]);
      expect(
        (
          await queryAs(
            "authenticated",
            staff,
            "select requested_by from public.account_claim_requests",
          )
        ).rows.map((r) => r.requested_by),
      ).toContain(id.UCL);
    });

    it("the claim commands are open to signed-in users and the token step to the service key only", async () => {
      const grants = await db.query(`select p.oid::regprocedure::text f,
          has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
          has_function_privilege('service_role', p.oid, 'EXECUTE') service,
          has_function_privilege('anon', p.oid, 'EXECUTE') anon
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where (n.nspname, p.proname) in (('public', 'start_account_claim'), ('public', 'redeem_account_claim'), ('public', 'issue_account_claim_token'), ('public', 'account_claim_status'))
       order by 1`);

      expect(grants.rows).toEqual([
        {
          f: "account_claim_status(uuid)",
          auth: true,
          service: false,
          anon: false,
        },
        {
          f: "issue_account_claim_token(uuid,bytea)",
          auth: false,
          service: true,
          anon: false,
        },
        {
          f: "redeem_account_claim(uuid,text)",
          auth: true,
          service: false,
          anon: false,
        },
        {
          f: "start_account_claim(uuid)",
          auth: true,
          service: false,
          anon: false,
        },
      ]);
    });

    it("each claim entry binds the organization it names to the request (finding B3): start and redeem refuse a missing, blank, spaces-only, malformed or other organization's header (42501, the lane's message), and the status read returns no rows", async () => {
      for (const headers of [
        undefined,
        { "x-asym-tenant": "" },
        { "x-asym-tenant": "   " },
        { "x-asym-tenant": "not-a-uuid" },
        { "x-asym-tenant": id.TB },
      ]) {
        const who = headers ? { sub: "UCL", headers } : { sub: "UCL" };

        for (const call of [() => start(who), () => redeem(who, token())]) {
          const refused = await call();
          expect(refused.code, JSON.stringify(headers)).toBe("42501");
          expect(refused.message).toContain(LANE);
        }

        const read = await status(who);
        expect(read.code, read.message).toBeNull();
        expect(read.rows, JSON.stringify(headers)).toEqual([]);
      }
    });

    it("a platform operator is never linked or given a membership by a claim, and a soft-deleted login has no confirmed address and cannot redeem (finding B5)", () =>
      inSavepoint(async () => {
        await login("UOP");
        await login("UGO");
        await db.query(
          "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acc2678', 'fixture operator')",
          [id.UOP],
        );
        await unclaimedDonor("dOP", "UOP");
        await unclaimedDonor("dGO", "UGO");
        await db.query(
          "alter table auth.users add column if not exists deleted_at timestamptz",
        );
        await db.query(
          "update auth.users set deleted_at = now() where id = $1",
          [id.UGO],
        );

        for (const user of ["UOP", "UGO"] as const) {
          expect((await start(inTenant(user))).rows).toEqual([
            { r: { status: "received" } },
          ]);
        }

        await expect(claimOf(id.UOP)).resolves.toEqual([]);
        await expect(claimOf(id.UGO)).resolves.toEqual([]);
        await expect(audit("account_claim_started", id.UOP)).resolves.toEqual([
          "platform_operator",
        ]);
        await expect(audit("account_claim_started", id.UGO)).resolves.toEqual([
          "email_not_confirmed",
        ]);
        const operatorClaim = await plantedClaim("UOP", "dOP");
        const goneClaim = await plantedClaim("UGO", "dGO");
        expect((await redeem(inTenant("UOP"), operatorClaim.t)).rows).toEqual([
          { r: { status: "refused" } },
        ]);
        expect((await redeem(inTenant("UGO"), goneClaim.t)).rows).toEqual([
          { r: { status: "refused" } },
        ]);
        await expect(audit("account_claim_refused", id.UOP)).resolves.toEqual([
          "platform_operator",
        ]);
        await expect(audit("account_claim_refused", id.UGO)).resolves.toEqual([
          "login_not_confirmed",
        ]);

        for (const user of [id.UOP, id.UGO]) {
          await expect(linked(user)).resolves.toEqual({
            links: "0",
            memberships: "0",
          });
        }
      }));

    it("a start, a token step, a redemption and a status read that name organization B for a claim of A change nothing in either; the claim then redeems in A (finding B6)", () =>
      inSavepoint(async () => {
        await login("UX");
        await unclaimedDonor("dX", "UX");
        const inA = inTenant("UX");
        const inB = inTenant("UX", "TB");
        expect((await start(inA)).rows).toEqual([
          { r: { status: "received" } },
        ]);
        const claim = readRequiredRow((await claimOf(id.UX))[0]);
        expect((await start(inB, "TB")).rows).toEqual([
          { r: { status: "received" } },
        ]);
        await expect(claimOf(id.UX, id.TB)).resolves.toEqual([]);
        await expect(claimOf(id.UX)).resolves.toHaveLength(1);
        const t = token();

        const crossIssue = await db.query(
          "select tenant_guard.issue_account_claim_token($1, $2, $3) as r",
          [id.TB, claim.id, digest(t)],
        );

        expect(readColumn(crossIssue.rows[0], "r")).toMatchObject({
          issued: false,
        });
        await db.query("select set_config('app.current_tenant_id', '', true)");
        expect(
          readRequiredRow((await claimOf(id.UX))[0]).token_sha256,
        ).toBeNull();
        await expect(issue(claim.id, t)).resolves.toMatchObject({
          issued: true,
        });
        expect((await redeem(inB, t, "TB")).rows).toEqual([
          { r: { status: "refused" } },
        ]);
        await expect(linked(id.UX, id.TB)).resolves.toEqual({
          links: "0",
          memberships: "0",
        });
        await expect(linked(id.UX)).resolves.toEqual({
          links: "0",
          memberships: "0",
        });
        expect((await claimOf(id.UX))[0]).toMatchObject({
          status: "pending",
          token_redeemed_at: null,
        });
        expect((await redeem(inA, t)).rows).toEqual([
          { r: { status: "linked" } },
        ]);
        expect((await status(inB, "TB")).rows).toEqual([]);
        expect((await status(inA)).rows.map((r) => r.status)).toEqual([
          "verified",
        ]);
      }));

    it("a suspended organization opens no claim and redeems none, though the same start opens one once the organization is active again (finding B6, confirmation half B: the start is checked with no claim planted)", () =>
      inSavepoint(async () => {
        await login("USU");
        await unclaimedDonor("dSU", "USU");
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [id.TA],
        );
        expect((await start(inTenant("USU"))).rows).toEqual([
          { r: { status: "received" } },
        ]);
        await expect(claimOf(id.USU)).resolves.toEqual([]);
        await db.query("savepoint active_again");
        await db.query(
          "update public.tenants set status = 'active' where id = $1",
          [id.TA],
        );
        expect((await start(inTenant("USU"))).rows).toEqual([
          { r: { status: "received" } },
        ]);
        await expect(
          claimOf(id.USU),
          "the same start, active",
        ).resolves.toHaveLength(1);
        await db.query("rollback to savepoint active_again");
        await expect(claimOf(id.USU)).resolves.toEqual([]);
        const planted = await plantedClaim("USU", "dSU");
        expect((await redeem(inTenant("USU"), planted.t)).rows).toEqual([
          { r: { status: "refused" } },
        ]);
        await expect(linked(id.USU)).resolves.toEqual({
          links: "0",
          memberships: "0",
        });
        expect(
          readRequiredRow((await claimOf(id.USU))[0]).token_redeemed_at,
        ).toBeNull();
      }));

    it("a redemption revives the claimant's revoked donor membership in that organization instead of adding a second (finding B6)", () =>
      inSavepoint(async () => {
        await login("URV");
        await unclaimedDonor("dRV", "URV");
        await db.query(
          "insert into authz.memberships (id, user_id, tenant_id, role, is_active) values ($1, $2, $3, 'donor', false)",
          [id.mRV, id.URV, id.TA],
        );
        const planted = await plantedClaim("URV", "dRV");
        expect((await redeem(inTenant("URV"), planted.t)).rows).toEqual([
          { r: { status: "linked" } },
        ]);
        expect(
          (
            await db.query(
              "select id, is_active, revoked_at from authz.memberships where tenant_id = $1 and user_id = $2",
              [id.TA, id.URV],
            )
          ).rows,
        ).toEqual([{ id: id.mRV, is_active: true, revoked_at: null }]);
      }));

    it("a token needs the donor's address at issue; the token step refuses a claim whose requester is gone or already linked; the claim table has an index on id; the command role updates only a claim's state columns; private.tenant_is_active is gone (findings B7, B8, B9)", () =>
      inSavepoint(async () => {
        await login("UY");
        await unclaimedDonor("dY", "UY");
        await db.query("savepoint no_address");

        const noAddress = await db
          .query(
            `insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at)
             values ($1, $2, $3, $4, $5, now() + interval '1 hour')`,
            [id.TA, id.dY, email("UY"), id.UY, digest(token())],
          )
          .then(() => null)
          .catch((error: unknown) => {
            const { code, message } = readPgFailure(error);

            return `${code} ${message}`;
          });

        await db.query("rollback to savepoint no_address");
        expect(noAddress).toBe(
          '23514 new row for relation "account_claim_requests" violates check constraint "account_claim_requests_token_pair_check"',
        );

        const gone = await db.query(
          "insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by) values ($1, $2, $3, null) returning id",
          [id.TA, id.dY, email("UY")],
        );

        await expect(
          issue(readRowId(gone.rows[0]), token()),
        ).resolves.toMatchObject({
          issued: false,
        });

        const linkedRequester = await db.query(
          "insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by) values ($1, $2, $3, $4) returning id",
          [id.TA, id.dY, email("UY"), id.UDA],
        );

        await expect(
          issue(readRowId(linkedRequester.rows[0]), token()),
        ).resolves.toMatchObject({
          issued: false,
        });

        const catalog = await db.query(
          `select exists (select 1 from pg_index i where i.indrelid = 'public.account_claim_requests'::regclass
                    and pg_get_indexdef(i.indexrelid) ~ '\\(id\\)$') id_index,
                  has_column_privilege('tenant_guard', 'public.account_claim_requests', 'status', 'UPDATE') status_update,
                  has_column_privilege('tenant_guard', 'public.account_claim_requests', 'requested_by', 'UPDATE') requester_update,
                  has_column_privilege('tenant_guard', 'public.account_claim_requests', 'donor_id', 'UPDATE') donor_update,
                  to_regprocedure('private.tenant_is_active(uuid)') is null helper_gone`,
        );

        expect(catalog.rows).toEqual([
          {
            id_index: true,
            status_update: true,
            requester_update: false,
            donor_update: false,
            helper_gone: true,
          },
        ]);
      }));

    it("starting a claim tells nothing (ruling on finding B4): for a match and each unmatched outcome, start answers the same, the status read is empty straight after the start and after the token step, a direct read returns nothing and a random token is refused; an unredeemed row stays hidden whatever its status, and a redemption shows exactly one verified row", () =>
      inSavepoint(async () => {
        await login("UQ1");
        await unclaimedDonor("dQ1", "UQ1");
        await login("UQ2");
        await login("UQ4");
        await unclaimedDonor("dQ4", "UQ4");
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Linked caller')",
          [id.pQ4, id.TA],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, id.UQ4, id.pQ4],
        );
        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1::uuid, 'acc2678 suspended', 'acc2678-s-' || $1::text, 'suspended')",
          [id.TS],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'S', 'US', 'usd', 'S')",
          [id.TS],
        );
        await login("UQ5");
        await unclaimedDonor("dQ5", "UQ5", "TS");
        await login("UQ6");
        await unclaimedDonor("dQ6", "UQ6");
        expect((await start(inTenant("UQ6"))).rows).toEqual([
          { r: { status: "received" } },
        ]);

        const cases: [string, Key, Key][] = [
          ["matched", "UQ1", "TA"],
          ["no donor", "UQ2", "TA"],
          ["donor already linked", "ULK", "TA"],
          ["caller already linked", "UQ4", "TA"],
          ["address unconfirmed", "UUN", "TA"],
          ["inactive organization", "UQ5", "TS"],
          ["claim already open", "UQ6", "TA"],
        ];

        for (const [label, user, tenant] of cases) {
          const who = inTenant(user, tenant);
          const started = await start(who, tenant);
          expect(started.code, `${label}: ${started.message}`).toBeNull();
          expect(started.rows, label).toEqual([{ r: { status: "received" } }]);
          expect((await status(who, tenant)).rows, label).toEqual([]);

          for (const claim of await claimOf(id[user], id[tenant])) {
            if (claim.token_sha256 === null) {
              await issue(claim.id, token());
            }
          }

          expect((await status(who, tenant)).rows, label).toEqual([]);
          await expect(directRead(who), label).resolves.toEqual([]);
          expect((await redeem(who, token(), tenant)).rows, label).toEqual([
            { r: { status: "refused" } },
          ]);
        }

        await expect(audit("account_claim_started", id.UQ6)).resolves.toEqual([
          "claim_opened",
          "claim_opened",
        ]);
        expect(
          (await claimOf(id.UQ6)).map((c) => c.status).sort(),
          "claim already open: the older claim is closed, the newer one open",
        ).toEqual(["expired", "pending"]);
        await expect(
          claimOf(id.UQ5, id.TS),
          "inactive organization: no claim",
        ).resolves.toEqual([]);
        await expect(
          claimOf(id.UQ1),
          "matched: one claim",
        ).resolves.toHaveLength(1);

        for (const user of ["UQ2", "ULK", "UQ4", "UUN"] as const) {
          await expect(claimOf(id[user]), `${user}: no claim`).resolves.toEqual(
            [],
          );
        }

        const matched = readRequiredRow((await claimOf(id.UQ1))[0]);

        for (const hidden of ["expired", "denied", "approved"]) {
          await db.query(
            "update public.account_claim_requests set status = $2 where id = $1",
            [matched.id, hidden],
          );
          expect((await status(inTenant("UQ1"))).rows, hidden).toEqual([]);
        }

        const t = token();
        await db.query(
          "update public.account_claim_requests set status = 'pending', token_sha256 = $2 where id = $1",
          [matched.id, digest(t)],
        );
        expect((await redeem(inTenant("UQ1"), t)).rows).toEqual([
          { r: { status: "linked" } },
        ]);
        expect(
          (await status(inTenant("UQ1"))).rows.map((r) => r.status),
        ).toEqual(["verified"]);
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 claim redemption under concurrency (W5-R5, finding B2)",
  () => {
    async function race(
      plant: (
        admin: Client,
        tenant: string,
      ) => Promise<{
        calls: [[string, string], [string, string]];
        check: (admin: Client) => Promise<void>;
      }>,
    ) {
      const admin = new Client({ connectionString: ADMIN_URL });
      const first = new Client({ connectionString: ADMIN_URL });
      const second = new Client({ connectionString: ADMIN_URL });
      const tenant = randomUUID();
      const users: string[] = [];
      await admin.connect();

      try {
        await admin.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2678 claim race', 'acc2678-claim-' || $1::text)",
          [tenant],
        );
        const { calls, check } = await plant(admin, tenant);

        for (const [user] of calls) {
          if (!users.includes(user)) {
            users.push(user);
          }
        }

        await first.connect();
        await second.connect();

        const prepare = (c: Client, user: string) =>
          c.query(
            `begin; set local role authenticated;
           select set_config('request.jwt.claims', '${JSON.stringify({ sub: user, role: "authenticated" })}', true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', '${JSON.stringify({ "x-asym-tenant": tenant })}', true);`,
          );

        const redeemOn = async (c: Client, t: string) => {
          let result;

          try {
            result = await c.query(
              "select public.redeem_account_claim($1, $2) as r",
              [tenant, t],
            );
          } catch (error) {
            return { error: readPgFailure(error).code };
          }

          return readRow(readColumn(result.rows[0], "r"));
        };

        const firstPid = await backendPid(first);
        const secondPid = await backendPid(second);
        await prepare(first, calls[0][0]);
        await prepare(second, calls[1][0]);
        const one = await redeemOn(first, calls[0][1]);
        const two = redeemOn(second, calls[1][1]);
        await waitsOn(admin, secondPid, firstPid);
        await first.query("commit");
        const answers = [one, await two];
        await second.query("commit").catch(() => second.query("rollback"));
        expect(
          answers
            .map((a) =>
              readText(("status" in a ? a.status : undefined) ?? a.error),
            )
            .sort(),
        ).toEqual(["linked", "refused"]);
        await check(admin);
      } finally {
        await first.end().catch(() => undefined);
        await second.end().catch(() => undefined);
        await admin.query(
          "delete from public.audit_logs where tenant_id = $1",
          [tenant],
        );
        await admin.query(
          "delete from public.account_links where tenant_id = $1",
          [tenant],
        );
        await admin.query(
          "delete from public.account_claim_requests where tenant_id = $1",
          [tenant],
        );
        await admin.query(
          "delete from authz.memberships where tenant_id = $1 or user_id = any($2::uuid[])",
          [tenant, users],
        );
        await admin.query(
          "delete from public.donor_merge_candidates where tenant_id = $1",
          [tenant],
        );
        await admin.query("delete from public.donors where tenant_id = $1", [
          tenant,
        ]);
        await admin.query("delete from public.parties where tenant_id = $1", [
          tenant,
        ]);
        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
        await admin.query("delete from public.tenants where id = $1", [tenant]);
        await admin.end();
      }
    }

    async function claimFor(
      admin: Client,
      tenant: string,
      user: string,
      donor: string,
      mail: string,
    ) {
      const t = token();
      await admin.query(
        `insert into public.account_claim_requests (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at, donor_email_at_issue, donor_email_revision_at_issue)
         values ($1, $2, $3, $4, $5, now() + interval '1 hour', $3, ${CLAIM_REVISION})`,
        [tenant, donor, mail, user, digest(t)],
      );

      return t;
    }

    async function newUser(admin: Client, mail: string) {
      const user = randomUUID();
      await admin.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [user, mail],
      );
      await admin.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);

      return user;
    }

    it("two simultaneous redemptions of one valid token: exactly one wins, one link, one redeemed time", () =>
      race(async (admin, tenant) => {
        const mail = `acc2678-race-${randomUUID()}@example.test`;
        const user = await newUser(admin, mail);
        const donor = randomUUID();
        await insertProvenDonor(admin, donor, tenant, "Race", mail);
        const t = await claimFor(admin, tenant, user, donor, mail);

        return {
          calls: [
            [user, t],
            [user, t],
          ],
          check: async (a) => {
            const state = await a.query(
              `select (select count(*) from public.account_links where tenant_id = $1) links,
                    (select count(*) from public.account_claim_requests where tenant_id = $1 and token_redeemed_at is not null) redeemed`,
              [tenant],
            );

            expect(state.rows).toEqual([{ links: "1", redeemed: "1" }]);
          },
        };
      }));

    it("two logins with two valid tokens on one donor at once: exactly one link and one donor membership, the other refused", () =>
      race(async (admin, tenant) => {
        const mail = `acc2678-race-donor-${randomUUID()}@example.test`;
        const one = await newUser(admin, mail);
        const two = await newUser(admin, mail.toUpperCase());
        const donor = randomUUID();
        await insertProvenDonor(admin, donor, tenant, "Race", mail);
        const t1 = await claimFor(admin, tenant, one, donor, mail);
        const t2 = await claimFor(admin, tenant, two, donor, mail);

        return {
          calls: [
            [one, t1],
            [two, t2],
          ],
          check: async (a) => {
            const state = await a.query(
              `select (select count(*) from public.account_links al join public.donors d on d.party_id = al.party_id where d.id = $2) links,
                    (select count(*) from authz.memberships where tenant_id = $1 and role = 'donor' and is_active and user_id = any($3::uuid[])) memberships`,
              [tenant, donor, [one, two]],
            );

            expect(state.rows).toEqual([{ links: "1", memberships: "1" }]);
          },
        };
      }));

    it("one login redeeming two tokens at once: one served, one refused, never 23505 (WP5 claim A: an organization holds one donor per address, so the login's second token is a claim on its former address, refused for the address it left before any pair is offered to staff)", () =>
      race(async (admin, tenant) => {
        const own = `acc2678-race-same-${randomUUID()}@example.test`;
        const user = await newUser(admin, own);

        const mails = [
          own,
          `acc2678-race-left-${randomUUID()}@example.test`,
        ] as const;

        const donors = [randomUUID(), randomUUID()] as const;

        for (const i of [0, 1] as const) {
          await insertProvenDonor(admin, donors[i], tenant, "Race", mails[i]);
        }

        const t1 = await claimFor(admin, tenant, user, donors[0], mails[0]);
        const t2 = await claimFor(admin, tenant, user, donors[1], mails[1]);

        return {
          calls: [
            [user, t1],
            [user, t2],
          ],
          check: async (a) => {
            const state = await a.query(
              `select (select count(*) from public.account_links where tenant_id = $1 and user_id = $2) links,
                    (select count(*) from authz.memberships where tenant_id = $1 and user_id = $2 and is_active) memberships`,
              [tenant, user],
            );

            expect(state.rows).toEqual([{ links: "1", memberships: "1" }]);
            expect(
              (
                await a.query(
                  "select al.party_id = d.party_id same from public.account_links al join public.donors d on d.id = $3 where al.tenant_id = $1 and al.user_id = $2",
                  [tenant, user, donors[0]],
                )
              ).rows,
              "the link is the login's own address's donor",
            ).toEqual([{ same: true }]);
            expect(
              (
                await a.query(
                  "select details->>'reason' reason from public.audit_logs where tenant_id = $1 and user_id = $2 and action = 'account_claim_refused'",
                  [tenant, user],
                )
              ).rows,
            ).toEqual([{ reason: "login_email_changed" }]);
            expect(
              readInteger(
                readColumn(
                  (
                    await a.query(
                      "select count(*)::int n from public.donor_merge_candidates where tenant_id = $1",
                      [tenant],
                    )
                  ).rows[0],
                  "n",
                ),
              ),
            ).toBe(0);
          },
        };
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 a matched claim start never waits on another caller (ruling D-16; confirmation half B, new problem 2)",
  () => {
    type Fixture = { admin: Client; tenant: string; user: string };

    async function withMatchedDonor(
      fn: (f: Fixture & { party: string }) => Promise<void>,
    ) {
      const admin = new Client({ connectionString: ADMIN_URL });
      const tenant = randomUUID();
      const user = randomUUID();
      const donor = randomUUID();
      const mail = `acc2678-start-${randomUUID()}@example.test`;
      await admin.connect();

      try {
        await admin.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2678 start race', 'acc2678-start-' || $1::text)",
          [tenant],
        );
        await admin.query(
          "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
          [user, mail],
        );
        await admin.query("delete from authz.memberships where user_id = $1", [
          user,
        ]);
        await insertProvenDonor(admin, donor, tenant, "Start race", mail);

        const party = readText(
          readColumn(
            (
              await admin.query(
                "select party_id from public.donors where id = $1",
                [donor],
              )
            ).rows[0],
            "party_id",
          ),
        );

        expect(party).toBeTruthy();
        await fn({ admin, tenant, user, party });
      } finally {
        await admin.query(
          "delete from public.audit_logs where tenant_id = $1",
          [tenant],
        );
        await admin.query(
          "delete from public.account_claim_requests where tenant_id = $1",
          [tenant],
        );
        await admin.query(
          "delete from authz.memberships where tenant_id = $1 or user_id = $2",
          [tenant, user],
        );
        await admin.query("delete from public.donors where tenant_id = $1", [
          tenant,
        ]);
        await admin.query("delete from public.parties where tenant_id = $1", [
          tenant,
        ]);
        await admin.query("delete from auth.users where id = $1", [user]);
        await admin.query("delete from public.tenants where id = $1", [tenant]);
        await admin.end();
      }
    }

    async function startOn(c: Client, user: string, tenant: string) {
      try {
        await c.query(
          `begin; set local role authenticated;
           select set_config('request.jwt.claims', '${JSON.stringify({ sub: user, role: "authenticated" })}', true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', '${JSON.stringify({ "x-asym-tenant": tenant })}', true);`,
        );

        const r = await c.query("select public.start_account_claim($1) as r", [
          tenant,
        ]);

        await c.query("commit");

        return readRow(readColumn(r.rows[0], "r"));
      } catch (error) {
        await c.query("rollback").catch(() => undefined);

        return { error: readPgFailure(error).code ?? "?" };
      } finally {
        await c.end().catch(() => undefined);
      }
    }

    async function startCaller(user: string, tenant: string) {
      const c = new Client({ connectionString: ADMIN_URL });
      await c.connect();
      const pid = await backendPid(c);

      return { pid, call: () => startOn(c, user, tenant) };
    }

    const outcomes = async (admin: Client, tenant: string, user: string) =>
      (
        await admin.query(
          "select details->>'outcome' o from public.audit_logs where tenant_id = $1 and user_id = $2 and action = 'account_claim_started' order by o",
          [tenant, user],
        )
      ).rows.map((r) => readColumn(r, "o"));

    const openClaims = async (admin: Client, tenant: string) =>
      readInteger(
        readColumn(
          (
            await admin.query(
              "select count(*)::int n from public.account_claim_requests where tenant_id = $1 and status = 'pending'",
              [tenant],
            )
          ).rows[0],
          "n",
        ),
      );

    it.each(["party", "membership"])(
      "while another transaction holds the %s row, a matched start answers received at once, opens no claim and records claim_already_open",
      (lock) =>
        withMatchedDonor(async ({ admin, tenant, user, party }) => {
          if (lock === "membership") {
            await admin.query(
              "insert into authz.memberships (tenant_id,user_id,role) values ($1,$2,'donor')",
              [tenant, user],
            );
          }

          const holder = new Client({ connectionString: ADMIN_URL });
          await holder.connect();
          let pending: Promise<unknown> | undefined;
          let answer: unknown;

          try {
            const holderPid = await backendPid(holder);
            await holder.query("begin");

            const locked =
              lock === "membership"
                ? await holder.query(
                    "select 1 from authz.memberships where tenant_id = $1 and user_id = $2 for update",
                    [tenant, user],
                  )
                : await holder.query(
                    "select 1 from public.parties where id = $1 for update",
                    [party],
                  );

            expect(locked.rowCount).toBe(1);
            const starter = await startCaller(user, tenant);
            const call = starter.call();
            pending = call;
            answer = await settlesWithoutWaiting(
              admin,
              call,
              starter.pid,
              holderPid,
            );
          } finally {
            await holder.query("rollback").catch(() => undefined);
            await holder.end().catch(() => undefined);
            await pending?.catch(() => undefined);
          }

          expect(answer).toEqual({ status: "received" });
          await expect(openClaims(admin, tenant)).resolves.toBe(0);
          await expect(outcomes(admin, tenant, user)).resolves.toEqual([
            "claim_already_open",
          ]);
        }),
    );

    it("while the donor-party writer is held, start returns received without opening a claim", () =>
      withMatchedDonor(async ({ admin, tenant, user }) => {
        const holder = new Client({ connectionString: ADMIN_URL });
        await holder.connect();
        let pending: Promise<unknown> | undefined;

        try {
          await holder.query("begin");
          await holder.query(
            "select pg_advisory_xact_lock(hashtext('donor_party_writer'), hashtext($1::text || ':' || $2::text))",
            [tenant, user],
          );
          const starter = await startCaller(user, tenant);
          pending = starter.call();
          await expect(
            settlesWithoutWaiting(
              admin,
              pending,
              starter.pid,
              await backendPid(holder),
            ),
          ).resolves.toEqual({ status: "received" });
          await expect(openClaims(admin, tenant)).resolves.toBe(0);
          await expect(outcomes(admin, tenant, user)).resolves.toEqual([
            "claim_already_open",
          ]);
        } finally {
          await holder.query("rollback").catch(() => undefined);
          await holder.end();
          await pending?.catch(() => undefined);
        }
      }));

    it("(Note 4) while the token step holds the login's open claim, a new start answers received at once, records claim_already_open and leaves that claim open (at the base the start waited on the claim's row)", () =>
      withMatchedDonor(async ({ admin, tenant, user }) => {
        await expect((await startCaller(user, tenant)).call()).resolves.toEqual(
          {
            status: "received",
          },
        );

        const [open] = (
          await admin.query<{ id: string }>(
            "select id from public.account_claim_requests where tenant_id = $1 and requested_by = $2 and status = 'pending'",
            [tenant, user],
          )
        ).rows;

        expect(open).toBeTruthy();
        const holder = new Client({ connectionString: ADMIN_URL });
        await holder.connect();
        let pending: Promise<unknown> | undefined;
        let answer: unknown;

        try {
          const holderPid = await backendPid(holder);
          await holder.query("begin");
          await holder.query(
            "select 1 from public.account_claim_requests where id = $1 for update",
            [readRowId(open)],
          );
          const starter = await startCaller(user, tenant);
          const call = starter.call();
          pending = call;
          answer = await settlesWithoutWaiting(
            admin,
            call,
            starter.pid,
            holderPid,
          );
        } finally {
          await holder.query("rollback").catch(() => undefined);
          await holder.end().catch(() => undefined);
          await pending?.catch(() => undefined);
        }

        expect(answer).toEqual({ status: "received" });
        expect(
          (
            await admin.query(
              "select id, status from public.account_claim_requests where tenant_id = $1",
              [tenant],
            )
          ).rows,
        ).toEqual([{ id: readRowId(open), status: "pending" }]);
        await expect(outcomes(admin, tenant, user)).resolves.toEqual([
          "claim_already_open",
          "claim_opened",
        ]);
      }));

    it("a burst of six concurrent matched starts by one login: every answer is received, none waits on another, and exactly one claim is left open (WP5 claim A: a start that meets another of the login's starts under way records claim_already_open, and one that follows a finished start supersedes its claim)", () =>
      withMatchedDonor(async ({ admin, tenant, user }) => {
        const starters = await Promise.all(
          Array.from({ length: 6 }, () => startCaller(user, tenant)),
        );

        const pids = starters.map((s) => s.pid);
        let settled = 0;

        const calls = starters.map((s) =>
          s.call().finally(() => {
            settled += 1;
          }),
        );

        const end = Date.now() + 10_000;

        while (settled < calls.length) {
          const waiting = await admin.query(
            "select count(*)::int as n from unnest($1::int[]) as w (pid) where pg_catalog.pg_blocking_pids(w.pid) && $1::int[]",
            [pids],
          );

          expect(
            readInteger(readColumn(waiting.rows[0], "n")),
            "no start waits on another",
          ).toBe(0);
          expect(Date.now(), "the burst settles").toBeLessThan(end);
          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        }

        const answers = await Promise.all(calls);
        expect(answers).toEqual(
          Array.from({ length: 6 }, () => ({ status: "received" })),
        );
        await expect(openClaims(admin, tenant)).resolves.toBe(1);
        const seen = await outcomes(admin, tenant, user);
        const opened = seen.filter((o) => o === "claim_opened").length;
        expect(opened).toBeGreaterThanOrEqual(1);
        expect(seen).toEqual([
          ...Array.from({ length: 6 - opened }, () => "claim_already_open"),
          ...Array.from({ length: opened }, () => "claim_opened"),
        ]);
        expect(
          readInteger(
            readColumn(
              (
                await admin.query(
                  "select count(*)::int n from public.account_claim_requests where tenant_id = $1 and status = 'expired' and resolved_at is not null",
                  [tenant],
                )
              ).rows[0],
              "n",
            ),
          ),
          "each later opening superseded the one before it",
        ).toBe(opened - 1);
      }));
  },
);
