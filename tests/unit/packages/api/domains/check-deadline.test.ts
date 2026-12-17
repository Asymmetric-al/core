import { createHash, randomBytes } from "node:crypto";

import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { domainRecordSchema } from "../../../../../packages/api/src/domains/contract";
import { EXPECTED_PROJECT_IDS } from "../../../../../packages/api/src/domains/host-validator";
import {
  CHECK_DEADLINE_MS,
  DATABASE_RECORD_FLOOR_MS,
  RECORD_DEADLINE_MS,
  verifyAndRecordLiveProofs,
} from "../../../../../packages/api/src/domains/onboarding-service";
import { PROBE_TIMEOUT_MS } from "../../../../../packages/api/src/domains/ports";
import { verifyDomainProbe } from "../../../../../packages/auth/domain-probe";
import type {
  DomainOnboardingPorts,
  RefusalProbeAnswer,
  SignedProbeResponse,
} from "../../../../../packages/api/src/domains/ports";
import type {
  DomainWorkerRpcClient,
  recordDomainCheck,
} from "../../../../../packages/api/src/identity/domains";
import type * as DomainProbe from "../../../../../packages/auth/domain-probe";

const h = vi.hoisted(() => ({
  record:
    vi.fn<
      (
        args: Parameters<DomainWorkerRpcClient["rpc"]>[1],
      ) => ReturnType<typeof recordDomainCheck>
    >(),
  issueStart: vi.fn<() => Promise<string>>(),
  sign: vi.fn(),
}));

const workerClient: DomainWorkerRpcClient = {
  async rpc(name, args) {
    if (name === "issue_domain_check_start") {
      return { data: await h.issueStart(), error: null };
    }

    if (name === "record_domain_check") {
      return { data: await h.record(args), error: null };
    }

    throw new Error(`Unexpected domain command ${name}`);
  },
};

vi.mock(
  "../../../../../packages/auth/domain-probe",
  async (importOriginal) => ({
    ...(await importOriginal<typeof DomainProbe>()),
    signDomainProbe: h.sign,
  }),
);

const HOST = "hope-missions.org";
const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const USER_A = "00000000-0000-4000-9000-000000000001";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const RECORD_FLOOR_MS = 2 * 60_000;
const CONTROL_TOKEN = `asym-verify=${"f".repeat(64)}`;

const REFUSED: RefusalProbeAnswer = {
  kind: "answered",
  status: 404,
  cacheControl: "no-store",
  setCookieCount: 0,
  location: null,
};

function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

function after<T>(ms: number, value: T): Promise<T> {
  return new Promise<T>((resolve) => {
    setTimeout(() => resolve(value), ms);
  });
}

const domain = domainRecordSchema.parse({
  host: HOST,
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
  claim_challenge_record_name: `_asym-verify.${HOST}`,
  claim_challenge_sha256: createHash("sha256")
    .update(CONTROL_TOKEN, "utf-8")
    .digest("hex"),
});

