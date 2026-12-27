import { z } from "zod";
import {
  readBoolean,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomBytes, randomUUID } from "node:crypto";

import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  CORE,
  compareStatus,
  protectedLinkFixtures,
} from "./protected-links-fixtures";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

function readDigest(value: unknown) {
  if (!Buffer.isBuffer(value)) {
    throw new TypeError("Expected the verifier digest as bytes");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 2a: protected-action link records are bound to their organization's name, generation and surface, used once, replaced by a newer link and ended by the login's epoch; nothing reaches them but service_role's named calls (real stack)",
  () => {
    const f = protectedLinkFixtures(ADMIN_URL, "n4-2a");

    const {
      admin,
      tenantA,
      tenantB,
      tenantC,
      hostC,
      g,
      core,
      sites,
      name,
      login,
      member,
      staff,
      asService,
      callCode,
      issue,
      redeem,
      seal,
      read,
      open,
      confirm,
      consume,
      landing,
      stored,
      admit,
      redeemedAndSealed,
      press,
      trackWindowKey,
      trackLeaseAccount,
    } = f;

    beforeAll(() => f.setup());

    afterAll(() => f.teardown());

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

      const granted = readRows(privileges.rows)
        .filter(
          (row) => readBoolean(row.on_table) || readBoolean(row.on_columns),
        )
        .map(
          (row) =>
            `${readText(row.rolname)} ${readText(row.name)} ${readText(row.privilege)}`,
        );

      expect(granted).toEqual([
        "service_role public.protected_action_links SELECT",
      ]);

      const columns = await admin.query(
        `select a.attname from pg_attribute a
          where a.attrelid = 'public.protected_action_links'::regclass and a.attnum > 0 and not a.attisdropped
            and has_column_privilege('service_role', 'public.protected_action_links', a.attname, 'SELECT')
          order by a.attname`,
      );

      expect(readRows(columns.rows).map((row) => row.attname)).toEqual([
        "selector",
        "tenant_id",
      ]);

      const nameColumns = await admin.query(
        `select a.attname from pg_attribute a
          where a.attrelid = 'public.site_domains'::regclass and a.attnum > 0 and not a.attisdropped
            and has_column_privilege('service_role', 'public.site_domains', a.attname, 'SELECT')
          order by a.attname`,
      );

      expect(readRows(nameColumns.rows).map((row) => row.attname)).toEqual([
        "generation",
        "tenant_id",
      ]);
      expect(
        readRow(
          (
            await admin.query(
              "select has_table_privilege('service_role', 'public.site_domains', 'SELECT') as t",
            )
          ).rows[0],
        ).t,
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
            and p.proname in ('issue_protected_link', 'issue_site_protected_link',
                              'issue_membership_protected_link', 'redeem_protected_link', 'seal_protected_landing',
                              'read_protected_landing', 'open_protected_landing', 'confirm_protected_landing',
                              'consume_protected_landing', 'admit_recovery_recipient',
                              'admit_site_link_recipient', 'admit_membership_link_recipient',
                              'sole_recovery_membership', 'protected_link_origin',
                              'advance_login_link_epoch', 'login_recovery_unused', 'take_link_issuance',
                              'take_link_issuance_lease', 'release_link_issuance_lease')
          order by 1`,
      );

      expect(readRows(calls.rows)).toHaveLength(25);
      expect(
        readRows(calls.rows)
          .map((row) => readText(row.signature))
          .filter((s) =>
            /^public\.(issue_protected_link|admit_recovery_recipient)\(/.test(
              s,
            ),
          ),
        "the generation-anchored wrappers are gone (N5 part 2)",
      ).toEqual([]);

      for (const row of readRows(calls.rows)) {
        const signature = readText(row.signature);
        expect(row.anon, signature).toBe(false);
        expect(row.authenticated, signature).toBe(false);
        expect(row.service_role, signature).toBe(true);
      }

      const helper = await admin.query(
        `select has_function_privilege('service_role', 'private.login_by_email(text)', 'EXECUTE') as service,
                has_function_privilege('tenant_guard', 'private.login_by_email(text)', 'EXECUTE') as guard`,
      );

      expect(helper.rows[0]).toEqual({ service: false, guard: true });
    });

    it("issues a link for the organization of a stored Site or assignment, on Core's host for its surface under Core's link generation, and stores only digests and sealed bytes (N5 part 2, amending fix round F3)", async () => {
      const who = await staff();
      const link = await issue(who);
      expect(link.answer).toMatchObject({ issued: true, host: core.staff });

      const row = await admin.query(
        "select tenant_id, name_generation, host, surface, kind, status, verifier_digest, recipient_user_id from public.protected_action_links where selector = $1",
        [link.selector],
      );

      expect(row.rows[0]).toMatchObject({
        tenant_id: tenantA,
        name_generation: String(CORE),
        host: core.staff,
        surface: "staff",
        kind: "recovery",
        status: "issued",
        recipient_user_id: who.user,
      });
      expect(
        readDigest(readRow(row.rows[0]).verifier_digest).indexOf(link.verifier),
      ).toBe(-1);

      const anchored = await issue(who, {
        membership: await f.assignmentOf(who),
      });

      expect(anchored.answer).toMatchObject({ issued: true, host: core.staff });

      const refused = { issued: false };
      expect(
        (await issue(who, { surface: "missionary", tenant: tenantB })).answer,
        "another organization's Site",
      ).toEqual(refused);
      expect(
        (await issue(who, { site: randomUUID() })).answer,
        "no stored Site",
      ).toEqual(refused);
      expect(
        (await issue(who, { membership: randomUUID() })).answer,
        "no stored assignment",
      ).toEqual(refused);
      expect((await issue(who, { lifetime: 7200 })).answer).toEqual(refused);

      const inC = await staff(tenantC);
      expect(
        (await issue(inC, { tenant: tenantC })).answer,
        "an organization whose own names are not active",
      ).toMatchObject({ issued: true, host: core.staff });

      for (const surface of ["missionary", "donor_account"] as const) {
        expect(
          (await issue(inC, { tenant: tenantC, surface })).answer,
          `a recovery link for ${surface} opens on that surface's Core host`,
        ).toMatchObject({ issued: true, host: core[surface] });
      }

      expect(Object.keys(sites)).toContain(tenantC);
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
        await expect(admit(tenantA, who.email), label).resolves.toBe(false);
        expect((await issue(who)).answer, label).toEqual({ issued: false });
      }

      await expect(
        admit(tenantA, `n4-2a-nobody-${randomUUID()}@example.test`),
      ).resolves.toBe(false);
      await expect(admit(tenantB, kept.email)).resolves.toBe(false);

      await expect(admit(tenantA, kept.email)).resolves.toBe(true);
      await expect(
        admit(tenantA, ` ${kept.email.toUpperCase()} `),
      ).resolves.toBe(true);
      expect(
        (await issue(kept, { email: outsider.email })).answer,
        "a recipient whose address names another login",
      ).toEqual({ issued: false });
      expect((await issue(kept)).answer).toMatchObject({ issued: true });

      const rows = await admin.query(
        "select count(*)::int as n from public.protected_action_links where recipient_user_id = any($1::uuid[])",
        [[outsider.user, operator.user, revoked.user, stranger.user]],
      );

      expect(readRow(rows.rows[0]).n).toBe(0);
    });

    it("refuses a wrong verifier, another organization's name, another surface, an expired link and a link replaced by a newer one of its kind, all alike (fix round F3)", async () => {
      const who = await staff();
      const first = await issue(who);
      const refused = { status: "refused" };
      await expect(
        redeem(first, CORE, landing(), {
          verifier: randomBytes(32),
        }),
      ).resolves.toEqual(refused);
      await expect(redeem(first, g.B, landing())).resolves.toEqual(refused);

      for (const surface of ["missionary", "donor_account"]) {
        await expect(
          redeem(first, CORE, landing(), { surface }),
          surface,
        ).resolves.toEqual(refused);
      }

      expect((await stored(first)).status).toBe("issued");

      const newer = await issue(who);
      expect(newer.answer).toMatchObject({ issued: true });
      await expect(redeem(first, CORE, landing())).resolves.toEqual(refused);
      await expect(stored(first)).resolves.toMatchObject({
        status: "replaced",
        sealed_credential: null,
      });

      await admin.query(
        "update public.protected_action_links set created_at = now() - interval '40 minutes', expires_at = now() - interval '1 second' where selector = $1",
        [newer.selector],
      );
      await expect(redeem(newer, CORE, landing())).resolves.toEqual(refused);
    });

    it("redeems a link only under Core's link generation, whatever its organization's own names do, and only on its own surface (N5 part 2, amending fix round F3)", async () => {
      const inC = await staff(tenantC);
      const link = await issue(inC, { tenant: tenantC });
      expect(link.answer).toMatchObject({ issued: true });
      await expect(redeem(link, g.C, landing())).resolves.toEqual({
        status: "refused",
      });
      await admin.query(
        "update public.donor_portal_hosts set primary_domain = null where tenant_id = $1",
        [tenantC],
      );

      try {
        await expect(
          redeem(link, CORE, landing(), { surface: "missionary" }),
        ).resolves.toEqual({ status: "refused" });
        await expect(redeem(link, CORE, landing())).resolves.toMatchObject({
          status: "redeemed",
        });
      } finally {
        await admin.query(
          "update public.donor_portal_hosts set primary_domain = $2 where tenant_id = $1",
          [tenantC, hostC],
        );
      }
    });

    it("binds a redemption to the landing id the server mints: a landing digest the browser already held never becomes the link's, and only that same landing resumes (fix round F2)", async () => {
      const who = await staff();
      const link = await issue(who);
      const planted = landing();
      const fresh = landing();
      await expect(
        redeem(link, CORE, fresh, { existing: planted }),
      ).resolves.toMatchObject({ status: "redeemed" });
      const row = await stored(link);
      expect(row.landing_digest?.equals(fresh)).toBe(true);
      expect(row.landing_digest?.equals(planted)).toBe(false);

      const refused = { status: "refused" };
      await expect(
        seal(link, planted, CORE, [randomBytes(70)]),
      ).resolves.toEqual(refused);
      await expect(read(link, planted, CORE)).resolves.toEqual(refused);
      await expect(open(link, planted, CORE, ["recovery"])).resolves.toEqual(
        refused,
      );
      await expect(
        redeem(link, CORE, landing(), { existing: planted }),
      ).resolves.toEqual({ status: "replayed" });
      await expect(
        redeem(link, CORE, landing(), { existing: fresh }),
      ).resolves.toMatchObject({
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
        await expect(
          read(link, mine, CORE, [], options),
          label,
        ).resolves.toEqual(refused);
        await expect(
          open(link, mine, CORE, ["recovery"], options),
          label,
        ).resolves.toEqual(refused);
        await expect(
          confirm(link, mine, CORE, ["recovery", who.user], options),
          label,
        ).resolves.toEqual(refused);
        await expect(
          consume(link, mine, CORE, ["recovery", who.user], options),
          label,
        ).resolves.toEqual(refused);
        await expect(
          seal(link, mine, CORE, [randomBytes(70)], options),
          label,
        ).resolves.toEqual(refused);
      }

      await expect(read(link, mine, CORE)).resolves.toEqual({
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
      const first = await redeem(link, CORE, mine);
      expect(first).toMatchObject({
        status: "redeemed",
        kind: "recovery",
        surface: "staff",
      });
      expect(first.sealed_credential).toBeTypeOf("string");
      expect(first.landing_seconds).toBeGreaterThan(890);
      expect(first.landing_seconds).toBeLessThanOrEqual(900);

      const again = await redeem(link, CORE, landing(), {
        existing: mine,
      });

      const landingSeconds: unknown = expect.any(Number);
      expect(again).toEqual({
        status: "resumed",
        kind: "recovery",
        surface: "staff",
        landing_seconds: landingSeconds,
      });
      expect(again.landing_seconds).toBeLessThanOrEqual(
        readInteger(first.landing_seconds),
      );
      await expect(redeem(link, CORE, landing())).resolves.toEqual({
        status: "replayed",
      });
    });

    it("ends a landing no later than its link: a link with five minutes left lands for five minutes, not fifteen", async () => {
      const who = await staff();
      const link = await issue(who, { lifetime: 300 });
      const answer = await redeem(link, CORE, landing());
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
      await expect(redeem(late, CORE, landing())).resolves.toEqual({
        status: "refused",
      });

      const link = await issue(who);
      const mine = landing();
      await expect(redeem(link, CORE, mine)).resolves.toMatchObject({
        status: "redeemed",
      });
      await admin.query(
        "update public.protected_action_links set landing_expires_at = now() + interval '400 milliseconds' where selector = $1",
        [link.selector],
      );
      await expect(
        redeem(link, CORE, landing(), { existing: mine }),
      ).resolves.toEqual({
        status: "refused",
      });
      await expect(read(link, mine, CORE)).resolves.toEqual({
        status: "refused",
      });

      const moved = await issue(await staff());
      const movedLanding = landing();
      await redeem(moved, CORE, movedLanding);

      const movedOwner = await admin.query(
        "select recipient_user_id from public.protected_action_links where selector = $1",
        [moved.selector],
      );

      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [
          readRow(movedOwner.rows[0]).recipient_user_id,
        ]),
      );
      await expect(redeem(moved, CORE, landing())).resolves.toEqual({
        status: "refused",
      });
    });

    it("lets two sessions press one link at once and redeems it for exactly one", async () => {
      const who = await staff();
      const link = await issue(who);

      const answers = await Promise.all([
        redeem(link, CORE, landing()),
        redeem(link, CORE, landing()),
      ]);

      expect(answers.map((a) => a.status).sort(compareStatus)).toEqual([
        "redeemed",
        "replayed",
      ]);
    });

    it("keeps a link live when its organization's name generation moves, and never redeems it under the old or the new one (N5 part 2)", async () => {
      const tenantM = randomUUID();
      const siteM = randomUUID();
      const hostM = `n4-2a-m-${tenantM.slice(0, 8)}.example.test`;
      await admin.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'n4 2a m', 'n4-2a-' || $1::text)",
        [tenantM],
      );
      await admin.query(
        "insert into public.sites (id, tenant_id, name) values ($1, $2, 'n4 2a m')",
        [siteM, tenantM],
      );
      const who = await login();
      await member(who, tenantM);

      try {
        const before = await name(hostM, tenantM, ["staff"], "active", true);
        const link = await issue(who, { site: siteM });
        expect(link.answer).toMatchObject({ issued: true, host: core.staff });
        await admin.query(
          "update public.donor_portal_hosts set primary_domain = null where tenant_id = $1",
          [tenantM],
        );
        await admin.query("delete from public.site_domains where host = $1", [
          hostM,
        ]);
        const after = await name(hostM, tenantM, ["staff"], "active", true);
        expect(after).not.toBe(before);
        expect(after).not.toBe(before);
        await expect(redeem(link, after, landing())).resolves.toEqual({
          status: "refused",
        });
        await expect(redeem(link, before, landing())).resolves.toEqual({
          status: "refused",
        });
        await expect(redeem(link, CORE, landing())).resolves.toMatchObject({
          status: "redeemed",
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
        await admin.query("delete from public.sites where tenant_id = $1", [
          tenantM,
        ]);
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
          readRow(
            (
              await c.query("select public.advance_login_link_epoch($1) as r", [
                who.user,
              ])
            ).rows[0],
          ).r,
      );

      expect(Number(advanced)).toBe(1);
      await expect(redeem(link, CORE, landing())).resolves.toEqual({
        status: "refused",
      });
    });

    it("keeps the sealed credential until the session it opens is confirmed, so an outage before that can be tried again; confirming opens the landing once (fix round F4)", async () => {
      const who = await staff();
      const { link, mine, resealed } = await redeemedAndSealed(who);

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const opening = await open(link, mine, CORE, ["recovery"]);
        expect(opening, `attempt ${attempt}`).toMatchObject({
          status: "sealed",
          recipient_user_id: who.user,
        });
        expect(
          Buffer.from(readText(opening.sealed_credential), "base64").equals(
            resealed,
          ),
        ).toBe(true);
      }

      await expect(stored(link)).resolves.toMatchObject({
        status: "redeemed",
        seal_version: 2,
      });
      const stranger = await login();
      await expect(
        confirm(link, mine, CORE, ["recovery", stranger.user]),
      ).resolves.toEqual({ status: "refused" });
      await expect(
        confirm(link, mine, CORE, ["registration", who.user]),
      ).resolves.toEqual({ status: "refused" });
      await expect(
        confirm(link, mine, CORE, ["recovery", who.user]),
      ).resolves.toEqual({
        status: "opened",
      });
      await expect(stored(link)).resolves.toMatchObject({
        status: "opened",
        sealed_credential: null,
        seal_version: null,
      });
      await expect(open(link, mine, CORE, ["recovery"])).resolves.toEqual({
        status: "open",
        recipient_user_id: who.user,
      });
      await expect(
        confirm(link, mine, CORE, ["recovery", who.user]),
      ).resolves.toEqual({
        status: "refused",
      });
    });

    it("carries a landing session from the sealed credential to one opening and one use, which advances the epoch; nothing passes after it", async () => {
      const who = await staff();
      const { link, mine } = await redeemedAndSealed(who);
      await expect(read(link, mine, CORE)).resolves.toEqual({
        status: "live",
        state: "redeemed",
        kind: "recovery",
        surface: "staff",
      });
      await expect(read(link, mine, g.B)).resolves.toEqual({
        status: "refused",
      });
      await expect(
        consume(link, mine, CORE, ["recovery", who.user]),
        "nothing is used before it is opened",
      ).resolves.toEqual({ status: "refused" });
      await expect(open(link, mine, CORE, ["registration"])).resolves.toEqual({
        status: "refused",
      });
      await open(link, mine, CORE, ["recovery"]);
      await expect(
        confirm(link, mine, CORE, ["recovery", who.user]),
      ).resolves.toEqual({
        status: "opened",
      });

      const stranger = await login();
      await expect(
        consume(link, mine, CORE, ["recovery", stranger.user]),
      ).resolves.toEqual({ status: "refused" });
      await expect(
        consume(link, mine, CORE, ["recovery", who.user]),
      ).resolves.toEqual({
        status: "landed",
      });

      const epoch = await admin.query(
        "select epoch from private.login_link_epochs where user_id = $1",
        [who.user],
      );

      expect(Number(readRow(epoch.rows[0]).epoch)).toBe(1);
      await expect(
        consume(link, mine, CORE, ["recovery", who.user]),
      ).resolves.toEqual({
        status: "refused",
      });
      await expect(read(link, mine, CORE)).resolves.toEqual({
        status: "refused",
      });
      await expect(
        redeem(link, CORE, landing(), { existing: mine }),
      ).resolves.toEqual({
        status: "replayed",
      });
      await expect(stored(link)).resolves.toMatchObject({
        status: "landed",
        sealed_credential: null,
      });
    });

    it("answers, redeems, lands and consumes a link only on the name its surface is mapped to now: once the mapping moves, the link is refused on the old name and on the new, and answers again when the mapping comes back (fix round F4)", async () => {
      const who = await staff();
      const fresh = await issue(await staff());
      const pressed = await issue(await staff());
      const { link: landed, mine } = await redeemedAndSealed(who);
      const opener = await staff();

      const { link: opened, mine: openedMine } =
        await redeemedAndSealed(opener);

      await open(opened, openedMine, CORE, ["recovery"]);
      await expect(
        confirm(opened, openedMine, CORE, ["recovery", opener.user]),
        "opened before the move",
      ).resolves.toEqual({ status: "opened" });
      const refused = { status: "refused" };

      for (const link of [fresh, pressed]) {
        expect((await stored(link)).status, "live before the move").toBe(
          "issued",
        );
      }

      const origin = (selector: string) =>
        asService(async (c) =>
          readRows(
            (
              await c.query(
                "select tenant_id, host, surface from public.protected_link_origin($1)",
                [selector],
              )
            ).rows,
          ),
        );

      await expect(origin(fresh.selector)).resolves.toEqual([
        { tenant_id: tenantA, host: core.staff, surface: "staff" },
      ]);
      const moved = `n4-2a-moved-${randomUUID().slice(0, 8)}.example.test`;
      await admin.query(
        "update private.core_surface_hosts set host = $1 where surface = 'staff'",
        [moved],
      );

      try {
        for (const link of [fresh, pressed, landed, opened]) {
          await expect(
            origin(link.selector),
            "no name answers it",
          ).resolves.toEqual([]);
        }

        await expect(redeem(fresh, CORE, landing())).resolves.toEqual(refused);
        await expect(press(pressed, landing())).resolves.toEqual(refused);
        await expect(read(landed, mine, CORE)).resolves.toEqual(refused);
        await expect(open(landed, mine, CORE, ["recovery"])).resolves.toEqual(
          refused,
        );
        await expect(
          confirm(landed, mine, CORE, ["recovery", who.user]),
        ).resolves.toEqual(refused);
        await expect(
          seal(landed, mine, CORE, [randomBytes(70)]),
        ).resolves.toEqual(refused);
        await expect(
          consume(landed, mine, CORE, ["recovery", who.user]),
        ).resolves.toEqual(refused);
        await expect(
          consume(opened, openedMine, CORE, ["recovery", opener.user]),
          "a landing opened before the move is not used during it",
        ).resolves.toEqual(refused);
      } finally {
        await admin.query(
          "update private.core_surface_hosts set host = $1 where surface = 'staff'",
          [core.staff],
        );
      }

      for (const link of [fresh, pressed, landed, opened]) {
        await expect(origin(link.selector)).resolves.toHaveLength(1);
      }

      await expect(
        consume(opened, openedMine, CORE, ["recovery", opener.user]),
        "the landing opened before the move is used once the name is back",
      ).resolves.toEqual({ status: "landed" });
      await expect(read(landed, mine, CORE)).resolves.toMatchObject({
        status: "live",
        state: "redeemed",
      });
      await expect(redeem(fresh, CORE, landing())).resolves.toMatchObject({
        status: "redeemed",
      });
      await expect(press(pressed, landing())).resolves.not.toEqual(refused);
    });

    it("refuses a landing whose login's epoch moved after it was redeemed", async () => {
      const who = await staff();
      const { link, mine } = await redeemedAndSealed(who);
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [who.user]),
      );
      await expect(open(link, mine, CORE, ["recovery"])).resolves.toEqual({
        status: "refused",
      });
    });

    it("answers whether a recovery that began at a given moment is still unused by any save since (issue 2877 item 9)", async () => {
      const who = await login();
      const began = new Date(Date.now() - 60_000).toISOString();

      const unused = (at: string) =>
        asService(async (c) =>
          readBoolean(
            readRow(
              (
                await c.query(
                  "select public.login_recovery_unused($1, $2) as r",
                  [who.user, at],
                )
              ).rows[0],
            ).r,
          ),
        );

      await expect(unused(began)).resolves.toBe(true);
      await asService((c) =>
        c.query("select public.advance_login_link_epoch($1)", [who.user]),
      );
      await expect(unused(began)).resolves.toBe(false);
      await expect(
        unused(new Date(Date.now() + 60_000).toISOString()),
      ).resolves.toBe(true);
    });

    it("limits link issuance per account and per address in a fifteen-minute window", async () => {
      const account = `n4-2a-limit-${randomUUID()}@example.test`;

      const take = (who: string, address: string) => {
        trackWindowKey(who);
        trackWindowKey(address);

        return asService(async (c) => {
          const row = readRow(
            (
              await c.query(
                "select public.take_link_issuance($1, $2) as r, date_bin('15 minutes', now(), timestamptz '2000-01-01 00:00:00+00') as w",
                [who, address],
              )
            ).rows[0],
          );

          return {
            passed: readBoolean(row.r),
            window: z.date().parse(row.w).getTime(),
          };
        });
      };

      async function untilOneWindowIsPastItsLimit(
        limit: number,
        issuance: (i: number) => ReturnType<typeof take>,
      ) {
        const windows = new Map<number, boolean[]>();

        for (let i = 0; i < 2 * (limit + 1); i += 1) {
          const { passed, window } = await issuance(i);
          const answers = [...(windows.get(window) ?? []), passed];
          windows.set(window, answers);

          if (answers.length > limit) {
            break;
          }
        }

        return [...windows.values()];
      }

      const firstPass = (windows: boolean[][], limit: number) =>
        windows.map((answers) => answers.map((_, i) => i < limit));

      const byAccount = await untilOneWindowIsPastItsLimit(3, (i) =>
        take(account, `198.51.100.${i + 1}`),
      );

      expect(byAccount).toEqual(firstPass(byAccount, 3));
      expect(byAccount.at(-1)).toEqual([true, true, true, false]);

      const address = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;

      const byAddress = await untilOneWindowIsPastItsLimit(10, () =>
        take(`n4-2a-addr-${randomUUID()}@example.test`, address),
      );

      expect(byAddress).toEqual(firstPass(byAddress, 10));
      expect(byAddress.at(-1)?.filter(Boolean)).toHaveLength(10);
      expect(byAddress.at(-1)?.[10]).toBe(false);
      await expect(
        callCode("select public.take_link_issuance('', '')", []),
      ).resolves.toBe("22023");
    });

    it("lets one issuance at a time hold a login's lease, releases it only to its holder, and frees it when it lapses (fix round F6)", async () => {
      const account = `n4-2a-lease-${randomUUID()}@example.test`;
      trackLeaseAccount(account);

      const take = (who = account) =>
        asService(async (c) =>
          z
            .string()
            .nullable()
            .parse(
              readRow(
                (
                  await c.query(
                    "select public.take_link_issuance_lease($1) as r",
                    [who],
                  )
                ).rows[0],
              ).r,
            ),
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
      const held = first ?? second;
      assert.isNotNull(held);
      await expect(take()).resolves.toBeNull();
      await expect(take(` ${account.toUpperCase()} `)).resolves.toBeNull();
      await release(randomUUID());
      await expect(take()).resolves.toBeNull();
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
      assert.isNotNull(after);
      await release(after);

      const remainingLeases = await admin.query(
        "select count(*)::int as n from private.link_issuance_leases where account_digest = encode(sha256(convert_to($1, 'UTF8')), 'hex')",
        [account],
      );

      expect(readRow(remainingLeases.rows[0]).n).toBe(0);
      await expect(
        callCode("select public.take_link_issuance_lease('')", []),
      ).resolves.toBe("22023");
    });
  },
);
