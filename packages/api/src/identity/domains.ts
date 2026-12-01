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

export interface RecordDomainProofAnswer {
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

export async function recordDomainProof(
  input: {
    generation: number;
    proofStep: "routing" | "https" | "sign_in_ready";
    observedAt: string | null;
    observedByKind: "human" | "operator";
    observedBy: string;
    observedAssignmentId: string | null;
    evidence: Record<string, unknown>;
  },
  client?: DomainWorkerRpcClient,
): Promise<RecordDomainProofAnswer> {
  const admin = resolveAdmin(client);
  const { data, error } = await admin.rpc("record_domain_proof", {
    p_generation: input.generation,
    p_proof_step: input.proofStep,
    p_observed_at: input.observedAt,
    p_observed_by_kind: input.observedByKind,
    p_observed_by: input.observedBy,
    p_observed_assignment_id: input.observedAssignmentId,
    p_evidence: input.evidence,
  });
  if (error) {
    throw new DomainWorkerCommandError(
      typeof error.code === "string" ? error.code : null,
      error.message ?? "Domain proof write failed.",
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new DomainWorkerCommandError(null, "Invalid proof answer.");
  }
  return data as RecordDomainProofAnswer;
}
