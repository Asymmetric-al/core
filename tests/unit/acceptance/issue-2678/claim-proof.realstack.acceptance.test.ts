import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, keepAs, waitsOn } from "./harness";
import {
  answer,
  committedWorld,
  giver,
  inTx,
  pidOf,
  settledDonor,
  step,
  uniqueEmail,
  world,
  type World,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import { removeRest2aTenants } from "../issue-2681/wp8a-rest2a-harness";
import { fixtureSessionId } from "../shared/provider-session";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const token = () => randomBytes(32).toString("base64url");
const digest = (t: string) => createHash("sha256").update(t, "utf8").digest();
const RECEIVED = [{ r: { status: "received" } }];
const REFUSED = [{ r: { status: "refused" } }];
const LINKED = [{ r: { status: "linked" } }];
const PROOF = "app.donor_email_proof";

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 claim A: where a donor's address came from, and a claim that links a login only to a record that is its own",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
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

    async function giverDonor(k: string, tenant: string, email: string) {
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        id[tenant],
      ]);
      const party = (
        await db.query(
          "select public.donor_party_for_insert($1, null, 'New giver', $2) as p",
          [id[tenant], email],
        )
      ).rows[0].p as string;
      id[k] = (
        await db.query(
          "select private.insert_giver_donor($1, $2, 'New giver', $3, null) as d",
          [id[tenant], party, email],
        )
      ).rows[0].d as string;
      await db.query("select set_config('app.current_tenant_id', '', true)");
    }

    async function ownerMark(k: string, tenant: string, source: string) {
      await db.query(`select set_config('${PROOF}', $1, true)`, [
        `${source}:${id[tenant]}:${id[k]}`,
      ]);
      await db.query(
        "update public.donors set email_source = $2 where id = $1",
        [id[k], source],
      );
      await db.query(`select set_config('${PROOF}', '', true)`);
    }

    const proof = async (k: string) =>
      (
        await db.query(
          "select email_source as source, email_revision::int as revision from public.donors where id = $1",
          [id[k]],
        )
      ).rows[0] as { source: string; revision: number };

    const inOrg = (sub: string, header = "TA") => ({
      sub,
      headers: { "x-asym-tenant": id[header] },
    });
    const start = (sub: string, tenant = "TA") =>
      act(
        "authenticated",
        inOrg(sub, tenant) as never,
        `select public.start_account_claim('${id[tenant]}') as r`,
      );
    const redeem = (sub: string, t: string, tenant = "TA", header = tenant) =>
      act(
        "authenticated",
        inOrg(sub, header) as never,
        `select public.redeem_account_claim('${id[tenant]}', '${t}') as r`,
      );
    const claims = async (user: string, tenant = "TA") =>
      (
        await db.query(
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
      return issued.rows[0].r as Record<string, unknown>;
    };
    const links = async (user: string, tenant = "TA") =>
      (
        await db.query(
          "select party_id from public.account_links where tenant_id = $1 and user_id = $2",
          [id[tenant], id[user]],
        )
      ).rows.map((r) => r.party_id as string);
    const partyOf = async (k: string) =>
      (
        await db.query("select party_id from public.donors where id = $1", [
          id[k],
        ])
      ).rows[0].party_id as string;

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
      ).rows.map((r) => r.id as string);
      const out = await call();
      expect(out.code, `${action}: ${out.message}`).toBeNull();
      const after = (
        await db.query(
          "select coalesce(details->>'reason', details->>'outcome') as why from public.audit_logs where action = $1 and user_id = $2 and not (id::text = any($3::text[]))",
          [action, id[user], before],
        )
      ).rows.map((r) => r.why as string);
      return { rows: out.rows, why: after };
    }

    async function openAndIssue(user: string, tenant = "TA") {
      expect((await start(user, tenant)).rows).toEqual(RECEIVED);
      const open = (await claims(user, tenant)).filter(
        (c) => c.status === "pending" && c.token_sha256 === null,
      );
      expect(open, `${user}: one new claim`).toHaveLength(1);
      const t = token();
      expect(await issue(open[0].id as string, t)).toMatchObject({
        issued: true,
      });
      return { claim: open[0].id as string, t };
    }

    async function planted(user: string, donor: string, withToken = true) {
      const t = token();
      const claim = (
        await db.query(
          `insert into public.account_claim_requests
             (tenant_id, donor_id, email, requested_by, token_sha256, token_expires_at, donor_email_at_issue, donor_email_revision_at_issue)
           select d.tenant_id, d.id, d.email, $2, $3, case when $3::bytea is null then null else now() + interval '1 hour' end,
                  case when $3::bytea is null then null else d.email_normalized end,
                  case when $3::bytea is null then null else d.email_revision end
             from public.donors d where d.id = $1
           returning id`,
          [id[donor], id[user], withToken ? digest(t) : null],
        )
      ).rows[0].id as string;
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
      it("a new gift's donor is proven by the giver at revision 1, and the gift command leaves no mark behind", () =>
        savepoint(async () => {
          await giverDonor("dG", "TA", mail("G"));
          expect(await proof("dG")).toEqual({ source: "giver", revision: 1 });
          expect(
            (
              await db.query(
                `select coalesce(current_setting('${PROOF}', true), '') as mark`,
              )
            ).rows,
          ).toEqual([{ mark: "" }]);
        }));

      it("any other write starts a donor unproven at revision 1, whatever it supplies, also under a mark for another row or organization", () =>
        savepoint(async () => {
          const write = (k: string) =>
            db.query(
              "insert into public.donors (id, tenant_id, party_id, name, email, email_source, email_revision) values ($1, $2, public.donor_party_for_insert($2, null, 'Typed', $3), 'Typed', $3, 'giver', 9)",
              [key(k), id.TA, mail(k)],
            );
          await write("dP1");
          await db.query(`select set_config('${PROOF}', $1, true)`, [
            `giver:${id.TA}:${randomUUID()}`,
          ]);
          await write("dP2");
          await db.query(`select set_config('${PROOF}', $1, true)`, [
            `giver:${id.TB}:${key("dP3")}`,
          ]);
          await write("dP3");
          await db.query(`select set_config('${PROOF}', $1, true)`, [
            `owner:${id.TA}:${key("dP4")}`,
          ]);
          await write("dP4");
          await db.query(`select set_config('${PROOF}', '', true)`);
          for (const k of ["dP1", "dP2", "dP3", "dP4"])
            expect(await proof(k), k).toEqual({
              source: "unproven",
              revision: 1,
            });
        }));

      it("a direct write by authenticated, service_role or tenant_guard leaves the address unproven, even with the owner's mark set for that very row; with write grants added, the trigger still keeps it unproven", () =>
        savepoint(async () => {
          await staffEntered("dW", "TA", mail("W"));
          const mark = `giver:${id.TA}:${id.dW}`;
          for (const role of [
            "authenticated",
            "service_role",
            "tenant_guard",
          ]) {
            await db.query("savepoint direct");
            await db.query(`select set_config('${PROOF}', $1, true)`, [mark]);
            await db.query(
              "select set_config('app.current_tenant_id', $1, true)",
              [id.TA],
            );
            await db.query(`set local role ${role}`);
            const code = await db
              .query(
                "update public.donors set email_source = 'giver' where id = $1",
                [id.dW],
              )
              .then(
                () => "written",
                (e: { code?: string }) => e.code,
              );
            await db.query("rollback to savepoint direct");
            expect(code, role).toBe("42501");
          }
          expect(await proof("dW")).toEqual({
            source: "unproven",
            revision: 1,
          });

          await db.query(
            "grant update (email, email_source, email_revision), insert (id, tenant_id, party_id, name, email, email_source, email_revision) on public.donors to tenant_guard",
          );
          const party = (
            await db.query(
              "select public.donor_party_for_insert($1, null, 'Guard typed', $2) as p",
              [id.TA, mail("WI")],
            )
          ).rows[0].p as string;
          await db.query(
            "select set_config('app.current_tenant_id', $1, true)",
            [id.TA],
          );
          await db.query(`select set_config('${PROOF}', $1, true)`, [mark]);
          await db.query("set local role tenant_guard");
          await db.query(
            "update public.donors set email_source = 'giver', email_revision = 5 where id = $1",
            [id.dW],
          );
          await db.query("reset role");
          expect(await proof("dW")).toEqual({
            source: "unproven",
            revision: 1,
          });
          await db.query("set local role tenant_guard");
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dW,
            mail("W2"),
          ]);
          await db.query(`select set_config('${PROOF}', $1, true)`, [
            `staff:${id.TA}:${key("dWI")}`,
          ]);
          await db.query(
            "insert into public.donors (id, tenant_id, party_id, name, email, email_source) values ($1, $2, $3, 'Guard typed', $4, 'staff')",
            [id.dWI, id.TA, party, mail("WI")],
          );
          await db.query("reset role");
          expect(await proof("dW")).toEqual({
            source: "unproven",
            revision: 2,
          });
          expect(await proof("dWI")).toEqual({
            source: "unproven",
            revision: 1,
          });
        }));

      it("changing the address moves its revision and drops its proof; changing it back restores neither (A to B to A); a change of case keeps both, and a direct write of either column is ignored", () =>
        savepoint(async () => {
          await giverDonor("dR", "TA", mail("R"));
          await db.query(
            "update public.donors set email = upper(email) where id = $1",
            [id.dR],
          );
          expect(await proof("dR")).toEqual({ source: "giver", revision: 1 });
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dR,
            mail("R-other"),
          ]);
          expect(await proof("dR")).toEqual({
            source: "unproven",
            revision: 2,
          });
          await ownerMark("dR", "TA", "staff");
          expect(await proof("dR")).toEqual({ source: "staff", revision: 2 });
          await db.query("update public.donors set email = $2 where id = $1", [
            id.dR,
            mail("R"),
          ]);
          expect(await proof("dR")).toEqual({
            source: "unproven",
            revision: 3,
          });
          await db.query(
            "update public.donors set email_source = 'staff', email_revision = 1 where id = $1",
            [id.dR],
          );
          expect(await proof("dR")).toEqual({
            source: "unproven",
            revision: 3,
          });
          await db.query(
            "update public.donors set email = null where id = $1",
            [id.dR],
          );
          expect(await proof("dR")).toEqual({
            source: "unproven",
            revision: 4,
          });
        }));

      it("the two columns are internal and read-only: visible in Mission Control only, never editable or exportable", async () => {
        const rows = await db.query(
          `select field_key, surface, visible, editable, exportable, sensitivity_category::text as category
             from public.field_policies
            where record_type = 'donors' and field_key in ('email_source', 'email_revision') and tenant_id is null
            order by field_key, surface`,
        );
        expect(rows.rows).toEqual(
          ["email_revision", "email_source"].flatMap((field) =>
            ["donor", "export", "mission_control", "missionary", "public"].map(
              (surface) => ({
                field_key: field,
                surface,
                visible: surface === "mission_control",
                editable: false,
                exportable: false,
                category: "internal",
              }),
            ),
          ),
        );
      });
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
          expect(await claims("U")).toEqual([]);
          const stale = await planted("U", "dU", false);
          expect(await issue(stale.claim, token())).toMatchObject({
            issued: false,
          });
          const forged = await planted("U", "dU");
          expect(
            await reasons("account_claim_refused", "U", () =>
              redeem("U", forged.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["email_unproven"] });
          expect(await links("U")).toEqual([]);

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
          expect(await links("P")).toEqual([await partyOf("dPA")]);
          expect(await links("P", "TB")).toEqual([]);
          expect(await claims("P", "TB")).toEqual([]);
        }));

      it("another's address: a start matches only the login's own confirmed address, and a claim naming the login for another's record is refused at the token step and at redemption", () =>
        savepoint(async () => {
          await login("X");
          await login("V");
          await giverDonor("dV", "TA", mail("V"));
          expect(
            await reasons("account_claim_started", "X", () => start("X")),
          ).toEqual({ rows: RECEIVED, why: ["no_matching_donor"] });
          expect(await claims("X")).toEqual([]);
          const pending = await planted("X", "dV", false);
          expect(await issue(pending.claim, token())).toMatchObject({
            issued: false,
          });
          const forged = await planted("X", "dV");
          expect(
            await reasons("account_claim_refused", "X", () =>
              redeem("X", forged.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["login_email_changed"] });
          expect(await links("X")).toEqual([]);
          expect(await links("V")).toEqual([]);
        }));

      it("a forged id: the redemption takes only a token, another login's token is refused, the token step is closed to signed-in callers, and another organization's name finds nothing", () =>
        savepoint(async () => {
          await login("F");
          await login("FO");
          await giverDonor("dF", "TA", mail("F"));
          const own = await openAndIssue("F");
          expect(
            await reasons("account_claim_refused", "FO", () =>
              redeem("FO", own.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["wrong_user"] });
          const direct = await act(
            "authenticated",
            inOrg("FO") as never,
            `select public.issue_account_claim_token('${own.claim}', '\\x${digest(token()).toString("hex")}'::bytea) as r`,
          );
          expect(direct.code).toBe("42501");
          expect(
            await reasons("account_claim_refused", "F", () =>
              redeem("F", own.t, "TB"),
            ),
          ).toEqual({ rows: REFUSED, why: ["unknown_token"] });
          expect((await redeem("F", own.t, "TB", "TA")).code).toBe("42501");
          expect(await links("FO")).toEqual([]);
          expect(await links("F", "TB")).toEqual([]);
          expect((await redeem("F", own.t)).rows).toEqual(LINKED);
          expect(await links("F")).toEqual([await partyOf("dF")]);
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
          expect(
            await reasons("account_claim_refused", "R", () =>
              redeem("R", first.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["not_pending"] });
          expect((await redeem("R", second.t)).rows).toEqual(LINKED);
          expect(
            await reasons("account_claim_refused", "R", () =>
              redeem("R", second.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["already_redeemed"] });
          expect(await links("R")).toEqual([await partyOf("dRr")]);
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
          expect(
            await reasons("account_claim_refused", "C", () =>
              redeem("C", issued.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["login_email_changed"] });
          expect(await issue(pending.claim, token())).toMatchObject({
            issued: false,
          });
          expect(await links("C")).toEqual([]);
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
          expect(
            await reasons("account_claim_refused", "D", () =>
              redeem("D", issued.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["contact_changed"] });
          await ownerMark("dD", "TA", "staff");
          expect(
            await reasons("account_claim_refused", "D", () =>
              redeem("D", issued.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["contact_changed"] });
          expect(await links("D")).toEqual([]);
          const again = await openAndIssue("D");
          expect((await redeem("D", again.t)).rows).toEqual(LINKED);
          expect(await links("D")).toEqual([await partyOf("dD")]);
        }));

      it("a worker record another login owns: its donor counts as linked at the start, the token step and the redemption", () =>
        savepoint(async () => {
          await login("K");
          await login("Kw");
          await giverDonor("dK", "TA", mail("K"));
          await db.query(
            "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, $1)",
            [id.TA, await partyOf("dK"), id.Kw],
          );
          expect(
            await reasons("account_claim_started", "K", () => start("K")),
          ).toEqual({ rows: RECEIVED, why: ["donor_already_linked"] });
          expect(await claims("K")).toEqual([]);
          const pending = await planted("K", "dK", false);
          expect(await issue(pending.claim, token())).toMatchObject({
            issued: false,
          });
          const forged = await planted("K", "dK");
          expect(
            await reasons("account_claim_refused", "K", () =>
              redeem("K", forged.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["donor_already_linked"] });
          expect(await links("K")).toEqual([]);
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
          expect(await issue(gonePending.claim, token())).toMatchObject({
            issued: false,
          });
          expect(
            await reasons("account_claim_refused", "G", () =>
              redeem("G", gone.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["login_not_confirmed"] });

          await login("O");
          await giverDonor("dO", "TA", mail("O"));
          expect((await start("O")).rows).toEqual(RECEIVED);
          const [opened] = await claims("O");
          await db.query(
            "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'claim-proof', 'fixture operator')",
            [id.O],
          );
          expect(await issue(opened.id as string, token())).toMatchObject({
            issued: false,
          });
          const forged = await planted("O", "dO");
          expect(
            await reasons("account_claim_refused", "O", () =>
              redeem("O", forged.t),
            ),
          ).toEqual({ rows: REFUSED, why: ["platform_operator"] });
          for (const user of ["G", "O"])
            expect(await links(user), user).toEqual([]);
        }));
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 claim A, carry item 16: a claim that lands while another login's gift is open cannot move that gift to the claimant's record, in either order",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    type Scene = {
      w: World;
      giverLogin: string;
      claimant: string;
      donor: string;
      gift: Record<string, unknown>;
      t: string;
    };

    async function claimAs(
      client: pg.Client,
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
        return (await client.query(sql, params)).rows[0].r as Record<
          string,
          unknown
        >;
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
      const party = (
        await db.query(
          "select public.donor_party_for_insert($1, null, 'Address owner', $2) as p",
          [tenant, email],
        )
      ).rows[0].p as string;
      const donor = (
        await db.query(
          "select private.insert_giver_donor($1, $2, 'Address owner', $3, null) as d",
          [tenant, party, email],
        )
      ).rows[0].d as string;
      await db.query("select set_config('app.current_tenant_id', '', true)");
      return donor;
    }

    async function scene(w: World, claimantGives = false): Promise<Scene> {
      const address = uniqueEmail("claim-address");
      const g = await giver(db, [w.A], [], { email: address });
      const donor = await provenDonor(w.A.tenant, address);
      const gift = answer(
        await step(db, { fund: w.A.fund }, "begin", {
          giver: g,
          lines: [{ fund: w.A.fund, amount: 2500 }],
        }),
      );
      let claimant = g.user;
      if (!claimantGives) {
        await db.query("update auth.users set email = $2 where id = $1", [
          g.user,
          uniqueEmail("moved"),
        ]);
        claimant = randomUUID();
        await db.query(
          "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
          [claimant, address],
        );
        await db.query("delete from authz.memberships where user_id = $1", [
          claimant,
        ]);
      }
      expect(
        await claimAs(
          db,
          claimant,
          w.A.tenant,
          "select public.start_account_claim($1) as r",
          [w.A.tenant],
        ),
      ).toEqual({ status: "received" });
      const claim = (
        await db.query(
          "select id from public.account_claim_requests where tenant_id = $1 and requested_by = $2 and status = 'pending'",
          [w.A.tenant, claimant],
        )
      ).rows[0].id as string;
      const t = token();
      const issued = await db.query(
        "select public.issue_account_claim_token($1, $2) as r",
        [claim, digest(t)],
      );
      await db.query("select set_config('app.current_tenant_id', '', true)");
      expect(issued.rows[0].r).toMatchObject({ issued: true });
      return { w, giverLogin: g.user, claimant, donor, gift, t };
    }

    const redemption = (client: pg.Client, s: Scene) =>
      claimAs(
        client,
        s.claimant,
        s.w.A.tenant,
        "select public.redeem_account_claim($1, $2) as r",
        [s.w.A.tenant, s.t],
      );

    async function outcome(s: Scene) {
      const read = await db.query(
        `select (select d.donor_id from public.donations d where d.id = $1) as gift_donor,
                (select count(*)::int from public.account_links al where al.tenant_id = $2 and al.user_id = $3) as links,
                (select array_agg(coalesce(details->>'reason', details->>'outcome') order by created_at)
                   from public.audit_logs where tenant_id = $2 and user_id = $3 and action = 'account_claim_refused') as refused`,
        [s.gift.donation_id, s.w.A.tenant, s.claimant],
      );
      return read.rows[0] as {
        gift_donor: string | null;
        links: number;
        refused: string[] | null;
      };
    }

    async function committedRace(
      fn: (s: Scene, s1: pg.Client, s2: pg.Client) => Promise<void>,
    ) {
      const s1 = new pg.Client({ connectionString: ADMIN_URL });
      const s2 = new pg.Client({ connectionString: ADMIN_URL });
      await s1.connect();
      await s2.connect();
      let w: World | undefined;
      const users: string[] = [];
      try {
        w = await committedWorld(db);
        await db.query("begin");
        const s = await scene(w);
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
          await removeRest2aTenants(db, { A: w.A, B: w.B } as never);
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

    it("the claim first: it holds the address while it refuses, the gift's settlement waits for it, and the gift lands on the address's record, which no login holds", () =>
      committedRace(async (s, s1, s2) => {
        await s2.query("begin");
        expect(await redemption(s2, s)).toEqual({ status: "refused" });
        await s1.query("begin");
        const settling = settledDonor(s1, s.w.A, s.gift);
        await waitsOn(db, await pidOf(s1), await pidOf(s2));
        await s2.query("commit");
        expect(await settling).toMatchObject({
          outcome: "applied",
          donor: s.donor,
        });
        await s1.query("commit");
        expect(await outcome(s)).toEqual({
          gift_donor: s.donor,
          links: 0,
          refused: ["other_giver"],
        });
      }));

    it("the gift first: its settlement holds the address, the claim waits for it, then refuses the record that now holds another login's gift", () =>
      committedRace(async (s, s1, s2) => {
        await s1.query("begin");
        expect(await settledDonor(s1, s.w.A, s.gift)).toMatchObject({
          outcome: "applied",
          donor: s.donor,
        });
        await s2.query("begin");
        const redeeming = redemption(s2, s);
        await waitsOn(db, await pidOf(s2), await pidOf(s1));
        await s1.query("commit");
        expect(await redeeming).toEqual({ status: "refused" });
        await s2.query("commit");
        expect(await outcome(s)).toEqual({
          gift_donor: s.donor,
          links: 0,
          refused: ["other_giver"],
        });
      }));

    it("the giver's own open gift does not stop their claim, and settles on the record the claim linked", () =>
      inTx(db, async () => {
        const w = await world(db);
        const s = await scene(w, true);
        expect(await redemption(db, s)).toEqual({ status: "linked" });
        const settled = await settledDonor(db, w.A, s.gift);
        expect(settled).toMatchObject({ outcome: "applied", donor: s.donor });
        expect(await outcome(s)).toEqual({
          gift_donor: s.donor,
          links: 1,
          refused: null,
        });
      }));
  },
);
