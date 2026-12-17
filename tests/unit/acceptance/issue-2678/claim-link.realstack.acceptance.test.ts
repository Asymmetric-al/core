import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, keepAs } from "./harness";
import {
  readColumn,
  readRowId,
  readText,
  readRequiredRow,
  readRow,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const CORE_DONOR = "donor.claim-link.example.test";
const secret = () => randomBytes(32).toString("base64url");

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf-8").digest();

const hex = (bytes: Buffer) => `decode('${bytes.toString("hex")}', 'hex')`;
const RECEIVED = [{ r: { status: "received" } }];
const LINKED = [{ r: { status: "linked" } }];
const REFUSED = [{ r: { status: "refused" } }];

type Issued = {
  token: string;
  selector: string;
  sealed: Buffer;
  verifierDigest: Buffer;
  answer: ReturnType<typeof readRow> | null;
  code: string | null;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 claim B: the claim's link is issued from the stored Site for the login's own open claim, on Core's donor name, and lives as long as its token",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Record<string, string> = {};
    const key = (k: string) => (id[k] ??= randomUUID());
    const act = keepAs(db, id);
    const mail = (k: string) => `claim-link-${key(k)}@example.test`;

    async function savepoint(fn: () => Promise<void>) {
      await db.query("savepoint link_case");

      try {
        await fn();
      } finally {
        await db.query("rollback to savepoint link_case");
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

    async function giverDonor(k: string, tenant: string, email: string) {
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

    const inOrg = (sub: string, tenant: string) => ({
      sub,
      headers: { "x-asym-tenant": readText(id[tenant]) },
    });

    const start = (sub: string, tenant = "TA") =>
      act(
        "authenticated",
        inOrg(sub, tenant),
        `select public.start_account_claim('${id[tenant]}') as r`,
      );

    const redeem = (sub: string, token: string, tenant = "TA") =>
      act(
        "authenticated",
        inOrg(sub, tenant),
        `select public.redeem_account_claim('${id[tenant]}', '${token}') as r`,
      );

    async function issue(
      site: string,
      user: string,
      role = "service_role",
    ): Promise<Issued> {
      const token = secret();
      const selector = secret();
      const sealed = randomBytes(64);
      const verifierDigest = randomBytes(32);

      const out = await act(
        role,
        {},
        `select public.issue_account_claim_link('${id[site]}', '${id[user]}', '${selector}', ${hex(
          verifierDigest,
        )}, ${hex(sealed)}, ${hex(sha256(token))}) as r`,
      );

      const answer = out.rows[0]?.r;

      return {
        token,
        selector,
        sealed,
        verifierDigest,
        answer:
          answer === null || answer === undefined ? null : readRow(answer),
        code: out.code,
      };
    }

    const claims = async (user: string, tenant = "TA") =>
      (
        await db.query<{
          id: string;
          status: string;
          token_sha256: Buffer | null;
          token_expires_at: Date | null;
        }>(
          "select id, status, token_sha256, token_expires_at from public.account_claim_requests where tenant_id = $1 and requested_by = $2 order by created_at, id",
          [id[tenant], id[user]],
        )
      ).rows;

    const linksOf = async (user: string) =>
      (
        await db.query<{
          selector: string;
          status: string;
          sealed_credential: Buffer | null;
          expires_at: Date;
        }>(
          `select tenant_id, kind, surface, host, name_generation::int as generation, recipient_user_id,
                  recipient_email_normalized as email, recipient_epoch = private.login_link_epoch(recipient_user_id) as epoch_now,
                  selector, status, seal_version, sealed_credential, expires_at, created_at,
                  extract(epoch from expires_at - created_at)::int as seconds
             from public.protected_action_links
            where recipient_user_id = $1
            order by created_at, selector`,
          [id[user]],
        )
      ).rows;

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");

      for (const t of ["TA", "TB"]) {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'claim link', 'claim-link-' || $1::text)",
          [key(t)],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'E', 'US', 'usd', 'E')",
          [id[t]],
        );
        id[`S${t}`] = readRowId(
          (
            await db.query(
              "insert into public.sites (tenant_id, name, is_default, primary_domain) values ($1, 'Claim link Site', true, $2) returning id",
              [id[t], `claim-link-${id[t]}.give.example.test`],
            )
          ).rows[0],
        );
      }

      await db.query(
        "insert into private.core_surface_hosts (surface, host) values ('donor_account', $1) on conflict (surface) do update set host = excluded.host",
        [CORE_DONOR],
      );
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it("issues one link for the login's own open claim, from the Site's organization: kind account_claim on Core's donor name at generation 0, bound to the login, its confirmed address and its epoch, expiring with the claim's token one hour on; the token then links the login", () =>
      savepoint(async () => {
        await login("U");
        await giverDonor("dU", "TA", mail("U"));
        expect((await start("U")).rows).toEqual(RECEIVED);
        const issued = await issue("STA", "U");
        expect(issued.code).toBeNull();
        expect(issued.answer).toMatchObject({
          issued: true,
          host: CORE_DONOR,
          email: mail("U"),
        });
        const [claim] = await claims("U");
        expect(claim).toMatchObject({ status: "pending" });

        if (!claim?.token_sha256 || !claim.token_expires_at) {
          throw new TypeError(
            "Expected an issued claim with a digest and expiry",
          );
        }

        expect(Buffer.from(claim.token_sha256)).toEqual(sha256(issued.token));
        const links = await linksOf("U");
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({
          tenant_id: id.TA,
          kind: "account_claim",
          surface: "donor_account",
          host: CORE_DONOR,
          generation: 0,
          email: mail("U"),
          epoch_now: true,
          selector: issued.selector,
          status: "issued",
          seal_version: 1,
          seconds: 3600,
        });
        const link = readRequiredRow(links[0]);

        if (!link.sealed_credential) {
          throw new TypeError("Expected a sealed credential");
        }

        expect(Buffer.from(link.sealed_credential)).toEqual(issued.sealed);
        expect(link.expires_at.getTime()).toBe(
          claim.token_expires_at.getTime(),
        );
        expect(
          new Date(readText(readColumn(issued.answer, "expires_at"))).getTime(),
        ).toBe(claim.token_expires_at.getTime());
        expect((await redeem("U", issued.token)).rows).toEqual(LINKED);
      }));

    it("issues for the newly confirmed address when it changes across the claim lock", () =>
      savepoint(async () => {
        const oldEmail = mail("U");
        const newEmail = mail("U-moved");
        await login("U", oldEmail);
        await giverDonor("before-move", "TA", oldEmail);
        await start("U");
        const first = await issue("STA", "U");
        expect(first.answer).toMatchObject({ issued: true, email: oldEmail });

        await giverDonor("other-site", "TB", oldEmail);
        expect((await start("U", "TB")).rows).toEqual(RECEIVED);
        const other = await issue("STB", "U");
        expect(other.answer).toMatchObject({ issued: true, email: oldEmail });

        await db.query("update auth.users set email = $2 where id = $1", [
          id.U,
          newEmail,
        ]);
        await giverDonor("after-move", "TA", newEmail);
        expect((await start("U")).rows).toEqual(RECEIVED);

        const pending = (await claims("U")).filter(
          (c) => c.status === "pending",
        );

        expect(pending).toHaveLength(1);
        await db.query(
          "select set_config('test.claim_address_before_lock', $1, true)",
          [oldEmail],
        );
        await db.query(`
          create or replace function private.login_confirmed_email(p_user_id uuid)
          returns text language sql stable security definer set search_path = '' as $fixture$
            select case when exists (
              select 1 from public.account_claim_requests c
               where c.requested_by = u.id and c.status = 'pending'
                 and c.token_sha256 is null and c.xmax = '0'::xid
            ) then current_setting('test.claim_address_before_lock')
              else public.normalize_email(u.email) end
              from auth.users u
             where u.id = p_user_id and u.email_confirmed_at is not null
               and to_jsonb(u)->>'deleted_at' is null
          $fixture$`);
        const second = await issue("STA", "U");
        expect(second.code).toBeNull();
        expect(second.answer).toMatchObject({ issued: true, email: newEmail });
        const links = await linksOf("U");
        expect(links).toHaveLength(3);
        expect(links.find((l) => l.selector === other.selector)).toMatchObject({
          tenant_id: id.TB,
          status: "issued",
          sealed_credential: other.sealed,
        });
        expect(links.find((l) => l.selector === first.selector)).toMatchObject({
          email: oldEmail,
          status: "replaced",
          sealed_credential: null,
        });
        expect(links.find((l) => l.selector === second.selector)).toMatchObject(
          {
            email: newEmail,
            status: "issued",
          },
        );
        expect(
          (await claims("U")).find((c) => c.id === readRowId(pending[0]))
            ?.token_sha256,
        ).toEqual(sha256(second.token));
      }));

    it("rolls back the token when its issuer cannot attest the locked delivery address", () =>
      savepoint(async () => {
        await login("U");
        await giverDonor("dU", "TA", mail("U"));
        expect((await start("U")).rows).toEqual(RECEIVED);
        await db.query(`
          grant create on schema tenant_guard to tenant_guard;
          set local role tenant_guard;
          create or replace function tenant_guard.issue_account_claim_token(
            p_tenant_id uuid, p_claim_id uuid, p_token_sha256 bytea
          ) returns jsonb language plpgsql volatile parallel unsafe security definer
          set search_path = '' as $fixture$
          begin
            update public.account_claim_requests
               set token_sha256 = p_token_sha256, token_expires_at = now() + interval '1 hour',
                   donor_email_at_issue = email_normalized, donor_email_revision_at_issue = 1
             where tenant_id = p_tenant_id and id = p_claim_id;
            if not found then raise exception 'missing fixture claim'; end if;
            return jsonb_build_object('issued', true, 'email', null);
          end
          $fixture$;
          reset role;
        `);
        const issued = await issue("STA", "U");
        expect(issued.code).toBe("23514");
        await expect(claims("U")).resolves.toEqual([
          expect.objectContaining({
            status: "pending",
            token_sha256: null,
            token_expires_at: null,
          }),
        ]);
        await expect(linksOf("U")).resolves.toEqual([]);
      }));

    it("ending an unsent link expires only its own pending claim and leaves a retry usable", () =>
      savepoint(async () => {
        await login("U");
        await giverDonor("dU", "TA", mail("U"));
        await giverDonor("dUB", "TB", mail("U"));
        await start("U");
        await start("U", "TB");
        const first = await issue("STA", "U");
        const other = await issue("STB", "U");

        const end = () =>
          act(
            "service_role",
            {},
            `select public.end_unsent_protected_link('${first.selector}', ${hex(first.verifierDigest)}) as r`,
          );

        expect((await end()).rows[0]?.r).toMatchObject({ ended: true });
        expect((await claims("U"))[0]).toMatchObject({ status: "expired" });
        expect((await redeem("U", first.token)).rows).toEqual(REFUSED);
        expect((await redeem("U", other.token, "TB")).rows).toEqual(LINKED);
        await start("U");
        const retry = await issue("STA", "U");
        expect((await end()).rows[0]?.r).toMatchObject({ ended: false });
        expect((await redeem("U", retry.token)).rows).toEqual(LINKED);
      }));

    it("a second request replaces the first: one live link per login in an organization, and the first token no longer links", () =>
      savepoint(async () => {
        await login("U");
        await giverDonor("dU", "TA", mail("U"));
        await start("U");
        const first = await issue("STA", "U");
        expect(first.answer).toMatchObject({ issued: true });
        await start("U");
        const second = await issue("STA", "U");
        expect(second.answer).toMatchObject({ issued: true });
        const links = await linksOf("U");
        expect(
          Object.fromEntries(links.map((l) => [l.selector, l.status])),
        ).toEqual({
          [first.selector]: "replaced",
          [second.selector]: "issued",
        });
        expect(
          readColumn(
            links.find((l) => l.selector === first.selector),
            "sealed_credential",
          ),
        ).toBeNull();
        expect((await redeem("U", first.token)).rows).toEqual(REFUSED);
        expect((await redeem("U", second.token)).rows).toEqual(LINKED);
      }));

    it("the organization comes from the stored Site: a claim opened in A and asked through B's Site issues nothing, and A's claim keeps no token", () =>
      savepoint(async () => {
        await login("U");
        await giverDonor("dU", "TA", mail("U"));
        await start("U");
        const issued = await issue("STB", "U");
        expect(issued.answer).toMatchObject({ issued: false });
        expect((await claims("U"))[0]).toMatchObject({
          status: "pending",
          token_sha256: null,
        });
        await expect(linksOf("U")).resolves.toEqual([]);
      }));

    it("issues nothing for a login with no open claim, for another login's claim, after the login's confirmed address changed, or when Core has no donor name", () =>
      savepoint(async () => {
        await login("U");
        await login("V");
        await giverDonor("dU", "TA", mail("U"));
        expect((await issue("STA", "U")).answer).toMatchObject({
          issued: false,
        });

        await start("U");
        expect((await issue("STA", "V")).answer).toMatchObject({
          issued: false,
        });
        expect((await claims("U"))[0]).toMatchObject({ token_sha256: null });

        await db.query("savepoint no_core_name");
        await db.query(
          "delete from private.core_surface_hosts where surface = 'donor_account'",
        );
        expect((await issue("STA", "U")).answer).toMatchObject({
          issued: false,
        });
        await db.query("rollback to savepoint no_core_name");

        await db.query("update auth.users set email = $2 where id = $1", [
          id.U,
          mail("U-moved"),
        ]);
        expect((await issue("STA", "U")).answer).toMatchObject({
          issued: false,
        });
        expect((await claims("U"))[0]).toMatchObject({ token_sha256: null });
        await expect(linksOf("U")).resolves.toEqual([]);
        await expect(linksOf("V")).resolves.toEqual([]);
      }));

    it("only service_role may ask for a claim link: anon and authenticated are refused, and nothing is written", () =>
      savepoint(async () => {
        await login("U");
        await giverDonor("dU", "TA", mail("U"));
        await start("U");

        for (const role of ["anon", "authenticated"]) {
          expect((await issue("STA", "U", role)).code, role).toBe("42501");
        }

        const grants = (
          await db.query(
            `select format('%s.%s(%s)', p.pronamespace::regnamespace, p.proname, oidvectortypes(p.proargtypes)) as fn, coalesce(array_agg(a.grantee::regrole::text order by a.grantee::regrole::text) filter (where a.privilege_type = 'EXECUTE'), '{}') as executes
               from pg_proc p
               left join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a on true
              where p.proname = 'issue_account_claim_link'
              group by p.oid`,
          )
        ).rows;

        expect(grants).toEqual(
          expect.arrayContaining([
            {
              fn: "public.issue_account_claim_link(uuid, uuid, text, bytea, bytea, bytea)",
              executes: ["postgres", "service_role"],
            },
            {
              fn: "tenant_guard.issue_account_claim_link(uuid, uuid, text, bytea, bytea, bytea)",
              executes: ["service_role", "tenant_guard"],
            },
          ]),
        );
        expect(grants).toHaveLength(2);
        expect((await claims("U"))[0]).toMatchObject({ token_sha256: null });
        await expect(linksOf("U")).resolves.toEqual([]);
      }));

    it("a claim's token lives one hour, the longest a link may live", async () => {
      expect(
        readColumn(
          (
            await db.query(
              "select extract(epoch from private.account_claim_token_lifetime())::int as s",
            )
          ).rows[0],
          "s",
        ),
      ).toBe(3600);
    });
  },
);
