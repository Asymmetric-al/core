import { getAdminClient } from "@asym/database/supabase/admin";

export interface DomainWorkerRpcClient {
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
}

export class DomainWorkerCommandError extends Error {
  constructor(
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "DomainWorkerCommandError";
  }
}

export type ClaimVerifiedDomainAnswer =
  | {
      claimed: true;
      tenant_id: string;
      domain: Record<string, unknown>;
    }
  | {
      claimed: false;
      code: string;
      tenant_id: string;
    };

export interface DomainCheckObservationInput {
  proofStep: "control" | "routing" | "https" | "refusals";
  passed: boolean;
  evidence: Record<string, unknown>;
}

export interface RecordDomainCheckAnswer {
  recorded: boolean;
  tenant_id: string;
  domain: Record<string, unknown>;
}

function resolveAdmin(client?: DomainWorkerRpcClient): DomainWorkerRpcClient {
  if (client) return client;
  const admin = getAdminClient();
  if (!admin.client) {
    throw new DomainWorkerCommandError(
      null,
      admin.error ?? "Service client is unavailable.",
    );
  }
  return admin.client as unknown as DomainWorkerRpcClient;
}

export async function claimVerifiedDomain(
  input: {
    attemptId: string;
    observedAt: string | null;
    evidence: Record<string, unknown>;
  },
  client?: DomainWorkerRpcClient,
): Promise<ClaimVerifiedDomainAnswer> {
  const admin = resolveAdmin(client);
  const { data, error } = await admin.rpc("claim_verified_domain", {
    p_attempt_id: input.attemptId,
    p_observed_at: input.observedAt,
    p_evidence: input.evidence,
  });
  if (error) {
    throw new DomainWorkerCommandError(
      typeof error.code === "string" ? error.code : null,
      error.message ?? "Domain claim failed.",
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new DomainWorkerCommandError(null, "Invalid claim answer.");
  }
  return data as ClaimVerifiedDomainAnswer;
}

export async function issueDomainCheckStart(
  client?: DomainWorkerRpcClient,
): Promise<string> {
  const admin = resolveAdmin(client);
  const { data, error } = await admin.rpc("issue_domain_check_start");
  if (error) {
    throw new DomainWorkerCommandError(
      typeof error.code === "string" ? error.code : null,
      error.message ?? "The database did not issue a check start.",
    );
  }
  if (typeof data !== "string" || !isDatabaseTimestamp(data)) {
    throw new DomainWorkerCommandError(null, "Invalid check start answer.");
  }
  return data;
}

const DATABASE_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)(?:(Z)|([+-]\d{2})(?::?(\d{2}))?)$/;

function isDatabaseTimestamp(text: string): boolean {
  const parts = DATABASE_TIMESTAMP.exec(text);
  if (!parts) return false;
  const [, date, time, zulu, hours, minutes] = parts;
  const offset = zulu ? "Z" : `${hours}:${minutes ?? "00"}`;
  return !Number.isNaN(Date.parse(`${date}T${time}${offset}`));
}

export async function recordDomainCheck(
  input: {
    generation: number;
    observedAt: string | null;
    observedByKind: "human" | "operator";
    observedBy: string;
    observedAssignmentId: string | null;
    observations: readonly DomainCheckObservationInput[];
  },
  client?: DomainWorkerRpcClient,
): Promise<RecordDomainCheckAnswer> {
  const admin = resolveAdmin(client);
  const { data, error } = await admin.rpc("record_domain_check", {
    p_generation: input.generation,
    p_observed_at: input.observedAt,
    p_observed_by_kind: input.observedByKind,
    p_observed_by: input.observedBy,
    p_observed_assignment_id: input.observedAssignmentId,
    p_observations: input.observations.map((obs) => ({
      proof_step: obs.proofStep,
      passed: obs.passed,
      evidence: obs.evidence,
    })),
  });
  if (error) {
    throw new DomainWorkerCommandError(
      typeof error.code === "string" ? error.code : null,
      error.message ?? "Domain check write failed.",
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new DomainWorkerCommandError(null, "Invalid check answer.");
  }
  return data as RecordDomainCheckAnswer;
}
