import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  codeOf,
  createDomainWorld,
  FAIL_REFUSALS,
  type Org,
} from "./domain-world";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const ALL = ["website", "donor_account", "staff", "missionary"];
describe.skipIf(!ADMIN_URL)(
  "domain commands are limited to website names (AL-2671 N5 part 2 PR 1b, test 9)",
  () => {
    const w = createDomainWorld(ADMIN_URL ?? "");
    const { s1, s2, observer } = w;

    beforeAll(() => w.connect());
    beforeEach(() => w.reset());
    afterAll(() => w.close());

    async function seedLegacyName(
      label: string,
      stage: "claimed" | "ready",
    ): Promise<Org> {
      const org = await w.seedOrganization(label);
      const proofs =
        stage === "ready"
          ? "control_proved_at,attached_at,routing_proved_at,https_proved_at,sign_in_ready_at"
          : "control_proved_at";
      const times = proofs
        .split(",")
        .map(() => "clock_timestamp()")
        .join(",");
      const inserted = await observer.query<{ generation: string }>(
        `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,${proofs})
         values ($1,$2,$3,$4::text[],'donor',${times}) returning generation`,
        [org.host, org.tenantId, org.siteId, ALL],
      );
      org.generation = Number(inserted.rows[0]!.generation);
      return org;
    }

    it("staff and operators can start only a website name; any other surface is refused with 23514", async () => {
      const staffOrg = await w.seedOrganization("start-staff");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asStaff(c, staffOrg),
            "select public.start_domain_verification($1,$2,$3,$4::text[],'production')",
            [staffOrg.tenantId, staffOrg.host, staffOrg.siteId, ALL],
          ),
        ),
      ).toBe("23514");
      const opOrg = await w.seedOrganization("start-op");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, opOrg),
            "select public.start_first_domain_verification($1,$2,$3,$4::text[],'production','first name')",
            [opOrg.tenantId, opOrg.host, opOrg.siteId, ["website", "staff"]],
          ),
        ),
      ).toBe("23514");
    });

    it("the commands called directly, without their public wrappers, refuse any surface but the website with 23514 and both home commands with 42501", async () => {
      const org = await w.seedReady("direct");
      const other = await w.seedOrganization("direct-start");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asStaff(c, other),
            "select tenant_guard.start_domain_verification($1,$2,$3,$4::text[],'production')",
            [other.tenantId, other.host, other.siteId, ALL],
          ),
        ),
      ).toBe("23514");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, other),
            "select platform.start_first_domain_verification($1,$2,$3,$4::text[],'production','first name')",
            [other.tenantId, other.host, other.siteId, ALL],
          ),
        ),
      ).toBe("23514");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asStaff(c, org),
            "select tenant_guard.designate_home($1,$2)",
            [org.tenantId, org.host],
          ),
        ),
      ).toBe("42501");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, org),
            "select platform.designate_first_home($1,$2,'first home')",
            [org.tenantId, org.host],
          ),
        ),
      ).toBe("42501");
    });

    it("an old name that serves other surfaces stays readable, but attachment, a check and activation on it are refused with 23514", async () => {
      const claimed = await seedLegacyName("legacy-claimed", "claimed");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, claimed),
            "select public.record_domain_attachment($1,$2,$3)",
            [claimed.tenantId, claimed.host, "attach a legacy name"],
          ),
        ),
      ).toBe("23514");
      const ready = await seedLegacyName("legacy-ready", "ready");
      expect((await w.domainRow(ready)).state).toBe("ready");
      expect(await codeOf(w.record(s1, ready, [FAIL_REFUSALS]))).toBe("23514");
      expect(await codeOf(w.activate(ready))).toBe("23514");
      expect((await w.domainRow(ready)).activation_proved_at).toBeNull();
    });

    it("both home commands refuse with 42501, on a ready website name and on an old name that serves every surface", async () => {
      const website = await w.seedReady("home-website");
      const legacy = await seedLegacyName("home-legacy", "ready");
      for (const org of [website, legacy]) {
        expect(
          await codeOf(
            w.inTx(
              s1,
              (c) => w.asStaff(c, org),
              "select public.designate_home($1,$2)",
              [org.tenantId, org.host],
            ),
          ),
        ).toBe("42501");
        expect(
          await codeOf(
            w.inTx(
              s1,
              (c) => w.asOperator(c, org),
              "select public.designate_first_home($1,$2,'first home')",
              [org.tenantId, org.host],
            ),
          ),
        ).toBe("42501");
        const home = await observer.query(
          "select primary_domain from public.donor_portal_hosts where tenant_id=$1",
          [org.tenantId],
        );
        expect(home.rows[0]!.primary_domain).toBeNull();
      }
    });

    it("the three operator actions need AAL2: the first challenge, attachment and the check are refused at AAL1 with 42501 and admitted at AAL2", async () => {
      const org = await w.seedOrganization("aal");
      const start = (aal: string) =>
        w.inTx<{ result: { attempt: { id: string } } }>(
          s1,
          (c) => w.asOperator(c, org, aal),
          "select public.start_first_domain_verification($1,$2,$3,array['website']::text[],'production','first name') as result",
          [org.tenantId, org.host, org.siteId],
        );
      expect(await codeOf(start("aal1"))).toBe("42501");
      const started = await start("aal2");
      const attemptId = started.result.attempt.id;
      const touch = (aal: string) =>
        w.inTx(
          s1,
          (c) => w.asOperator(c, org, aal),
          "select public.touch_operator_domain_verification_check($1,$2)",
          [org.tenantId, attemptId],
        );
      expect(await codeOf(touch("aal1"))).toBe("42501");
      expect(await codeOf(touch("aal2"))).toBeNull();
      const claimed = await w.inTx<{
        result: { domain: { generation: number } };
      }>(
        s1,
        (c) => w.asCaller(c, "service_role", {}),
        "select public.claim_verified_domain($1, null, '{}'::jsonb) as result",
        [attemptId],
      );
      org.generation = claimed.result.domain.generation;
      const attach = (aal: string) =>
        w.inTx(
          s1,
          (c) => w.asOperator(c, org, aal),
          "select public.record_domain_attachment($1,$2,'attached')",
          [org.tenantId, org.host],
        );
      expect(await codeOf(attach("aal1"))).toBe("42501");
      expect(await codeOf(attach("aal2"))).toBeNull();
    });

    it("only staff with sites.manage and a fresh proof activate: an operator, a stale proof and missing mail settings are refused", async () => {
      const org = await w.seedReady("who");
      expect(
        await codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, org),
            "select public.activate_domain($1,$2)",
            [org.tenantId, org.host],
          ),
        ),
      ).toBe("42501");

      await s1.query("begin");
      await w.asStaff(s1, org);
      await s1.query("reset role");
      await s1.query(
        "update private.staff_session_proofs set proved_at = clock_timestamp() - interval '11 minutes' where tenant_id=$1",
        [org.tenantId],
      );
      await s1.query("set local role authenticated");
      const stale = await codeOf(
        s1.query("select public.activate_domain($1,$2)", [
          org.tenantId,
          org.host,
        ]),
      );
      await s1.query("rollback").catch(() => {});
      expect(stale).toBe("42501");

      await observer.query(
        "delete from public.tenant_email_settings where tenant_id=$1",
        [org.tenantId],
      );
      expect(await codeOf(w.activate(org))).toBe("55000");
      expect((await w.domainRow(org)).activation_proved_at).toBeNull();

      await observer.query(
        `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
         values ($1,true,true,'enc','noreply@hope-missions.org')`,
        [org.tenantId],
      );
      expect(await codeOf(w.activate(org))).toBeNull();
      expect((await w.domainRow(org)).activation_proved_at).not.toBeNull();
    });

    it.each([
      [
        "revokes sites.manage",
        (org: Org) =>
          s2.query("update authz.memberships set is_active=false where id=$1", [
            org.membershipId,
          ]),
      ],
      [
        "suspends the organization",
        (org: Org) =>
          s2.query("update public.tenants set status='suspended' where id=$1", [
            org.tenantId,
          ]),
      ],
      [
        "closes the onboarding gate",
        (org: Org) =>
          s2.query(
            "delete from private.domain_onboarding_enabled_tenants where tenant_id=$1",
            [org.tenantId],
          ),
      ],
      [
        "commits a failed refusals proof",
        async (org: Org) => {
          await w.asCaller(s2, "service_role", {});
          await s2.query(
            "select public.record_domain_check($1,null,'human',$2,$3,$4::jsonb)",
            [
              org.generation,
              org.userId,
              org.membershipId,
              JSON.stringify([FAIL_REFUSALS]),
            ],
          );
        },
      ],
    ] as const)(
      "while session 1 activates, session 2 first %s; activation is refused with 42501 or 23514 and nothing is activated",
      async (_label, change) => {
        const org = await w.seedReady("race");
        await s2.query("begin");
        await change(org);
        const pending = codeOf(w.activate(org));
        await w.waitForBlocker(w.pids.s1, w.pids.s2);
        await s2.query("commit");
        expect(["42501", "23514"]).toContain(await pending);
        expect((await w.domainRow(org)).activation_proved_at).toBeNull();
      },
    );
  },
);
