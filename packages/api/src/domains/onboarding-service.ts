import { createHash, timingSafeEqual } from "node:crypto";

import { DOMAIN_PROBE_PATH, signDomainProbe } from "@asym/auth/domain-probe";
import { hasValidStampKey } from "@asym/auth/front-stamp";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { isWebsiteName } from "./contract";
import { EXPECTED_PROJECT_IDS } from "./host-validator";
import { isRefused, REFUSAL_PROBES } from "./website-refusals";
import {
  claimVerifiedDomain,
  issueDomainCheckStart,
  recordDomainCheck,
} from "../identity/domains";
import type {
  DomainCheckObservationInput,
  DomainWorkerRpcClient,
} from "../identity/domains";

import type { DomainAttemptRecord, DomainRecord } from "./contract";
import type { DomainOnboardingPorts } from "./ports";

export interface HostingProviderVerificationPrompt {
  label: "Verify with the hosting provider";
  recordName: string;
  recordValue: string;
}

export type DomainCheckOutcome =
  | {
      ok: true;
      phase: "claimed" | "ready";
      domain: JsonObject;
    }
  | {
      ok: false;
      status: number;
      code: string;
      attemptStatus?: "pending";
      missingProof: "control" | "attachment" | "routing" | "https" | "refusals";
      message: string;
      hostingProviderVerification?: HostingProviderVerificationPrompt;
    };

const errorCodeSchema = z.object({
  code: z.union([z.string(), z.number()]).optional(),
});

function readErrorCode(cause: unknown): string {
  const parsed = errorCodeSchema.safeParse(cause);

  return parsed.success && parsed.data.code !== undefined
    ? String(parsed.data.code)
    : "";
}

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf-8").digest();
}

function txtMatchesDigestHex(
  records: readonly string[],
  expectedHex: string,
): boolean {
  const expectedDigest = Buffer.from(expectedHex, "hex");

  if (expectedDigest.length !== 32) {
    return false;
  }

  for (const candidate of records) {
    const candidateDigest = sha256Buffer(candidate);

    if (
      candidateDigest.length === expectedDigest.length &&
      timingSafeEqual(candidateDigest, expectedDigest)
    ) {
      return true;
    }
  }

  return false;
}

function txtMatchesChallenge(
  records: readonly string[],
  expected: string,
): boolean {
  const expectedDigest = sha256Buffer(expected);

  for (const candidate of records) {
    const candidateDigest = sha256Buffer(candidate);

    if (
      candidateDigest.length === expectedDigest.length &&
      timingSafeEqual(candidateDigest, expectedDigest)
    ) {
      return true;
    }
  }

  return false;
}

function resolveProbeKey(
  env: Record<string, string | undefined>,
): string | null {
  const primary = env.FRONT_STAMP_KEY_ADMIN ?? env.FRONT_STAMP_KEY;

  return hasValidStampKey(primary) ? primary : null;
}

export { REFUSAL_PROBES } from "./website-refusals";

