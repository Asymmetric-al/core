import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Answer = Record<string, unknown>;
type Login = { user: string; email: string };
type Link = { selector: string; verifier: Buffer; surface: string };

const digest = (text: string) => createHash("sha256").update(text).digest();
const selector = () => randomBytes(32).toString("base64url");

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 2a: protected-action link records are bound to their organization's name, generation and surface, used once, replaced by a newer link and ended by the login's epoch; nothing reaches them but service_role's named calls (real stack)",
  () => {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const tenantC = randomUUID();
    const tenants = [tenantA, tenantB, tenantC];
    const hostA = `n4-2a-a-${tenantA.slice(0, 8)}.example.test`;
    const hostA2 = `n4-2a-a2-${tenantA.slice(0, 8)}.example.test`;
    const hostB = `n4-2a-b-${tenantB.slice(0, 8)}.example.test`;
    const hostC = `n4-2a-c-${tenantC.slice(0, 8)}.example.test`;
    const hostClaimed = `n4-2a-k-${tenantA.slice(0, 8)}.example.test`;
    const users: string[] = [];
    let generationA = 0;
    let generationA2 = 0;
    let generationB = 0;
    let generationC = 0;
    let generationClaimed = 0;

    async function name(
      host: string,
      tenant: string,
      surfaces: string[],
      state: "claimed" | "ready" | "active",
      home: boolean,
    ): Promise<number> {
      const proofs =
        state === "claimed"
          ? ""
          : `, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at${state === "active" ? ", activation_proved_at" : ""}`;
      const values =
        state === "claimed"
          ? ""
          : `, now(), now(), now(), now()${state === "active" ? ", now()" : ""}`;
      const row = await admin.query(
        `insert into public.site_domains (host, tenant_id, surfaces, expected_project, control_proved_at${proofs})
         values ($1, $2, $3, 'donor', now()${values}) returning generation`,
        [host, tenant, surfaces],
      );
      if (home)
        await admin.query(
          `insert into public.donor_portal_hosts (tenant_id, primary_domain) values ($1, $2)
           on conflict (tenant_id) do update set primary_domain = excluded.primary_domain`,
          [tenant, host],
        );
      return Number(row.rows[0].generation);
    }

    async function login(): Promise<Login> {
      const user = randomUUID();
      await admin.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [user, `n4-2a-${user}@example.test`],
      );
      users.push(user);
      return { user, email: `n4-2a-${user}@example.test` };
    }

    async function member(
      who: Login,
      tenant = tenantA,
      live = true,
    ): Promise<Login> {
      await admin.query(
        `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active, revoked_at)
         values ($1, $2, 'staff', 'development', $3, case when $3 then null else now() end)`,
        [who.user, tenant, live],
      );
      return who;
    }

    const staff = async (tenant = tenantA) => member(await login(), tenant);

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
      who: Login,
      options: {
        generation?: number;
        surface?: string;
        kind?: string;
        lifetime?: number;
        email?: string;
      } = {},
    ) {
      const surface = options.surface ?? "staff";
      const link: Link = {
        selector: selector(),
        verifier: randomBytes(32),
        surface,
      };
      const answer = await call(
        "select public.issue_protected_link($1, $2, $3, $4, $5, $6, $7, $8, $9) as r",
        [
          options.generation ?? generationA,
          surface,
          options.kind ?? "recovery",
          who.user,
          options.email ?? who.email,
          link.selector,
          digest(`v:${link.verifier.toString("hex")}`),
          randomBytes(60),
          options.lifetime ?? 1800,
        ],
      );
      return { ...link, answer };
    }

    const redeem = (
      link: Link,
      generation: number,
      fresh: Buffer,
      options: { existing?: Buffer; verifier?: Buffer; surface?: string } = {},
    ) =>
      call("select public.redeem_protected_link($1, $2, $3, $4, $5, $6) as r", [
        link.selector,
        options.surface ?? link.surface,
        digest(`v:${(options.verifier ?? link.verifier).toString("hex")}`),
        generation,
        options.existing ?? null,
        fresh,
      ]);

    const landingCall =
      (fn: string) =>
      (
        link: Link,
        mine: Buffer,
        generation: number,
        extra: unknown[] = [],
        options: { selector?: string; surface?: string } = {},
      ) =>
        call(
          `select public.${fn}(${[1, 2, 3, 4, ...extra.map((_, i) => i + 5)].map((n) => `$${n}`).join(", ")}) as r`,
          [
            options.selector ?? link.selector,
            options.surface ?? link.surface,
            mine,
            generation,
            ...extra,
          ],
        );

    const seal = landingCall("seal_protected_landing");
    const read = landingCall("read_protected_landing");
    const open = landingCall("open_protected_landing");
    const confirm = landingCall("confirm_protected_landing");
    const consume = landingCall("consume_protected_landing");

    const landing = () => digest(randomUUID());

    const stored = async (link: Link) =>
      (
        await admin.query(
          "select status, landing_digest, sealed_credential, seal_version from public.protected_action_links where selector = $1",
          [link.selector],
        )
      ).rows[0];

    const admit = (generation: number, email: string) =>
      asService(
        async (c) =>
          (
            await c.query(
              "select public.admit_recovery_recipient($1, $2) as r",
              [generation, email],
            )
          ).rows[0].r as boolean,
      );

    async function redeemedAndSealed(who: Login) {
      const link = await issue(who);
      const mine = landing();
      expect(await redeem(link, generationA, mine)).toMatchObject({
        status: "redeemed",
      });
      const resealed = randomBytes(70);
      expect(await seal(link, mine, generationA, [resealed])).toEqual({
        status: "sealed",
      });
      return { link, mine, resealed };
    }

    beforeAll(async () => {
      await admin.connect();
      for (const [tenant, label] of [
        [tenantA, "a"],
        [tenantB, "b"],
        [tenantC, "c"],
      ] as const)
        await admin.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, $2, 'n4-2a-' || $1::text)",
          [tenant, `n4 2a ${label}`],
        );
      generationA = await name(
        hostA,
        tenantA,
        ["donor_account", "staff", "missionary"],
        "active",
        true,
      );
      generationA2 = await name(
        hostA2,
        tenantA,
        ["donor_account", "staff", "missionary"],
        "active",
        false,
      );
      generationB = await name(
        hostB,
        tenantB,
        ["donor_account", "staff"],
        "active",
        true,
      );
      generationC = await name(
        hostC,
        tenantC,
        ["donor_account", "staff", "missionary"],
        "ready",
        true,
      );
      generationClaimed = await name(
        hostClaimed,
        tenantA,
        ["staff"],
        "claimed",
        false,
      );
    });

    afterAll(async () => {
      try {
        await admin.query(
          "delete from public.protected_action_links where tenant_id = any($1::uuid[])",
          [tenants],
        );
        await admin.query(
          "delete from private.login_link_epochs where user_id = any($1::uuid[])",
          [users],
        );
        await admin.query(
          "delete from authz.platform_operators where user_id = any($1::uuid[])",
          [users],
        );
        await admin.query(
          "delete from authz.memberships where tenant_id = any($1::uuid[])",
          [tenants],
        );
        await admin.query(
          "delete from public.donor_portal_hosts where tenant_id = any($1::uuid[])",
          [tenants],
        );
        await admin.query(
          "delete from public.site_domains where tenant_id = any($1::uuid[])",
          [tenants],
        );
        await admin.query("delete from auth.users where id = any($1::uuid[])", [
          users,
        ]);
        await admin.query(
          "delete from public.tenants where id = any($1::uuid[])",
          [tenants],
        );
      } finally {
        await admin.end();
      }
    });

    it("forces row security on its tables and gives PUBLIC, anon and authenticated nothing; service_role reads two columns of the link table and nothing of the epochs or leases", async () => {
      const tables = await admin.query(
        `select c.relname, c.relrowsecurity, c.relforcerowsecurity
           from pg_class c
          where c.oid in ('public.protected_action_links'::regclass, 'private.login_link_epochs'::regclass,
                          'private.link_issuance_leases'::regclass)
          order by c.relname`,
      );
      expect(tables.rows).toEqual(
        [
          "link_issuance_leases",
          "login_link_epochs",
          "protected_action_links",
        ].map((relname) => ({
          relname,
          relrowsecurity: true,
          relforcerowsecurity: true,
        })),
      );
      const privileges = await admin.query(
        `select r.rolname, t.name, p.privilege,
                has_table_privilege(r.rolname, t.name, p.privilege) as on_table,
                has_any_column_privilege(r.rolname, t.name, case when p.privilege in ('SELECT','INSERT','UPDATE','REFERENCES') then p.privilege else 'SELECT' end)
                  and p.privilege in ('SELECT','INSERT','UPDATE','REFERENCES') as on_columns
           from (values ('anon'), ('authenticated'), ('service_role')) as r(rolname)
          cross join (values ('public.protected_action_links'), ('private.login_link_epochs'),
                             ('private.link_issuance_leases')) as t(name)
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

    it("lets only service_role execute the link, landing, recipient, lease and epoch calls", async () => {
      const calls = await admin.query(
        `select p.oid::regprocedure::text as signature,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role
           from pg_proc p
          where p.pronamespace in ('public'::regnamespace, 'tenant_guard'::regnamespace)
            and p.proname in ('issue_protected_link', 'redeem_protected_link', 'seal_protected_landing',
                              'read_protected_landing', 'open_protected_landing', 'confirm_protected_landing',
                              'consume_protected_landing', 'admit_recovery_recipient',
                              'advance_login_link_epoch', 'login_recovery_unused', 'take_link_issuance',
                              'take_link_issuance_lease', 'release_link_issuance_lease')
          order by 1`,
      );
      expect(calls.rows.length).toBe(21);
      for (const row of calls.rows) {
        expect(row.anon, row.signature).toBe(false);
        expect(row.authenticated, row.signature).toBe(false);
        expect(row.service_role, row.signature).toBe(true);
      }
      const helper = await admin.query(
        `select has_function_privilege('service_role', 'private.login_by_email(text)', 'EXECUTE') as service,
                has_function_privilege('tenant_guard', 'private.login_by_email(text)', 'EXECUTE') as guard`,
      );
      expect(helper.rows[0]).toEqual({ service: false, guard: true });
    });

    it("issues a link only on its organization's home name in a state the surface admits, stores only digests and sealed bytes, and answers the name's host (fix round F3)", async () => {
      const who = await staff();
      const link = await issue(who);
      expect(link.answer).toMatchObject({ issued: true, host: hostA });
      const row = await admin.query(
        "select tenant_id, name_generation, host, surface, kind, status, verifier_digest, recipient_user_id from public.protected_action_links where selector = $1",
        [link.selector],
      );
      expect(row.rows[0]).toMatchObject({
        tenant_id: tenantA,
        name_generation: String(generationA),
        host: hostA,
        surface: "staff",
        kind: "recovery",
        status: "issued",
        recipient_user_id: who.user,
      });
      expect(
        (row.rows[0].verifier_digest as Buffer).includes(link.verifier),
      ).toBe(false);

      const refused = { issued: false };
      expect(
        (await issue(who, { surface: "missionary", generation: generationB }))
          .answer,
      ).toEqual(refused);
      expect(
        (await issue(who, { generation: generationClaimed })).answer,
      ).toEqual(refused);
      expect((await issue(who, { lifetime: 7200 })).answer).toEqual(refused);
      expect(
        (await issue(who, { generation: generationA2 })).answer,
        "a second name that is not the organization's home",
      ).toEqual(refused);

      const inC = await staff(tenantC);
      expect(
        (await issue(inC, { generation: generationC })).answer,
        "staff on a ready home",
      ).toMatchObject({ issued: true, host: hostC });
      for (const surface of ["missionary", "donor_account"])
        expect(
          (await issue(inC, { generation: generationC, surface })).answer,
          `${surface} needs an active home`,
        ).toEqual(refused);
    });

    it("issues a recovery link only to an active member of the name's organization who is not a platform operator, and answers each refusal alike before any provider call (fix round F1)", async () => {
      const outsider = await member(await login(), tenantB);
      const operator = await staff();
      await admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'n4-2a test', 'fix round F1')",
        [operator.user],
      );
      const revoked = await member(await login(), tenantA, false);
      const stranger = await login();
      const kept = await staff();

      for (const [label, who] of [
        ["another organization's member", outsider],
        ["a platform operator with a membership here", operator],
        ["a revoked member", revoked],
        ["a login with no membership", stranger],
      ] as const) {
        expect(await admit(generationA, who.email), label).toBe(false);
        expect((await issue(who)).answer, label).toEqual({ issued: false });
      }
      expect(
        await admit(generationA, `n4-2a-nobody-${randomUUID()}@example.test`),
      ).toBe(false);
      expect(await admit(generationClaimed, kept.email)).toBe(false);

      expect(await admit(generationA, kept.email)).toBe(true);
      expect(await admit(generationA, ` ${kept.email.toUpperCase()} `)).toBe(
        true,
      );
      expect(
        (await issue(kept, { email: outsider.email })).answer,
        "a recipient whose address names another login",
      ).toEqual({ issued: false });
      expect((await issue(kept)).answer).toMatchObject({ issued: true });
      const rows = await admin.query(
        "select count(*)::int as n from public.protected_action_links where recipient_user_id = any($1::uuid[])",
        [[outsider.user, operator.user, revoked.user, stranger.user]],
      );
      expect(rows.rows[0].n).toBe(0);
    });

    it("refuses a wrong verifier, another organization's name, another surface, an expired link and a link replaced by a newer one of its kind, all alike (fix round F3)", async () => {
      const who = await staff();
      const first = await issue(who);
      const refused = { status: "refused" };
      expect(
        await redeem(first, generationA, landing(), {
          verifier: randomBytes(32),
        }),
      ).toEqual(refused);
      expect(await redeem(first, generationB, landing())).toEqual(refused);
      for (const surface of ["missionary", "donor_account"])
        expect(
          await redeem(first, generationA, landing(), { surface }),
          surface,
        ).toEqual(refused);
      expect((await stored(first)).status).toBe("issued");

      const newer = await issue(who);
      expect(newer.answer).toMatchObject({ issued: true });
      expect(await redeem(first, generationA, landing())).toEqual(refused);
      expect(await stored(first)).toMatchObject({
        status: "replaced",
        sealed_credential: null,
      });

      await admin.query(
        "update public.protected_action_links set created_at = now() - interval '40 minutes', expires_at = now() - interval '1 second' where selector = $1",
        [newer.selector],
      );
      expect(await redeem(newer, generationA, landing())).toEqual(refused);
    });

    it("refuses a link whose name stopped being its organization's home, and a link on a ready home for a surface that needs an active one (fix round F3)", async () => {
      const inC = await staff(tenantC);
      const link = await issue(inC, { generation: generationC });
      expect(link.answer).toMatchObject({ issued: true });
      await admin.query(
        "update public.donor_portal_hosts set primary_domain = null where tenant_id = $1",
        [tenantC],
      );
      try {
        expect(await redeem(link, generationC, landing())).toEqual({
          status: "refused",
        });
      } finally {
        await admin.query(
          "update public.donor_portal_hosts set primary_domain = $2 where tenant_id = $1",
          [tenantC, hostC],
        );
      }
      expect(
        await redeem(link, generationC, landing(), { surface: "missionary" }),
      ).toEqual({ status: "refused" });
      expect(await redeem(link, generationC, landing())).toMatchObject({
        status: "redeemed",
      });
    });

    it("binds a redemption to the landing id the server mints: a landing digest the browser already held never becomes the link's, and only that same landing resumes (fix round F2)", async () => {
      const who = await staff();
      const link = await issue(who);
      const planted = landing();
      const fresh = landing();
      expect(
        await redeem(link, generationA, fresh, { existing: planted }),
      ).toMatchObject({ status: "redeemed" });
      const row = await stored(link);
      expect((row.landing_digest as Buffer).equals(fresh)).toBe(true);
      expect((row.landing_digest as Buffer).equals(planted)).toBe(false);

      const refused = { status: "refused" };
      expect(await seal(link, planted, generationA, [randomBytes(70)])).toEqual(
        refused,
      );
      expect(await read(link, planted, generationA)).toEqual(refused);
      expect(await open(link, planted, generationA, ["recovery"])).toEqual(
        refused,
      );
      expect(
        await redeem(link, generationA, landing(), { existing: planted }),
      ).toEqual({ status: "replayed" });
      expect(
        await redeem(link, generationA, landing(), { existing: fresh }),
      ).toMatchObject({
        status: "resumed",
        kind: "recovery",
        surface: "staff",
      });
    });

    it("answers a landing only on its own link's selector and surface, never on its digest alone (fix round F2, F3)", async () => {
      const who = await staff();
      const { link, mine } = await redeemedAndSealed(who);
      const other = await issue(await staff());
      const refused = { status: "refused" };
      for (const options of [
        { selector: other.selector },
        { surface: "missionary" },
        { surface: "donor_account" },
      ]) {
        const label = JSON.stringify(options);
        expect(await read(link, mine, generationA, [], options), label).toEqual(
          refused,
        );
        expect(
          await open(link, mine, generationA, ["recovery"], options),
          label,
        ).toEqual(refused);
        expect(
          await confirm(
            link,
            mine,
            generationA,
            ["recovery", who.user],
            options,
          ),
          label,
        ).toEqual(refused);
        expect(
          await consume(
            link,
            mine,
            generationA,
            ["recovery", who.user],
            options,
          ),
          label,
        ).toEqual(refused);
        expect(
          await seal(link, mine, generationA, [randomBytes(70)], options),
          label,
        ).toEqual(refused);
      }
      expect(await read(link, mine, generationA)).toEqual({
        status: "live",
        state: "redeemed",
        kind: "recovery",
        surface: "staff",
      });
    });

    it("redeems once, hands back the sealed credential once, resumes for the same landing session and answers a replay to any other", async () => {
      const who = await staff();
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
      const again = await redeem(link, generationA, landing(), {
        existing: mine,
      });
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
      const who = await staff();
      const link = await issue(who, { lifetime: 300 });
      const answer = await redeem(link, generationA, landing());
      expect(answer.status).toBe("redeemed");
      expect(answer.landing_seconds).toBeLessThanOrEqual(300);
      expect(answer.landing_seconds).toBeGreaterThan(290);
    });

    it("never answers a landing with less than a second left: such a link or landing is refused, and a dead landing is refused rather than replayed (fix round F5)", async () => {
      const who = await staff();
      const late = await issue(who);
      await admin.query(
        "update public.protected_action_links set expires_at = now() + interval '400 milliseconds' where selector = $1",
        [late.selector],
      );
      expect(await redeem(late, generationA, landing())).toEqual({
        status: "refused",
      });

      const link = await issue(who);
      const mine = landing();
      expect(await redeem(link, generationA, mine)).toMatchObject({
        status: "redeemed",
      });
      await admin.query(
        "update public.protected_action_links set landing_expires_at = now() + interval '400 milliseconds' where selector = $1",
        [link.selector],
      );
      expect(
        await redeem(link, generationA, landing(), { existing: mine }),
      ).toEqual({ status: "refused" });
      expect(await read(link, mine, generationA)).toEqual({
        status: "refused",
      });

      const moved = await issue(await staff());
      const movedLanding = landing();
      await redeem(moved, generationA, movedLanding);
      const movedOwner = await admin.query(
        "select recipient_user_id from public.protected_action_links where selector = $1",
        [moved.selector],
      );
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [
          movedOwner.rows[0].recipient_user_id,
        ]),
      );
      expect(await redeem(moved, generationA, landing())).toEqual({
        status: "refused",
      });
    });

    it("lets two sessions press one link at once and redeems it for exactly one", async () => {
      const who = await staff();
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
      const who = await login();
      await member(who, tenantM);
      try {
        const before = await name(hostM, tenantM, ["staff"], "active", true);
        const link = await issue(who, { generation: before });
        expect(link.answer).toMatchObject({ issued: true, host: hostM });
        await admin.query(
          "update public.donor_portal_hosts set primary_domain = null where tenant_id = $1",
          [tenantM],
        );
        await admin.query("delete from public.site_domains where host = $1", [
          hostM,
        ]);
        const after = await name(hostM, tenantM, ["staff"], "active", true);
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
          "delete from authz.memberships where tenant_id = $1",
          [tenantM],
        );
        await admin.query(
          "delete from public.donor_portal_hosts where tenant_id = $1",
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
      const who = await staff();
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

    it("keeps the sealed credential until the session it opens is confirmed, so an outage before that can be tried again; confirming opens the landing once (fix round F4)", async () => {
      const who = await staff();
      const { link, mine, resealed } = await redeemedAndSealed(who);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const opening = await open(link, mine, generationA, ["recovery"]);
        expect(opening, `attempt ${attempt}`).toMatchObject({
          status: "sealed",
          recipient_user_id: who.user,
        });
        expect(
          Buffer.from(opening.sealed_credential as string, "base64").equals(
            resealed,
          ),
        ).toBe(true);
      }
      expect(await stored(link)).toMatchObject({
        status: "redeemed",
        seal_version: 2,
      });
      const stranger = await login();
      expect(
        await confirm(link, mine, generationA, ["recovery", stranger.user]),
      ).toEqual({ status: "refused" });
      expect(
        await confirm(link, mine, generationA, ["registration", who.user]),
      ).toEqual({ status: "refused" });
      expect(
        await confirm(link, mine, generationA, ["recovery", who.user]),
      ).toEqual({ status: "opened" });
      expect(await stored(link)).toMatchObject({
        status: "opened",
        sealed_credential: null,
        seal_version: null,
      });
      expect(await open(link, mine, generationA, ["recovery"])).toEqual({
        status: "open",
        recipient_user_id: who.user,
      });
      expect(
        await confirm(link, mine, generationA, ["recovery", who.user]),
      ).toEqual({ status: "refused" });
    });

    it("carries a landing session from the sealed credential to one opening and one use, which advances the epoch; nothing passes after it", async () => {
      const who = await staff();
      const { link, mine } = await redeemedAndSealed(who);
      expect(await read(link, mine, generationA)).toEqual({
        status: "live",
        state: "redeemed",
        kind: "recovery",
        surface: "staff",
      });
      expect(await read(link, mine, generationB)).toEqual({
        status: "refused",
      });
      expect(
        await consume(link, mine, generationA, ["recovery", who.user]),
        "nothing is used before it is opened",
      ).toEqual({ status: "refused" });
      expect(await open(link, mine, generationA, ["registration"])).toEqual({
        status: "refused",
      });
      await open(link, mine, generationA, ["recovery"]);
      expect(
        await confirm(link, mine, generationA, ["recovery", who.user]),
      ).toEqual({ status: "opened" });

      const stranger = await login();
      expect(
        await consume(link, mine, generationA, ["recovery", stranger.user]),
      ).toEqual({ status: "refused" });
      expect(
        await consume(link, mine, generationA, ["recovery", who.user]),
      ).toEqual({ status: "landed" });
      const epoch = await admin.query(
        "select epoch from private.login_link_epochs where user_id = $1",
        [who.user],
      );
      expect(Number(epoch.rows[0].epoch)).toBe(1);
      expect(
        await consume(link, mine, generationA, ["recovery", who.user]),
      ).toEqual({ status: "refused" });
      expect(await read(link, mine, generationA)).toEqual({
        status: "refused",
      });
      expect(
        await redeem(link, generationA, landing(), { existing: mine }),
      ).toEqual({ status: "replayed" });
      expect(await stored(link)).toMatchObject({
        status: "landed",
        sealed_credential: null,
      });
    });

    it("refuses a landing whose login's epoch moved after it was redeemed", async () => {
      const who = await staff();
      const { link, mine } = await redeemedAndSealed(who);
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [who.user]),
      );
      expect(await open(link, mine, generationA, ["recovery"])).toEqual({
        status: "refused",
      });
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

    it("lets one issuance at a time hold a login's lease, releases it only to its holder, and frees it when it lapses (fix round F6)", async () => {
      const account = `n4-2a-lease-${randomUUID()}@example.test`;
      const take = (who = account) =>
        asService(
          async (c) =>
            (
              await c.query("select public.take_link_issuance_lease($1) as r", [
                who,
              ])
            ).rows[0].r as string | null,
        );
      const release = (token: string, who = account) =>
        asService((c) =>
          c.query("select public.release_link_issuance_lease($1, $2)", [
            who,
            token,
          ]),
        );
      const [first, second] = await Promise.all([take(), take()]);
      expect([first, second].filter(Boolean)).toHaveLength(1);
      const held = (first ?? second)!;
      expect(await take()).toBeNull();
      expect(await take(` ${account.toUpperCase()} `)).toBeNull();
      await release(randomUUID());
      expect(await take()).toBeNull();
      await release(held);
      const next = await take();
      expect(next).toMatch(/^[0-9a-f-]{36}$/);
      await admin.query(
        "update private.link_issuance_leases set expires_at = now() - interval '1 second' where account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        [account],
      );
      const after = await take();
      expect(after).toMatch(/^[0-9a-f-]{36}$/);
      expect(after).not.toBe(next);
      await release(after!);
      const stored = await admin.query(
        "select count(*)::int as n from private.link_issuance_leases where account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        [account],
      );
      expect(stored.rows[0].n).toBe(0);
      expect(
        await callCode("select public.take_link_issuance_lease('')", []),
      ).toBe("22023");
    });
  },
);