describe("a slow check cannot lose its failure to the two-minute floor (AL-2671 N5 part 2 PR 1c fix item 6)", () => {
  let probeKey = "";
  let ports: ReturnType<typeof makePorts>;

  function makePorts() {
    return {
      dns: {
        resolveTxt: vi.fn<DomainOnboardingPorts["dns"]["resolveTxt"]>(
          async () => [CONTROL_TOKEN],
        ),
        resolveAddress: vi.fn<DomainOnboardingPorts["dns"]["resolveAddress"]>(
          async () => ({
            a: ["76.76.21.21"],
            aaaa: [],
            cname: [],
          }),
        ),
      },
      projectReadback: {
        readAttachment: vi.fn<
          DomainOnboardingPorts["projectReadback"]["readAttachment"]
        >(async () => ({
          kind: "attached",
          projectId: EXPECTED_PROJECT_IDS.donor,
          verificationTxt: null,
        })),
      },
      probeTransport: {
        fetchSignedProbe: vi.fn<
          DomainOnboardingPorts["probeTransport"]["fetchSignedProbe"]
        >(async ({ host, probeHeader }) => {
          const verified = await verifyDomainProbe({
            host,
            target: "front",
            header: probeHeader,
            keys: { key: probeKey },
          });

          return verified.ok
            ? {
                ok: true,
                status: 200,
                digest: verified.digest,
                tlsValid: true,
                tlsHostMatched: true,
              }
            : { ok: false, reason: "did not verify" };
        }),
        probeRefusal: vi.fn<
          DomainOnboardingPorts["probeTransport"]["probeRefusal"]
        >(async () => REFUSED),
      },
      authMail: { isTenantMailReady: vi.fn(async () => true) },
    } satisfies DomainOnboardingPorts;
  }

  beforeEach(async () => {
    const probe = await vi.importActual<typeof DomainProbe>(
      "../../../../../packages/auth/domain-probe",
    );

    h.sign.mockReset();
    h.sign.mockImplementation(probe.signDomainProbe);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    probeKey = randomBytes(32).toString("hex").slice(0, 32);
    h.issueStart.mockReset();
    h.issueStart.mockResolvedValue("2026-12-05T10:00:00.123456+00:00");
    h.record.mockReset();
    h.record.mockResolvedValue({
      recorded: true,
      tenant_id: TENANT_A,
      domain: { host: HOST, state: "ready" },
    });
    ports = makePorts();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function check(recheckControl = false) {
    let settled = false;

    const outcome = verifyAndRecordLiveProofs({
      domain,
      actor: { kind: "human", userId: USER_A, assignmentId: ADMIN_ROW },
      ports,
      workerClient,
      recheckControl,
      env: { FRONT_STAMP_KEY: probeKey },
    }).finally(() => {
      settled = true;
    });

    return { outcome, settled: () => settled };
  }

  async function refusalsSent() {
    for (let turn = 0; turn < 10_000; turn += 1) {
      if (ports.probeTransport.probeRefusal.mock.calls.length === 4) {
        return;
      }

      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }

    throw new Error("the four refusal requests were never sent");
  }

  async function calledOnce(work: { mock: { calls: unknown[] } }) {
    for (let turn = 0; turn < 10_000; turn += 1) {
      if (work.mock.calls.length === 1) {
        return;
      }

      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }

    throw new Error("the step was never asked");
  }

  async function atTheDeadline(run: ReturnType<typeof check>) {
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(run.settled(), "still waiting just before the deadline").toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    return await run.outcome;
  }

  it("pins the bound: one deadline of 60 seconds from before the start is asked, which leaves the record a full minute under the two-minute floor and covers the bounded requests (signed probe and the four refusals, each a lookup and a request of 8 seconds)", () => {
    expect(CHECK_DEADLINE_MS).toBe(60_000);
    expect(RECORD_FLOOR_MS - CHECK_DEADLINE_MS).toBeGreaterThanOrEqual(60_000);
    expect(PROBE_TIMEOUT_MS).toBe(8000);
    const signedProbe = 2 * PROBE_TIMEOUT_MS;
    const refusalsTogether = 2 * PROBE_TIMEOUT_MS;
    expect(signedProbe + refusalsTogether).toBeLessThan(CHECK_DEADLINE_MS);
  });

  it("pins the record's own bound: what the database's two-minute floor leaves after the deadline, named beside it, so a check and its record end by the floor", () => {
    expect(DATABASE_RECORD_FLOOR_MS).toBe(RECORD_FLOOR_MS);
    expect(RECORD_DEADLINE_MS).toBe(
      DATABASE_RECORD_FLOOR_MS - CHECK_DEADLINE_MS,
    );
  });

  const delayed =
    <T>(ms: number, value: T) =>
    () =>
      after(ms, value);

  it("a start that is not answered by the deadline answers 503 CHECK_START_UNAVAILABLE and sends no request", async () => {
    h.issueStart.mockImplementation(never);
    const outcome = await atTheDeadline(check());
    expect(outcome).toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_START_UNAVAILABLE",
    });
    expect(ports.projectReadback.readAttachment).not.toHaveBeenCalled();
    expect(ports.dns.resolveAddress).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("the deadline counts from before the start is asked: a start answered after 30 seconds leaves 30 for the rest, and an address lookup still open then answers 503 CHECK_DEADLINE_PASSED and records nothing", async () => {
    h.issueStart.mockImplementation(
      delayed(30_000, "2026-12-05T10:00:00.123456+00:00"),
    );
    ports.dns.resolveAddress.mockImplementation(never);
    const outcome = await atTheDeadline(check());
    expect(outcome).toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "routing",
    });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("an attachment read still open at the deadline answers 503 CHECK_DEADLINE_PASSED and records nothing", async () => {
    ports.projectReadback.readAttachment.mockImplementation(never);
    await expect(atTheDeadline(check())).resolves.toMatchObject({
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "routing",
    });
    expect(ports.dns.resolveAddress).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("activation's control TXT lookup still open at the deadline answers 503 CHECK_DEADLINE_PASSED and records nothing", async () => {
    ports.dns.resolveTxt.mockImplementation(never);
    await expect(atTheDeadline(check(true))).resolves.toMatchObject({
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "control",
    });
    expect(ports.dns.resolveAddress).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("a signed probe still open at the deadline answers 503 CHECK_DEADLINE_PASSED and records nothing, though routing had passed", async () => {
    ports.probeTransport.fetchSignedProbe.mockImplementation(never);
    await expect(atTheDeadline(check())).resolves.toMatchObject({
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "https",
    });
    expect(ports.probeTransport.probeRefusal).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("the deadline passes while the last lookup returns: no step starts after it, so the probe is neither signed nor sent and nothing is recorded", async () => {
    ports.dns.resolveAddress.mockImplementation(async () => {
      vi.advanceTimersByTime(CHECK_DEADLINE_MS);

      return { a: ["76.76.21.21"], aaaa: [], cname: [] };
    });
    await expect(check().outcome).resolves.toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "https",
    });
    expect(h.sign).not.toHaveBeenCalled();
    expect(ports.probeTransport.fetchSignedProbe).not.toHaveBeenCalled();
    expect(ports.probeTransport.probeRefusal).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("the deadline's time passes while the last lookup returns, before its timer has run: no step starts after that time, so the probe is neither signed nor sent and nothing is recorded (AL-2671 N5 part 2 PR 2 fix round, review thread 7AMCxT)", async () => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now");
    ports.dns.resolveAddress.mockImplementation(async () => {
      clock.mockReturnValue(start + CHECK_DEADLINE_MS + 1000);

      return { a: ["76.76.21.21"], aaaa: [], cname: [] };
    });
    await expect(check().outcome).resolves.toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "https",
    });
    expect(h.sign).not.toHaveBeenCalled();
    expect(ports.probeTransport.fetchSignedProbe).not.toHaveBeenCalled();
    expect(ports.probeTransport.probeRefusal).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("a signing of the probe that never answers ends as the deadline: 503 CHECK_DEADLINE_PASSED, no probe sent, nothing recorded", async () => {
    h.sign.mockImplementation(never);
    await expect(atTheDeadline(check())).resolves.toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "https",
    });
    expect(ports.probeTransport.fetchSignedProbe).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it("a signing of the probe that answers in time goes on as before: the signed probe is sent with its header and the check is recorded ready", async () => {
    const probe = await vi.importActual<typeof DomainProbe>(
      "../../../../../packages/auth/domain-probe",
    );

    const signed = await probe.signDomainProbe({
      host: HOST,
      target: "front",
      generation: domain.generation,
      key: probeKey,
      now: Date.now(),
    });

    h.sign.mockImplementation(delayed(CHECK_DEADLINE_MS - 1000, signed));
    const run = check();
    await calledOnce(h.sign);
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1000);
    await expect(run.outcome).resolves.toMatchObject({
      ok: true,
      phase: "ready",
    });
    expect(ports.probeTransport.fetchSignedProbe).toHaveBeenCalledOnce();

    const firstCall = ports.probeTransport.fetchSignedProbe.mock.calls[0];

    assert.isDefined(firstCall);
    expect(firstCall[0]).toMatchObject({ probeHeader: signed.header });
    expect(h.record).toHaveBeenCalledOnce();
  });

  it("refusal requests that all refused but one still open at the deadline answer 503 CHECK_DEADLINE_PASSED and record nothing", async () => {
    ports.probeTransport.probeRefusal
      .mockResolvedValueOnce(REFUSED)
      .mockResolvedValueOnce(REFUSED)
      .mockImplementationOnce(never)
      .mockResolvedValueOnce(REFUSED);
    const run = check();
    await refusalsSent();
    await expect(atTheDeadline(run)).resolves.toMatchObject({
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "refusals",
    });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("a certain refusal failure is recorded at the deadline though another refusal request is still open, and the check answers the failure, not an outage", async () => {
    ports.probeTransport.probeRefusal
      .mockResolvedValueOnce({ ...REFUSED, status: 200 })
      .mockImplementationOnce(never)
      .mockResolvedValueOnce(REFUSED)
      .mockResolvedValueOnce(REFUSED);
    const run = check();
    await refusalsSent();
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(h.record).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(run.outcome).resolves.toMatchObject({
      ok: false,
      status: 200,
      code: "REFUSALS_PROOF_MISSING",
      missingProof: "refusals",
    });
    expect(h.record).toHaveBeenCalledOnce();
    const firstCall1 = h.record.mock.calls[0];
    assert.isDefined(firstCall1);
    const [payload] = firstCall1;

    const observations = z
      .array(
        z.looseObject({
          proof_step: z.string(),
          passed: z.boolean(),
          evidence: z.looseObject({}),
        }),
      )
      .parse(payload?.p_observations);

    const refusals = observations.find(
      (observation) => observation.proof_step === "refusals",
    );

    expect(refusals).toMatchObject({ passed: false });
    assert.isDefined(refusals);
    expect(refusals.evidence.requests).toEqual([
      expect.objectContaining({ path: "/login", passed: false, status: 200 }),
      expect.objectContaining({ path: "/auth/callback", outage: true }),
      expect.objectContaining({ path: "/api/auth/sign-in", passed: true }),
      expect.objectContaining({ path: "/donor-dashboard", passed: true }),
    ]);
  });

  it("a probe or refusal still waiting at the deadline is handed the deadline's signal, which fires at the deadline, so its port starts no request after it", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    ports.probeTransport.fetchSignedProbe.mockImplementation((input) => {
      signals.push(input.signal);

      return never();
    });
    const signed = check();
    await calledOnce(ports.probeTransport.fetchSignedProbe);
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS - 1);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(signed.outcome).resolves.toMatchObject({
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "https",
    });
    expect(signals[0]?.aborted).toBe(true);

    signals.length = 0;
    ports.probeTransport.fetchSignedProbe.mockRestore();
    ports.probeTransport.probeRefusal.mockImplementation((input) => {
      signals.push(input.signal);

      return never();
    });
    const refused = check();
    await refusalsSent();
    expect(signals.map((signal) => signal?.aborted)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    await vi.advanceTimersByTimeAsync(CHECK_DEADLINE_MS);
    await expect(refused.outcome).resolves.toMatchObject({
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "refusals",
    });
    expect(signals.map((signal) => signal?.aborted)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  function settlesOnAbort<T>(signal: AbortSignal | undefined, value: T) {
    return new Promise<T>((resolve) => {
      signal?.addEventListener("abort", () => resolve(value), { once: true });
    });
  }

  it("domain check: the deadline is settled before its signal fires, so a probe port that answers from its abort listener does not win the race; the check answers 503 CHECK_DEADLINE_PASSED and records no failure it did not prove (AL-2671 N5 part 2 PR 2)", async () => {
    ports.probeTransport.fetchSignedProbe.mockImplementation((input) =>
      settlesOnAbort<SignedProbeResponse>(input.signal, {
        ok: false,
        reason: "The probe request was aborted.",
      }),
    );
    const run = check();
    await calledOnce(ports.probeTransport.fetchSignedProbe);
    await expect(atTheDeadline(run)).resolves.toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "https",
    });
    expect(h.record).not.toHaveBeenCalled();
  });

  it("domain check: refusal ports that answer from their abort listener do not win the race either; the check answers 503 CHECK_DEADLINE_PASSED and records nothing (AL-2671 N5 part 2 PR 2)", async () => {
    ports.probeTransport.probeRefusal.mockImplementation((input) =>
      settlesOnAbort(input.signal, REFUSED),
    );
    const run = check();
    await refusalsSent();
    await expect(atTheDeadline(run)).resolves.toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_DEADLINE_PASSED",
      missingProof: "refusals",
    });
    expect(h.record).not.toHaveBeenCalled();
  });

  async function recordAskedAt(ms: number) {
    ports.probeTransport.probeRefusal.mockImplementation(delayed(ms, REFUSED));
    const run = check();
    await refusalsSent();
    await vi.advanceTimersByTimeAsync(ms);
    await calledOnce(h.record);

    return run;
  }

  it("a record that never answers ends at its own bound, a minute after it was asked even past the check's deadline, with 503 CHECK_RECORD_UNCONFIRMED, never saying that nothing was recorded", async () => {
    h.record.mockImplementation(never);
    const run = await recordAskedAt(30_000);
    await vi.advanceTimersByTimeAsync(RECORD_DEADLINE_MS - 1);
    expect(run.settled(), "still waiting just before the record's bound").toBe(
      false,
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(run.settled(), "answered at the record's bound").toBe(true);
    const outcome = await run.outcome;
    expect(outcome).toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_RECORD_UNCONFIRMED",
      missingProof: "refusals",
    });
    expect(outcome).toHaveProperty("message", expect.stringMatching(/may/));
    expect(JSON.stringify(outcome)).not.toMatch(
      /could not be recorded|nothing was recorded|not recorded/i,
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a record that answers just inside its bound is kept, and the check is ready", async () => {
    h.record.mockImplementation(
      delayed<Awaited<ReturnType<typeof recordDomainCheck>>>(
        RECORD_DEADLINE_MS - 1,
        {
          recorded: true,
          tenant_id: TENANT_A,
          domain: { host: HOST, state: "ready" },
        },
      ),
    );
    const run = await recordAskedAt(30_000);
    await vi.advanceTimersByTimeAsync(RECORD_DEADLINE_MS - 1);
    await expect(run.outcome).resolves.toMatchObject({
      ok: true,
      phase: "ready",
      domain: { host: HOST, state: "ready" },
    });
    expect(h.record).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a record call that ends with no answer from the database (a dropped connection, a timed-out request, an error after the send) answers as the bound does: 503 CHECK_RECORD_UNCONFIRMED, never that nothing was recorded", async () => {
    const withoutAnswer = [
      Object.assign(new Error("TypeError: fetch failed"), { code: "" }),
      Object.assign(new Error("write EPIPE"), { code: "EPIPE" }),
      Object.assign(new Error("AbortError: The operation was aborted"), {
        code: "20",
      }),
      Object.assign(new Error("Timed out acquiring a connection"), {
        code: "PGRST003",
      }),
      new Error("Invalid check answer."),
      ...["08006", "08007", "08P01", "40003", "57P01", "57P02", "58030"].map(
        (code) =>
          Object.assign(new Error(`SQLSTATE ${code}, outcome unknown`), {
            code,
          }),
      ),
    ];

    for (const thrown of withoutAnswer) {
      h.record.mockReset();
      h.record.mockRejectedValue(thrown);
      const run = check();
      await vi.advanceTimersByTimeAsync(0);
      const outcome = await run.outcome;
      expect(outcome, thrown.message).toMatchObject({
        ok: false,
        status: 503,
        code: "CHECK_RECORD_UNCONFIRMED",
        missingProof: "refusals",
      });
      expect(outcome, thrown.message).toHaveProperty(
        "message",
        expect.stringMatching(/may/),
      );
      expect(JSON.stringify(outcome), thrown.message).not.toMatch(
        /could not be recorded|nothing was recorded|not recorded/i,
      );
    }

    expect(vi.getTimerCount()).toBe(0);
  });

  it("a record the database refuses keeps its definite answer: 409 PROOF_RECORD_FAILED for its own refusal, 403 FORBIDDEN for 42501", async () => {
    const refusals = [
      ["23514", 409, "PROOF_RECORD_FAILED"],
      ["P0001", 409, "PROOF_RECORD_FAILED"],
      ["XX000", 409, "PROOF_RECORD_FAILED"],
      ["40001", 409, "PROOF_RECORD_FAILED"],
      ["42501", 403, "FORBIDDEN"],
    ] as const;

    for (const [sqlstate, status, code] of refusals) {
      h.record.mockReset();
      h.record.mockRejectedValue(
        Object.assign(new Error("refused by the database"), {
          code: sqlstate,
        }),
      );
      const run = check();
      await vi.advanceTimersByTimeAsync(0);
      await expect(run.outcome).resolves.toMatchObject({
        ok: false,
        status,
        code,
        missingProof: "refusals",
      });
    }

    expect(vi.getTimerCount()).toBe(0);
  });

  it("a record that gave up waiting on a lock (55P03, the record function's own 5-second bound) saved nothing and answers 503 CHECK_RECORD_UNAVAILABLE, saying so (AL-2671 N5 part 2 PR 2 fix round, note N8)", async () => {
    h.record.mockReset();
    h.record.mockRejectedValue(
      Object.assign(new Error("canceling statement due to lock timeout"), {
        code: "55P03",
      }),
    );
    const run = check();
    await vi.advanceTimersByTimeAsync(0);
    await expect(run.outcome).resolves.toMatchObject({
      ok: false,
      status: 503,
      code: "CHECK_RECORD_UNAVAILABLE",
      missingProof: "refusals",
    });
    await expect(run.outcome).resolves.toHaveProperty(
      "message",
      expect.stringMatching(/nothing was recorded/i),
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a check that finishes before its deadline leaves no timer running", async () => {
    const run = check();
    await vi.advanceTimersByTimeAsync(0);
    await expect(run.outcome).resolves.toMatchObject({
      ok: true,
      phase: "ready",
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});
