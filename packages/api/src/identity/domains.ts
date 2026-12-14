import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs, toJson } from "@asym/database/types";
import { z } from "zod";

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

const recordAnswerSchema = z.union([
  z.object({
    recorded: z.literal(true),
    tenant_id: z.string(),
    domain: z.record(z.string(), z.unknown()),
  }),
  z.looseObject({ recorded: z.literal(false) }),
]);

export type RecordDomainCheckAnswer = z.infer<typeof recordAnswerSchema>;

function requireDomainAdminClient(): AdminSupabaseClient {
  const admin = getAdminClient();

  if (!admin.client) {
    throw new DomainWorkerCommandError(
      null,
      admin.error ?? "Service client is unavailable.",
    );
  }

  return admin.client;
}

export async function claimVerifiedDomain(
  input: {
    attemptId: string;
    observedAt: string | null;
    evidence: Record<string, unknown>;
  },
  client?: DomainWorkerRpcClient,
): Promise<ClaimVerifiedDomainAnswer> {
  const { data, error } = await (client
    ? client.rpc("claim_verified_domain", {
        p_attempt_id: input.attemptId,
        p_observed_at: input.observedAt,
        p_evidence: input.evidence,
      })
    : requireDomainAdminClient().rpc(
        "claim_verified_domain",
        rpcArgs("claim_verified_domain", {
          p_attempt_id: input.attemptId,
          p_observed_at: input.observedAt,
          p_evidence: toJson(input.evidence),
        }),
      ));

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
  const { data, error } = await (client
    ? client.rpc("issue_domain_check_start")
    : requireDomainAdminClient().rpc("issue_domain_check_start"));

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
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2})(?::?(\d{2}))?)$/;

const DATABASE_OFFSET_HOURS_MAX = 15;

function isDatabaseTimestamp(text: string): boolean {
  const parts = DATABASE_TIMESTAMP.exec(text);

  if (!parts) {
    return false;
  }

  const [
    year = 0,
    month = 0,
    day = 0,
    hour = 0,
    minute = 0,
    second = 0,
    offsetHours = 0,
    offsetMinutes = 0,
  ] = parts.slice(1).map((part) => Number(part ?? 0));

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);

  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetHours <= DATABASE_OFFSET_HOURS_MAX &&
    offsetMinutes <= 59
  );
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
  const observations = input.observations.map((obs) => ({
    proof_step: obs.proofStep,
    passed: obs.passed,
    evidence: obs.evidence,
  }));

  const { data, error } = await (client
    ? client.rpc("record_domain_check", {
        p_generation: input.generation,
        p_observed_at: input.observedAt,
        p_observed_by_kind: input.observedByKind,
        p_observed_by: input.observedBy,
        p_observed_assignment_id: input.observedAssignmentId,
        p_observations: observations,
      })
    : requireDomainAdminClient().rpc(
        "record_domain_check",
        rpcArgs("record_domain_check", {
          p_generation: input.generation,
          p_observed_at: input.observedAt,
          p_observed_by_kind: input.observedByKind,
          p_observed_by: input.observedBy,
          p_observed_assignment_id: input.observedAssignmentId,
          p_observations: toJson(observations),
        }),
      ));

  if (error) {
    throw new DomainWorkerCommandError(
      typeof error.code === "string" ? error.code : null,
      error.message ?? "Domain check write failed.",
    );
  }

  const answer = recordAnswerSchema.safeParse(data);

  if (!answer.success) {
    throw new DomainWorkerCommandError(null, "Invalid check answer.");
  }

  return answer.data;
}