export async function verifyAndClaimAttempt(input: {
  attempt: DomainAttemptRecord;
  ports: DomainOnboardingPorts;
  touchCheck?: () => Promise<
    { ok: true } | { ok: false; status: number; code: string; message: string }
  >;
  now?: number;
}): Promise<DomainCheckOutcome> {
  const { attempt, ports, touchCheck } = input;
  const nowMs = input.now ?? Date.now();

  if (attempt.attempt_status !== "pending") {
    return {
      ok: false,
      status: 409,
      code: "CHALLENGE_NOT_PENDING",
      missingProof: "control",
      message: "This domain verification challenge is no longer pending.",
    };
  }

  const expiresMs = Date.parse(attempt.expires_at);

  if (!Number.isNaN(expiresMs) && expiresMs <= nowMs) {
    return {
      ok: false,
      status: 409,
      code: "CHALLENGE_EXPIRED",
      missingProof: "control",
      message: "This verification challenge has expired. Start a new one.",
    };
  }

  if (!isWebsiteName(attempt)) {
    return {
      ok: false,
      status: 409,
      code: "PROOF_RECORD_FAILED",
      missingProof: "control",
      message: "Only a website name can be checked.",
    };
  }

  if (!attempt.challenge_token) {
    return {
      ok: false,
      status: 200,
      code: "CHALLENGE_PENDING_UNAVAILABLE_TO_OPERATOR",
      attemptStatus: "pending",
      missingProof: "control",
      message:
        "This verification challenge is still pending, but its TXT value is hidden from platform operators.",
    };
  }

  let txtRecords: string[];

  try {
    txtRecords = await ports.dns.resolveTxt(attempt.challenge_record_name);
  } catch {
    return {
      ok: false,
      status: 503,
      code: "DNS_LOOKUP_FAILED",
      missingProof: "control",
      message: "Could not reach DNS right now. Please try again.",
    };
  }

  if (!txtMatchesChallenge(txtRecords, attempt.challenge_token)) {
    return {
      ok: false,
      status: 200,
      code: "CONTROL_PROOF_MISSING",
      missingProof: "control",
      message: "The verification TXT record was not found yet.",
    };
  }

  if (touchCheck) {
    const touched = await touchCheck();

    if (!touched.ok) {
      return {
        ok: false,
        status: touched.status,
        code: touched.code,
        missingProof: "control",
        message: touched.message,
      };
    }
  }

  try {
    const claimed = await claimVerifiedDomain({
      attemptId: attempt.id,
      observedAt: null,
      evidence: {
        recordName: attempt.challenge_record_name,
        matched: true,
      },
    });

    if (!claimed.claimed) {
      return {
        ok: false,
        status: 409,
        code: "HOST_UNAVAILABLE",
        missingProof: "control",
        message: "This domain could not be claimed right now.",
      };
    }

    return {
      ok: true,
      phase: "claimed",
      domain: claimed.domain,
    };
  } catch (error) {
    const code = readErrorCode(error);

    if (code === "23505") {
      return {
        ok: false,
        status: 409,
        code: "HOST_UNAVAILABLE",
        missingProof: "control",
        message: "This domain could not be claimed right now.",
      };
    }

    if (code === "42501") {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        missingProof: "control",
        message: "Authority to claim this domain is no longer active.",
      };
    }

    return {
      ok: false,
      status: 409,
      code: "CLAIM_REFUSED",
      missingProof: "control",
      message: "This domain could not be claimed right now.",
    };
  }
}

export const DATABASE_RECORD_FLOOR_MS = 120_000;

export const CHECK_DEADLINE_MS = 60_000;

export const RECORD_DEADLINE_MS = DATABASE_RECORD_FLOOR_MS - CHECK_DEADLINE_MS;

const DEADLINE_PASSED = Symbol("check deadline passed");

const RECORD_UNCONFIRMED = Symbol("check record not confirmed in time");

async function withinRecordDeadline<T>(
  work: () => PromiseLike<T>,
): Promise<Awaited<T> | typeof RECORD_UNCONFIRMED> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const unconfirmed = new Promise<typeof RECORD_UNCONFIRMED>((resolve) => {
    timer = setTimeout(() => resolve(RECORD_UNCONFIRMED), RECORD_DEADLINE_MS);
  });

  try {
    return await Promise.race([work(), unconfirmed]);
  } finally {
    clearTimeout(timer);
  }
}

type Within = <T>(
  work: (signal: AbortSignal) => PromiseLike<T>,
) => Promise<Awaited<T> | typeof DEADLINE_PASSED>;

type MissingProof = Extract<DomainCheckOutcome, { ok: false }>["missingProof"];

const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/;

const OUTCOME_UNKNOWN = /^(?:08|57|58)|^40003$/;

function recordUnconfirmed(missingProof: MissingProof): DomainCheckOutcome {
  return {
    ok: false,
    status: 503,
    code: "CHECK_RECORD_UNCONFIRMED",
    missingProof,
    message:
      "The check finished, but its record was not confirmed. It may still have been saved: reload this domain before you check again.",
  };
}

function deadlinePassed(missingProof: MissingProof): DomainCheckOutcome {
  return {
    ok: false,
    status: 503,
    code: "CHECK_DEADLINE_PASSED",
    missingProof,
    message: "The check did not finish in time. Please try again.",
  };
}

interface LiveProofInput {
  domain: DomainRecord;
  actor: {
    kind: "human" | "operator";
    userId: string;
    assignmentId: string | null;
  };
  ports: DomainOnboardingPorts;
  recheckControl?: boolean;
  env?: Record<string, string | undefined>;
  now?: number;
  workerClient?: DomainWorkerRpcClient;
}

