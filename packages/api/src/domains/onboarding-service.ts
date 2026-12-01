import { createHash, timingSafeEqual } from "node:crypto";

import {
  ADMIN_DOMAIN_PROBE_PATH,
  DOMAIN_PROBE_PATH,
  signDomainProbe,
} from "@asym/auth/domain-probe";
import { hasValidStampKey } from "@asym/auth/front-stamp";

import { EXPECTED_PROJECT_IDS } from "./host-validator";
import {
  claimVerifiedDomain,
  recordDomainCheck,
  type DomainCheckObservationInput,
  type DomainWorkerRpcClient,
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
      domain: Record<string, unknown>;
      staffLoginChecked: boolean;
    }
  | {
      ok: false;
      status: number;
      code: string;
      attemptStatus?: "pending";
      missingProof:
        "control" | "attachment" | "routing" | "https" | "sign_in_ready";
      message: string;
      staffLoginChecked: boolean;
      hostingProviderVerification?: HostingProviderVerificationPrompt;
    };

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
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
  target: "front" | "admin",
): string | null {
  const primary =
    target === "front"
      ? (env.FRONT_STAMP_KEY_ADMIN ?? env.FRONT_STAMP_KEY)
      : (env.FRONT_STAMP_KEY ?? env.FRONT_STAMP_KEY_ADMIN);
  return hasValidStampKey(primary) ? primary : null;
}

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
      staffLoginChecked: false,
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
      staffLoginChecked: false,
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
      staffLoginChecked: false,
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
      staffLoginChecked: false,
    };
  }
  if (!txtMatchesChallenge(txtRecords, attempt.challenge_token)) {
    return {
      ok: false,
      status: 200,
      code: "CONTROL_PROOF_MISSING",
      missingProof: "control",
      message: "The verification TXT record was not found yet.",
      staffLoginChecked: false,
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
        staffLoginChecked: false,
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
        staffLoginChecked: false,
      };
    }
    return {
      ok: true,
      phase: "claimed",
      domain: claimed.domain,
      staffLoginChecked: false,
    };
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
    if (code === "23505") {
      return {
        ok: false,
        status: 409,
        code: "HOST_UNAVAILABLE",
        missingProof: "control",
        message: "This domain could not be claimed right now.",
        staffLoginChecked: false,
      };
    }
    if (code === "42501") {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        missingProof: "control",
        message: "Authority to claim this domain is no longer active.",
        staffLoginChecked: false,
      };
    }
    return {
      ok: false,
      status: 409,
      code: "CLAIM_REFUSED",
      missingProof: "control",
      message: "This domain could not be claimed right now.",
      staffLoginChecked: false,
    };
  }
}

