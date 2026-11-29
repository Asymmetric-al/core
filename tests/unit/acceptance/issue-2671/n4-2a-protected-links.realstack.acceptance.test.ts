import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Answer = Record<string, unknown>;

const digest = (text: string) => createHash("sha256").update(text).digest();
const selector = () => randomBytes(32).toString("base64url");

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 2a: protected-action link records are bound to their organization's name and generation, used once, replaced by a newer link and ended by the login's epoch; nothing reaches them but service_role's named calls (real stack)",
  () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const hostA = `n4-2a-a-${tenantA.slice(0, 8)}.example.test`;
    const hostB = `n4-2a-b-${tenantB.slice(0, 8)}.example.test`;
    const hostClaimed = `n4-2a-c-${tenantA.slice(0, 8)}.example.test`;
    const users: string[] = [];
    let generationA = 0;
    let generationB = 0;
    let generationClaimed = 0;

    async function readyName(
      host: string,
      tenant: string,
      surfaces: string[],
      ready = true,
    ): Promise<number> {
      const proofs = ready
        ? ", attached_at, routing_proved_at, https_proved_at, sign_in_ready_at"
        : "";
      const values = ready ? ", now(), now(), now(), now()" : "";
      const row = await admin.query(
        `insert into public.site_domains (host, tenant_id, surfaces, expected_project, control_proved_at${proofs})
         values ($1, $2, $3, 'donor', now()${values}) returning generation`,
        [host, tenant, surfaces],
      );
      return Number(row.rows[0].generation);
    }

    async function login() {
      const user = randomUUID();
      await admin.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [user, `n4-2a-${user}@example.test`],
      );
      users.push(user);
      return { user, email: `n4-2a-${user}@example.test` };
    }

    async function asService<T>(run: (c: pg.Client) => Promise<T>) {
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      try {
        await c.query("set role service_role");
        return await run(c);
      } finally {
        await c.end().catch(() => undefined);
      }
    }

    const call = (sql: string, params: unknown[]) =>
      asService(async (c) => (await c.query(sql, params)).rows[0].r as Answer);

    const callCode = (sql: string, params: unknown[]) =>
      asService(async (c) => {
        try {
          await c.query(sql, params);
          return null;
        } catch (error) {
          return (error as { code?: string }).code ?? "unknown";
        }
      });

    async function issue(
      who: { user: string; email: string },
      options: {
        generation?: number;
        surface?: string;
        kind?: string;
        lifetime?: number;
      } = {},
    ) {
      const link = { selector: selector(), verifier: randomBytes(32) };
      const answer = await call(
        "select public.issue_protected_link($1, $2, $3, $4, $5, $6, $7, $8, $9) as r",
        [
          options.generation ?? generationA,
          options.surface ?? "staff",
          options.kind ?? "recovery",
          who.user,
          who.email,
          link.selector,
          digest(`v:${link.verifier.toString("hex")}`),
          randomBytes(60),
          options.lifetime ?? 1800,
        ],
      );
      return { ...link, answer };
    }

    const redeem = (
      link: { selector: string; verifier: Buffer },
      generation: number,
      landing: Buffer,
      verifier = link.verifier,
    ) =>
      call("select public.redeem_protected_link($1, $2, $3, $4) as r", [
        link.selector,
        digest(`v:${verifier.toString("hex")}`),
        generation,
        landing,
      ]);

    const landing = () => digest(randomUUID());

    beforeAll(async () => {
      await admin.connect();
      for (const [tenant, label] of [
        [tenantA, "a"],
        [tenantB, "b"],
      ] as const)
        await admin.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, $2, 'n4-2a-' || $1::text)",
          [tenant, `n4 2a ${label}`],
        );
      generationA = await readyName(hostA, tenantA, [
        "donor_account",
        "staff",
        "missionary",
      ]);
      generationB = await readyName(hostB, tenantB, ["donor_account", "staff"]);
      generationClaimed = await readyName(
        hostClaimed,
        tenantA,
        ["staff"],
        false,
      );
    });

    afterAll(async () => {
      try {
        await admin.query(
          "delete from public.protected_action_links where tenant_id = any($1::uuid[])",
          [[tenantA, tenantB]],
        );
        await admin.query(
          "delete from private.login_link_epochs where user_id = any($1::uuid[])",
          [users],
        );
        await admin.query(
          "delete from public.site_domains where tenant_id = any($1::uuid[])",
          [[tenantA, tenantB]],
        );
        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
        await admin.query(
          "delete from public.tenants where id = any($1::uuid[])",
          [[tenantA, tenantB]],
        );
      } finally {
        await admin.end();
      }
    });

    it("forces row security on both tables and gives PUBLIC, anon and authenticated nothing; service_role reads three columns of the link table and nothing of the epochs", async () => {
      const tables = await admin.query(
        `select c.relname, c.relrowsecurity, c.relforcerowsecurity
           from pg_class c
          where c.oid in ('public.protected_action_links'::regclass, 'private.login_link_epochs'::regclass)
          order by c.relname`,
      );
      expect(tables.rows).toEqual([
        {
          relname: "login_link_epochs",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "protected_action_links",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
      ]);
      const privileges = await admin.query(
        `select r.rolname, t.name, p.privilege,
                has_table_privilege(r.rolname, t.name, p.privilege) as on_table,
                has_any_column_privilege(r.rolname, t.name, case when p.privilege in ('SELECT','INSERT','UPDATE','REFERENCES') then p.privilege else 'SELECT' end)
                  and p.privilege in ('SELECT','INSERT','UPDATE','REFERENCES') as on_columns
           from (values ('anon'), ('authenticated'), ('service_role')) as r(rolname)
          cross join (values ('public.protected_action_links'), ('private.login_link_epochs')) as t(name)
          cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER'), ('MAINTAIN')) as p(privilege)`,
      );
      const granted = privileges.rows
        .filter((row) => row.on_table || row.on_columns)
        .map((row) => `${row.rolname} ${row.name} ${row.privilege}`);
      expect(granted).toEqual([
        "service_role public.protected_action_links SELECT",
      ]);
      const columns = await admin.query(
        `select a.attname from pg_attribute a
          where a.attrelid = 'public.protected_action_links'::regclass and a.attnum > 0 and not a.attisdropped
            and has_column_privilege('service_role', 'public.protected_action_links', a.attname, 'SELECT')
          order by a.attname`,
      );
      expect(columns.rows.map((row) => row.attname)).toEqual([
        "landing_digest",
        "selector",
        "tenant_id",
      ]);
      const nameColumns = await admin.query(
        `select a.attname from pg_attribute a
          where a.attrelid = 'public.site_domains'::regclass and a.attnum > 0 and not a.attisdropped
            and has_column_privilege('service_role', 'public.site_domains', a.attname, 'SELECT')
          order by a.attname`,
      );
      expect(nameColumns.rows.map((row) => row.attname)).toEqual([
        "generation",
        "tenant_id",
      ]);
      expect(
        (
          await admin.query(
            "select has_table_privilege('service_role', 'public.site_domains', 'SELECT') as t",
          )
        ).rows[0].t,
      ).toBe(false);
    });

    it("lets only service_role execute the link and epoch calls", async () => {
      const calls = await admin.query(
        `select p.oid::regprocedure::text as signature,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role
           from pg_proc p
          where p.pronamespace in ('public'::regnamespace, 'tenant_guard'::regnamespace)
            and p.proname in ('issue_protected_link', 'redeem_protected_link', 'seal_protected_landing',
                              'read_protected_landing', 'open_protected_landing', 'consume_protected_landing',
                              'advance_login_link_epoch', 'login_recovery_unused', 'take_link_issuance')
          order by 1`,
      );
      expect(calls.rows.length).toBeGreaterThanOrEqual(10);
      for (const row of calls.rows) {
        expect(row.anon, row.signature).toBe(false);
        expect(row.authenticated, row.signature).toBe(false);
        expect(row.service_role, row.signature).toBe(true);
      }
    });

    it("issues a link only on a ready name that serves the surface, stores only digests and sealed bytes, and answers the name's host", async () => {
      const who = await login();
      const link = await issue(who);
      expect(link.answer).toMatchObject({ issued: true, host: hostA });
      const stored = await admin.query(
        "select tenant_id, name_generation, host, surface, kind, status, verifier_digest, sealed_credential, recipient_user_id from public.protected_action_links where selector = $1",
        [link.selector],
      );
      expect(stored.rows[0]).toMatchObject({
        tenant_id: tenantA,
        name_generation: String(generationA),
        host: hostA,
        surface: "staff",
        kind: "recovery",
        status: "issued",
        recipient_user_id: who.user,
      });
      expect(
        (stored.rows[0].verifier_digest as Buffer).includes(link.verifier),
      ).toBe(false);

      expect(
        (await issue(who, { surface: "missionary", generation: generationB }))
          .answer,
      ).toEqual({ issued: false });
      expect(
        (await issue(who, { generation: generationClaimed })).answer,
      ).toEqual({ issued: false });
      expect((await issue(who, { lifetime: 7200 })).answer).toEqual({
        issued: false,
      });
    });

    it("refuses a wrong verifier, another organization's name, an expired link and a link replaced by a newer one of its kind, all alike", async () => {
      const who = await login();
      const first = await issue(who);
      const wrong = await redeem(
        first,
        generationA,
        landing(),
        randomBytes(32),
      );
      expect(wrong).toEqual({ status: "refused" });
      expect(await redeem(first, generationB, landing())).toEqual({
        status: "refused",
      });

      const newer = await issue(who);
      expect(newer.answer).toMatchObject({ issued: true });
      expect(await redeem(first, generationA, landing())).toEqual({
        status: "refused",
      });
      const replaced = await admin.query(
        "select status, sealed_credential from public.protected_action_links where selector = $1",
        [first.selector],
      );
      expect(replaced.rows[0]).toEqual({
        status: "replaced",
        sealed_credential: null,
      });

      await admin.query(
        "update public.protected_action_links set created_at = now() - interval '40 minutes', expires_at = now() - interval '1 second' where selector = $1",
        [newer.selector],
      );
      expect(await redeem(newer, generationA, landing())).toEqual({
        status: "refused",
      });
    });

    it("redeems once, hands back the sealed credential once, resumes for the same landing session and answers a replay to any other", async () => {
      const who = await login();
      const link = await issue(who);
      const mine = landing();
      const first = await redeem(link, generationA, mine);
      expect(first).toMatchObject({
        status: "redeemed",
        kind: "recovery",
        surface: "staff",
      });
      expect(typeof first.sealed_credential).toBe("string");
      expect(first.landing_seconds).toBeGreaterThan(890);
      expect(first.landing_seconds).toBeLessThanOrEqual(900);
      const again = await redeem(link, generationA, mine);
      expect(again).toEqual({
        status: "resumed",
        kind: "recovery",
        surface: "staff",
        landing_seconds: expect.any(Number),
      });
      expect(again.landing_seconds).toBeLessThanOrEqual(
        first.landing_seconds as number,
      );
      expect(await redeem(link, generationA, landing())).toEqual({
        status: "replayed",
      });
    });

    it("ends a landing no later than its link: a link with five minutes left lands for five minutes, not fifteen", async () => {
      const who = await login();
      const link = await issue(who, { lifetime: 300 });
      const answer = await redeem(link, generationA, landing());
      expect(answer.status).toBe("redeemed");
      expect(answer.landing_seconds).toBeLessThanOrEqual(300);
      expect(answer.landing_seconds).toBeGreaterThan(290);
    });

    it("lets two sessions press one link at once and redeems it for exactly one", async () => {
      const who = await login();
      const link = await issue(who);
      const answers = await Promise.all([
        redeem(link, generationA, landing()),
        redeem(link, generationA, landing()),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([
        "redeemed",
        "replayed",
      ]);
    });

    it("refuses a link once its name's generation has moved, even on the same host", async () => {
      const tenantM = randomUUID();
      const hostM = `n4-2a-m-${tenantM.slice(0, 8)}.example.test`;
      await admin.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'n4 2a m', 'n4-2a-' || $1::text)",
        [tenantM],
      );
      try {
        const before = await readyName(hostM, tenantM, ["staff"]);
        const who = await login();
        const link = await issue(who, { generation: before });
        expect(link.answer).toMatchObject({ issued: true, host: hostM });
        const rows = await admin.query(
          "select generation from public.site_domains where host = $1",
          [hostM],
        );
        expect(Number(rows.rows[0].generation)).toBe(before);
        await admin.query("delete from public.site_domains where host = $1", [
          hostM,
        ]);
        const after = await readyName(hostM, tenantM, ["staff"]);
        expect(after).not.toBe(before);
        expect(await redeem(link, after, landing())).toEqual({
          status: "refused",
        });
        expect(await redeem(link, before, landing())).toEqual({
          status: "refused",
        });
      } finally {
        await admin.query(
          "delete from public.protected_action_links where tenant_id = $1",
          [tenantM],
        );
        await admin.query(
          "delete from public.site_domains where tenant_id = $1",
          [tenantM],
        );
        await admin.query("delete from public.tenants where id = $1", [
          tenantM,
        ]);
      }
    });

    it("ends a login's live links when its epoch advances", async () => {
      const who = await login();
      const link = await issue(who);
      const advanced = await asService(
        async (c) =>
          (
            await c.query("select public.advance_login_link_epoch($1) as r", [
              who.user,
            ])
          ).rows[0].r,
      );
      expect(Number(advanced)).toBe(1);
      expect(await redeem(link, generationA, landing())).toEqual({
        status: "refused",
      });
    });

    it("carries a landing session from the sealed credential to one opening and one use, which advances the epoch; nothing passes after it", async () => {
      const who = await login();
      const link = await issue(who);
      const mine = landing();
      expect(await redeem(link, generationA, mine)).toMatchObject({
        status: "redeemed",
      });
      const resealed = randomBytes(70);
      expect(
        await call("select public.seal_protected_landing($1, $2, $3) as r", [
          mine,
          generationA,
          resealed,
        ]),
      ).toEqual({ status: "sealed" });
      expect(
        await call("select public.read_protected_landing($1, $2) as r", [
          mine,
          generationA,
        ]),
      ).toEqual({
        status: "live",
        state: "redeemed",
        kind: "recovery",
        surface: "staff",
      });
      expect(
        await call("select public.read_protected_landing($1, $2) as r", [
          mine,
          generationB,
        ]),
      ).toEqual({ status: "refused" });

      const opened = await call(
        "select public.open_protected_landing($1, $2, $3) as r",
        [mine, generationA, "recovery"],
      );
      expect(opened).toMatchObject({
        status: "opened",
        recipient_user_id: who.user,
      });
      expect(
        Buffer.from(opened.sealed_credential as string, "base64").equals(
          resealed,
        ),
      ).toBe(true);
      expect(
        await call("select public.open_protected_landing($1, $2, $3) as r", [
          mine,
          generationA,
          "recovery",
        ]),
      ).toEqual({ status: "open", recipient_user_id: who.user });
      expect(
        await call("select public.open_protected_landing($1, $2, $3) as r", [
          mine,
          generationA,
          "registration",
        ]),
      ).toEqual({ status: "refused" });

      const stranger = await login();
      expect(
        await call(
          "select public.consume_protected_landing($1, $2, $3, $4) as r",
          [mine, generationA, "recovery", stranger.user],
        ),
      ).toEqual({ status: "refused" });
      expect(
        await call(
          "select public.consume_protected_landing($1, $2, $3, $4) as r",
          [mine, generationA, "recovery", who.user],
        ),
      ).toEqual({ status: "landed" });
      const epoch = await admin.query(
        "select epoch from private.login_link_epochs where user_id = $1",
        [who.user],
      );
      expect(Number(epoch.rows[0].epoch)).toBe(1);
      expect(
        await call(
          "select public.consume_protected_landing($1, $2, $3, $4) as r",
          [mine, generationA, "recovery", who.user],
        ),
      ).toEqual({ status: "refused" });
      expect(
        await call("select public.read_protected_landing($1, $2) as r", [
          mine,
          generationA,
        ]),
      ).toEqual({ status: "refused" });
      expect(await redeem(link, generationA, mine)).toEqual({
        status: "replayed",
      });
      const landed = await admin.query(
        "select status, sealed_credential from public.protected_action_links where selector = $1",
        [link.selector],
      );
      expect(landed.rows[0]).toEqual({
        status: "landed",
        sealed_credential: null,
      });
    });

    it("refuses a landing whose login's epoch moved after it was redeemed", async () => {
      const who = await login();
      const link = await issue(who);
      const mine = landing();
      await redeem(link, generationA, mine);
      await call("select public.seal_protected_landing($1, $2, $3) as r", [
        mine,
        generationA,
        randomBytes(70),
      ]);
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [who.user]),
      );
      expect(
        await call("select public.open_protected_landing($1, $2, $3) as r", [
          mine,
          generationA,
          "recovery",
        ]),
      ).toEqual({ status: "refused" });
    });

    it("answers whether a recovery that began at a given moment is still unused by any save since (issue 2877 item 9)", async () => {
      const who = await login();
      const began = new Date(Date.now() - 60_000).toISOString();
      const unused = (at: string) =>
        asService(
          async (c) =>
            (
              await c.query(
                "select public.login_recovery_unused($1, $2) as r",
                [who.user, at],
              )
            ).rows[0].r as boolean,
        );
      expect(await unused(began)).toBe(true);
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [who.user]),
      );
      expect(await unused(began)).toBe(false);
      expect(await unused(new Date(Date.now() + 60_000).toISOString())).toBe(
        true,
      );
    });

    it("limits link issuance per account and per address in a fifteen-minute window", async () => {
      const account = `n4-2a-limit-${randomUUID()}@example.test`;
      const take = (who: string, address: string) =>
        asService(
          async (c) =>
            (
              await c.query("select public.take_link_issuance($1, $2) as r", [
                who,
                address,
              ])
            ).rows[0].r as boolean,
        );
      const answers = [];
      for (let i = 0; i < 4; i += 1)
        answers.push(await take(account, `198.51.100.${i + 1}`));
      expect(answers).toEqual([true, true, true, false]);

      const address = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
      const byAddress = [];
      for (let i = 0; i < 11; i += 1)
        byAddress.push(
          await take(`n4-2a-addr-${randomUUID()}@example.test`, address),
        );
      expect(byAddress.filter(Boolean)).toHaveLength(10);
      expect(byAddress[10]).toBe(false);
      expect(
        await callCode("select public.take_link_issuance('', '')", []),
      ).toBe("22023");
    });
  },
);
