import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { releaseFencedDomain } from "../../../../packages/api/src/domains/lifecycle-service";
import {
  readColumn,
  readInteger,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { ADMIN_URL } from "../issue-2675/harness";
import { codeOf, createDomainWorld } from "./domain-world";

import type {
  DnsAddressLookup,
  HostingAttachmentReadback,
} from "../../../../packages/api/src/domains/ports";
import type { Org } from "./domain-world";

const ELSEWHERE: DnsAddressLookup = { a: ["8.8.8.8"], aaaa: [], cname: [] };
const PLATFORM: DnsAddressLookup = { a: ["76.76.21.21"], aaaa: [], cname: [] };

describe.skipIf(!ADMIN_URL)("N7 website name replacement and loss", () => {
  const world = createDomainWorld(ADMIN_URL);
  const { s1, s2, observer, pids } = world;

  beforeAll(() => world.connect());

  afterEach(() => world.reset());

  afterAll(() => world.close());

  async function activeName(label: string) {
    const org = await world.seedReady(label);
    await world.activate(org);

    return org;
  }

  function staffFence(
    org: Org,
    kind = "loss",
    reason = "We let this name lapse",
  ) {
    return world.inTx(
      s1,
      (c) => world.asStaff(c, org),
      "select public.fence_site_domain($1,$2,$3,$4,$5) as result",
      [org.tenantId, org.host, org.generation, kind, reason],
    );
  }

  function operatorFence(
    org: Org,
    kind = "stranger_control",
    reason = "The registrar shows a new owner",
    aal = "aal2",
  ) {
    return world.inTx(
      s1,
      (c) => world.asOperator(c, org, aal),
      "select public.operator_fence_site_domain($1,$2,$3,$4,$5) as result",
      [org.tenantId, org.host, org.generation, kind, reason],
    );
  }

  function staffReplace(
    next: Org,
    oldHost: string | null,
    fenceKind: string | null,
    reason: string | null = "Our new name",
  ) {
    return world.inTx(
      s1,
      (c) => world.asStaff(c, next),
      "select public.replace_site_primary_domain($1,$2,$3,$4,$5,$6,$7) as result",
      [
        next.tenantId,
        next.siteId,
        next.host,
        next.generation,
        oldHost,
        fenceKind,
        reason,
      ],
    );
  }

  function operatorReplace(
    next: Org,
    oldHost: string | null,
    fenceKind: string | null,
  ) {
    return world.inTx(
      s1,
      (c) => world.asOperator(c, next),
      "select public.operator_replace_site_primary_domain($1,$2,$3,$4,$5,$6,$7) as result",
      [
        next.tenantId,
        next.siteId,
        next.host,
        next.generation,
        oldHost,
        fenceKind,
        "Recovery after loss",
      ],
    );
  }

  function release(
    org: Org,
    answers: {
      dns?: DnsAddressLookup | Error;
      hosting?: HostingAttachmentReadback;
    } = {},
  ) {
    const { dns = ELSEWHERE, hosting = { kind: "not_attached" } } = answers;
    const database = world.rpcAs(s1, (c) => world.asOperator(c, org));

    return releaseFencedDomain({
      client: {
        rpc: async (fn, args) => {
          const { data, error } = await database.rpc(fn, args);

          return { data: z.json().parse(data), error };
        },
      },
      tenantId: org.tenantId,
      domain: {
        host: org.host,
        generation: org.generation,
        expected_project: "donor",
        state: "fenced",
      },
      reason: "The name is gone for good",
      ports: {
        dns: {
          resolveAddress: async (host) => {
            if (host !== org.host) {
              return PLATFORM;
            }

            if (dns instanceof Error) {
              throw dns;
            }

            return dns;
          },
        },
        projectReadback: { readAttachment: async () => hosting },
      },
    });
  }

  async function rows(sql: string, params: unknown[]) {
    return readRows((await observer.query(sql, params)).rows);
  }

  async function resolved(host: string) {
    return await rows(
      "select host_row.state from public.resolve_verified_host($1) as host_row",
      [host],
    );
  }

  async function primaryOf(org: Org) {
    const [row] = await rows(
      "select primary_domain from public.sites where id=$1",
      [org.siteId],
    );

    return readColumn(row, "primary_domain");
  }

  async function steps(org: Org) {
    return (
      await rows(
        `select proof_step from public.site_domain_proof_evidence
          where tenant_id=$1 and host=$2 and generation=$3 and proof_step in ('fence','release') order by created_at`,
        [org.tenantId, org.host, org.generation],
      )
    ).map((row) => readText(readColumn(row, "proof_step")));
  }

  async function actions(org: Org) {
    return (
      await rows(
        "select action, details from public.audit_logs where tenant_id=$1 and resource_id=$2 and action in ('site_domain_fenced','site_domain_released') order by created_at",
        [org.tenantId, org.host],
      )
    ).map((row) => row);
  }

  it("stops serving a name the moment it is fenced and keeps the claim", async () => {
    const org = await activeName("fence");
    const other = await activeName("fence-other");
    await expect(resolved(org.host)).resolves.toEqual([{ state: "active" }]);

    const fenced = await staffFence(org);

    expect(readColumn(fenced, "result")).toMatchObject({
      cleared_site_primary: true,
      domain: {
        host: org.host,
        generation: org.generation,
        state: "fenced",
        fenced_kind: "loss",
        fenced_by: org.userId,
        fenced_reason: "We let this name lapse",
      },
    });
    await expect(resolved(org.host)).resolves.toEqual([]);
    await expect(
      rows("select * from public.admit_public_request($1,'/')", [org.host]),
    ).resolves.toEqual([]);
    await expect(primaryOf(org)).resolves.toBeNull();
    await expect(steps(org)).resolves.toEqual(["fence"]);
    await expect(actions(org)).resolves.toMatchObject([
      {
        action: "site_domain_fenced",
        details: { kind: "loss", generation: org.generation },
      },
    ]);
    await expect(resolved(other.host)).resolves.toEqual([{ state: "active" }]);
  });

  it("stops the website checks of a fenced name", async () => {
    const org = await activeName("recheck");

    const page = () =>
      rows("select host from public.website_recheck_page($1)", [
        org.generation - 1,
      ]);

    await expect(page()).resolves.toContainEqual({ host: org.host });
    await operatorFence(org);
    await expect(page()).resolves.not.toContainEqual({ host: org.host });
    await observer.query("begin");

    try {
      await observer.query(
        "select set_config('app.current_tenant_id',$1,true)",
        [org.tenantId],
      );
      await expect(
        rows(
          "select private.save_website_recheck($1,$2,clock_timestamp(),true,true,true,'unknown',null) as saved",
          [org.tenantId, org.generation],
        ),
      ).resolves.toEqual([{ saved: false }]);
    } finally {
      await observer.query("rollback");
    }
  });

  it("never lifts a fence, by command or by direct write", async () => {
    const org = await activeName("forever");
    await operatorFence(org);

    for (const change of [
      "fenced_at=null, fenced_by=null, fenced_kind=null, fenced_reason=null",
      "fenced_kind='operator'",
      "activation_proved_at=now()",
      "website_recheck='{}'::jsonb",
      "surfaces=array['website','staff']",
    ]) {
      await expect(
        codeOf(
          observer.query(
            `update public.site_domains set ${change} where host=$1`,
            [org.host],
          ),
        ),
        change,
      ).resolves.toBe("55000");
    }

    await expect(codeOf(operatorFence(org))).resolves.toBe("55000");
    await expect(codeOf(world.activate(org))).resolves.toBe("55000");
    await expect(
      codeOf(
        world.record(s1, org, [
          { proof_step: "control", passed: false, evidence: {} },
        ]),
      ),
    ).resolves.toBe("55000");
    await expect(
      observer.query(
        "update public.site_domains set fenced_by=null, attached_by=null where host=$1",
        [org.host],
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it("refuses attachment, readiness and activation of a name fenced before it went live", async () => {
    const claimed = await world.seedOrganization("early");

    const started = await world.inTx(
      s1,
      (c) => world.asStaff(c, claimed),
      "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production') as result",
      [claimed.tenantId, claimed.host, claimed.siteId],
    );

    const claim = await world.inTx(
      s1,
      (c) => world.asCaller(c, "service_role", {}),
      "select public.claim_verified_domain($1,null,'{}'::jsonb) as result",
      [readText(readColumn(started, "result", "attempt", "id"))],
    );

    claimed.generation = readInteger(
      readColumn(claim, "result", "domain", "generation"),
    );
    await operatorFence(claimed);
    await expect(
      codeOf(
        world.inTx(
          s1,
          (c) => world.asOperator(c, claimed),
          "select public.record_domain_attachment($1,$2,'late')",
          [claimed.tenantId, claimed.host],
        ),
      ),
    ).resolves.toBe("55000");

    const ready = await world.seedReady("ready-fenced");
    await operatorFence(ready);
    await expect(resolved(ready.host)).resolves.toEqual([]);
    await expect(codeOf(world.activate(ready))).resolves.toBe("55000");
  });

  it("accepts a fence only from the right person, for the right name and with a reason", async () => {
    const org = await activeName("right");
    const other = await activeName("right-other");

    await expect(codeOf(staffFence(org, "stranger_control"))).resolves.toBe(
      "22023",
    );
    await expect(codeOf(staffFence(org, "operator"))).resolves.toBe("22023");
    await expect(codeOf(staffFence(org, "loss", "  "))).resolves.toBe("22023");
    await expect(codeOf(operatorFence(org, "loss", "\u200B"))).resolves.toBe(
      "22023",
    );
    await expect(codeOf(operatorFence(org, "mistake"))).resolves.toBe("22023");
    await expect(
      codeOf(operatorFence(org, "loss", "No second factor", "aal1")),
    ).resolves.toBe("42501");
    await expect(
      codeOf(operatorFence({ ...org, operatorId: org.userId })),
    ).resolves.toBe("42501");
    await expect(
      codeOf(staffFence({ ...org, host: other.host })),
    ).resolves.toBe("P0002");
    await expect(
      codeOf(staffFence({ ...org, tenantId: other.tenantId })),
    ).resolves.toBe("42501");
    await expect(
      codeOf(operatorFence({ ...org, host: other.host })),
    ).resolves.toBe("P0002");
    await expect(
      codeOf(staffFence({ ...org, generation: other.generation })),
    ).resolves.toBe("55000");
    await expect(resolved(org.host)).resolves.toEqual([{ state: "active" }]);
    await expect(resolved(other.host)).resolves.toEqual([{ state: "active" }]);
  });

  it("lets staff without website rights fence nothing", async () => {
    const org = await activeName("rights");
    await observer.query(
      "update authz.memberships set is_tenant_admin=false, staff_role='finance' where id=$1",
      [org.membershipId],
    );
    await expect(codeOf(staffFence(org))).resolves.toBe("42501");
    await expect(codeOf(staffReplace(org, null, null))).resolves.toBe("42501");
  });

  it.each([
    ["DNS still points to Core", { dns: PLATFORM }, "DNS_STILL_POINTING"],
    ["DNS can't be read", { dns: new Error("SERVFAIL") }, "DNS_LOOKUP_FAILED"],
    [
      "the provider still holds it",
      {
        hosting: {
          kind: "attached",
          projectId: "prj_fixture",
          verificationTxt: null,
        },
      },
      "STILL_ATTACHED",
    ],
    [
      "the provider doesn't answer",
      { hosting: { kind: "unavailable", reason: "timeout" } },
      "HOSTING_CHECK_UNAVAILABLE",
    ],
    [
      "only an operator's own record exists",
      { hosting: { kind: "manual_operator_record" } },
      "HOSTING_REMOVAL_UNCONFIRMED",
    ],
  ] as const)("keeps the claim fenced while %s", async (_, answers, code) => {
    const org = await activeName("held");
    await operatorFence(org);

    await expect(release(org, answers)).resolves.toMatchObject({
      ok: false,
      code,
    });
    await expect(world.domainRow(org)).resolves.toMatchObject({
      state: "fenced",
    });
    await expect(steps(org)).resolves.toEqual(["fence"]);
  });

  it("releases after both proofs, keeps the history and gives a later claim a higher generation", async () => {
    const org = await activeName("release");
    await operatorFence(org);

    await expect(release(org)).resolves.toMatchObject({
      ok: true,
      released: { host: org.host, generation: org.generation },
    });
    await expect(
      rows("select host from public.site_domains where host=$1", [org.host]),
    ).resolves.toEqual([]);
    await expect(steps(org)).resolves.toEqual(["fence", "release"]);
    await expect(actions(org)).resolves.toMatchObject([
      { action: "site_domain_fenced" },
      {
        action: "site_domain_released",
        details: { evidence: { hosting: { kind: "not_attached" } } },
      },
    ]);

    const other = await world.seedOrganization("reclaim");
    other.host = org.host;
    await world.claimAndAttach(other);
    expect(other.generation).toBeGreaterThan(org.generation);
    await expect(
      rows(
        "select distinct tenant_id from public.site_domain_proof_evidence where host=$1 and generation=$2",
        [org.host, org.generation],
      ),
    ).resolves.toEqual([{ tenant_id: org.tenantId }]);
  });

  it("holds a fenced name against every new claim", async () => {
    const org = await activeName("taken");
    await operatorFence(org);
    const other = await world.seedOrganization("taker");

    const started = await world.inTx(
      s1,
      (c) => world.asStaff(c, other),
      "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production') as result",
      [other.tenantId, org.host, other.siteId],
    );

    await expect(
      world.inTx(
        s1,
        (c) => world.asCaller(c, "service_role", {}),
        "select public.claim_verified_domain($1,null,'{}'::jsonb) as result",
        [readText(readColumn(started, "result", "attempt", "id"))],
      ),
    ).resolves.toMatchObject({
      result: { claimed: false, code: "DOMAIN_UNAVAILABLE" },
    });
  });

  it("ends a challenge that was open before the fence", async () => {
    const org = await world.seedReady("old-challenge");
    await observer.query(
      `insert into public.site_domain_verification_attempts(
         tenant_id,environment,host,site_id,surfaces,expected_project,challenge_record_name,
         challenge_token,challenge_sha256,started_by_kind,started_by,started_assignment_id,expires_at)
       select $1::uuid,'production',$2,$3::uuid,array['website'],'donor','_asym-verify.'||$2,token,
              sha256(convert_to(token,'UTF8')),'human',$4::uuid,$5::uuid,now()+interval '7 days'
         from (select 'asym-verify='||encode(sha256(convert_to($1::uuid::text,'UTF8')),'hex') as token) as t`,
      [org.tenantId, org.host, org.siteId, org.userId, org.membershipId],
    );
    await operatorFence(org);
    await expect(
      rows(
        "select challenge_token from public.site_domain_verification_attempts where tenant_id=$1 and host=$2 and attempt_status='superseded'",
        [org.tenantId, org.host],
      ),
    ).resolves.toEqual([{ challenge_token: null }]);
  });

  it("refuses a release that the database can't accept", async () => {
    const org = await activeName("unproved");

    const call = (
      evidence: unknown,
      observedAt = "clock_timestamp()",
      as = org,
      aal = "aal2",
    ) =>
      codeOf(
        world.inTx(
          s1,
          (c) => world.asOperator(c, as, aal),
          `select public.release_fenced_site_domain($1,$2,$3,'Gone',${observedAt},$4::jsonb)`,
          [as.tenantId, as.host, as.generation, JSON.stringify(evidence)],
        ),
      );

    const proved = {
      dns: { result: "not_pointing" },
      hosting: { kind: "not_attached" },
    };

    await expect(call(proved)).resolves.toBe("55000");
    await operatorFence(org);

    for (const evidence of [
      {},
      { ...proved, dns: { result: "pointing" } },
      { ...proved, hosting: { kind: "manual_operator_record" } },
      { ...proved, hosting: { kind: "attached" } },
    ]) {
      await expect(call(evidence)).resolves.toBe("23514");
    }

    await expect(
      call(proved, "clock_timestamp()-interval '11 minutes'"),
    ).resolves.toBe("23514");
    await expect(
      call(proved, "clock_timestamp()+interval '5 minutes'"),
    ).resolves.toBe("23514");
    await expect(call(proved, "clock_timestamp()", org, "aal1")).resolves.toBe(
      "42501",
    );
    await expect(
      call(proved, "clock_timestamp()", {
        ...org,
        generation: org.generation + 1,
      }),
    ).resolves.toBe("55000");
    await expect(
      codeOf(
        world.inTx(
          s1,
          (c) => world.asStaff(c, org),
          "select public.release_fenced_site_domain($1,$2,$3,'Gone',clock_timestamp(),$4::jsonb)",
          [org.tenantId, org.host, org.generation, JSON.stringify(proved)],
        ),
      ),
    ).resolves.toBe("42501");
    await expect(world.domainRow(org)).resolves.toMatchObject({
      state: "fenced",
    });
  });

  it("accepts evidence only for a name that exists in that generation", async () => {
    const org = await activeName("evidence");

    const insert = (generation: number, step: string) =>
      codeOf(
        observer.query(
          "insert into public.site_domain_proof_evidence(tenant_id,host,generation,proof_step,observed_at) values ($1,$2,$3,$4,now())",
          [org.tenantId, org.host, generation, step],
        ),
      );

    await expect(insert(org.generation + 1, "control")).resolves.toBe("23503");
    await expect(insert(org.generation, "release")).resolves.toBe("55000");
    await operatorFence(org);
    await expect(insert(org.generation, "control")).resolves.toBe("55000");
  });

  it("keeps a live primary while a spare goes live, then cuts over and fences the old name in one step", async () => {
    const org = await activeName("spare-old");
    const spare = await world.seedSecondName(org, "spare-new");
    await world.activate(spare);
    await expect(primaryOf(org)).resolves.toBe(org.host);
    await expect(resolved(org.host)).resolves.toEqual([{ state: "active" }]);
    await expect(resolved(spare.host)).resolves.toEqual([{ state: "active" }]);

    await expect(
      codeOf(staffReplace(spare, "stale.hope-missions.org", "replacement")),
    ).resolves.toBe("55000");

    await expect(
      staffReplace(spare, org.host, "replacement"),
    ).resolves.toMatchObject({
      result: {
        activated: false,
        primary_domain: spare.host,
        replaced: { host: org.host, state: "fenced" },
      },
    });
    await expect(primaryOf(org)).resolves.toBe(spare.host);
    await expect(resolved(org.host)).resolves.toEqual([]);
    await expect(resolved(spare.host)).resolves.toEqual([{ state: "active" }]);
  });

  it("activates a ready successor at the cutover and can leave the old name serving", async () => {
    const org = await activeName("ready-old");
    const next = await world.seedSecondName(org, "ready-new");

    await expect(
      staffReplace(next, org.host, null, null),
    ).resolves.toMatchObject({
      result: { activated: true, primary_domain: next.host, replaced: null },
    });
    await expect(resolved(org.host)).resolves.toEqual([{ state: "active" }]);
    await expect(resolved(next.host)).resolves.toEqual([{ state: "active" }]);
  });

  it("changes nothing when a ready successor can't be activated", async () => {
    const org = await activeName("atomic-old");
    const next = await world.seedSecondName(org, "atomic-new");
    await observer.query(
      "update public.tenant_email_settings set is_connected=false where tenant_id=$1",
      [org.tenantId],
    );

    await expect(codeOf(staffReplace(next, org.host, "loss"))).resolves.toBe(
      "55000",
    );
    await expect(primaryOf(org)).resolves.toBe(org.host);
    await expect(resolved(org.host)).resolves.toEqual([{ state: "active" }]);
    await expect(world.domainRow(next)).resolves.toMatchObject({
      state: "ready",
    });
  });

  it("refuses a successor of another organization, an unready one and a fenced one", async () => {
    const org = await activeName("bad-old");
    const other = await activeName("bad-other");

    const unready = await world.claimAndAttach({
      ...org,
      host: `bad-claimed-${org.tenantId.slice(0, 8)}.hope-missions.org`,
    });

    const spare = await world.seedSecondName(org, "bad-spare");

    for (const replace of [staffReplace, operatorReplace]) {
      await expect(
        codeOf(
          replace(
            { ...org, host: other.host, generation: other.generation },
            org.host,
            null,
          ),
        ),
      ).resolves.toBe("P0002");
      await expect(
        codeOf(replace({ ...spare, siteId: other.siteId }, org.host, null)),
      ).resolves.toBe("P0002");
      await expect(codeOf(replace(unready, org.host, null))).resolves.toBe(
        "55000",
      );
      await expect(codeOf(replace(org, org.host, null))).resolves.toBe("55000");
    }

    await expect(
      codeOf(staffReplace(spare, org.host, "stranger_control")),
    ).resolves.toBe("22023");
    await expect(
      codeOf(staffReplace(spare, org.host, "loss", " ")),
    ).resolves.toBe("22023");
    await operatorFence(spare);
    await expect(codeOf(staffReplace(spare, org.host, null))).resolves.toBe(
      "55000",
    );
    await expect(primaryOf(org)).resolves.toBe(org.host);
  });

  it("recovers a lost name through a successor that an operator starts", async () => {
    const org = await activeName("lost");

    const start = (host: string) =>
      world.inTx(
        s1,
        (c) => world.asOperator(c, org),
        "select public.start_first_domain_verification($1,$2,$3,array['website']::text[],'production','Recovery') as result",
        [org.tenantId, host, org.siteId],
      );

    const before = await start(`early-${org.host}`);
    expect(readColumn(before, "result", "attempt", "challenge_token")).toMatch(
      /^asym-verify=/,
    );

    await operatorFence(org);
    const host = `next-${org.host}`;
    const started = await start(host);

    const claimed = await world.inTx(
      s1,
      (c) => world.asCaller(c, "service_role", {}),
      "select public.claim_verified_domain($1,null,'{}'::jsonb) as result",
      [readText(readColumn(started, "result", "attempt", "id"))],
    );

    const next: Org = {
      ...org,
      host,
      generation: readInteger(
        readColumn(claimed, "result", "domain", "generation"),
      ),
    };

    await world.inTx(
      s1,
      (c) => world.asOperator(c, org),
      "select public.record_domain_attachment($1,$2,'Recovery')",
      [org.tenantId, host],
    );
    await world.record(s1, next, [
      { proof_step: "control", passed: true },
      { proof_step: "routing", passed: true },
      { proof_step: "https", passed: true },
    ]);
    await world.record(s1, next, [{ proof_step: "refusals", passed: true }]);

    await expect(operatorReplace(next, null, null)).resolves.toMatchObject({
      result: { activated: true, primary_domain: host, replaced: null },
    });
    await expect(primaryOf(org)).resolves.toBe(host);
    await expect(resolved(host)).resolves.toEqual([{ state: "active" }]);
    await expect(resolved(org.host)).resolves.toEqual([]);
  });

  it("shows both readers what was fenced, and gives an operator what a new proof needs", async () => {
    const org = await activeName("readers");
    const spare = await world.seedSecondName(org, "readers-spare");
    await staffFence(org);

    for (const [sql, enter] of [
      [
        "select public.read_tenant_domain_onboarding($1) as result",
        world.asStaff,
      ],
      [
        "select public.read_operator_domain_onboarding($1) as result",
        world.asOperator,
      ],
    ] as const) {
      const read = await world.inTx(s1, (c) => enter(c, org), sql, [
        org.tenantId,
      ]);

      const domains = z
        .array(z.record(z.string(), z.json()))
        .parse(readColumn(read, "result", "domains"));

      const passed: unknown = expect.objectContaining({ result: "passed" });
      const digest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);

      expect(domains).toContainEqual(
        expect.objectContaining({
          host: org.host,
          state: "fenced",
          fenced_kind: "loss",
          fenced_reason: "We let this name lapse",
        }),
      );
      expect(domains).toContainEqual(
        expect.objectContaining({
          host: spare.host,
          fenced_at: null,
          refusals_check: passed,
          claim_challenge_record_name: `_asym-verify.${spare.host}`,
          claim_challenge_sha256: digest,
        }),
      );
    }
  });

  it("makes a cutover wait for a fence of the same organization, then refuses it", async () => {
    const org = await activeName("race-old");
    const spare = await world.seedSecondName(org, "race-new");
    await world.activate(spare);
    await s2.query("begin");
    await world.asOperator(s2, org);
    await s2.query(
      "select public.operator_fence_site_domain($1,$2,$3,'loss','Race')",
      [spare.tenantId, spare.host, spare.generation],
    );

    const cutover = codeOf(staffReplace(spare, org.host, "replacement"));
    await world.waitForBlocker(pids.s1, pids.s2);
    await s2.query("commit");
    await expect(cutover).resolves.toBe("55000");
    await expect(primaryOf(org)).resolves.toBe(org.host);
    await expect(resolved(org.host)).resolves.toEqual([{ state: "active" }]);
  });

  it("gives no request role a way around the commands", async () => {
    await expect(
      rows(
        `select r.rolname, p.oid::regprocedure::text as fn
           from pg_proc p cross join pg_roles r
          where r.rolname in ('anon','authenticated','service_role')
            and p.proname in ('fence_site_domain','replace_site_primary_domain','operator_fence_site_domain',
              'operator_replace_site_primary_domain','release_fenced_site_domain')
            and has_function_privilege(r.oid,p.oid,'EXECUTE')
            and (r.rolname <> 'authenticated' or p.pronamespace='private'::regnamespace)`,
        [],
      ),
    ).resolves.toEqual([]);
  });
});