async function checkBeforeDeadline(
  input: LiveProofInput,
  local: {
    frontKey: string;
    recordName: string | null;
    challengeSha: string | null;
    within: Within;
  },
): Promise<DomainCheckOutcome> {
  const { domain, actor, ports } = input;
  const { frontKey, recordName, challengeSha, within } = local;

  const startUnavailable: DomainCheckOutcome = {
    ok: false,
    status: 503,
    code: "CHECK_START_UNAVAILABLE",
    missingProof: input.recheckControl ? "control" : "routing",
    message: "Could not start the check right now. Please try again.",
  };

  let started: string | typeof DEADLINE_PASSED;

  try {
    started = await within(() =>
      input.workerClient
        ? issueDomainCheckStart(input.workerClient)
        : issueDomainCheckStart(),
    );
  } catch {
    return startUnavailable;
  }

  if (started === DEADLINE_PASSED) {
    return startUnavailable;
  }

  const observedAt = started;

  const expectedProjectId = EXPECTED_PROJECT_IDS[domain.expected_project];

  const attachment = await within(() =>
    ports.projectReadback.readAttachment(domain.host, domain.expected_project),
  );

  if (attachment === DEADLINE_PASSED) {
    return deadlinePassed("routing");
  }

  if (attachment.kind === "unavailable") {
    return {
      ok: false,
      status: 200,
      code: "HOSTING_CHECK_UNAVAILABLE",
      missingProof: "routing",
      message: "Hosting provider verification is temporarily unavailable.",
    };
  }

  if (attachment.kind === "not_attached") {
    return {
      ok: false,
      status: 200,
      code: "NOT_ATTACHED",
      missingProof: "routing",
      message: "This domain is not attached to the expected hosting project.",
    };
  }

  if (attachment.kind === "attached") {
    if (attachment.projectId !== expectedProjectId) {
      return {
        ok: false,
        status: 200,
        code: "WRONG_PROJECT",
        missingProof: "routing",
        message: "This domain is attached to a different hosting project.",
      };
    }

    if (attachment.verificationTxt !== null) {
      return {
        ok: false,
        status: 200,
        code: "HOSTING_PROVIDER_TXT_REQUIRED",
        missingProof: "routing",
        message: "Hosting provider verification TXT is still required.",
        hostingProviderVerification: {
          label: "Verify with the hosting provider",
          recordName: attachment.verificationTxt.name,
          recordValue: attachment.verificationTxt.value,
        },
      };
    }
  }

  const persistObservations = async (
    observations: readonly DomainCheckObservationInput[],
    failedStep: "control" | "routing" | "https" | "refusals",
  ): Promise<
    | { ok: true; domain: JsonObject }
    | { ok: false; outcome: DomainCheckOutcome }
  > => {
    try {
      const payload = {
        generation: domain.generation,
        observedAt,
        observedByKind: actor.kind,
        observedBy: actor.userId,
        observedAssignmentId: actor.assignmentId,
        observations,
      };

      const recorded = await withinRecordDeadline(() =>
        input.workerClient
          ? recordDomainCheck(payload, input.workerClient)
          : recordDomainCheck(payload),
      );

      if (recorded === RECORD_UNCONFIRMED) {
        return { ok: false, outcome: recordUnconfirmed(failedStep) };
      }

      if (!recorded.recorded) {
        return {
          ok: false,
          outcome: {
            ok: false,
            status: 409,
            code: "PROOF_RECORD_FAILED",
            missingProof: failedStep,
            message: "Proof verification could not be recorded.",
          },
        };
      }

      return { ok: true, domain: recorded.domain };
    } catch (error) {
      const code = readErrorCode(error);

      if (!SQLSTATE.test(code) || OUTCOME_UNKNOWN.test(code)) {
        return { ok: false, outcome: recordUnconfirmed(failedStep) };
      }

      if (code === "55P03") {
        return {
          ok: false,
          outcome: {
            ok: false,
            status: 503,
            code: "CHECK_RECORD_UNAVAILABLE",
            missingProof: failedStep,
            message:
              "The check finished, but the domain was busy, so nothing was recorded. Please check again.",
          },
        };
      }

      return {
        ok: false,
        outcome: {
          ok: false,
          status: code === "42501" ? 403 : 409,
          code: code === "42501" ? "FORBIDDEN" : "PROOF_RECORD_FAILED",
          missingProof: failedStep,
          message: "Proof verification could not be recorded.",
        },
      };
    }
  };

  const observations: DomainCheckObservationInput[] = [];

  if (input.recheckControl && recordName && challengeSha) {
    let controlTxt: string[] | typeof DEADLINE_PASSED;

    try {
      controlTxt = await within(() => ports.dns.resolveTxt(recordName));
    } catch {
      return {
        ok: false,
        status: 503,
        code: "DNS_LOOKUP_FAILED",
        missingProof: "control",
        message: "Could not reach DNS right now. Please try again.",
      };
    }

    if (controlTxt === DEADLINE_PASSED) {
      return deadlinePassed("control");
    }

    if (!txtMatchesDigestHex(controlTxt, challengeSha)) {
      observations.push({
        proofStep: "control",
        passed: false,
        evidence: {
          claimAttemptId: domain.claim_attempt_id ?? null,
          recordName,
          code: "CONTROL_PROOF_MISSING",
          matched: false,
        },
      });
      const saved = await persistObservations(observations, "control");

      if (!saved.ok) {
        return saved.outcome;
      }

      return {
        ok: false,
        status: 409,
        code: "CONTROL_PROOF_MISSING",
        missingProof: "control",
        message:
          "The verification TXT record for this domain was not found. Keep it published or start a new verification before activating.",
      };
    }

    observations.push({
      proofStep: "control",
      passed: true,
      evidence: {
        claimAttemptId: domain.claim_attempt_id ?? null,
        recordName,
        matched: true,
      },
    });
  }

  let dnsAddresses:
    | Awaited<ReturnType<DomainOnboardingPorts["dns"]["resolveAddress"]>>
    | typeof DEADLINE_PASSED;

  try {
    dnsAddresses = await within(() => ports.dns.resolveAddress(domain.host));
  } catch {
    return {
      ok: false,
      status: 503,
      code: "DNS_LOOKUP_FAILED",
      missingProof: "routing",
      message: "Could not reach DNS right now. Please try again.",
    };
  }

  if (dnsAddresses === DEADLINE_PASSED) {
    return deadlinePassed("routing");
  }

  const hasDnsPointing =
    dnsAddresses.a.length > 0 ||
    dnsAddresses.aaaa.length > 0 ||
    dnsAddresses.cname.length > 0;

  if (!hasDnsPointing) {
    observations.push({
      proofStep: "routing",
      passed: false,
      evidence: {
        code: "DNS_NOT_POINTING",
        aCount: 0,
        aaaaCount: 0,
        cnameCount: 0,
      },
    });
    const saved = await persistObservations(observations, "routing");

    if (!saved.ok) {
      return saved.outcome;
    }

    return {
      ok: false,
      status: 200,
      code: "DNS_NOT_POINTING",
      missingProof: "routing",
      message: "DNS pointing records for this domain were not found yet.",
    };
  }

  const routingEvidence: JsonObject =
    attachment.kind === "manual_operator_record"
      ? {
          attachmentSource: "operator_recorded",
          attachedBy: domain.attached_by ?? null,
          attachedAt: domain.attached_at,
          aCount: dnsAddresses.a.length,
          aaaaCount: dnsAddresses.aaaa.length,
          cnameCount: dnsAddresses.cname.length,
        }
      : {
          attachmentSource: "provider_readback",
          projectId: attachment.projectId,
          aCount: dnsAddresses.a.length,
          aaaaCount: dnsAddresses.aaaa.length,
          cnameCount: dnsAddresses.cname.length,
        };

  observations.push({
    proofStep: "routing",
    passed: true,
    evidence: routingEvidence,
  });

  const frontProbe = await within(() =>
    signDomainProbe({
      host: domain.host,
      target: "front",
      generation: domain.generation,
      key: frontKey,
      now: input.now ?? Date.now(),
    }),
  );

  if (frontProbe === DEADLINE_PASSED) {
    return deadlinePassed("https");
  }

  const frontAnswer = await within((signal) =>
    ports.probeTransport.fetchSignedProbe({
      url: `https://${domain.host}${DOMAIN_PROBE_PATH}`,
      host: domain.host,
      probeHeader: frontProbe.header,
      signal,
    }),
  );

  if (frontAnswer === DEADLINE_PASSED) {
    return deadlinePassed("https");
  }

  if (!frontAnswer.ok && frontAnswer.outage) {
    return {
      ok: false,
      status: 503,
      code: "DNS_LOOKUP_FAILED",
      missingProof: "https",
      message: "Could not reach DNS right now. Please try again.",
    };
  }

  if (
    !frontAnswer.ok ||
    !frontAnswer.tlsValid ||
    !frontAnswer.tlsHostMatched ||
    frontAnswer.status !== 200 ||
    frontAnswer.digest !== frontProbe.expectedDigest
  ) {
    const reason = frontAnswer.ok
      ? "HTTPS certificate and front routing probe did not verify yet."
      : frontAnswer.reason;

    observations.push({
      proofStep: "https",
      passed: false,
      evidence: {
        code: "HTTPS_PROOF_MISSING",
        probePath: DOMAIN_PROBE_PATH,
        reason,
      },
    });
    const saved = await persistObservations(observations, "https");

    if (!saved.ok) {
      return saved.outcome;
    }

    return {
      ok: false,
      status: 200,
      code: "HTTPS_PROOF_MISSING",
      missingProof: "https",
      message: reason,
    };
  }

  observations.push({
    proofStep: "https",
    passed: true,
    evidence: {
      tlsValid: true,
      tlsHostMatched: true,
      probePath: DOMAIN_PROBE_PATH,
    },
  });

  const answers = await Promise.all(
    REFUSAL_PROBES.map((probe) =>
      within((signal) =>
        ports.probeTransport.probeRefusal({
          url: `https://${domain.host}${probe.path}`,
          host: domain.host,
          method: probe.method,
          signal,
        }),
      ),
    ),
  );

  const requests: JsonObject[] = [];
  let refused = true;
  let outage = false;
  let unfinished = false;

  for (const [index, probe] of REFUSAL_PROBES.entries()) {
    const answer = answers[index];

    if (answer === undefined) {
      continue;
    }

    if (answer === DEADLINE_PASSED || answer.kind === "lookup_outage") {
      outage = true;
      unfinished ||= answer === DEADLINE_PASSED;
      requests.push({ method: probe.method, path: probe.path, outage: true });
      continue;
    }

    const passed = isRefused(answer);
    refused &&= passed;
    requests.push(
      answer.kind === "answered"
        ? {
            method: probe.method,
            path: probe.path,
            passed,
            status: answer.status,
            cacheControl: answer.cacheControl,
            setCookieCount: answer.setCookieCount,
            redirected: answer.location !== null,
          }
        : {
            method: probe.method,
            path: probe.path,
            passed,
            reason: answer.reason,
          },
    );
  }

  if (refused && outage) {
    if (unfinished) {
      return deadlinePassed("refusals");
    }

    return {
      ok: false,
      status: 503,
      code: "DNS_LOOKUP_FAILED",
      missingProof: "refusals",
      message: "Could not reach DNS right now. Please try again.",
    };
  }

  observations.push({
    proofStep: "refusals",
    passed: refused,
    evidence: refused
      ? { requests }
      : { code: "REFUSALS_PROOF_MISSING", requests },
  });
  const saved = await persistObservations(observations, "refusals");

  if (!saved.ok) {
    return saved.outcome;
  }

  if (!refused) {
    return {
      ok: false,
      status: 200,
      code: "REFUSALS_PROOF_MISSING",
      missingProof: "refusals",
      message:
        "The website name must answer 404 with no-store and no session cookie on every sign-in and account path.",
    };
  }

  return {
    ok: true,
    phase: "ready",
    domain: saved.domain,
  };
}

