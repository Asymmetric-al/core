import { randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { domainRecordSchema } from "../../../../../packages/api/src/domains/contract";
import { verifyAndRecordLiveProofs } from "../../../../../packages/api/src/domains/onboarding-service";
import {
  DomainWorkerCommandError,
  issueDomainCheckStart,
  recordDomainCheck,
} from "../../../../../packages/api/src/identity/domains";
import type { DomainWorkerRpcClient } from "../../../../../packages/api/src/identity/domains";

import type { DomainOnboardingPorts } from "../../../../../packages/api/src/domains/ports";

function clientAnswering(answer: {
  data: unknown;
  error: { code?: string; message?: string } | null;
}) {
  const rpc = vi.fn(async () => answer);

  return { rpc, client: { rpc } satisfies DomainWorkerRpcClient };
}

describe("the start of a domain check is issued by the database (AL-2671 N5 part 2 PR 1c)", () => {
  it("asks issue_domain_check_start with no arguments and returns the time the database issued, unchanged", async () => {
    const issued = "2026-12-05T10:00:00.123456+00:00";
    const { rpc, client } = clientAnswering({ data: issued, error: null });
    await expect(issueDomainCheckStart(client)).resolves.toBe(issued);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("issue_domain_check_start");
  });

  it.each([
    [
      "PostgREST's form, microseconds and a colon offset",
      "2026-12-05T10:00:00.123456+00:00",
    ],
    ["whole seconds", "2026-12-05T10:00:00+00:00"],
    ["a space for the T and a short offset", "2026-12-05 10:00:00.1+05"],
    ["a Z offset", "2026-12-05T10:00:00.5Z"],
  ])("accepts the database's full timestamp: %s", async (_label, issued) => {
    const { client } = clientAnswering({ data: issued, error: null });
    await expect(issueDomainCheckStart(client)).resolves.toBe(issued);
  });

  it("throws when the database refuses the ask", async () => {
    const { client } = clientAnswering({
      data: null,
      error: { code: "PGRST202", message: "function not found" },
    });

    await expect(issueDomainCheckStart(client)).rejects.toBeInstanceOf(
      DomainWorkerCommandError,
    );
  });

  it.each([
    ["nothing", null],
    ["a number", 1_733_392_800_000],
    ["text that is not a time", "soon"],
    ["an object", { at: "2026-12-05T10:00:00Z" }],
    ["a bare digit that Date.parse reads as a year", "1"],
    ["a bare year", "2026"],
    ["a date with no time", "2026-12-05"],
    ["a time with no offset", "2026-12-05T10:00:00.123456"],
    ["an empty string", ""],
    ["a time with an offset but no seconds", "2026-12-05T10:00+00:00"],
    ["a time with words around it", "at 2026-12-05T10:00:00+00:00"],
  ])("throws when the answer is %s", async (_label, data) => {
    const { client } = clientAnswering({ data, error: null });
    await expect(issueDomainCheckStart(client)).rejects.toBeInstanceOf(
      DomainWorkerCommandError,
    );
  });

  it.each([
    ["a leap day that exists", "2028-02-29T10:00:00Z"],
    ["six fraction digits", "2026-12-05T10:00:00.123456Z"],
    ["T between the date and the time", "2026-12-05T10:00:00+00:00"],
    ["a space between the date and the time", "2026-12-05 10:00:00+00:00"],
    ["Z", "2026-12-05T10:00:00Z"],
    ["an offset with a colon", "2026-12-05T10:00:00-05:30"],
    ["an offset without a colon", "2026-12-05T10:00:00-0530"],
    ["an offset of hours only", "2026-12-05T10:00:00+05"],
    [
      "the last instant of a year at the database's widest offset",
      "2026-12-31 23:59:59.999999+15:59",
    ],
  ])("accepts a start that is a real instant: %s", async (_label, issued) => {
    const { client } = clientAnswering({ data: issued, error: null });
    await expect(issueDomainCheckStart(client)).resolves.toBe(issued);
  });

  it.each([
    ["an impossible day", "2026-02-30T10:00:00Z"],
    ["a leap day in a year that has none", "2026-02-29T10:00:00Z"],
    ["month 13", "2026-13-05T10:00:00Z"],
    ["day 0", "2026-12-00T10:00:00Z"],
    ["hour 24", "2026-12-05T24:00:00Z"],
    ["minute 60", "2026-12-05T10:60:00Z"],
    ["second 60", "2026-12-05T10:00:60Z"],
    [
      "an offset of 16 hours, past the database's range",
      "2026-12-05T10:00:00+16:00",
    ],
    ["an offset minute of 60", "2026-12-05T10:00:00+05:60"],
    ["seven fraction digits", "2026-12-05T10:00:00.1234567Z"],
    ["year zero, which the database has not", "0000-01-01T00:00:00Z"],
  ])(
    "throws when the start is not a real instant: %s",
    async (_label, data) => {
      const { client } = clientAnswering({ data, error: null });
      await expect(issueDomainCheckStart(client)).rejects.toBeInstanceOf(
        DomainWorkerCommandError,
      );
    },
  );

  const RECORD = {
    generation: 40,
    observedAt: "2026-12-05T10:00:00.123456+00:00",
    observedByKind: "human" as const,
    observedBy: "00000000-0000-4000-9000-000000000001",
    observedAssignmentId: null,
    observations: [
      { proofStep: "refusals" as const, passed: true, evidence: {} },
    ],
  };

  const TENANT = "00000000-0000-4000-8000-0000000000a1";

  it.each([
    ["an empty object", {}],
    ["recorded given as text", { recorded: "yes", tenant_id: TENANT }],
    ["recorded true with no domain", { recorded: true, tenant_id: TENANT }],
    [
      "recorded true with a domain that is not an object",
      { recorded: true, tenant_id: TENANT, domain: "ready" },
    ],
  ])(
    "a record answer that cannot be read throws with no SQLSTATE, so the check answers unconfirmed: %s",
    async (_label, data) => {
      const { client } = clientAnswering({ data, error: null });

      const thrown = await recordDomainCheck(RECORD, client).catch(
        (error: unknown) => error,
      );

      expect(thrown).toBeInstanceOf(DomainWorkerCommandError);
      expect((thrown as DomainWorkerCommandError).code).toBeNull();
    },
  );

  it("a record answer that can be read is returned as the database gave it, recorded or not", async () => {
    const recorded = {
      recorded: true,
      tenant_id: TENANT,
      domain: { host: "hope-missions.org", state: "ready" },
    };

    await expect(
      recordDomainCheck(
        RECORD,
        clientAnswering({ data: recorded, error: null }).client,
      ),
    ).resolves.toEqual(recorded);
    const unknown = { recorded: false, code: "UNKNOWN_GENERATION" };
    await expect(
      recordDomainCheck(
        RECORD,
        clientAnswering({ data: unknown, error: null }).client,
      ),
    ).resolves.toEqual(unknown);
  });

  it("a check whose start is an impossible day answers 503 CHECK_START_UNAVAILABLE and sends no request", async () => {
    const { rpc, client } = clientAnswering({
      data: "2026-02-30T10:00:00Z",
      error: null,
    });

    const ports = {
      dns: { resolveTxt: vi.fn(), resolveAddress: vi.fn() },
      projectReadback: {
        readAttachment: vi.fn(async () => ({ kind: "not_attached" as const })),
      },
      probeTransport: { fetchSignedProbe: vi.fn(), probeRefusal: vi.fn() },
      authMail: { isTenantMailReady: vi.fn() },
    } satisfies DomainOnboardingPorts;

    const domain = domainRecordSchema.parse({
      host: "hope-missions.org",
      generation: 40,
      site_id: "00000000-0000-4000-8000-00000000c0c1",
      surfaces: ["website"],
      expected_project: "donor",
      state: "claimed",
      is_home: false,
      control_proved_at: "2026-12-01T00:00:00Z",
      attached_at: "2026-12-01T00:01:00Z",
      routing_proved_at: null,
      https_proved_at: null,
      sign_in_ready_at: null,
      activation_proved_at: null,
      claim_attempt_id: "00000000-0000-4000-8000-00000000d0d1",
      claim_challenge_record_name: null,
      claim_challenge_sha256: null,
    });

    const outcome = await verifyAndRecordLiveProofs({
      domain,
      actor: {
        kind: "human",
        userId: "00000000-0000-4000-9000-000000000001",
        assignmentId: "00000000-0000-4000-8000-00000000a0a1",
      },
      ports,
      env: { FRONT_STAMP_KEY: randomBytes(32).toString("hex").slice(0, 32) },
      workerClient: client,
    });

    expect(outcome).toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_START_UNAVAILABLE",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("issue_domain_check_start");

    for (const request of [
      ports.projectReadback.readAttachment,
      ports.dns.resolveTxt,
      ports.dns.resolveAddress,
      ports.probeTransport.fetchSignedProbe,
      ports.probeTransport.probeRefusal,
    ]) {
      expect(request).not.toHaveBeenCalled();
    }
  });
});
