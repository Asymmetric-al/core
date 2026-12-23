import { randomBytes } from "node:crypto";

import {
  assert,
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import {
  codeOf,
  createDomainWorld,
  FAIL_REFUSALS,
  PASS_REFUSALS,
  THROUGH_HTTPS,
} from "./domain-world";
import type { Org } from "./domain-world";
import { domainRecordSchema } from "../../../../packages/api/src/domains/contract";
import {
  CHECK_DEADLINE_MS,
  DATABASE_RECORD_FLOOR_MS,
  RECORD_DEADLINE_MS,
  verifyAndRecordLiveProofs,
} from "../../../../packages/api/src/domains/onboarding-service";
import { createManualAttachmentReadbackPort } from "../../../../packages/api/src/domains/ports";
import type {
  DomainOnboardingPorts,
  RefusalProbeAnswer,
} from "../../../../packages/api/src/domains/ports";
import { verifyDomainProbe } from "../../../../packages/auth/domain-probe";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";

import type pg from "pg";
import {
  readColumn,
  readRequiredRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const PROBE_KEY = randomBytes(32).toString("hex").slice(0, 32);

const REFUSED: RefusalProbeAnswer = {
  kind: "answered",
  status: 404,
  cacheControl: "no-store",
  setCookieCount: 0,
  location: null,
};

function serverPorts(
  serverNow: number,
  refuses: boolean,
): DomainOnboardingPorts {
  return {
    dns: {
      resolveTxt: async () => [],
      resolveAddress: async () => ({ a: ["76.76.21.21"], aaaa: [], cname: [] }),
    },
    projectReadback: createManualAttachmentReadbackPort(),
    probeTransport: {
      fetchSignedProbe: async ({ host, probeHeader }) => {
        const verified = await verifyDomainProbe({
          host,
          target: "front",
          header: probeHeader,
          keys: { key: PROBE_KEY },
          now: serverNow,
        });

        return verified.ok
          ? {
              ok: true,
              status: 200,
              digest: verified.digest,
              tlsValid: true,
              tlsHostMatched: true,
            }
          : { ok: false, reason: "The signed probe did not verify." };
      },
      probeRefusal: async () =>
        refuses ? REFUSED : { ...REFUSED, status: 200 },
    },
    authMail: { isTenantMailReady: async () => true },
  };
}

describe.skipIf(!ADMIN_URL)(
  "a website name is proved ready only by its tested refusals (AL-2671 N5 part 2 PR 1b, test 8)",
  () => {
    const w = createDomainWorld(ADMIN_URL ?? "");
    const { s1, s2, observer } = w;

    beforeAll(() => w.connect());
    beforeEach(() => w.reset());

    afterAll(() => w.close());

    function recordThroughHttps(org: Org) {
      return w.record(s1, org, THROUGH_HTTPS);
    }

    async function checkFrom(
      server: pg.Client,
      org: Org,
      serverNow: number,
      refuses: boolean,
    ) {
      return await verifyAndRecordLiveProofs({
        domain: domainRecordSchema.parse(await w.domainRecord(org)),
        actor: {
          kind: "human",
          userId: org.userId,
          assignmentId: org.membershipId,
        },
        ports: serverPorts(serverNow, refuses),
        env: { FRONT_STAMP_KEY: PROBE_KEY },
        now: serverNow,
        workerClient: w.worker(server),
      });
    }

    async function onboarding(org: Org) {
      const row = await w.inTx(
        s1,
        (c) => w.asStaff(c, org),
        "select public.read_tenant_domain_onboarding($1) as result",
        [org.tenantId],
      );

      return readColumn(row, "result");
    }

    async function readOf(org: Org) {
      const domains = readColumn(await onboarding(org), "domains");
      assert(Array.isArray(domains));

      return readRows(domains).find((domain) => domain.host === org.host);
    }

    async function expireClaim(org: Org) {
      await observer.query(
        `update public.site_domain_verification_attempts a
            set created_at = now() - interval '8 days', expires_at = now() - interval '1 day'
           from public.site_domains d
          where d.generation = $1 and a.id = d.claim_attempt_id`,
        [org.generation],
      );
    }

    async function startAndCheck(org: Org, environment = "production") {
      const staff = (c: pg.Client) => w.asStaff(c, org);

      const started = await w.inTx(
        s1,
        staff,
        "select public.start_domain_verification($1,$2,$3,array['website'],$4) as result",
        [org.tenantId, org.host, org.siteId, environment],
      );

      const id = readText(readColumn(started, "result", "attempt", "id"));
      await w.inTx(
        s1,
        staff,
        "select public.touch_domain_verification_check($1,$2)",
        [org.tenantId, id],
      );

      return id;
    }

    async function claim(id: string) {
      const row = await w.inTx(
        s1,
        (c) => w.asCaller(c, "service_role", {}),
        "select public.claim_verified_domain($1,null,'{\"matched\":true}') as result",
        [id],
      );

      return readColumn(row, "result");
    }

    it("offers Start again only for an expired, unactivated binding without a replacement in progress", async () => {
      const org = await w.seedClaimedAndAttached("restart");
      const original = await readOf(org);
      await expect(onboarding(org)).resolves.toMatchObject({ attempts: [] });
      await expireClaim(org);
      await expect(onboarding(org)).resolves.toMatchObject({
        attempts: [
          {
            id: original?.claim_attempt_id,
            host: org.host,
            site_id: org.siteId,
            environment: "production",
            attempt_status: "expired",
            challenge_token: null,
          },
        ],
      });
      const id = await startAndCheck(org);
      await expect(onboarding(org)).resolves.toMatchObject({
        attempts: [{ id, attempt_status: "pending" }],
      });
      await claim(id);
      await expect(onboarding(org)).resolves.toMatchObject({ attempts: [] });
    });

    it("cannot renew another tenant, Site, environment, live attempt or active binding", async () => {
      const org = await w.seedReady("restricted");
      const other = await w.seedOrganization("other");
      const unavailable = { claimed: false, code: "DOMAIN_UNAVAILABLE" };
      const original = await readOf(org);
      await expect(claim(await startAndCheck(org))).resolves.toMatchObject(
        unavailable,
      );
      await expireClaim(org);
      await expect(
        claim(await startAndCheck({ ...other, host: org.host })),
      ).resolves.toMatchObject(unavailable);
      await expect(
        claim(await startAndCheck(org, "preview")),
      ).resolves.toMatchObject(unavailable);

      const site = await observer.query<{ id: string }>(
        "insert into public.sites(tenant_id,name) values ($1, 'Other Site') returning id",
        [org.tenantId],
      );

      await expect(
        claim(
          await startAndCheck({
            ...org,
            siteId: readRequiredRow(site.rows[0]).id,
          }),
        ),
      ).resolves.toMatchObject(unavailable);
      await expect(readOf(org)).resolves.toEqual(original);

      const active = await w.seedReady("active");
      await w.activate(active);
      await expireClaim(active);
      await expect(onboarding(active)).resolves.toMatchObject({ attempts: [] });
      await expect(claim(await startAndCheck(active))).resolves.toMatchObject(
        unavailable,
      );
      expect((await w.domainRow(active)).state).toBe("active");
    });

    it("staff can prove control again on an expired ready name without releasing it or inheriting readiness", async () => {
      const org = await w.seedReady("renew");
      const original = await readOf(org);
      await expireClaim(org);
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
      const id = await startAndCheck(org);
      await expect(claim(id)).resolves.toMatchObject({
        claimed: true,
        domain: {
          claim_attempt_id: id,
          host: org.host,
          site_id: org.siteId,
          generation: org.generation,
          state: "claimed",
          attached_at: null,
          attached_by: null,
          routing_proved_at: null,
          https_proved_at: null,
          sign_in_ready_at: null,
        },
      });
      expect((await readOf(org))?.claim_challenge_sha256).not.toBe(
        original?.claim_challenge_sha256,
      );
      await expect(codeOf(claim(id))).resolves.toBe("55000");
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
      await w.inTx(
        s1,
        (c) => w.asOperator(c, org),
        "select public.record_domain_attachment($1,$2,$3)",
        [org.tenantId, org.host, "Confirmed after renewal"],
      );
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");

      const oldCheck = {
        proof_step: "control",
        passed: true,
        evidence: { claimAttemptId: readText(original?.claim_attempt_id) },
      };

      await expect(codeOf(w.record(s1, org, [oldCheck]))).resolves.toBe(
        "23514",
      );
      await expect(codeOf(w.record(s1, org, THROUGH_HTTPS))).resolves.toBe(
        "23514",
      );
      await w.record(s1, org, [
        {
          proof_step: "control",
          passed: true,
          evidence: { claimAttemptId: id },
        },
        ...THROUGH_HTTPS.slice(1),
        PASS_REFUSALS,
      ]);
      await w.activate(org);
      expect((await w.domainRow(org)).state).toBe("active");
    });

    async function latestRefusalsAt(org: Org) {
      const res = await observer.query<{ at: string }>(
        `select to_jsonb(e.observed_at) #>> '{}' as at
           from public.site_domain_proof_evidence as e
          where e.tenant_id = $1 and e.host = $2 and e.proof_step = 'refusals'
          order by e.observed_at desc, e.passed asc, e.created_at desc, e.ctid desc
          limit 1`,
        [org.tenantId, org.host],
      );

      return res.rows[0]?.at;
    }

    it("the read follows the latest refusals check of an active name: a pass, then a later failure, then a later pass read passed, failed with its time, then passed", async () => {
      const org = await w.seedReady("refusals-latest");
      await w.activate(org);
      const passedAt = await latestRefusalsAt(org);
      await expect(readOf(org)).resolves.toMatchObject({
        state: "active",
        refusals_check: { result: "passed", observed_at: passedAt },
      });

      await w.record(s1, org, [FAIL_REFUSALS]);
      const failedAt = await latestRefusalsAt(org);
      expect(failedAt).not.toBe(passedAt);
      const second = await readOf(org);
      expect(second).toMatchObject({
        state: "active",
        refusals_check: { result: "failed", observed_at: failedAt },
      });
      expect(second?.sign_in_ready_at).not.toBeNull();

      await w.record(s1, org, [PASS_REFUSALS]);
      const readOrg = await readOf(org);
      const observedAt = await latestRefusalsAt(org);
      expect(readOrg).toMatchObject({
        state: "active",
        refusals_check: {
          result: "passed",
          observed_at: observedAt,
        },
      });
    });

    it("the organization's read says a name's latest refusals check passed only when one is stored for its generation, so an older active name proved by the earlier sign-in check has none", async () => {
      const proved = await w.seedClaimedAndAttached("refusals-read");
      await recordThroughHttps(proved);
      await w.record(s1, proved, [PASS_REFUSALS]);
      const older = await w.seedOrganization("older-active-read");
      await observer.query(
        `insert into public.site_domains(host,tenant_id,site_id,surfaces,expected_project,
           control_proved_at,attached_at,routing_proved_at,https_proved_at,sign_in_ready_at,activation_proved_at)
         values ($1,$2,$3,array['website']::text[],'donor',
           clock_timestamp(),clock_timestamp(),clock_timestamp(),clock_timestamp(),clock_timestamp(),clock_timestamp())`,
        [older.host, older.tenantId, older.siteId],
      );
      const readProved = await readOf(proved);
      const provedObservedAt = await latestRefusalsAt(proved);
      expect(readProved).toMatchObject({
        state: "ready",
        refusals_check: {
          result: "passed",
          observed_at: provedObservedAt,
        },
      });
      await expect(readOf(older)).resolves.toMatchObject({
        state: "active",
        refusals_check: null,
      });
    });

    it("a pass from a server whose clock runs 10 seconds ahead, then a failure from a check that began later on a server with a true clock: the failure is recorded, the name is not ready and activation is refused", async () => {
      const org = await w.seedClaimedAndAttached("clock-ahead");
      await recordThroughHttps(org);

      const ahead = await checkFrom(
        s1,
        org,
        Date.parse(await w.clock()) + 10_000,
        true,
      );

      expect(ahead).toEqual(
        expect.objectContaining({ ok: true, phase: "ready" }),
      );
      expect((await w.domainRow(org)).state).toBe("ready");

      const later = await checkFrom(
        s2,
        org,
        Date.parse(await w.clock()),
        false,
      );

      expect(later).toEqual(
        expect.objectContaining({ ok: false, code: "REFUSALS_PROOF_MISSING" }),
      );
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
      expect((await w.domainRow(org)).activation_proved_at).toBeNull();
    });

    it("a failure from a server whose clock runs 10 seconds behind, from a check that began after a stored pass, is recorded: the name is not ready and activation is refused", async () => {
      const org = await w.seedClaimedAndAttached("clock-behind");
      await recordThroughHttps(org);
      const pass = await checkFrom(s1, org, Date.parse(await w.clock()), true);
      expect(pass).toEqual(
        expect.objectContaining({ ok: true, phase: "ready" }),
      );
      expect((await w.domainRow(org)).state).toBe("ready");

      const behind = await checkFrom(
        s2,
        org,
        Date.parse(await w.clock()) - 10_000,
        false,
      );

      expect(behind).toEqual(
        expect.objectContaining({ ok: false, code: "REFUSALS_PROOF_MISSING" }),
      );
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
      expect((await w.domainRow(org)).activation_proved_at).toBeNull();
    });

    it("ordered HTTPS and passing refusals permit staff activation, and the activation evidence names the refusals observation", async () => {
      const org = await w.seedClaimedAndAttached("ordered");
      await recordThroughHttps(org);
      await w.record(s1, org, [PASS_REFUSALS]);
      expect((await w.domainRow(org)).state).toBe("ready");
      await w.activate(org);
      expect((await w.domainRow(org)).activation_proved_at).not.toBeNull();

      const evidence = await observer.query<{
        evidence: unknown;
      }>(
        "select evidence from public.site_domain_proof_evidence where tenant_id=$1 and proof_step='activation'",
        [org.tenantId],
      );

      expect(readRequiredRow(evidence.rows[0]).evidence).toHaveProperty(
        "refusals_observed_at",
      );
      expect(readRequiredRow(evidence.rows[0]).evidence).not.toHaveProperty(
        "sign_in_ready_observed_at",
      );
    });

    it("a failed refusals observation clears readiness and activation fails with 23514", async () => {
      const org = await w.seedClaimedAndAttached("refused");
      await recordThroughHttps(org);
      await w.record(s1, org, [PASS_REFUSALS]);
      await w.record(s1, org, [FAIL_REFUSALS]);
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
      expect((await w.domainRow(org)).activation_proved_at).toBeNull();
    });

    it("old login-ready evidence cannot satisfy activation, even with sign_in_ready_at set and fresh", async () => {
      const org = await w.seedClaimedAndAttached("legacy");
      await recordThroughHttps(org);
      await observer.query(
        `insert into public.site_domain_proof_evidence(tenant_id,host,generation,proof_step,passed,observed_at,observed_by,evidence)
         values ($1,$2,$3,'sign_in_ready',true,clock_timestamp(),$4,'{"adminProbe":true}'::jsonb)`,
        [org.tenantId, org.host, org.generation, org.userId],
      );
      await observer.query(
        "update public.site_domains set sign_in_ready_at = clock_timestamp() where tenant_id=$1 and host=$2",
        [org.tenantId, org.host],
      );
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
      expect((await w.domainRow(org)).activation_proved_at).toBeNull();
    });

    it("a new login-ready observation is no longer accepted", async () => {
      const org = await w.seedClaimedAndAttached("nologin");
      await recordThroughHttps(org);
      await expect(
        codeOf(
          w.record(s1, org, [{ proof_step: "sign_in_ready", passed: true }]),
        ),
      ).resolves.toBe("22023");
    });

    it("a refusals pass that skips HTTPS fails with 23514", async () => {
      const org = await w.seedClaimedAndAttached("skip");
      await w.record(s1, org, [
        { proof_step: "control", passed: true },
        { proof_step: "routing", passed: true },
      ]);
      await expect(codeOf(w.record(s1, org, [PASS_REFUSALS]))).resolves.toBe(
        "23514",
      );
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
    });

    it("backdating fails with 23514: before the HTTPS observation, beyond two minutes, or before the step's last observation", async () => {
      const org = await w.seedClaimedAndAttached("backdate");
      await recordThroughHttps(org);
      await expect(
        codeOf(w.recordShifted(s1, org, [PASS_REFUSALS], -3 * 60)),
      ).resolves.toBe("23514");
      const later = await w.clock();
      await w.record(s1, org, [FAIL_REFUSALS], later);
      await expect(
        codeOf(
          w.record(
            s1,
            org,
            [PASS_REFUSALS],
            new Date(Date.parse(later) - 1000).toISOString(),
          ),
        ),
      ).resolves.toBe("23514");
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
    });

    it("the database's back-dating floor is DATABASE_RECORD_FLOOR_MS, which the check's deadline and its record's bound add up to: a failed refusals check five seconds past it is refused as back-dated, five seconds inside it is recorded", async () => {
      const org = await w.seedClaimedAndAttached("floor");
      const floorSeconds = DATABASE_RECORD_FLOOR_MS / 1000;

      const refusalOf = async (seconds: number) => {
        try {
          await w.recordShifted(s1, org, [FAIL_REFUSALS], seconds);

          return "";
        } catch (error) {
          if (!isRecord(error)) {
            throw error;
          }

          return readText(error.message);
        }
      };

      await expect(refusalOf(-(floorSeconds + 5))).resolves.toBe(
        "record_site_domain_check: cannot back-date proof evidence",
      );
      await expect(refusalOf(-(floorSeconds - 5))).resolves.toBe("");
      expect(CHECK_DEADLINE_MS + RECORD_DEADLINE_MS).toBe(
        DATABASE_RECORD_FLOOR_MS,
      );
    });

    it("a supplied time ahead of the database's own fails with 23514, even by one second, and leaves the name unready; a time the database issued is recorded and admits activation", async () => {
      const org = await w.seedClaimedAndAttached("future");
      await recordThroughHttps(org);

      for (const ahead of [1, 30]) {
        await expect(
          codeOf(w.recordShifted(s1, org, [PASS_REFUSALS], ahead)),
          `${ahead} s ahead of the database's clock in the same statement`,
        ).resolves.toBe("23514");
      }

      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await w.record(s1, org, [PASS_REFUSALS], await w.clock());
      expect((await w.domainRow(org)).state).toBe("ready");
      await w.activate(org);
      expect((await w.domainRow(org)).activation_proved_at).not.toBeNull();
    });

    it("a check the function host ends after its start and before any record leaves nothing: the name is not ready and activation is refused; the next check, started later, records and the name is ready; a late write carrying the ended check's start is then refused as back-dated", async () => {
      const org = await w.seedClaimedAndAttached("host-ended");
      await recordThroughHttps(org);
      const endedStart = await w.clock();
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
      await w.record(s1, org, [PASS_REFUSALS], await w.clock());
      expect((await w.domainRow(org)).state).toBe("ready");
      await expect(
        codeOf(w.record(s1, org, [FAIL_REFUSALS], endedStart)),
      ).resolves.toBe("23514");
      expect((await w.domainRow(org)).state).toBe("ready");
    });

    it("a check whose start the database issued first, passing after a later-issued check failed, is refused, and activation fails with 23514", async () => {
      const org = await w.seedClaimedAndAttached("skew");
      await recordThroughHttps(org);

      const issue = async (client: typeof s1) => {
        const answer = await w.worker(client).rpc("issue_domain_check_start");
        expect(answer.error).toBeNull();

        return String(answer.data);
      };

      const stampA = await issue(s1);
      const stampB = await issue(s2);

      const order = await observer.query<{ earlier: boolean }>(
        "select $1::timestamptz < $2::timestamptz as earlier",
        [stampA, stampB],
      );

      expect(readRequiredRow(order.rows[0]).earlier).toBe(true);
      await w.record(s2, org, [FAIL_REFUSALS], stampB);
      await expect(
        codeOf(w.record(s1, org, [PASS_REFUSALS], stampA)),
      ).resolves.toBe("23514");
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
    });

    it("a pass with the same observation time as the step's last failure is refused, so a failure wins a tie, and activation fails with 23514", async () => {
      const org = await w.seedClaimedAndAttached("tie");
      await recordThroughHttps(org);
      const at = await w.clock();
      await w.record(s2, org, [FAIL_REFUSALS], at);
      await expect(
        codeOf(w.record(s1, org, [PASS_REFUSALS], at)),
      ).resolves.toBe("23514");
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
    });

    it("a failure with the same observation time as the step's last pass is recorded and clears readiness, and activation fails with 23514", async () => {
      const org = await w.seedClaimedAndAttached("tie-fail");
      await recordThroughHttps(org);
      const at = await w.clock();
      await w.record(s1, org, [PASS_REFUSALS], at);
      await w.record(s2, org, [FAIL_REFUSALS], at);
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
    });

    it("an older success begun in session 1 and committed after session 2 commits a newer failure is refused, and activation fails with 23514", async () => {
      const org = await w.seedClaimedAndAttached("race-late");
      await recordThroughHttps(org);
      const older = await w.clock();
      await s1.query("begin");
      await w.asCaller(s1, "service_role", {});
      await w.record(s2, org, [FAIL_REFUSALS], await w.clock());

      const late = await codeOf(
        s1.query(
          "select public.record_domain_check($1,$2::timestamptz,'human',$3,$4,$5::jsonb)",
          [
            org.generation,
            older,
            org.userId,
            org.membershipId,
            JSON.stringify([PASS_REFUSALS]),
          ],
        ),
      );

      await s1.query(late ? "rollback" : "commit");
      expect(late).toBe("23514");
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
    });

    it("an older success holding the row in session 1 while session 2 waits to record a newer failure leaves the failure as the latest proof", async () => {
      const org = await w.seedClaimedAndAttached("race-held");
      await recordThroughHttps(org);
      const older = await w.clock();
      await w.record(s1, org, [PASS_REFUSALS], older, true);
      const newer = new Date(Date.parse(older) + 1000).toISOString();
      await observer.query("select pg_sleep(1.1)");
      const pending = codeOf(w.record(s2, org, [FAIL_REFUSALS], newer));
      await w.waitForBlocker(w.pids.s2, w.pids.s1);
      await s1.query("commit");
      await expect(pending).resolves.toBeNull();
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      await expect(codeOf(w.activate(org))).resolves.toBe("23514");
    });

    it("a record that waits on a row another session holds gives up after its own lock bound of 5 seconds, under the service's record bound, refused 55P03 with nothing written (AL-2671 N5 part 2 PR 2 fix round, note N8)", async () => {
      const org = await w.seedClaimedAndAttached("lock-bound");
      await recordThroughHttps(org);
      const at = await w.clock();
      await w.record(s1, org, [PASS_REFUSALS], at, true);
      const started = Date.now();
      const pending = codeOf(w.record(s2, org, [FAIL_REFUSALS], at));

      const first = await Promise.race([
        pending,
        new Promise<string>((resolve) => {
          setTimeout(() => resolve("still waiting"), 9000);
        }),
      ]);

      const waited = Date.now() - started;
      await s1.query("rollback");
      await pending;
      expect(first).toBe("55P03");
      expect(waited).toBeGreaterThanOrEqual(4500);
      expect(waited).toBeLessThan(RECORD_DEADLINE_MS);
      expect((await w.domainRow(org)).sign_in_ready_at).toBeNull();
      expect(
        readColumn(
          (
            await observer.query(
              "select pg_catalog.array_to_string(p.proconfig, ',') as config from pg_catalog.pg_proc as p where p.oid = 'public.record_domain_check(bigint,timestamptz,text,uuid,uuid,jsonb)'::regprocedure",
            )
          ).rows[0],
          "config",
        ),
      ).toBe('search_path="",lock_timeout=5s');
    }, 30_000);
  },
);
