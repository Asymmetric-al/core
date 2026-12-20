import { randomBytes } from "node:crypto";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import { codeOf, createDomainWorld, FAIL_REFUSALS } from "./domain-world";
import type { Org } from "./domain-world";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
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

      org.generation = Number(readRequiredRow(inserted.rows[0]).generation);

      return org;
    }

    async function seedOlderAttempt(
      org: Org,
      surfaces: string[],
      project: string,
      expired = false,
      startedBy: "human" | "operator" = "human",
    ): Promise<string> {
      const token = `asym-verify=${randomBytes(32).toString("hex")}`;

      const inserted = await observer.query<{ id: string }>(
        `insert into public.site_domain_verification_attempts(
           tenant_id,environment,host,site_id,surfaces,expected_project,
           challenge_record_name,challenge_token,challenge_sha256,
           started_by_kind,started_by,started_assignment_id,created_at,expires_at)
         values ($1,'production',$2,$3,$4::text[],$5,'_asym-verify.' || $2,$6,
           sha256(convert_to($6,'UTF8')),$10,$7,$8,
           clock_timestamp() - ($9::int * interval '1 day'),
           clock_timestamp() + ((7 - $9::int) * interval '1 day'))
         returning id`,
        [
          org.tenantId,
          org.host,
          org.siteId,
          surfaces,
          project,
          token,
          startedBy === "human" ? org.userId : org.operatorId,
          startedBy === "human" ? org.membershipId : null,
          expired ? 8 : 0,
          startedBy,
        ],
      );

      return readRequiredRow(inserted.rows[0]).id;
    }

    async function attemptRow(attemptId: string) {
      const res = await observer.query<{ row: unknown }>(
        "select to_jsonb(a) as row from public.site_domain_verification_attempts a where a.id=$1",
        [attemptId],
      );

      return readRow(readRequiredRow(res.rows[0]).row);
    }

    async function seedOlderName(
      org: Org,
      surfaces: string[],
      project: string,
      stage: "claimed" | "ready",
    ) {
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
         values ($1,$2,$3,$4::text[],$5,${times}) returning generation`,
        [org.host, org.tenantId, org.siteId, surfaces, project],
      );

      org.generation = Number(readRequiredRow(inserted.rows[0]).generation);
    }

    async function attemptState(attemptId: string) {
      const res = await observer.query(
        "select attempt_status, last_checked_at, consumed_at, cancelled_at, updated_at from public.site_domain_verification_attempts where id=$1",
        [attemptId],
      );

      return readRows(res.rows)[0];
    }

    async function nameState(org: Org) {
      const res = await observer.query(
        `select d.attached_at, d.routing_proved_at, d.https_proved_at, d.sign_in_ready_at, d.activation_proved_at,
                (select count(*)::int from public.site_domain_proof_evidence e where e.tenant_id=d.tenant_id and e.host=d.host) as evidence
           from public.site_domains d where d.tenant_id=$1 and d.host=$2`,
        [org.tenantId, org.host],
      );

      return readRows(res.rows)[0];
    }

    async function websiteOnlyRefusal(
      work: Promise<unknown>,
    ): Promise<string | null> {
      try {
        await work;

        return null;
      } catch (error) {
        if (!isRecord(error)) {
          throw error;
        }

        const code =
          error.code === undefined || error.code === null
            ? error.code
            : readText(error.code);

        const message =
          error.message === undefined || error.message === null
            ? error.message
            : readText(error.message);

        return (message ?? "").includes("Core serves only website names")
          ? `${code} website only`
          : `${code} ${message}`;
      }
    }

    const OLDER = [
      ["for another project", ["website"], "admin"],
      ["for another surface", ["website", "donor_account"], "donor"],
    ] as const;

    it.each(OLDER)(
      "on an older pending attempt %s, the claim and both TXT checks refuse with 23514 and change nothing",
      async (_label, surfaces, project) => {
        const org = await w.seedOrganization(`older-attempt-${project}`);
        const attemptId = await seedOlderAttempt(org, [...surfaces], project);
        const before = await attemptState(attemptId);
        await expect(
          websiteOnlyRefusal(
            w.inTx(
              s1,
              (c) => w.asStaff(c, org),
              "select public.touch_domain_verification_check($1,$2)",
              [org.tenantId, attemptId],
            ),
          ),
          `staff TXT check ${_label}`,
        ).resolves.toBe("23514 website only");
        await expect(
          websiteOnlyRefusal(
            w.inTx(
              s1,
              (c) => w.asOperator(c, org),
              "select public.touch_operator_domain_verification_check($1,$2)",
              [org.tenantId, attemptId],
            ),
          ),
          `operator TXT check ${_label}`,
        ).resolves.toBe("23514 website only");
        await expect(
          websiteOnlyRefusal(
            w.inTx(
              s1,
              (c) => w.asCaller(c, "service_role", {}),
              "select public.claim_verified_domain($1, null, '{}'::jsonb)",
              [attemptId],
            ),
          ),
          `claim ${_label}`,
        ).resolves.toBe("23514 website only");
        await expect(attemptState(attemptId)).resolves.toEqual(before);

        const names = await observer.query(
          "select count(*)::int as c from public.site_domains where tenant_id=$1",
          [org.tenantId],
        );

        expect(readInteger(readColumn(names.rows[0], "c"))).toBe(0);
      },
    );

    it.each(OLDER)(
      "on an older name %s, attachment, a check and activation refuse with 23514 and change nothing",
      async (_label, surfaces, project) => {
        const claimed = await w.seedOrganization(`older-claimed-${project}`);
        await seedOlderName(claimed, [...surfaces], project, "claimed");
        const claimedBefore = await nameState(claimed);
        await expect(
          websiteOnlyRefusal(
            w.inTx(
              s1,
              (c) => w.asOperator(c, claimed),
              "select public.record_domain_attachment($1,$2,$3)",
              [claimed.tenantId, claimed.host, "attach an older name"],
            ),
          ),
          `attachment ${_label}`,
        ).resolves.toBe("23514 website only");
        await expect(nameState(claimed)).resolves.toEqual(claimedBefore);

        const ready = await w.seedOrganization(`older-ready-${project}`);
        await seedOlderName(ready, [...surfaces], project, "ready");
        const readyBefore = await nameState(ready);
        await expect(
          websiteOnlyRefusal(w.record(s1, ready, [FAIL_REFUSALS])),
          `check ${_label}`,
        ).resolves.toBe("23514 website only");
        await expect(
          websiteOnlyRefusal(w.activate(ready)),
          `activation ${_label}`,
        ).resolves.toBe("23514 website only");
        await expect(nameState(ready)).resolves.toEqual(readyBefore);
      },
    );

    it.each(OLDER)(
      "an older pending attempt %s can still be cancelled by staff, and an expired one is marked expired when a website challenge for its name starts",
      async (_label, surfaces, project) => {
        const cancelled = await w.seedOrganization(`older-cancel-${project}`);

        const cancelId = await seedOlderAttempt(
          cancelled,
          [...surfaces],
          project,
        );

        await expect(
          codeOf(
            w.inTx(
              s1,
              (c) => w.asStaff(c, cancelled),
              "select public.cancel_domain_verification($1,$2)",
              [cancelled.tenantId, cancelId],
            ),
          ),
        ).resolves.toBeNull();
        expect(
          readRequiredRow(await attemptState(cancelId)).attempt_status,
        ).toBe("cancelled");

        const lapsed = await w.seedOrganization(`older-expiry-${project}`);

        const lapsedId = await seedOlderAttempt(
          lapsed,
          [...surfaces],
          project,
          true,
        );

        await expect(
          codeOf(
            w.inTx(
              s1,
              (c) => w.asStaff(c, lapsed),
              "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production')",
              [lapsed.tenantId, lapsed.host, lapsed.siteId],
            ),
          ),
        ).resolves.toBeNull();
        expect(
          readRequiredRow(await attemptState(lapsedId)).attempt_status,
        ).toBe("expired");
      },
    );

    it("a live website attempt for another project is not resumed: both first challenges refuse it with 23514 and leave it unchanged", async () => {
      const staffOrg = await w.seedOrganization("resume-staff");

      const staffAttempt = await seedOlderAttempt(
        staffOrg,
        ["website"],
        "admin",
      );

      const staffBefore = await attemptRow(staffAttempt);
      await expect(
        websiteOnlyRefusal(
          w.inTx(
            s1,
            (c) => w.asStaff(c, staffOrg),
            "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production')",
            [staffOrg.tenantId, staffOrg.host, staffOrg.siteId],
          ),
        ),
        "staff first challenge",
      ).resolves.toBe("23514 website only");
      await expect(attemptRow(staffAttempt)).resolves.toEqual(staffBefore);

      const opOrg = await w.seedOrganization("resume-op");

      const opAttempt = await seedOlderAttempt(
        opOrg,
        ["website"],
        "admin",
        false,
        "operator",
      );

      const opBefore = await attemptRow(opAttempt);
      await expect(
        websiteOnlyRefusal(
          w.inTx(
            s1,
            (c) => w.asOperator(c, opOrg),
            "select public.start_first_domain_verification($1,$2,$3,array['website']::text[],'production','first name')",
            [opOrg.tenantId, opOrg.host, opOrg.siteId],
          ),
        ),
        "operator first challenge",
      ).resolves.toBe("23514 website only");
      await expect(attemptRow(opAttempt)).resolves.toEqual(opBefore);

      const attempts = await observer.query<{ c: number }>(
        "select count(*)::int as c from public.site_domain_verification_attempts where tenant_id = any($1::uuid[])",
        [[staffOrg.tenantId, opOrg.tenantId]],
      );

      expect(readRequiredRow(attempts.rows[0]).c).toBe(2);
    });

    it("staff and operators can start only a website name; any other surface is refused with 23514", async () => {
      const staffOrg = await w.seedOrganization("start-staff");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asStaff(c, staffOrg),
            "select public.start_domain_verification($1,$2,$3,$4::text[],'production')",
            [staffOrg.tenantId, staffOrg.host, staffOrg.siteId, ALL],
          ),
        ),
      ).resolves.toBe("23514");
      const opOrg = await w.seedOrganization("start-op");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, opOrg),
            "select public.start_first_domain_verification($1,$2,$3,$4::text[],'production','first name')",
            [opOrg.tenantId, opOrg.host, opOrg.siteId, ["website", "staff"]],
          ),
        ),
      ).resolves.toBe("23514");
    });

    it("the commands called directly, without their public wrappers, refuse any surface but the website with 23514 and both home commands with 42501", async () => {
      const org = await w.seedReady("direct");
      const other = await w.seedOrganization("direct-start");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asStaff(c, other),
            "select tenant_guard.start_domain_verification($1,$2,$3,$4::text[],'production')",
            [other.tenantId, other.host, other.siteId, ALL],
          ),
        ),
      ).resolves.toBe("23514");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, other),
            "select platform.start_first_domain_verification($1,$2,$3,$4::text[],'production','first name')",
            [other.tenantId, other.host, other.siteId, ALL],
          ),
        ),
      ).resolves.toBe("23514");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asStaff(c, org),
            "select tenant_guard.designate_home($1,$2)",
            [org.tenantId, org.host],
          ),
        ),
      ).resolves.toBe("42501");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, org),
            "select platform.designate_first_home($1,$2,'first home')",
            [org.tenantId, org.host],
          ),
        ),
      ).resolves.toBe("42501");
    });

    it("an old name that serves other surfaces stays readable, but attachment, a check and activation on it are refused with 23514", async () => {
      const claimed = await seedLegacyName("legacy-claimed", "claimed");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, claimed),
            "select public.record_domain_attachment($1,$2,$3)",
            [claimed.tenantId, claimed.host, "attach a legacy name"],
          ),
        ),
      ).resolves.toBe("23514");
      const ready = await seedLegacyName("legacy-ready", "ready");
      expect((await w.domainRow(ready)).state).toBe("ready");
      await expect(codeOf(w.record(s1, ready, [FAIL_REFUSALS]))).resolves.toBe(
        "23514",
      );
      await expect(codeOf(w.activate(ready))).resolves.toBe("23514");
      expect((await w.domainRow(ready)).activation_proved_at).toBeNull();
    });

    it("both home commands refuse with 42501, on a ready website name and on an old name that serves every surface", async () => {
      const website = await w.seedReady("home-website");
      const legacy = await seedLegacyName("home-legacy", "ready");

      for (const org of [website, legacy]) {
        await expect(
          codeOf(
            w.inTx(
              s1,
              (c) => w.asStaff(c, org),
              "select public.designate_home($1,$2)",
              [org.tenantId, org.host],
            ),
          ),
        ).resolves.toBe("42501");
        await expect(
          codeOf(
            w.inTx(
              s1,
              (c) => w.asOperator(c, org),
              "select public.designate_first_home($1,$2,'first home')",
              [org.tenantId, org.host],
            ),
          ),
        ).resolves.toBe("42501");

        const home = await observer.query(
          "select primary_domain from public.donor_portal_hosts where tenant_id=$1",
          [org.tenantId],
        );

        expect(readColumn(home.rows[0], "primary_domain")).toBeNull();
      }
    });

    it("the three operator actions need AAL2: the first challenge, attachment and the check are refused at AAL1 with 42501 and admitted at AAL2", async () => {
      const org = await w.seedOrganization("aal");

      const start = (aal: string) =>
        w.inTx(
          s1,
          (c) => w.asOperator(c, org, aal),
          "select public.start_first_domain_verification($1,$2,$3,array['website']::text[],'production','first name') as result",
          [org.tenantId, org.host, org.siteId],
        );

      await expect(codeOf(start("aal1"))).resolves.toBe("42501");
      const started = await start("aal2");

      const attemptId = readText(
        readColumn(started, "result", "attempt", "id"),
      );

      const touch = (aal: string) =>
        w.inTx(
          s1,
          (c) => w.asOperator(c, org, aal),
          "select public.touch_operator_domain_verification_check($1,$2)",
          [org.tenantId, attemptId],
        );

      await expect(codeOf(touch("aal1"))).resolves.toBe("42501");
      await expect(codeOf(touch("aal2"))).resolves.toBeNull();

      const claimed = await w.inTx(
        s1,
        (c) => w.asCaller(c, "service_role", {}),
        "select public.claim_verified_domain($1, null, '{}'::jsonb) as result",
        [attemptId],
      );

      org.generation = readInteger(
        readColumn(claimed, "result", "domain", "generation"),
      );

      const attach = (aal: string) =>
        w.inTx(
          s1,
          (c) => w.asOperator(c, org, aal),
          "select public.record_domain_attachment($1,$2,'attached')",
          [org.tenantId, org.host],
        );

      await expect(codeOf(attach("aal1"))).resolves.toBe("42501");
      await expect(codeOf(attach("aal2"))).resolves.toBeNull();
    });

    it("only staff with sites.manage and a fresh proof activate: an operator, a stale proof and missing mail settings are refused", async () => {
      const org = await w.seedReady("who");
      await expect(
        codeOf(
          w.inTx(
            s1,
            (c) => w.asOperator(c, org),
            "select public.activate_domain($1,$2)",
            [org.tenantId, org.host],
          ),
        ),
      ).resolves.toBe("42501");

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
      await expect(codeOf(w.activate(org))).resolves.toBe("55000");
      expect((await w.domainRow(org)).activation_proved_at).toBeNull();

      await observer.query(
        `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
         values ($1,true,true,'enc','noreply@hope-missions.org')`,
        [org.tenantId],
      );
      await expect(codeOf(w.activate(org))).resolves.toBeNull();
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