export async function verifyAndRecordLiveProofs(input: {
  domain: DomainRecord;
  actor: {
    kind: "human" | "operator";
    userId: string;
    assignmentId: string | null;
  };
  ports: DomainOnboardingPorts;
  recheckControl?: boolean;
  checkStaffLogin?: boolean;
  env?: Record<string, string | undefined>;
  now?: number;
  workerClient?: DomainWorkerRpcClient;
}): Promise<DomainCheckOutcome> {
  const { domain, actor, ports } = input;
  const env = input.env ?? process.env;
  const nowMs = input.now ?? Date.now();

  if (!domain.attached_at) {
    return {
      ok: false,
      status: 200,
      code: "ATTACHMENT_PENDING",
      missingProof: "attachment",
      message: "This domain is awaiting attachment to the hosting project.",
      staffLoginChecked: false,
    };
  }

  const expectedProjectId = EXPECTED_PROJECT_IDS[domain.expected_project];
  const attachment = await ports.projectReadback.readAttachment(
    domain.host,
    domain.expected_project,
  );
  if (attachment.kind === "unavailable") {
    return {
      ok: false,
      status: 200,
      code: "HOSTING_CHECK_UNAVAILABLE",
      missingProof: "routing",
      message: "Hosting provider verification is temporarily unavailable.",
      staffLoginChecked: false,
    };
  }
  if (attachment.kind === "not_attached") {
    return {
      ok: false,
      status: 200,
      code: "NOT_ATTACHED",
      missingProof: "routing",
      message: "This domain is not attached to the expected hosting project.",
      staffLoginChecked: false,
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
        staffLoginChecked: false,
      };
    }
    if (attachment.verificationTxt !== null) {
      return {
        ok: false,
        status: 200,
        code: "HOSTING_PROVIDER_TXT_REQUIRED",
        missingProof: "routing",
        message: "Hosting provider verification TXT is still required.",
        staffLoginChecked: false,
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
    failedStep: "control" | "routing" | "https" | "sign_in_ready",
  ): Promise<
    | { ok: true; domain: Record<string, unknown> }
    | { ok: false; outcome: DomainCheckOutcome }
  > => {
    try {
      const payload = {
        generation: domain.generation,
        observedAt: null,
        observedByKind: actor.kind,
        observedBy: actor.userId,
        observedAssignmentId: actor.assignmentId,
        observations,
      };
      const recorded = input.workerClient
        ? await recordDomainCheck(payload, input.workerClient)
        : await recordDomainCheck(payload);
      if (!recorded.recorded) {
        return {
          ok: false,
          outcome: {
            ok: false,
            status: 409,
            code: "PROOF_RECORD_FAILED",
            missingProof: failedStep,
            message: "Proof verification could not be recorded.",
            staffLoginChecked: false,
          },
        };
      }
      return { ok: true, domain: recorded.domain };
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code?: unknown }).code ?? "")
          : "";
      return {
        ok: false,
        outcome: {
          ok: false,
          status: code === "42501" ? 403 : 409,
          code: code === "42501" ? "FORBIDDEN" : "PROOF_RECORD_FAILED",
          missingProof: failedStep,
          message: "Proof verification could not be recorded.",
          staffLoginChecked: false,
        },
      };
    }
  };

  const observations: DomainCheckObservationInput[] = [];

  if (input.recheckControl) {
    const recordName = domain.claim_challenge_record_name;
    const challengeSha = domain.claim_challenge_sha256;
    if (!recordName || !challengeSha) {
      return {
        ok: false,
        status: 409,
        code: "CONTROL_PROOF_MISSING",
        missingProof: "control",
        message:
          "Domain control proof cannot be re-verified for this attempt. Start a new verification before activating.",
        staffLoginChecked: false,
      };
    }
    let controlTxt: string[];
    try {
      controlTxt = await ports.dns.resolveTxt(recordName);
    } catch {
      return {
        ok: false,
        status: 503,
        code: "DNS_LOOKUP_FAILED",
        missingProof: "control",
        message: "Could not reach DNS right now. Please try again.",
        staffLoginChecked: false,
      };
    }
    if (!txtMatchesDigestHex(controlTxt, challengeSha)) {
      observations.push({
        proofStep: "control",
        passed: false,
        evidence: {
          recordName,
          code: "CONTROL_PROOF_MISSING",
          matched: false,
        },
      });
      const saved = await persistObservations(observations, "control");
      if (!saved.ok) return saved.outcome;
      return {
        ok: false,
        status: 409,
        code: "CONTROL_PROOF_MISSING",
        missingProof: "control",
        message:
          "The verification TXT record for this domain was not found. Keep it published or start a new verification before activating.",
        staffLoginChecked: false,
      };
    }
    observations.push({
      proofStep: "control",
      passed: true,
      evidence: {
        recordName,
        matched: true,
      },
    });
  }

  let dnsAddresses: Awaited<
    ReturnType<DomainOnboardingPorts["dns"]["resolveAddress"]>
  >;
  try {
    dnsAddresses = await ports.dns.resolveAddress(domain.host);
  } catch {
    return {
      ok: false,
      status: 503,
      code: "DNS_LOOKUP_FAILED",
      missingProof: "routing",
      message: "Could not reach DNS right now. Please try again.",
      staffLoginChecked: false,
    };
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
    if (!saved.ok) return saved.outcome;
    return {
      ok: false,
      status: 200,
      code: "DNS_NOT_POINTING",
      missingProof: "routing",
      message: "DNS pointing records for this domain were not found yet.",
      staffLoginChecked: false,
    };
  }

  const routingEvidence: Record<string, unknown> =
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

  const frontKey = resolveProbeKey(env, "front");
  const adminKey = resolveProbeKey(env, "admin");
  if (!frontKey || !adminKey) {
    return {
      ok: false,
      status: 200,
      code: "PROBE_UNAVAILABLE",
      missingProof: "https",
      message: "Domain verification probe signing key is unavailable.",
      staffLoginChecked: false,
    };
  }

  const frontProbe = await signDomainProbe({
    host: domain.host,
    target: "front",
    generation: domain.generation,
    key: frontKey,
    now: nowMs,
  });
  const frontAnswer = await ports.probeTransport.fetchSignedProbe({
    url: `https://${domain.host}${DOMAIN_PROBE_PATH}`,
    host: domain.host,
    probeHeader: frontProbe.header,
  });
  if (
    !frontAnswer.ok ||
    !frontAnswer.tlsValid ||
    !frontAnswer.tlsHostMatched ||
    frontAnswer.status !== 200 ||
    frontAnswer.digest !== frontProbe.expectedDigest
  ) {
    const reason = !frontAnswer.ok
      ? frontAnswer.reason
      : "HTTPS certificate and front routing probe did not verify yet.";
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
    if (!saved.ok) return saved.outcome;
    return {
      ok: false,
      status: 200,
      code: "HTTPS_PROOF_MISSING",
      missingProof: "https",
      message: reason,
      staffLoginChecked: false,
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

  const adminProbe = await signDomainProbe({
    host: domain.host,
    target: "admin",
    generation: domain.generation,
    key: adminKey,
    now: nowMs,
  });
  const adminAnswer = await ports.probeTransport.fetchSignedProbe({
    url: `https://${domain.host}${ADMIN_DOMAIN_PROBE_PATH}`,
    host: domain.host,
    probeHeader: adminProbe.header,
  });
  if (
    !adminAnswer.ok ||
    !adminAnswer.tlsValid ||
    !adminAnswer.tlsHostMatched ||
    adminAnswer.status !== 200 ||
    adminAnswer.digest !== adminProbe.expectedDigest
  ) {
    const reason = !adminAnswer.ok
      ? adminAnswer.reason
      : "Sign-in route probe did not verify yet.";
    observations.push({
      proofStep: "sign_in_ready",
      passed: false,
      evidence: {
        code: "SIGN_IN_READY_PROOF_MISSING",
        probePath: ADMIN_DOMAIN_PROBE_PATH,
        reason,
      },
    });
    const saved = await persistObservations(observations, "sign_in_ready");
    if (!saved.ok) return saved.outcome;
    return {
      ok: false,
      status: 200,
      code: "SIGN_IN_READY_PROOF_MISSING",
      missingProof: "sign_in_ready",
      message: reason,
      staffLoginChecked: false,
    };
  }

  let staffLoginChecked = false;
  if (input.checkStaffLogin) {
    const loginAnswer = await ports.probeTransport.checkStaffSignInPage({
      url: `https://${domain.host}/admin/login`,
      host: domain.host,
    });
    if (!loginAnswer.ok) {
      observations.push({
        proofStep: "sign_in_ready",
        passed: false,
        evidence: {
          code: "STAFF_LOGIN_UNAVAILABLE",
          probePath: ADMIN_DOMAIN_PROBE_PATH,
          staffLoginStatus: loginAnswer.status,
        },
      });
      const saved = await persistObservations(observations, "sign_in_ready");
      if (!saved.ok) return saved.outcome;
      return {
        ok: false,
        status: 200,
        code: "STAFF_LOGIN_UNAVAILABLE",
        missingProof: "sign_in_ready",
        message: "Staff sign-in page did not answer 200 yet.",
        staffLoginChecked: false,
      };
    }
    staffLoginChecked = true;
  }

  observations.push({
    proofStep: "sign_in_ready",
    passed: true,
    evidence: {
      probePath: ADMIN_DOMAIN_PROBE_PATH,
      staffLoginChecked,
    },
  });

  const saved = await persistObservations(observations, "sign_in_ready");
  if (!saved.ok) return saved.outcome;

  return {
    ok: true,
    phase: "ready",
    domain: saved.domain,
    staffLoginChecked,
  };
}
