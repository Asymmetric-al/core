import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  ADMIN_URL,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";

describe.skipIf(!ADMIN_URL)(
  "operator handoffs and website observations",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const email = "operator-handoff-target@fixture.org";
    const invite = randomUUID();
    const host = "website-" + randomUUID() + ".org";
    const call = asRole(db, id);
    beforeAll(() => db.connect());
    afterAll(() => db.end());
    afterEach(() => db.query("rollback"));
    beforeEach(async () => {
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "insert into authz.platform_operators(user_id,added_by,reason) values ($1,'fixture','fixture')",
        [id.UB],
      );
      await db.query("update auth.users set email=$1 where id=$2", [
        email,
        id.UDEV,
      ]);
      await db.query(
        "update authz.memberships set is_tenant_admin=false where tenant_id=$1",
        [id.TA],
      );
      await db.query(
        "insert into private.core_surface_hosts(surface,host) values ('staff','admin.core.org') on conflict(surface) do update set host=excluded.host",
      );
      await db.query(
        "insert into public.membership_invitations(id,tenant_id,email,role,staff_role,is_tenant_admin,purpose,delivery_mode,selector,verifier_digest,reason,expires_at) values ($1,$2,$3,'staff','development',true,'operator_admin_invite','operator_handoff',repeat('a',32),sha256('fixture'),'fixture',now()+interval '1 hour')",
        [invite, id.TA, email],
      );
      await db.query(
        "insert into platform.tenant_provisioning(provisioning_key,tenant_id,request_digest,admin_invitation_id,core_completed_at) values ($1,$2,repeat('a',64),$3,now())",
        [invite, id.TA, invite],
      );
      const site = randomUUID();
      await db.query(
        "insert into public.sites(id,tenant_id,name) values ($1,$2,'website')",
        [site, id.TA],
      );
      await db.query(
        "insert into public.site_domains(tenant_id,site_id,host,surfaces,expected_project,control_proved_at,attached_at) values($1,$2,$3,array['website'],'donor',now(),now())",
        [id.TA, site, host],
      );
      await db.query(
        "insert into public.donor_portal_hosts(tenant_id,primary_domain) values($1,$2) on conflict(tenant_id) do update set primary_domain=excluded.primary_domain",
        [id.TA, host],
      );
    });
    function target(tenant = id.TA, targetId = invite, kind = "invitation") {
      return `select public.operator_handoff_target('${tenant}','${targetId}','${kind}','${email}') as result`;
    }
    it("refuses non-operators, AAL1, wrong tenants, inactive invitations and mail-ready recoveries", async () => {
      for (const [sub, aal] of [
        ["UDEV", "aal2"],
        ["UB", "aal1"],
      ]) {
        expect((await call("authenticated", { sub, aal }, target())).code).toBe(
          "42501",
        );
      }
      const op = { sub: "UB", aal: "aal2" };
      expect((await call("authenticated", op, target(id.TB))).code).toBe(
        "42501",
      );
      expect(
        (await call("authenticated", op, target(id.TB, id.mDev, "recovery")))
          .code,
      ).toBe("42501");
      expect(
        (await call("authenticated", op, target(id.TA, id.mDev, "recovery")))
          .code,
      ).toBeNull();
      await db.query(
        "update public.membership_invitations set status='revoked',revoked_at=now() where id=$1",
        [invite],
      );
      expect((await call("authenticated", op, target())).code).toBe("42501");
      await db.query(
        "insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email) values ($1,true,true,'fixture','hello@fixture.org') on conflict(tenant_id) do update set is_connected=true,domain_authenticated=true,resend_api_key_encrypted='fixture',default_from_email='hello@fixture.org'",
        [id.TA],
      );
      expect(
        (await call("authenticated", op, target(id.TA, id.mDev, "recovery")))
          .code,
      ).toBe("42501");
    });
    it.each(["recovery", "invitation"])(
      "issues a 15-minute Core %s for a custom-home organization",
      async (kind) => {
        const key = kind === "recovery" ? id.mDev : invite;
        const out = await call(
          "authenticated",
          { sub: "UB", aal: "aal2" },
          `select public.issue_operator_handoff('${id.TA}','${key}','${kind}','${email}','${id.UDEV}',repeat('b',43),sha256('digest'),'sealed',${kind === "invitation" ? "sha256('inner')" : "null"}) as link`,
        );
        expect(out.code, out.message).toBeNull();
        expect(out.rows[0]?.link).toMatchObject({ host: "admin.core.org" });
        expect(
          Date.parse((out.rows[0]?.link as { expires_at: string }).expires_at),
        ).toBeCloseTo(
          (
            await db.query(
              "select extract(epoch from now()+interval '15 minutes')*1000 as ms",
            )
          ).rows[0].ms * 1,
          -1,
        );
      },
    );
    it("records health once for the observed attached generation", async () => {
      const row = (
        await db.query(
          "select * from public.website_recheck_page(0) where host=$1",
          [host],
        )
      ).rows[0];
      expect(row).toBeDefined();
      const args = [
        row.generation,
        row.observed_at,
        true,
        false,
        false,
        "critical",
        "2026-01-01",
      ];
      const save =
        "select public.record_website_recheck($1,$2,$3,$4,$5,$6,$7) as saved";
      expect((await db.query(save, args)).rows[0].saved).toBe(true);
      expect((await db.query(save, args)).rows[0].saved).toBe(false);
      expect(
        (
          await db.query(
            "select website_recheck from public.site_domains where host=$1",
            [host],
          )
        ).rows[0].website_recheck,
      ).toMatchObject({ status: "degraded", registration: "critical" });
    });
  },
);
