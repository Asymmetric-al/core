/**
 * #2255 real-stack acceptance (spec r2 §4 criteria 1-13, the (R) parts) on
 * the CI `migrate` job's database (migrations + seed applied, superuser URL in
 * TENANT_GUARD_IT_ADMIN_DATABASE_URL). Every case runs in a transaction that
 * is rolled back; RLS cases use SET LOCAL ROLE + request.jwt.claim(s).
 * Fails (never skips) in the `migrate` job without the URL (OQ12); skips
 * everywhere else. Owned by Acceptance; implementers must not edit.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  CLAIMS,
  CLAIM_STATUSES,
  COLUMNS,
  INDEXES,
  INVITES,
  INVITE_STATUSES,
  MIGRATION,
  POLICIES,
  ROLLBACK,
  AL2678_D18,
  AL2678_ID_INDEX_D18,
  AL2678_PROOF_D18,
  AL2678_STATUS_D18,
  AL2681_SERVICE_ROLE_D18,
  TABLES,
  body,
  read as readFile,
} from "./harness";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const PRIVS = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
];

const EXCEPTIONS = "docs/security/rls-deny-by-default-exceptions.json";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "OQ12: the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("#2255 claim tables on the real stack", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const id = () => randomUUID();
  const [A, B, DA, DB] = [id(), id(), id(), id()];

  const U = {
    staffA: id(),
    staffA_off: id(),
    staffB: id(),
    r1: id(),
    r2: id(),
  };

  const [cA1, cA2, cB1, iA, iB] = [id(), id(), id(), id(), id()];

  const resultRows = z.array(z.looseObject({}));

  const rows = async (sql: string, p: unknown[] = []) =>
    resultRows.parse((await db.query(sql, p)).rows);

  const one = async (sql: string, p: unknown[] = []) =>
    Object.values((await rows(sql, p))[0] ?? {})[0];

  /**
   * Runs `sql` in a savepoint (optionally as `role` with `sub`), always rolled back; returns rows or the SQLSTATE.
   * Amended by AL-2675 (WP2b, second release; record D-18): a signed-in
   * request acts in the tenant its `x-asym-tenant` header names, where the
   * caller holds a live membership, so `tenant` is sent as that header, as
   * the Data API carries it. Each staff case names its own tenant.
   */
  async function run(
    sql: string,
    p: unknown[] = [],
    role?: string,
    sub?: string,
    tenant?: string,
  ) {
    await db.query("SAVEPOINT s");

    try {
      if (role) {
        const sessionId = await fixtureSessionId(db, role, sub);
        await db.query(`SET LOCAL ROLE ${role}`);
        await db.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
          [
            sub ?? "",
            JSON.stringify({ session_id: sessionId, sub: sub ?? null, role }),
            tenant ? JSON.stringify({ "x-asym-tenant": tenant }) : "",
          ],
        );
      }

      const r = await db.query(sql, p);

      return {
        rows: resultRows.parse(r.rows),
        count: r.rowCount,
        code: undefined,
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw error;
      }

      return {
        rows: [],
        count: 0,
        code: z.object({ code: z.string().optional() }).parse(error).code,
        e: error,
      };
    } finally {
      await db.query("ROLLBACK TO SAVEPOINT s");
    }
  }

  /** The tenant each fixture person's requests name: their own. r2 holds no membership. */
  const TENANT_OF: Record<keyof typeof U, string | undefined> = {
    staffA: A,
    staffA_off: A,
    staffB: B,
    r1: A,
    r2: undefined,
  };

  const as = (who: keyof typeof U, sql: string, p: unknown[] = []) =>
    run(sql, p, "authenticated", U[who], TENANT_OF[who]);

  const errorText = (error: unknown) =>
    error instanceof Error ? error.toString() : String(error);

  const ids = async (who: keyof typeof U, table: string) => {
    const read = await as(who, `SELECT id FROM public.${table} ORDER BY id`);
    expect(
      read.code,
      `${who} reads ${table} without an error (D-18, AL-2678 bot review #41): ${errorText(read.e ?? "")}`,
    ).toBeUndefined();

    return read.rows.map((r) => z.string().parse(r.id));
  };

  const sorted = (...xs: string[]) => [...xs].sort();

  const snap = (t: string) =>
    one(
      `SELECT json_agg(x ORDER BY x.id)::text FROM public.${t} x WHERE tenant_id = $1`,
      [B],
    );

  async function fixture() {
    await db.query(
      `INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'acc2255 a', 'acc2255-a-' || $1::text), ($2::uuid, 'acc2255 b', 'acc2255-b-' || $2::text)`,
      [A, B],
    );
    await db.query("INSERT INTO auth.users (id) SELECT unnest($1::uuid[])", [
      Object.values(U),
    ]);
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active) VALUES
       ($1, $5, 'staff', 'finance', true), ($2, $5, 'staff', 'finance', false),
       ($3, $6, 'staff', 'finance', true), ($4, $5, 'donor', NULL, true)`,
      [U.staffA, U.staffA_off, U.staffB, U.r1, A, B],
    );
    await db.query(
      "INSERT INTO public.donors (id, tenant_id, party_id) VALUES ($1, $2, public.donor_party_for_insert($2, null, null, null)), ($3, $4, public.donor_party_for_insert($4, null, null, null)) -- D-18, AL-2678 WP5 rest 2a. each fixture donor names its Party through the Party writer, as every donor writer must before party_id becomes NOT NULL (r5b)",
      [DA, A, DB, B],
    );
    await db.query(
      `INSERT INTO public.account_claim_requests (id, tenant_id, donor_id, email, requested_by) VALUES
       ($1, $4, $6, 'a1@x.com', $8), ($2, $4, NULL, 'a2@x.com', $9), ($3, $5, $7, 'b1@x.com', NULL)`,
      [cA1, cA2, cB1, A, B, DA, DB, U.r1, U.r2],
    );
    await db.query(
      `INSERT INTO public.legacy_account_invitations (id, tenant_id, donor_id, email) VALUES
       ($1, $3, $5, 'ia@x.com'), ($2, $4, $6, 'ib@x.com')`,
      [iA, iB, A, B, DA, DB],
    );
  }

  /** Each case: BEGIN, fixture, case, ROLLBACK. */
  async function tx(fn: () => Promise<void>) {
    await db.query("BEGIN");

    try {
      await fixture();
      await fn();
    } finally {
      await db.query("ROLLBACK");
    }
  }

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("1: staff see only their tenant; inactive staff see nothing", () =>
    tx(async () => {
      await expect(ids("staffA", CLAIMS)).resolves.toEqual(sorted(cA1, cA2));
      await expect(ids("staffA", INVITES)).resolves.toEqual([iA]);
      await expect(ids("staffB", CLAIMS)).resolves.toEqual([cB1]);
      await expect(ids("staffB", INVITES)).resolves.toEqual([iB]);
      await expect(ids("staffA_off", CLAIMS)).resolves.toEqual([]);
      await expect(ids("staffA_off", INVITES)).resolves.toEqual([]);
    }));

  it("1: staff INSERT/UPDATE/DELETE fail with 42501; B's rows byte-identical", () =>
    tx(async () => {
      for (const t of TABLES) {
        const before = await snap(t);
        const donor = t === CLAIMS ? "NULL" : `'${DA}'`;

        for (const sql of [
          `INSERT INTO public.${t} (tenant_id, donor_id, email) VALUES ('${A}', ${donor}, 'n@x.com')`,
          `UPDATE public.${t} SET email = 'h@x.com' WHERE tenant_id = '${B}'`,
          `UPDATE public.${t} SET email = 'h@x.com' WHERE tenant_id = '${A}'`,
          `DELETE FROM public.${t} WHERE tenant_id = '${B}'`,
          `DELETE FROM public.${t} WHERE tenant_id = '${A}'`,
        ]) {
          expect((await as("staffA", sql)).code, `${t}: ${sql}`).toBe("42501");
        }

        await expect(snap(t)).resolves.toBe(before);
      }
    }));

  it(`2: a requester reads none of the claim rows directly; through the status function nothing of a request whose token they have not redeemed, and after a valid redemption exactly the status and three dates of that one request; another person's request is never visible; INSERT fails with 42501 (${AL2678_D18}; ${AL2678_STATUS_D18})`, () =>
    tx(async () => {
      await expect(ids("r1", CLAIMS)).resolves.toEqual([]);
      await expect(ids("r2", CLAIMS)).resolves.toEqual([]);

      const statusAs = async (
        who: keyof typeof U,
        header: string | undefined,
      ) => {
        const read = await run(
          "SELECT * FROM public.account_claim_status($1)",
          [A],
          "authenticated",
          U[who],
          header,
        );

        expect(
          read.code,
          `${who}'s status read answers without an error (D-16): ${errorText(read.e ?? "")}`,
        ).toBeUndefined();

        return read;
      };

      const status = (who: keyof typeof U) => statusAs(who, A);

      for (const who of ["r1", "r2"] as const) {
        expect((await status(who)).rows, `${who}: unredeemed`).toEqual([]);
        expect(
          (await statusAs(who, TENANT_OF[who])).rows,
          `${who}: unredeemed, as the fixture sends it`,
        ).toEqual([]);
      }

      await db.query(
        "UPDATE auth.users SET email = 'a1@x.com', email_confirmed_at = now() WHERE id = $1",
        [U.r1],
      );
      await db.query(
        "UPDATE public.donors SET email = 'a1@x.com' WHERE id = $1",
        [DA],
      );
      await db.query(
        "UPDATE private.donor_email_provenance SET email_source = 'staff' WHERE tenant_id = $1 AND donor_id = $2",
        [A, DA],
      );
      const token = randomBytes(32).toString("base64url");
      await expect(
        one("SELECT public.issue_account_claim_token($1, $2) ->> 'issued'", [
          cA1,
          createHash("sha256").update(token, "utf-8").digest(),
        ]),
      ).resolves.toBe("true");
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");

      for (const who of ["r1", "r2"] as const) {
        expect((await status(who)).rows, `${who}: token issued`).toEqual([]);
      }

      await db.query("SAVEPOINT redeem");
      await db.query("SET LOCAL ROLE authenticated");
      await db.query(
        "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
        [
          U.r1,
          JSON.stringify({ sub: U.r1, role: "authenticated" }),
          JSON.stringify({ "x-asym-tenant": A }),
        ],
      );

      const redeemed = await one(
        "SELECT public.redeem_account_claim($1, $2) ->> 'status'",
        [A, token],
      );

      await db.query("RESET ROLE");
      await db.query(
        "SELECT set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
      );
      await db.query("RELEASE SAVEPOINT redeem");
      expect(redeemed).toBe("linked");
      const own = await status("r1");
      expect(own.rows).toHaveLength(1);
      const [request] = own.rows;

      if (!request) {
        throw new Error("Missing redeemed request");
      }

      expect(Object.keys(request).sort()).toEqual([
        "created_at",
        "resolved_at",
        "status",
        "updated_at",
      ]);
      expect(request.status).toBe("verified");
      expect(request.resolved_at).not.toBeNull();

      for (const [label, header] of [
        ["redeemed, no header", undefined],
        ["redeemed, the other organization's header", B],
      ] as const) {
        expect((await statusAs("r1", header)).rows, label).toEqual([]);
      }

      expect((await status("r2")).rows, "another person's request").toEqual([]);
      await expect(ids("r1", CLAIMS)).resolves.toEqual([]);
      await expect(ids("r2", CLAIMS)).resolves.toEqual([]);
      expect((await statusAs("staffA", A)).rows).toEqual([]);

      const ins = await as(
        "r1",
        `INSERT INTO public.account_claim_requests (tenant_id, email, requested_by) VALUES ($1, 'me@x.com', $2)`,
        [A, U.r1],
      );

      expect(ins.code).toBe("42501");
    }));

  it("3: non-staff see 0 invitations; anon has no privilege; authenticated holds SELECT only", () =>
    tx(async () => {
      await expect(ids("r1", INVITES)).resolves.toEqual([]);
      await expect(ids("r2", INVITES)).resolves.toEqual([]);

      for (const t of TABLES) {
        expect((await run(`SELECT 1 FROM public.${t}`, [], "anon")).code).toBe(
          "42501",
        );
      }

      await expect(privileges()).resolves.toEqual(EXPECTED_PRIVS);
    }));

  const EXPECTED_PRIVS = TABLES.flatMap((t) =>
    PRIVS.flatMap((p) => [
      `anon ${t} ${p} f`,
      `authenticated ${t} ${p} ${p === "SELECT" ? "t" : "f"}`,
    ]),
  ).sort();

  const privileges = async () =>
    (
      await rows(
        `SELECT r || ' ' || t || ' ' || p || ' ' || CASE WHEN has_table_privilege(r, 'public.' || t, p) THEN 't' ELSE 'f' END AS v
         FROM unnest(array['anon', 'authenticated']) r, unnest($1::text[]) t, unnest($2::text[]) p`,
        [TABLES, PRIVS],
      )
    )
      .map((r) => z.string().parse(r.v))
      .sort();

  it("4: after hosted-style GRANT ALL to anon/authenticated, re-applying the forward file restores criterion 3", () =>
    tx(async () => {
      await db.query(
        `GRANT ALL ON public.${CLAIMS}, public.${INVITES} TO anon, authenticated, PUBLIC`,
      );
      await db.query(body(MIGRATION));
      await expect(privileges()).resolves.toEqual(EXPECTED_PRIVS);

      const pub = await one(
        `SELECT count(*)::int FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid IN ('public.${CLAIMS}'::regclass, 'public.${INVITES}'::regclass) AND a.grantee = 0`,
      );

      expect(pub, "no PUBLIC grant").toBe(0);
    }));

  it("5: a cross-tenant donor fails 23503 on the composite FK; NULL donor_id: claim ok, invitation 23502", () =>
    tx(async () => {
      for (const t of TABLES) {
        const r = await run(
          `INSERT INTO public.${t} (tenant_id, donor_id, email) VALUES ($1, $2, 'x@x.com')`,
          [A, DB],
        );

        expect(r.code, t).toBe("23503");

        const def = await one(
          "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2",
          [
            `public.${t}`,
            z.object({ constraint: z.string() }).parse(r.e).constraint,
          ],
        );

        expect(def).toBe(
          "FOREIGN KEY (tenant_id, donor_id) REFERENCES donors(tenant_id, id)",
        );
      }

      const ok = await run(
        "INSERT INTO public.account_claim_requests (tenant_id, donor_id, email) VALUES ($1, NULL, 'x@x.com')",
        [A],
      );

      expect(ok.code).toBeUndefined();

      const inv = await run(
        "INSERT INTO public.legacy_account_invitations (tenant_id, donor_id, email) VALUES ($1, NULL, 'x@x.com')",
        [A],
      );

      expect(inv.code).toBe("23502");
    }));

  it("6: out-of-set status fails 23514, every listed status is accepted; defaults pending/sent", () =>
    tx(async () => {
      for (const [t, set] of [
        [CLAIMS, CLAIM_STATUSES],
        [INVITES, INVITE_STATUSES],
      ] as const) {
        const ins = (s: string) =>
          run(
            `INSERT INTO public.${t} (tenant_id, donor_id, email, status) VALUES ($1, $2, 'x@x.com', $3)`,
            [A, DA, s],
          );

        for (const bad of ["bogus", "Pending", "SENT", ""]) {
          expect((await ins(bad)).code, `${t} ${bad}`).toBe("23514");
        }

        for (const s of set) {
          expect((await ins(s)).code, `${t} ${s}`).toBeUndefined();
        }
      }

      await expect(
        one("SELECT status FROM public.account_claim_requests WHERE id = $1", [
          cA1,
        ]),
      ).resolves.toBe("pending");
      await expect(
        one(
          "SELECT status FROM public.legacy_account_invitations WHERE id = $1",
          [iA],
        ),
      ).resolves.toBe("sent");
    }));

  it("7: an invitation without expires_at expires now() + 7 days (±1 minute)", () =>
    tx(async () => {
      const drift = await one(
        "SELECT abs(extract(epoch FROM expires_at - (clock_timestamp() + interval '7 days')))::float FROM public.legacy_account_invitations WHERE id = $1",
        [iA],
      );

      expect(z.number().parse(drift)).toBeLessThanOrEqual(60);
    }));

  it("8: email_normalized = normalize_email(email), follows UPDATE, can't be written; blank email 23514", () =>
    tx(async () => {
      for (const t of TABLES) {
        for (const [raw, want] of [
          [" Foo@Bar.COM ", "foo@bar.com"],
          ["ＦＯＯ@ＢＡＲ.ＣＯＭ", "foo@bar.com"],
        ]) {
          const r = await run(
            `INSERT INTO public.${t} (tenant_id, donor_id, email) VALUES ($1, $2, $3) RETURNING email, email_normalized, public.normalize_email(email) AS n`,
            [A, DA, raw],
          );

          expect(r.rows, `${t} ${raw}`).toEqual([
            { email: raw, email_normalized: want, n: want },
          ]);
        }

        const k = t === CLAIMS ? cA1 : iA;

        const up = await run(
          `UPDATE public.${t} SET email = ' Other@X.COM' WHERE id = $1 RETURNING email_normalized`,
          [k],
        );

        expect(up.rows).toEqual([{ email_normalized: "other@x.com" }]);
        expect(
          (
            await run(
              `INSERT INTO public.${t} (tenant_id, donor_id, email, email_normalized) VALUES ($1, $2, 'a@x.com', 'a@x.com')`,
              [A, DA],
            )
          ).code,
        ).toBe("428C9");
        expect(
          (
            await run(
              `UPDATE public.${t} SET email_normalized = 'b@x.com' WHERE id = $1`,
              [k],
            )
          ).code,
        ).toBe("428C9");

        for (const blank of ["   ", "", " \u00A0\u3000"]) {
          expect(
            (
              await run(
                `INSERT INTO public.${t} (tenant_id, donor_id, email) VALUES ($1, $2, $3)`,
                [A, DA, blank],
              )
            ).code,
            `${t} ${JSON.stringify(blank)}`,
          ).toBe("23514");
        }

        await expect(
          one(
            `SELECT count(*)::int FROM public.${t} WHERE email_normalized IS DISTINCT FROM public.normalize_email(email)`,
          ),
        ).resolves.toBe(0);
      }
    }));

  it("9: link_token_sha256 takes exactly 32 bytes with an expiry; raw secrets 23514; duplicates 23505", () =>
    tx(async () => {
      const put = (hash: string | null, exp: string | null, t = A, d = DA) =>
        run(
          `INSERT INTO public.legacy_account_invitations (tenant_id, donor_id, email, link_token_sha256, link_token_expires_at)
         VALUES ($1, $2, 'x@x.com', ${hash ?? "NULL"}, ${exp ?? "NULL"})`,
          [t, d],
        );

      const h32 = "sha256('acc2255-token'::bytea)";
      const exp = "now() + interval '1 hour'";
      expect((await put(h32, exp)).code).toBeUndefined();

      for (const raw of [
        "sha224('t'::bytea)",
        `convert_to(repeat('ab', 28), 'UTF8')`,
        `convert_to('123456', 'UTF8')`,
        `convert_to('https://p.supabase.co/auth/v1/verify?token=' || repeat('ab', 28) || '&type=invite', 'UTF8')`,
        `convert_to(encode(sha256('t'::bytea), 'hex'), 'UTF8')`,
        "''::bytea",
      ]) {
        expect((await put(raw, exp)).code, raw).toBe("23514");
      }

      expect((await put(h32, null)).code).toBe("23514");
      expect((await put(null, exp)).code).toBe("23514");
      expect((await put(null, null)).code).toBeUndefined();

      const dup = await run(
        `INSERT INTO public.legacy_account_invitations (tenant_id, donor_id, email, link_token_sha256, link_token_expires_at)
       VALUES ($1, $2, 'x@x.com', ${h32}, ${exp}), ($3, $4, 'y@x.com', ${h32}, ${exp})`,
        [A, DA, B, DB],
      );

      expect(dup.code).toBe("23505");

      const named = await rows(
        `SELECT c.relname || '.' || a.attname AS col FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.oid IN ('public.${CLAIMS}'::regclass, 'public.${INVITES}'::regclass) AND a.attnum > 0 AND NOT a.attisdropped
         AND a.attname ~* '(token|otp|link|secret|url)' ORDER BY 1`,
      );

      expect(named.map((r) => r.col)).toEqual([
        `${CLAIMS}.token_expires_at`,
        `${CLAIMS}.token_redeemed_at`,
        `${CLAIMS}.token_sha256`,
        `${INVITES}.link_token_expires_at`,
        `${INVITES}.link_token_sha256`,
      ]);

      for (const raw of [
        "convert_to('123456', 'UTF8')",
        "sha224('t'::bytea)",
      ]) {
        expect(
          (
            await run(
              `UPDATE public.${CLAIMS} SET token_sha256 = ${raw}, token_expires_at = now() WHERE id = $1`,
              [cA1],
            )
          ).code,
          raw,
        ).toBe("23514");
      }

      const comment = await one(
        `SELECT col_description('public.${INVITES}'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.${INVITES}'::regclass AND attname = 'link_token_sha256'))`,
      );

      expect(comment).toMatch(/never/i);
      expect(comment).toMatch(/raw/i);
    }));

  it(`10: RLS enabled + forced, exactly the 2 SELECT policies to authenticated and the guard's isolation policy, owner super/bypassrls, not an exception (${AL2678_D18}; D-18, AL-2675: WP2c rest B moved the two staff reads to the staff-read helper)`, () =>
    tx(async () => {
      const flags = await rows(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, r.rolsuper OR r.rolbypassrls AS owner_ok
       FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE c.oid IN ('public.${CLAIMS}'::regclass, 'public.${INVITES}'::regclass) ORDER BY 1`,
      );

      expect(flags).toEqual(
        TABLES.map((t) => ({
          relname: t,
          relrowsecurity: true,
          relforcerowsecurity: true,
          owner_ok: true,
        })),
      );

      const pols = await rows(
        `SELECT tablename, policyname, cmd, roles::text[] AS roles, permissive, with_check,
              qual FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY($1) AND 'authenticated' = ANY(roles) ORDER BY 1, 2`,
        [TABLES],
      );

      await expect(
        rows(
          `SELECT tablename, cmd, roles::text[] AS roles, qual, with_check FROM pg_policies
           WHERE schemaname = 'public' AND tablename = ANY($1) AND NOT ('authenticated' = ANY(roles))`,
          [TABLES],
        ),
      ).resolves.toEqual([
        {
          tablename: CLAIMS,
          cmd: "ALL",
          roles: ["tenant_guard"],
          qual: "(tenant_id = tenant_guard.current_tenant_id())",
          with_check: "(tenant_id = tenant_guard.current_tenant_id())",
        },
      ]);

      const REQ =
        /^\(requested_by = \( SELECT auth\.uid\(\) AS uid\)\)$|^\(\( SELECT auth\.uid\(\) AS uid\) = requested_by\)$/;

      for (const p of pols) {
        p.qual = z.string().parse(p.qual).replace(REQ, "requester");
      }

      // Amended by AL-2675 (WP2b, second release; record D-18): the staff
      // policies keep their names, roles and command and read the request's
      // tenant and the staff class of its one assignment, as whole
      // sub-selects. The requester's own read is a named exception that ends
      // in WP5 (activation review Q4), unchanged. As exact as before.
      expect(pols).toEqual(
        POLICIES.map(([t, n]) => ({
          tablename: t,
          policyname: n,
          cmd: "SELECT",
          roles: ["authenticated"],
          permissive: "PERMISSIVE",
          with_check: null,
          qual: n.endsWith("_requester_select") ? "requester" : STAFF_NOW,
        })),
      );

      if (!existsSync(EXCEPTIONS)) {
        return;
      }

      for (const t of TABLES) {
        expect(readFile(EXCEPTIONS)).not.toContain(t);
      }
    }));

  it(`11: PKs (tenant_id, id), tenant FK, composite donor FKs, user FKs ON DELETE SET NULL, exact columns and indexes (${AL2678_ID_INDEX_D18}; ${AL2678_PROOF_D18})`, () =>
    tx(async () => {
      for (const t of TABLES) {
        const cons = (
          await rows(
            `SELECT (contype::text || ' ' || pg_get_constraintdef(oid)) COLLATE "C" AS d FROM pg_constraint
           WHERE conrelid = $1::regclass AND contype IN ('p', 'f') ORDER BY 1`,
            [`public.${t}`],
          )
        ).map((r) => r.d);

        const user =
          t === CLAIMS ? ["requested_by", "resolved_by"] : ["invited_by"];

        expect(cons).toEqual(
          [
            "f FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT",
            "f FOREIGN KEY (tenant_id, donor_id) REFERENCES donors(tenant_id, id)",
            ...user.map(
              (c) =>
                `f FOREIGN KEY (${c}) REFERENCES auth.users(id) ON DELETE SET NULL`,
            ),
            "p PRIMARY KEY (tenant_id, id)",
          ].sort(),
        );

        const cols = await rows(
          `SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull,
                CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END AS def,
                CASE WHEN a.attgenerated = 's' THEN pg_get_expr(d.adbin, d.adrelid) END AS gen
         FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
         WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
          [`public.${t}`],
        );

        const compare = (a: readonly unknown[], b: readonly unknown[]) => {
          const left = a.join(",");
          const right = b.join(",");

          if (left === right) {
            return 0;
          }

          return left < right ? -1 : 1;
        };

        expect(
          cols
            .map((c) => [c.attname, c.type, c.attnotnull, c.def, c.gen])
            .sort(compare),
        ).toEqual([...COLUMNS[t]].sort(compare));

        const idx = (
          await rows(
            "SELECT pg_get_indexdef(indexrelid) AS d FROM pg_index WHERE indrelid = $1::regclass",
            [`public.${t}`],
          )
        ).map((r) =>
          z
            .string()
            .parse(r.d)
            .replace(/^CREATE (UNIQUE )?INDEX \S+ ON/, "$1INDEX ON"),
        );

        expect(idx.sort()).toEqual([...INDEXES[t]].sort());
      }
    }));

  /** Name-level catalog snapshot (no oids) of everything the forward file could touch. */
  const catalog = async () =>
    (
      await rows(`
        SELECT 'rel ' || n.nspname || '.' || c.relname || ' ' || c.relkind::text || ' rls=' || c.relrowsecurity || c.relforcerowsecurity || ' acl=' || coalesce((SELECT string_agg(a.grantee::regrole::text || ':' || a.privilege_type, ',' ORDER BY a.grantee::regrole::text, a.privilege_type) FROM aclexplode(c.relacl) a), '-') AS v
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
        UNION ALL SELECT 'con ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) || ' ' || convalidated FROM pg_constraint
        UNION ALL SELECT 'pol ' || schemaname || '.' || tablename || ' ' || policyname || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') FROM pg_policies
        UNION ALL SELECT 'idx ' || pg_get_indexdef(indexrelid) FROM pg_index WHERE indrelid::regclass::text NOT LIKE 'pg_toast.%'
        UNION ALL SELECT 'typ ' || n.nspname || '.' || t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
        UNION ALL SELECT 'fn ' || oid::regprocedure::text || ' ' || coalesce(proacl::text, '-') FROM pg_proc
        UNION ALL SELECT 'col ' || attrelid::regclass || '.' || attname || ' ' || coalesce(col_description(attrelid, attnum), '') FROM pg_attribute WHERE attnum > 0 AND NOT attisdropped
          AND attrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)`)
    )
      .map((r) => z.string().parse(r.v))
      .sort();

  const ours = (v: string) =>
    /account_claim_requests|legacy_account_invitations/.test(v);

  /**
   * Amended by AL-2675 (WP2b, second release; record D-18): a later
   * migration rewrites the two staff policies this file creates, so applying
   * this file again restores its own text for those two and for nothing
   * else. The catalog rows the file changes are exactly those two.
   */
  const STAFF_NOW =
    "((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.staff_read() AS staff_read))";

  const rewrittenLater = (v: string) =>
    /^pol public\.(account_claim_requests account_claim_requests_staff_select|legacy_account_invitations legacy_account_invitations_staff_select|account_claim_requests account_claim_requests_requester_select) /.test(
      v,
    ) ||
    /token_sha256|token_expires_at|token_redeemed_at|donor_email_at_issue|donor_email_revision_at_issue|account_claim_requests tenant_guard_isolation/.test(
      v,
    );

  const regranted = (v: string) =>
    /^rel public\.(account_claim_requests|legacy_account_invitations) /.test(v)
      ? v.replaceAll(
          /,?service_role:(MAINTAIN|REFERENCES|TRIGGER|TRUNCATE)/g,
          "",
        )
      : v;

  it(`12: re-applying the forward file succeeds twice; the second changes nothing, the first only restores its own text of the two staff policies a later migration rewrote and the requester policy a later one dropped, and gives service_role back the four privileges a later migration revoked from its two tables (${AL2678_D18}; ${AL2678_PROOF_D18}; ${AL2681_SERVICE_ROLE_D18})`, () =>
    tx(async () => {
      const before = await catalog();
      await db.query(body(MIGRATION));
      const once = await catalog();
      await db.query(body(MIGRATION));
      await expect(catalog()).resolves.toEqual(once);
      expect(
        once
          .filter((v) => !before.includes(v))
          .map((v) => v.split(" ").slice(0, 3).join(" "))
          .sort(),
      ).toEqual([
        "pol public.account_claim_requests account_claim_requests_requester_select",
        "pol public.account_claim_requests account_claim_requests_staff_select",
        "pol public.legacy_account_invitations legacy_account_invitations_staff_select",
        "rel public.account_claim_requests r",
        "rel public.legacy_account_invitations r",
      ]);
      expect(
        once
          .filter((v) => v.startsWith("rel ") && !before.includes(v))
          .map(regranted)
          .sort(),
      ).toEqual(
        before.filter((v) => v.startsWith("rel ") && !once.includes(v)).sort(),
      );
      expect(once.filter((v) => !rewrittenLater(v)).map(regranted)).toEqual(
        before.filter((v) => !rewrittenLater(v)).map(regranted),
      );
    }));

  it(`13: rollback removes both tables and nothing else; #2254 survives; forward re-creates them (the two staff policies in this file text) (${AL2678_D18}; the later claim columns, constraints, index, guard policy and guard grants are not this file's; ${AL2678_ID_INDEX_D18}; ${AL2678_PROOF_D18}; ${AL2681_SERVICE_ROLE_D18})`, () =>
    tx(async () => {
      await db.query(
        "DELETE FROM public.legacy_account_invitations; DELETE FROM public.account_claim_requests",
      );
      const before = await catalog();
      await db.query(body(ROLLBACK));
      const after = await catalog();

      for (const t of TABLES) {
        await expect(
          one("SELECT to_regclass($1)::text", [`public.${t}`]),
        ).resolves.toBeNull();
      }

      expect(
        after.filter((v) => !before.includes(v)),
        "rollback added nothing",
      ).toEqual([]);
      expect(
        before.filter((v) => !after.includes(v) && !ours(v)),
        "rollback removed only #2255 objects",
      ).toEqual([]);
      await expect(
        one("SELECT to_regprocedure('public.normalize_email(text)')::text"),
      ).resolves.toBe("normalize_email(text)");
      await expect(
        one(
          `SELECT count(*)::int FROM pg_attribute WHERE attrelid = 'public.donors'::regclass AND attname IN ('email_normalized', 'email_verified_at') AND NOT attisdropped`,
        ),
      ).resolves.toBe(2);
      await db.query(body(MIGRATION));

      for (const table of TABLES) {
        await db.query(`alter table public.${table} drop constraint ${table}_tenant_id_fkey,
          add constraint ${table}_tenant_id_fkey foreign key (tenant_id) references public.tenants(id) on delete restrict`);
      }

      const withoutGuardGrants = (v: string) =>
        v.startsWith("rel public.account_claim_requests ")
          ? v.replaceAll(/,?tenant_guard:(INSERT|SELECT|UPDATE)/g, "")
          : v;

      const notThisFile = (v: string) =>
        rewrittenLater(v) || v.includes("account_claim_requests_id_idx");

      expect(
        before.filter((v) => v.includes("account_claim_requests_id_idx")),
      ).toHaveLength(3);
      expect(
        (await catalog())
          .filter((v) => !notThisFile(v))
          .map(withoutGuardGrants)
          .map(regranted),
      ).toEqual(
        before
          .filter((v) => !notThisFile(v))
          .map(withoutGuardGrants)
          .map(regranted),
      );
    }));
});