export async function verifyAndRecordLiveProofs(
  input: LiveProofInput,
): Promise<DomainCheckOutcome> {
  const { domain } = input;
  const env = input.env ?? process.env;

  if (domain.state === "fenced") {
    return {
      ok: false,
      status: 409,
      code: "DOMAIN_FENCED",
      missingProof: "control",
      message:
        "This domain is fenced and cannot serve a website again under this claim.",
    };
  }

  if (!isWebsiteName(domain)) {
    return {
      ok: false,
      status: 409,
      code: "PROOF_RECORD_FAILED",
      missingProof: "routing",
      message: "Only a website name can be checked.",
    };
  }

  if (!domain.attached_at) {
    return {
      ok: false,
      status: 200,
      code: "ATTACHMENT_PENDING",
      missingProof: "attachment",
      message: "This domain is awaiting attachment to the hosting project.",
    };
  }

  const recordName = domain.claim_challenge_record_name;
  const challengeSha = domain.claim_challenge_sha256;

  if (input.recheckControl && (!recordName || !challengeSha)) {
    return {
      ok: false,
      status: 409,
      code: "CONTROL_PROOF_MISSING",
      missingProof: "control",
      message:
        "Domain control proof cannot be re-verified for this attempt. Start a new verification before activating.",
    };
  }

  const frontKey = resolveProbeKey(env);

  if (!frontKey) {
    return {
      ok: false,
      status: 200,
      code: "PROBE_UNAVAILABLE",
      missingProof: "https",
      message: "Domain verification probe signing key is unavailable.",
    };
  }

  const ends = Date.now() + CHECK_DEADLINE_MS;
  let open = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new AbortController();

  const expired = new Promise<typeof DEADLINE_PASSED>((resolve) => {
    timer = setTimeout(() => {
      open = false;
      resolve(DEADLINE_PASSED);
      deadline.abort();
    }, CHECK_DEADLINE_MS);
  });

  try {
    return await checkBeforeDeadline(input, {
      frontKey,
      recordName,
      challengeSha,
      within: (work) =>
        open && Date.now() < ends
          ? Promise.race([work(deadline.signal), expired])
          : Promise.resolve(DEADLINE_PASSED),
    });
  } finally {
    clearTimeout(timer);
  }
}
