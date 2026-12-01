import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import {
  ADMIN_DOMAIN_PROBE_PATH,
  DOMAIN_PROBE_PATH,
  signDomainProbe,
} from "@asym/auth/domain-probe";
import { hasValidStampKey } from "@asym/auth/front-stamp";

import { EXPECTED_PROJECT_IDS } from "./host-validator";
import { claimVerifiedDomain, recordDomainProof } from "../identity/domains";

import type { DomainAttemptRecord, DomainRecord } from "./contract";
import type { DomainOnboardingPorts } from "./ports";

export interface GeneratedDomainChallenge {
  token: string;
  sha256ByteaHex: string;
}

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
      missingProof:
        "control" | "attachment" | "routing" | "https" | "sign_in_ready";
      message: string;
      staffLoginChecked: boolean;
      hostingProviderVerification?: HostingProviderVerificationPrompt;
    };

export function generateDomainChallenge(): GeneratedDomainChallenge {
  const token = `asym-verify=${randomBytes(32).toString("hex")}`;
  const digest = createHash("sha256").update(token, "utf8").digest("hex");
  return {
    token,
    sha256ByteaHex: `\\x${digest}`,
  };
}

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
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

function nextMonotonicTimestamp(
  floorTimestamps: Array<string | null | undefined>,
  offsetSeconds: number,
  nowMs: number,
): string {
  let maxMs = nowMs;
  for (const iso of floorTimestamps) {
    if (!iso) continue;
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed) && parsed > maxMs) {
      maxMs = parsed;
    }
  }
  return new Date(maxMs + offsetSeconds * 1000).toISOString();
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
  if (attempt.attempt_status !== "pending" || !attempt.challenge_token) {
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

  const txtRecords = await ports.dns.resolveTxt(attempt.challenge_record_name);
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

  const observedAt = nextMonotonicTimestamp([attempt.created_at], 1, nowMs);
  try {
    const claimed = await claimVerifiedDomain({
      attemptId: attempt.id,
      observedAt,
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
  checkStaffLogin?: boolean;
  env?: Record<string, string | undefined>;
  now?: number;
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

  const dnsAddresses = await ports.dns.resolveAddress(domain.host);
  const hasDnsPointing =
    dnsAddresses.a.length > 0 ||
    dnsAddresses.aaaa.length > 0 ||
    dnsAddresses.cname.length > 0;
  if (!hasDnsPointing) {
    return {
      ok: false,
      status: 200,
      code: "DNS_NOT_POINTING",
      missingProof: "routing",
      message: "DNS pointing records for this domain were not found yet.",
      staffLoginChecked: false,
    };
  }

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
    return {
      ok: false,
      status: 200,
      code: "HTTPS_PROOF_MISSING",
      missingProof: "https",
      message: "HTTPS certificate and front routing probe did not verify yet.",
      staffLoginChecked: false,
    };
  }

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
    return {
      ok: false,
      status: 200,
      code: "SIGN_IN_READY_PROOF_MISSING",
      missingProof: "sign_in_ready",
      message: "Sign-in route probe did not verify yet.",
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

  const floors = [
    domain.attached_at,
    domain.routing_proved_at,
    domain.https_proved_at,
    domain.sign_in_ready_at,
  ];
  const routingAt = nextMonotonicTimestamp(floors, 1, nowMs);
  const httpsAt = nextMonotonicTimestamp([...floors, routingAt], 1, nowMs);
  const signInAt = nextMonotonicTimestamp([...floors, httpsAt], 1, nowMs);

  const steps: Array<{
    step: "routing" | "https" | "sign_in_ready";
    observedAt: string;
    evidence: Record<string, unknown>;
  }> = [
    {
      step: "routing",
      observedAt: routingAt,
      evidence: {
        projectId: attachment.projectId,
        aCount: dnsAddresses.a.length,
        aaaaCount: dnsAddresses.aaaa.length,
        cnameCount: dnsAddresses.cname.length,
      },
    },
    {
      step: "https",
      observedAt: httpsAt,
      evidence: {
        tlsValid: true,
        tlsHostMatched: true,
        probePath: DOMAIN_PROBE_PATH,
      },
    },
    {
      step: "sign_in_ready",
      observedAt: signInAt,
      evidence: {
        probePath: ADMIN_DOMAIN_PROBE_PATH,
        staffLoginChecked,
      },
    },
  ];

  let latestDomain: Record<string, unknown> = domain;
  for (const item of steps) {
    try {
      const recorded = await recordDomainProof({
        generation: domain.generation,
        proofStep: item.step,
        observedAt: item.observedAt,
        observedByKind: actor.kind,
        observedBy: actor.userId,
        observedAssignmentId: actor.assignmentId,
        evidence: item.evidence,
      });
      if (!recorded.recorded) {
        return {
          ok: false,
          status: 409,
          code: "PROOF_RECORD_FAILED",
          missingProof: item.step,
          message: "Proof verification could not be recorded.",
          staffLoginChecked,
        };
      }
      latestDomain = recorded.domain;
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { code?: unknown }).code ?? "")
          : "";
      return {
        ok: false,
        status: code === "42501" ? 403 : 409,
        code: code === "42501" ? "FORBIDDEN" : "PROOF_RECORD_FAILED",
        missingProof: item.step,
        message: "Proof verification could not be recorded.",
        staffLoginChecked,
      };
    }
  }

  return {
    ok: true,
    phase: "ready",
    domain: latestDomain,
    staffLoginChecked,
  };
}
