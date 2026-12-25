import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  keepAs,
  waitsOn,
  waitsOrSettles,
  readPgFailure,
} from "./harness";
import {
  answer,
  committedWorld,
  giver,
  inTx,
  pidOf,
  settledDonor,
  step,
  stepIn,
  stepRequest,
  uniqueEmail,
  world,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import type {
  Giver,
  World,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import { removeRest2aTenants } from "../issue-2681/wp8a-rest2a-harness";
import { fixtureSessionId } from "../shared/provider-session";
import {
  readColumn,
  readRow,
  readRowId,
  readText,
  readRequiredRow,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const token = () => randomBytes(32).toString("base64url");
const digest = (t: string) => createHash("sha256").update(t, "utf-8").digest();
const RECEIVED = [{ r: { status: "received" } }];
const REFUSED = [{ r: { status: "refused" } }];
const LINKED = [{ r: { status: "linked" } }];
const PROVENANCE = "private.donor_email_provenance";

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 claim A: where a donor's address came from, and a claim that links a login only to a record that is its own",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Record<string, string> = {};
    const key = (k: string) => (id[k] ??= randomUUID());
    const act = keepAs(db, id);
    const mail = (k: string) => `claim-proof-${key(k)}@example.test`;

    async function savepoint(fn: () => Promise<void>) {
      await db.query("savepoint proof_case");

      try {
        await fn();
      } finally {
        await db.query("rollback to savepoint proof_case");
      }
    }

    async function login(k: string, email = mail(k)) {
      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [key(k), email],
      );
      await db.query("delete from authz.memberships where user_id = $1", [
        id[k],
      ]);
    }

    async function staffEntered(k: string, tenant: string, email: string) {
      await db.query(
        "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $2, public.donor_party_for_insert($2, null, 'Entered donor', $3), 'Entered donor', $3)",
        [key(k), id[tenant], email],
      );
    }

    async function giverDonor(k: string, tenant: string, email: string | null) {
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        id[tenant],
      ]);

      const party = readText(
        readColumn(
          (
            await db.query(
              "select public.donor_party_for_insert($1, null, 'New giver', $2) as p",
              [id[tenant], email],
            )
          ).rows[0],
          "p",
        ),
      );

      id[k] = readText(
        readColumn(
          (
            await db.query(
              "select private.insert_giver_donor($1, $2, 'New giver', $3, null) as d",
              [id[tenant], party, email],
            )
          ).rows[0],
          "d",
        ),
      );
      await db.query("select set_config('app.current_tenant_id', '', true)");
    }

    async function staffProves(k: string, tenant: string) {
      await db.query(
        `update ${PROVENANCE} set email_source = 'staff' where tenant_id = $1 and donor_id = $2`,
        [id[tenant], id[k]],
      );
    }

    const proof = async (k: string) =>
      (
        await db.query<{ source: string; revision: number }>(
          `select email_source as source, email_revision::int as revision from ${PROVENANCE} where donor_id = $1`,
          [id[k]],
        )
      ).rows[0];

    const inOrg = (sub: string, header = "TA") => ({
      sub,
      headers: { "x-asym-tenant": readText(id[header]) },
    });

    const start = (sub: string, tenant = "TA") =>
      act(
        "authenticated",
        inOrg(sub, tenant),
        `select public.start_account_claim('${id[tenant]}') as r`,
      );

    const redeem = (sub: string, t: string, tenant = "TA", header = tenant) =>
      act(
        "authenticated",
        inOrg(sub, header),
        `select public.redeem_account_claim('${id[tenant]}', '${t}') as r`,
      );

    const claims = async (user: string, tenant = "TA") =>
      (
        await db.query<{
          id: string;
          status: string;
          token_sha256: Buffer | null;
          token_redeemed_at: Date | null;
          resolved_at: Date | null;
        }>(
          "select * from public.account_claim_requests where tenant_id = $1 and requested_by = $2 order by status, id",
          [id[tenant], id[user]],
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

    const links = async (user: string, tenant = "TA") =>
      (
        await db.query(
          "select party_id from public.account_links where tenant_id = $1 and user_id = $2",
          [id[tenant], id[user]],
        )
      ).rows.map((r) => readText(readColumn(r, "party_id")));

    const partyOf = async (k: string) =>
      readText(
        readColumn(
          (
            await db.query("select party_id from public.donors where id = $1", [
              id[k],
            ])
          ).rows[0],
          "party_id",
        ),
      );

    async function reasons(
      action: string,
      user: string,
      call: () => ReturnType<typeof start>,
    ) {
      const before = (
        await db.query(
          "select id::text from public.audit_logs where action = $1 and user_id = $2",
          [action, id[user]],
        )
      ).rows.map((r) => readRowId(r));

      const out = await call();
      expect(out.code, `${action}: ${out.message}`).toBeNull();

      const after = (
        await db.query(
          "select coalesce(details->>'reason', details->>'outcome') as why from public.audit_logs where action = $1 and user_id = $2 and not (id::text = any($3::text[]))",
          [action, id[user], before],
        )
      ).rows.map((r) => readColumn(r, "why"));

      return { rows: out.rows, why: after };
    }

    async function openAndIssue(user: string, tenant = "TA") {
      expect((await start(user, tenant)).rows).toEqual(RECEIVED);

      const open = (await claims(user, tenant)).filter(
        (c) => c.status === "pending" && c.token_sha256 === null,
      );

      expect(open, `${user}: one new claim`).toHaveLength(1);
      const t = token();
      await expect(issue(readRowId(open[0]), t)).resolves.toMatchObject({
        issued: true,
      });

      return { claim: readRowId(open[0]), t };
    }

    async function planted(user: string, donor: string, withToken = true) {
      const t = token();

      const claim = readRowId(
        (
          await db.query(
            `insert into public.account_claim_requests
             (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at, donor_email_at_issue, donor_email_revision_at_issue)
           select d.tenant_id, d.id, d.email, $2, $3, case when $3::bytea is null then null else now() + interval '1 hour' end,
                  case when $3::bytea is null then null else d.email_normalized end,
                  case when $3::bytea is null then null else p.email_revision end
             from public.donors d
             left join ${PROVENANCE} p on p.tenant_id = d.tenant_id and p.donor_id = d.id
            where d.id = $1
           returning id`,
            [id[donor], id[user], withToken ? digest(t) : null],
          )
        ).rows[0],
      );

      return { claim, t };
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");

      for (const t of ["TA", "TB"]) {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'claim proof', 'claim-proof-' || $1::text)",
          [key(t)],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'E', 'US', 'usd', 'E')",
          [id[t]],
        );
      }
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    describe("where an address came from", () => {
      it("a new gift's donor is proven by the giver at revision 1; a donor the gift command writes with no address stays unproven", () =>
        savepoint(async () => {
          await giverDonor("dG", "TA", mail("G"));
          await expect(proof("dG")).resolves.toEqual({
            source: "giver",
            revision: 1,
          });
          await giverDonor("dG0", "TA", null);
          await expect(proof("dG0")).resolves.toEqual({
            source: "unproven",
            revision: 1,
          });
        }));

      it.each(["giver", "staff"] as const)(
        "moving a donor to another organization is refused while its giving rows exist (23503 donor_giving_donor_fkey); staged by the owner without them, it clears %s proof and advances the revision once",
        (source) =>
          savepoint(async () => {
            const email = mail("transfer");
            await giverDonor("transferDonor", "TA", email);

            if (source === "staff") {
              await staffProves("transferDonor", "TA");
            }

            await expect(proof("transferDonor")).resolves.toEqual({
              source,
              revision: 1,
            });

            const move = () =>
              db.query(
                `update public.donors
                    set tenant_id = $2,
                        party_id = public.donor_party_for_insert($2, null, 'Moved donor', $3)
                  where id = $1 returning id`,
                [id.transferDonor, id.TB, email],
              );

            await db.query("savepoint refused_move");

            const refused = await move()
              .then(() => null)
              .catch((error: unknown) => error);

            await db.query("rollback to savepoint refused_move");

            expect(
              refused,
              "AL-2681: a donor has giving rows from its creation, and their key refuses a change of organization",
            ).toMatchObject({
              code: "23503",
              constraint: "donor_giving_donor_fkey",
            });

            const unmoved = await db.query(
              "select tenant_id from public.donors where id = $1",
              [id.transferDonor],
            );

            expect(unmoved.rows).toEqual([{ tenant_id: id.TA }]);
            await expect(proof("transferDonor")).resolves.toEqual({
              source,
              revision: 1,
            });

            const giving = await db.query(
              `select designated_cents = 0 and fee_cover_cents = 0 and gift_count = 0
                      and named_designated_cents = 0 and named_fee_cover_cents = 0 and named_gift_count = 0
                      and last_gift_date is null and last_gift_id is null
                      and last_designated_cents is null and last_fee_cover_cents is null
                      and named_last_gift_date is null and named_last_gift_id is null
                      and named_last_designated_cents is null and named_last_fee_cover_cents is null as at_zero
                 from private.donor_giving where tenant_id = $1 and donor_id = $2`,
              [id.TA, id.transferDonor],
            );

            expect(giving.rows.length).toBeGreaterThan(0);
            expect(
              giving.rows.every((r) => readColumn(r, "at_zero") === true),
            ).toBe(true);

            const removed = await db.query(
              "delete from private.donor_giving where tenant_id = $1 and donor_id = $2",
              [id.TA, id.transferDonor],
            );

            expect(removed.rowCount).toBe(giving.rows.length);

            const moved = await move();

            expect(moved.rows).toEqual([{ id: id.transferDonor }]);

            const provenance = await db.query(
              `select tenant_id, email_source, email_revision::int as revision
                 from ${PROVENANCE} where donor_id = $1`,
              [id.transferDonor],
            );

            expect(provenance.rows).toEqual([
              { tenant_id: id.TB, email_source: "unproven", revision: 2 },
            ]);
          }),
      );

      it("any other write starts a donor unproven at revision 1 in the private table, and deleting the donor removes its row", () =>
        savepoint(async () => {
          await staffEntered("dP1", "TA", mail("P1"));
          await expect(proof("dP1")).resolves.toEqual({
            source: "unproven",
            revision: 1,
          });
          await db.query("delete from public.donors where id = $1", [id.dP1]);
          await expect(proof("dP1")).resolves.toBeUndefined();
        }));

      it("(B2) authenticated, service_role and tenant_guard can neither read nor write the private table; a donors write the guard is granted moves the address through the trigger and leaves it unproven", () =>
        savepoint(async () => {
          await giverDonor("dW", "TA", mail("W"));

          for (const role of [
            "authenticated",
            "service_role",
            "tenant_guard",
          ]) {
            for (const sql of [
              `select email_source, email_revision from ${PROVENANCE}`,
              `update ${PROVENANCE} set email_source = 'staff' where donor_id = '${id.dW}'`,
              `insert into ${PROVENANCE} (tenant_id, donor_id, email_source) values ('${id.TA}', '${randomUUID()}', 'giver')`,
              `delete from ${PROVENANCE} where donor_id = '${id.dW}'`,
            ]) {
              await db.query("savepoint direct");
              await db.query(
                "select set_config('app.current_tenant_id', $1, true)",
                [id.TA],
              );
              await db.query(`set local role ${role}`);

              const code = await db
                .query(sql)
                .then(() => "done")
                .catch((error: unknown) => readPgFailure(error).code);

              await db.query("rollback to savepoint direct");
              expect(code, `${role}: ${sql}`).toBe("42501");
            }
          }

          await expect(proof("dW")).resolves.toEqual({
            source: "giver",
            revision: 1,
          });

          await db.query(
            "grant update (email), insert (id, tenant_id, party_id, name, email) on public.donors to tenant_guard",
          );

          const party = readText(
            readColumn(
              (
                await db.query(
                  "select public.donor_party_for_insert($1, null, 'Guard typed', $2) as p",
                  [id.TA, mail("WI")],
                )
              ).rows[0],
              "p",
            ),
          );

          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [id.TA],
          );
          await db.query("set local role tenant_guard");
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dW,
            mail("W2"),
          ]);
          await db.query(
            "insert into public.donors (id, tenant_id, party_id, name, email) values ($1, $2, $3, 'Guard typed', $4)",
            [key("dWI"), id.TA, party, mail("WI")],
          );
          await db.query("reset role");
          await expect(proof("dW")).resolves.toEqual({
            source: "unproven",
            revision: 2,
          });
          await expect(proof("dWI")).resolves.toEqual({
            source: "unproven",
            revision: 1,
          });
        }));

      it("changing the address moves its revision and drops its proof; changing it back restores neither (A to B to A); a change of case keeps both", () =>
        savepoint(async () => {
          await giverDonor("dR", "TA", mail("R"));
          await db.query(
            "update public.donors set email = upper(email) where id = $1",
            [id.dR],
          );
          await expect(proof("dR")).resolves.toEqual({
            source: "giver",
            revision: 1,
          });
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dR,
            mail("R-other"),
          ]);
          await expect(proof("dR")).resolves.toEqual({
            source: "unproven",
            revision: 2,
          });
          await staffProves("dR", "TA");
          await expect(proof("dR")).resolves.toEqual({
            source: "staff",
            revision: 2,
          });
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dR,
            mail("R"),
          ]);
          await expect(proof("dR")).resolves.toEqual({
            source: "unproven",
            revision: 3,
          });
          await db.query(
            "update public.donors set email = null where id = $1",
            [id.dR],
          );
          await expect(proof("dR")).resolves.toEqual({
            source: "unproven",
            revision: 4,
          });
        }));

      it("(B2) a linked donor reads neither where its address came from nor its revision: public.donors has no such columns and gives it no row (AL-2671), and the private table is closed to it; its own record still reads through donor_own_record, and the claim that linked it read the proof through its matchers", () =>
        savepoint(async () => {
          await login("L");
          await giverDonor("dL", "TA", mail("L"));
          const own = await openAndIssue("L");
          expect((await redeem("L", own.t)).rows).toEqual(LINKED);
          id.mL = readRowId(
            (
              await db.query(
                "select id from authz.memberships where tenant_id = $1 and user_id = $2 and role = 'donor' and is_active",
                [id.TA, id.L],
              )
            ).rows[0],
          );

          const asDonor = (sql: string) =>
            act(
              "authenticated",
              {
                sub: "L",
                headers: {
                  "x-asym-tenant": readText(id.TA),
                  "x-asym-assignment": readText(id.mL),
                },
              },
              sql,
            );

          const direct = await asDonor(
            `select id from public.donors where id = '${id.dL}'`,
          );

          expect(direct.code, direct.message).toBeNull();
          expect(direct.rows).toEqual([]);

          const row = await asDonor("select * from public.donor_own_record()");

          expect(row.code, row.message).toBeNull();
          expect(row.rows.map((r) => r.id)).toEqual([id.dL]);
          expect(
            Object.keys(readRequiredRow(row.rows[0])).filter((k) =>
              ["email_source", "email_revision"].includes(k),
            ),
          ).toEqual([]);

          for (const column of ["email_source", "email_revision"]) {
            expect(
              (
                await asDonor(
                  `select ${column} from public.donors where id = '${id.dL}'`,
                )
              ).code,
              column,
            ).toBe("42703");
          }

          expect((await asDonor(`select * from ${PROVENANCE}`)).code).toBe(
            "42501",
          );
          expect(
            (
              await db.query(
                "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'donors' and column_name in ('email_source', 'email_revision')",
              )
            ).rows,
          ).toEqual([]);
          expect(
            (
              await db.query(
                "select count(*)::int as n from public.field_policies where record_type = 'donors' and field_key in ('email_source', 'email_revision')",
              )
            ).rows,
          ).toEqual([{ n: 0 }]);
          await expect(proof("dL")).resolves.toEqual({
            source: "giver",
            revision: 1,
          });
        }));
    });

    describe("a claim links a login only to a record that is its own", () => {
      it("an unproven address opens no claim, and a token planted for it is refused; a proven one links that organization's donor only", () =>
        savepoint(async () => {
          await login("U");
          await staffEntered("dU", "TA", mail("U"));

          const opened = await reasons("account_claim_started", "U", () =>
            start("U"),
          );

          expect(opened).toEqual({ rows: RECEIVED, why: ["email_unproven"] });
          await expect(claims("U")).resolves.toEqual([]);
          const stale = await planted("U", "dU", false);
          await expect(issue(stale.claim, token())).resolves.toMatchObject({
            issued: false,
          });
          const forged = await planted("U", "dU");
          await expect(
            reasons("account_claim_refused", "U", () => redeem("U", forged.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["email_unproven"] });
          await expect(links("U")).resolves.toEqual([]);

          await login("P");
          await giverDonor("dPA", "TA", mail("P"));
          await giverDonor("dPB", "TB", mail("P"));
          const own = await openAndIssue("P");
          expect(
            (
              await db.query(
                "select donor_email_at_issue, donor_email_revision_at_issue::int as revision from public.account_claim_requests where id = $1",
                [own.claim],
              )
            ).rows,
          ).toEqual([{ donor_email_at_issue: mail("P"), revision: 1 }]);
          expect((await redeem("P", own.t)).rows).toEqual(LINKED);
          const linkedP = await links("P");
          expect(linkedP).toEqual([await partyOf("dPA")]);
          await expect(links("P", "TB")).resolves.toEqual([]);
          await expect(claims("P", "TB")).resolves.toEqual([]);
        }));

      it("another's address: a start matches only the login's own confirmed address, and a claim naming the login for another's record is refused at the token step and at redemption", () =>
        savepoint(async () => {
          await login("X");
          await login("V");
          await giverDonor("dV", "TA", mail("V"));
          await expect(
            reasons("account_claim_started", "X", () => start("X")),
          ).resolves.toEqual({ rows: RECEIVED, why: ["no_matching_donor"] });
          await expect(claims("X")).resolves.toEqual([]);
          const pending = await planted("X", "dV", false);
          await expect(issue(pending.claim, token())).resolves.toMatchObject({
            issued: false,
          });
          const forged = await planted("X", "dV");
          await expect(
            reasons("account_claim_refused", "X", () => redeem("X", forged.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["login_email_changed"] });
          await expect(links("X")).resolves.toEqual([]);
          await expect(links("V")).resolves.toEqual([]);
        }));

      it("a forged id: the redemption takes only a token, another login's token is refused, the token step is closed to signed-in callers, and another organization's name finds nothing", () =>
        savepoint(async () => {
          await login("F");
          await login("FO");
          await giverDonor("dF", "TA", mail("F"));
          const own = await openAndIssue("F");
          await expect(
            reasons("account_claim_refused", "FO", () => redeem("FO", own.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["wrong_user"] });

          const direct = await act(
            "authenticated",
            inOrg("FO"),
            `select public.issue_account_claim_token('${own.claim}', '\\x${digest(token()).toString("hex")}'::bytea) as r`,
          );

          expect(direct.code).toBe("42501");
          await expect(
            reasons("account_claim_refused", "F", () =>
              redeem("F", own.t, "TB"),
            ),
          ).resolves.toEqual({ rows: REFUSED, why: ["unknown_token"] });
          expect((await redeem("F", own.t, "TB", "TA")).code).toBe("42501");
          await expect(links("FO")).resolves.toEqual([]);
          await expect(links("F", "TB")).resolves.toEqual([]);
          expect((await redeem("F", own.t)).rows).toEqual(LINKED);
          const linkedF = await links("F");
          expect(linkedF).toEqual([await partyOf("dF")]);
        }));

      it("a replay: a new request supersedes the open claim, so its link is refused; the newer link works once", () =>
        savepoint(async () => {
          await login("R");
          await giverDonor("dRr", "TA", mail("R"));
          const first = await openAndIssue("R");
          const second = await openAndIssue("R");
          expect(
            (await claims("R")).map((c) => ({
              id: c.id,
              status: c.status,
              closed: c.resolved_at !== null,
            })),
          ).toEqual([
            { id: first.claim, status: "expired", closed: true },
            { id: second.claim, status: "pending", closed: false },
          ]);
          await expect(
            reasons("account_claim_refused", "R", () => redeem("R", first.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["not_pending"] });
          expect((await redeem("R", second.t)).rows).toEqual(LINKED);
          await expect(
            reasons("account_claim_refused", "R", () => redeem("R", second.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["already_redeemed"] });
          const linkedR = await links("R");
          expect(linkedR).toEqual([await partyOf("dRr")]);
        }));

      it("a changed own address: a link issued before the login's address changed is refused, and the token step refuses the requester", () =>
        savepoint(async () => {
          await login("C");
          await giverDonor("dC", "TA", mail("C"));
          const issued = await openAndIssue("C");
          const pending = await planted("C", "dC", false);
          await db.query("update auth.users set email = $2 where id = $1", [
            id.C,
            mail("C-moved"),
          ]);
          await expect(
            reasons("account_claim_refused", "C", () => redeem("C", issued.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["login_email_changed"] });
          await expect(issue(pending.claim, token())).resolves.toMatchObject({
            issued: false,
          });
          await expect(links("C")).resolves.toEqual([]);
        }));

      it("a changed donor address and back again: the link is refused, also after staff prove the address again; a new claim then links", () =>
        savepoint(async () => {
          await login("D");
          await giverDonor("dD", "TA", mail("D"));
          const issued = await openAndIssue("D");
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dD,
            mail("D-other"),
          ]);
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dD,
            mail("D"),
          ]);
          await expect(
            reasons("account_claim_refused", "D", () => redeem("D", issued.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["contact_changed"] });
          await staffProves("dD", "TA");
          await expect(
            reasons("account_claim_refused", "D", () => redeem("D", issued.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["contact_changed"] });
          await expect(links("D")).resolves.toEqual([]);
          const again = await openAndIssue("D");
          expect((await redeem("D", again.t)).rows).toEqual(LINKED);
          const linkedD = await links("D");
          expect(linkedD).toEqual([await partyOf("dD")]);
        }));

      it("a worker record another login owns: its donor counts as linked at the start, the token step and the redemption (D-18, AL-2678 WP5-Expand: the other login owns the worker record through its account link to the record's Party, here the one WP8b's catch-up gave it, never missionaries.profile_id)", () =>
        savepoint(async () => {
          await login("K");
          await login("Kw");
          await giverDonor("dK", "TA", mail("K"));
          await db.query(
            "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1)",
            [id.TA, await partyOf("dK")],
          );
          await db.query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
            [id.TA, id.Kw, await partyOf("dK")],
          );
          await expect(
            reasons("account_claim_started", "K", () => start("K")),
          ).resolves.toEqual({ rows: RECEIVED, why: ["donor_already_linked"] });
          await expect(claims("K")).resolves.toEqual([]);
          const pending = await planted("K", "dK", false);
          await expect(issue(pending.claim, token())).resolves.toMatchObject({
            issued: false,
          });
          const forged = await planted("K", "dK");
          await expect(
            reasons("account_claim_refused", "K", () => redeem("K", forged.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["donor_already_linked"] });
          await expect(links("K")).resolves.toEqual([]);
        }));

      it("the login's own worker record on the donor's Party does not block its claim: the start opens it, the token step issues it and the redemption links that Party (at the base: donor_already_linked)", () =>
        savepoint(async () => {
          await login("KO");
          await giverDonor("dKO", "TA", mail("KO"));
          await db.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, $1)",
            [id.TA, await partyOf("dKO"), id.KO],
          );
          const own = await openAndIssue("KO");
          await expect(
            reasons("account_claim_refused", "KO", () => redeem("KO", own.t)),
          ).resolves.toEqual({ rows: LINKED, why: [] });
          const linkedKo = await links("KO");
          expect(linkedKo).toEqual([await partyOf("dKO")]);
        }));

      it("a deleted or operator login: the token step refuses its claim and the redemption refuses its link", () =>
        savepoint(async () => {
          await login("G");
          await giverDonor("dGo", "TA", mail("G"));
          const gone = await openAndIssue("G");
          const gonePending = await planted("G", "dGo", false);
          await db.query(
            "alter table auth.users add column if not exists deleted_at timestamptz",
          );
          await db.query(
            "update auth.users set deleted_at = now() where id = $1",
            [id.G],
          );
          await expect(
            issue(gonePending.claim, token()),
          ).resolves.toMatchObject({
            issued: false,
          });
          await expect(
            reasons("account_claim_refused", "G", () => redeem("G", gone.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["login_not_confirmed"] });

          await login("O");
          await giverDonor("dO", "TA", mail("O"));
          expect((await start("O")).rows).toEqual(RECEIVED);
          const [opened] = await claims("O");
          await db.query(
            "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'claim-proof', 'fixture operator')",
            [id.O],
          );
          await expect(
            issue(readRowId(opened), token()),
          ).resolves.toMatchObject({
            issued: false,
          });
          const forged = await planted("O", "dO");
          await expect(
            reasons("account_claim_refused", "O", () => redeem("O", forged.t)),
          ).resolves.toEqual({ rows: REFUSED, why: ["platform_operator"] });

          for (const user of ["G", "O"]) {
            await expect(links(user), user).resolves.toEqual([]);
          }
        }));
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 claim A, carry item 16: a claim that lands while another login's gift is open cannot move that gift to the claimant's record, in either order",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type Ready = {
      w: World;
      g: Giver;
      giverLogin: string;
      claimant: string;
      donor: string;
      t: string;
      gift?: ReturnType<typeof readRow>;
    };

    type Scene = Ready & { gift: ReturnType<typeof readRow> };

    const lines = (w: World) => [{ fund: w.A.fund, amount: 2500 }];

    const begin = async (w: World, g: Giver) =>
      answer(
        await step(db, { fund: w.A.fund }, "begin", {
          giver: g,
          lines: lines(w),
        }),
      );

    async function claimAs(
      client: Client,
      user: string,
      tenant: string,
      sql: string,
      params: unknown[],
    ) {
      const session = await fixtureSessionId(
        client,
        "authenticated",
        user,
        tenant,
      );

      await client.query("set local role authenticated");
      await client.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
        [
          JSON.stringify({
            session_id: session,
            sub: user,
            role: "authenticated",
          }),
          JSON.stringify({ "x-asym-tenant": tenant }),
        ],
      );

      try {
        return readRow(
          readColumn((await client.query(sql, params)).rows[0], "r"),
        );
      } finally {
        await client.query("reset role");
        await client.query(
          "select set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
        );
      }
    }

    async function provenDonor(tenant: string, email: string) {
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        tenant,
      ]);

      const party = readText(
        readColumn(
          (
            await db.query(
              "select public.donor_party_for_insert($1, null, 'Address owner', $2) as p",
              [tenant, email],
            )
          ).rows[0],
          "p",
        ),
      );

      const donor = readText(
        readColumn(
          (
            await db.query(
              "select private.insert_giver_donor($1, $2, 'Address owner', $3, null) as d",
              [tenant, party, email],
            )
          ).rows[0],
          "d",
        ),
      );

      await db.query("select set_config('app.current_tenant_id', '', true)");

      return donor;
    }

    const startClaim = (claimant: string, w: World) =>
      claimAs(
        db,
        claimant,
        w.A.tenant,
        "select public.start_account_claim($1) as r",
        [w.A.tenant],
      );

    const pendingClaim = async (claimant: string, w: World) =>
      readRowId(
        (
          await db.query(
            "select id from public.account_claim_requests where tenant_id = $1 and requested_by = $2 and status = 'pending'",
            [w.A.tenant, claimant],
          )
        ).rows[0],
      );

    async function issueToken(claim: string, t = token()) {
      const issued = await db.query(
        "select public.issue_account_claim_token($1, $2) as r",
        [claim, digest(t)],
      );

      await db.query("select set_config('app.current_tenant_id', '', true)");

      return readRow(readColumn(issued.rows[0], "r"));
    }

    async function ready(w: World, claimantGives = false): Promise<Ready> {
      const address = uniqueEmail("claim-address");
      const g = await giver(db, [w.A], [], { email: address });
      const donor = await provenDonor(w.A.tenant, address);
      let claimant = g.user;
      let gift: ReturnType<typeof readRow> | undefined;

      if (claimantGives) {
        gift = await begin(w, g);
      } else {
        claimant = randomUUID();
        await db.query(
          "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
          [claimant, address.toUpperCase()],
        );
        await db.query("delete from authz.memberships where user_id = $1", [
          claimant,
        ]);
      }

      await expect(startClaim(claimant, w)).resolves.toEqual({
        status: "received",
      });
      const t = token();
      await expect(
        issueToken(await pendingClaim(claimant, w), t),
      ).resolves.toMatchObject({ issued: true });

      return { w, g, giverLogin: g.user, claimant, donor, t, gift };
    }

    async function scene(w: World, claimantGives = false): Promise<Scene> {
      const r = await ready(w, claimantGives);

      return { ...r, gift: r.gift ?? (await begin(w, r.g)) };
    }

    const redemption = (client: Client, s: Ready) =>
      claimAs(
        client,
        s.claimant,
        s.w.A.tenant,
        "select public.redeem_account_claim($1, $2) as r",
        [s.w.A.tenant, s.t],
      );

    async function outcome(s: Ready, gift = s.gift) {
      const read = await db.query<{
        gift_donor: string | null;
        links: number;
        refused: (string | null)[] | null;
      }>(
        `select (select d.donor_id from public.donations d where d.id = $1) as gift_donor,
                (select count(*)::int from public.account_links al where al.tenant_id = $2 and al.user_id = $3) as links,
                (select array_agg(coalesce(details->>'reason', details->>'outcome') order by created_at)
                   from public.audit_logs where tenant_id = $2 and user_id = $3 and action = 'account_claim_refused') as refused`,
        [gift?.donation_id ?? null, s.w.A.tenant, s.claimant],
      );

      return readRequiredRow(read.rows[0]);
    }

    async function committedRace<S extends Ready>(
      build: (w: World) => Promise<S>,
      fn: (s: S, s1: Client, s2: Client) => Promise<void>,
    ) {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await s1.connect();
      await s2.connect();
      let w: World | undefined;
      const users: string[] = [];

      try {
        w = await committedWorld(db);
        await db.query("begin");
        const s = await build(w);
        await db.query("commit");
        users.push(s.giverLogin, s.claimant);
        await fn(s, s1, s2);
      } finally {
        await Promise.all([s1, s2].map((c) => c.end().catch(() => undefined)));
        await db.query("rollback").catch(() => undefined);

        if (w) {
          await db.query("begin");
          await db.query("set local session_replication_role = replica");
          await db.query(
            "delete from public.account_claim_requests where tenant_id = any($1::uuid[])",
            [[w.A.tenant, w.B.tenant]],
          );
          await db.query("commit");
          await removeRest2aTenants(db, { A: w.A, B: w.B });
          await db.query(
            "delete from auth.sessions where user_id = any($1::uuid[])",
            [users],
          );
          await db.query("delete from auth.users where id = any($1::uuid[])", [
            users,
          ]);
        }
      }
    }

    it("checks the claim deadline after an address writer releases its lock", () =>
      committedRace(ready, async (s, writer, caller) => {
        const tenant = s.w.A.tenant;
        const holder = await pidOf(writer);
        const waiter = await pidOf(caller);
        await writer.query("begin");
        await writer.query(
          "select pg_advisory_xact_lock(hashtext('donor_email_writer'),hashtext($1))",
          [`${tenant}:${s.g.email}`],
        );
        await caller.query("begin");
        const result = redemption(caller, { ...s, claimant: s.g.user });

        try {
          await waitsOn(db, waiter, holder);
          expect(
            (
              await writer.query(
                "update public.account_claim_requests set token_expires_at=clock_timestamp() where tenant_id=$1 and requested_by=$2 and status='pending'",
                [tenant, s.claimant],
              )
            ).rowCount,
          ).toBe(1);
          await writer.query("commit");
          await expect(result).resolves.toEqual({ status: "refused" });
          await caller.query("commit");
          expect((await outcome({ ...s, claimant: s.g.user })).refused).toEqual(
            ["expired"],
          );
        } finally {
          await writer.query("rollback");
          await result.catch(() => undefined);
        }
      }));

    it("checks the repeat decision deadline after an address writer releases its lock", () =>
      committedRace(ready, async (s, writer, caller) => {
        const tenant = s.w.A.tenant;
        const anchor = { fund: s.w.A.fund };
        const request = { giver: s.g, key: randomUUID(), lines: lines(s.w) };

        const scopedKey = `login:${s.g.user}:${digest(request.key).toString("hex")}`;

        const holder = await pidOf(writer);
        const waiter = await pidOf(caller);
        await writer.query("begin");
        await expect(redemption(writer, s)).resolves.toEqual({
          status: "linked",
        });

        const decision = await db.query(
          `insert into public.signed_in_repeat_checks
             (tenant_id,key_digest,actor_user_id,terms_digest,outcome,checked_at,expires_at)
           values ($1,$2,$3,encode(sha256(convert_to(jsonb_build_object('entry_surface','donor_account','lines',$4::jsonb,'fee_cover',0)::text,'UTF8')),'hex'),
             'check_unavailable',clock_timestamp(),clock_timestamp()+interval '15 seconds')
          `,
          [
            tenant,
            digest(scopedKey).toString("hex"),
            s.g.user,
            JSON.stringify(stepRequest(request).lines),
          ],
        );

        const result = stepIn(caller, anchor, "checked_begin", {
          ...request,
          repeatCheck: "confirmed_unchecked",
        });

        try {
          await waitsOn(db, waiter, holder);
          expect(decision.rowCount).toBe(1);
          await writer.query(
            "select pg_sleep(greatest(0,extract(epoch from (expires_at-clock_timestamp())))) from public.signed_in_repeat_checks where tenant_id=$1 and actor_user_id=$2",
            [tenant, s.g.user],
          );
          await writer.query("commit");
          await expect(result).resolves.toMatchObject({
            ok: false,
            message: "repeat_check_expired",
          });
          expect(
            (
              await db.query(
                "select count(*)::int n from public.donation_intake_requests where tenant_id=$1",
                [tenant],
              )
            ).rows,
          ).toEqual([{ n: 0 }]);
        } finally {
          await writer.query("rollback");
          await result.catch(() => undefined);
        }
      }));

    it("the claim first: it holds the address while it refuses, the gift's settlement waits for it, and the gift lands on the address's record, which no login holds", () =>
      committedRace(scene, async (s, s1, s2) => {
        await s2.query("begin");
        await expect(redemption(s2, s)).resolves.toEqual({ status: "refused" });
        await s1.query("begin");
        const settling = settledDonor(s1, s.w.A, s.gift);
        await waitsOn(db, await pidOf(s1), await pidOf(s2));
        await s2.query("commit");
        await expect(settling).resolves.toMatchObject({
          outcome: "applied",
          donor: s.donor,
        });
        await s1.query("commit");
        await expect(outcome(s)).resolves.toEqual({
          gift_donor: s.donor,
          links: 0,
          refused: ["other_giver"],
        });
      }));

    it("the gift first: its settlement holds the address, the claim waits for it, then refuses the record that now holds another login's gift", () =>
      committedRace(scene, async (s, s1, s2) => {
        await s1.query("begin");
        await expect(settledDonor(s1, s.w.A, s.gift)).resolves.toMatchObject({
          outcome: "applied",
          donor: s.donor,
        });
        await s2.query("begin");
        const redeeming = redemption(s2, s);
        await waitsOn(db, await pidOf(s2), await pidOf(s1));
        await s1.query("commit");
        await expect(redeeming).resolves.toEqual({ status: "refused" });
        await s2.query("commit");
        await expect(outcome(s)).resolves.toEqual({
          gift_donor: s.donor,
          links: 0,
          refused: ["other_giver"],
        });
      }));

    it("(B3) another login at the same address begins a signed-in gift first: its begin holds the address, the claim waits for it, then refuses the record, and the gift settles on the record no login holds (at the base the claim linked at once)", () =>
      committedRace(ready, async (s, s1, s2) => {
        const [p1, p2] = [await pidOf(s1), await pidOf(s2)];
        await s1.query("begin");

        const begun = await stepIn(s1, { fund: s.w.A.fund }, "begin", {
          giver: s.g,
          lines: lines(s.w),
        });

        expect(begun.ok, JSON.stringify(begun)).toBe(true);
        const gift = readRow(readColumn(begun, "r"));
        await s2.query("begin");
        const redeeming = redemption(s2, s);
        await expect(waitsOrSettles(db, redeeming, p2, p1)).resolves.toBe(
          "waiting",
        );
        await s1.query("commit");
        await expect(redeeming).resolves.toEqual({ status: "refused" });
        await s2.query("commit");
        await s1.query("begin");
        await expect(settledDonor(s1, s.w.A, gift)).resolves.toMatchObject({
          outcome: "applied",
          donor: s.donor,
        });
        await s1.query("commit");
        await expect(outcome(s, gift)).resolves.toEqual({
          gift_donor: s.donor,
          links: 0,
          refused: ["other_giver"],
        });
      }));

    it("(B3) the claim first: it holds the address while it links, another login's signed-in begin at that address waits for it, then is refused (42501 donor_assignment_required) and opens no gift (at the base the begin was admitted at once)", () =>
      committedRace(ready, async (s, s1, s2) => {
        const [p1, p2] = [await pidOf(s1), await pidOf(s2)];
        await s2.query("begin");
        await expect(redemption(s2, s)).resolves.toEqual({ status: "linked" });
        const key = randomUUID();

        const beginning = stepIn(s1, { fund: s.w.A.fund }, "begin", {
          key,
          giver: s.g,
          lines: lines(s.w),
        });

        await expect(waitsOrSettles(db, beginning, p1, p2)).resolves.toBe(
          "waiting",
        );

        const probe = await db.query(
          "select pg_try_advisory_xact_lock(hashtextextended($1,0)) as available",
          [
            `begin_line_gift:${s.w.A.tenant}:${digest(
              `login:${s.g.user}:${digest(key).toString("hex")}`,
            ).toString("hex")}`,
          ],
        );

        await s2.query("commit");
        await expect(beginning).resolves.toMatchObject({
          ok: false,
          code: "42501",
          message: "donor_assignment_required",
        });
        expect(
          (
            await db.query(
              "select count(*)::int as n from public.donation_intake_contacts where tenant_id = $1 and actor_user_id = $2",
              [s.w.A.tenant, s.giverLogin],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
        expect((await outcome(s)).links).toBe(1);
        expect(probe.rows).toEqual([{ available: false }]);
      }));

    it("(B3) the claim first, a repeat-checked begin: the giver's check ran before the claim; the checked begin takes the address after its check's own locks, waits for the claim, then is refused (42501 donor_assignment_required) and opens no gift (at the base it was admitted at once)", () =>
      committedRace(ready, async (s, s1, s2) => {
        const [p1, p2] = [await pidOf(s1), await pidOf(s2)];
        const request = { giver: s.g, lines: lines(s.w), key: randomUUID() };
        await expect(
          stepIn(s1, { fund: s.w.A.fund }, "check", request),
        ).resolves.toMatchObject({ ok: true, r: { state: "clear" } });
        await s2.query("begin");
        await expect(redemption(s2, s)).resolves.toEqual({ status: "linked" });

        const beginning = stepIn(s1, { fund: s.w.A.fund }, "checked_begin", {
          ...request,
          repeatCheck: "clear",
        });

        await expect(waitsOrSettles(db, beginning, p1, p2)).resolves.toBe(
          "waiting",
        );

        const probe = await db.query(
          "select pg_try_advisory_xact_lock(hashtextextended($1,0)) as available",
          [
            `begin_line_gift:${s.w.A.tenant}:${digest(
              `login:${s.g.user}:${digest(request.key).toString("hex")}`,
            ).toString("hex")}`,
          ],
        );

        await s2.query("commit");
        await expect(beginning).resolves.toMatchObject({
          ok: false,
          code: "42501",
          message: "donor_assignment_required",
        });
        expect(
          (
            await db.query(
              "select count(*)::int as n from public.donation_intake_contacts where tenant_id = $1 and actor_user_id = $2",
              [s.w.A.tenant, s.giverLogin],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
        expect((await outcome(s)).links).toBe(1);
        expect(probe.rows).toEqual([{ available: false }]);
      }));

    it("(B3) stages a paid signed-in gift for staff review when another login holds the matched donor through an account link, a worker row or the donor profile (D-18, AL-2678 WP5-Expand: a worker row's or a donor profile's login is the account link WP8b's catch-up gave it, never missionaries.profile_id or donors.profile_id)", () =>
      inTx(db, async () => {
        const w = await world(db);
        const s = await ready(w);
        const gift = await begin(w, s.g);

        const party = readText(
          readColumn(
            (
              await db.query(
                "select party_id from public.donors where id = $1",
                [s.donor],
              )
            ).rows[0],
            "party_id",
          ),
        );

        for (const [how, sql, params] of [
          [
            "account link",
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
            [w.A.tenant, s.claimant, party],
          ],
          [
            "worker row",
            "with worker as (insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $3, $4) returning party_id) insert into public.account_links (tenant_id, user_id, party_id, linked_via) select $1, $2, worker.party_id, 'profile_backfill' from worker",
            [w.A.tenant, s.claimant, party, w.A.entity],
          ],
          [
            "own login",
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
            [w.A.tenant, s.claimant, party],
          ],
        ] as const) {
          await db.query("savepoint held");

          try {
            expect((await db.query(sql, [...params])).rowCount, how).toBe(1);
            await expect(
              settledDonor(db, w.A, gift),
              how,
            ).resolves.toMatchObject({
              outcome: "applied",
              donor: null,
            });
            expect((await outcome(s, gift)).gift_donor, how).toBeNull();

            const staged = await db.query(
              `select donor_id, donor_match_status from public.staged_gifts
                where tenant_id = $1 and donation_id = $2`,
              [w.A.tenant, gift.donation_id],
            );

            expect(staged.rows, how).toEqual([
              { donor_id: null, donor_match_status: "needs_review" },
            ]);
          } finally {
            await db.query("rollback to savepoint held");
          }
        }

        await expect(settledDonor(db, w.A, gift)).resolves.toMatchObject({
          outcome: "applied",
          donor: s.donor,
        });
      }));

    it("(Note 5) the token step refuses a claim on a record another login's gift is open under, and still refuses once that gift settled on it (at the base it issued)", () =>
      inTx(db, async () => {
        const w = await world(db);
        const address = uniqueEmail("claim-address");
        const g = await giver(db, [w.A], [], { email: address });
        await provenDonor(w.A.tenant, address);
        const gift = await begin(w, g);
        const claimant = randomUUID();
        await db.query(
          "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
          [claimant, address.toUpperCase()],
        );
        await db.query("delete from authz.memberships where user_id = $1", [
          claimant,
        ]);
        await expect(startClaim(claimant, w)).resolves.toEqual({
          status: "received",
        });
        const claim = await pendingClaim(claimant, w);
        await expect(issueToken(claim)).resolves.toMatchObject({
          issued: false,
        });
        await settledDonor(db, w.A, gift);
        await expect(issueToken(claim)).resolves.toMatchObject({
          issued: false,
        });
        expect(
          (
            await db.query(
              "select token_sha256 from public.account_claim_requests where id = $1",
              [claim],
            )
          ).rows,
        ).toEqual([{ token_sha256: null }]);
      }));

    it("the giver's own open gift does not stop their claim, and settles on the record the claim linked", () =>
      inTx(db, async () => {
        const w = await world(db);
        const s = await scene(w, true);
        await expect(redemption(db, s)).resolves.toEqual({ status: "linked" });
        const settled = await settledDonor(db, w.A, s.gift);
        expect(settled).toMatchObject({ outcome: "applied", donor: s.donor });
        await expect(outcome(s)).resolves.toEqual({
          gift_donor: s.donor,
          links: 1,
          refused: null,
        });
      }));
  },
);
