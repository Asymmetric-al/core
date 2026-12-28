import {
  createEveAuditStore,
  createServiceEveAuditIdentity,
  createSessionEveAuditStore,
  traceEveAuditEvent,
} from "../audit";
import { loadEveGovernanceSnapshot } from "../governance";
import {
  evaluateEveSandboxNetwork,
  evaluateEveSandboxWrite,
  fingerprintEveSandboxCommand,
} from "./guardrails";

import type {
  EveSandboxNetworkDecision,
  EveSandboxWriteDecision,
} from "./guardrails";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { EveAuditResult } from "../audit/types";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export interface EveSandboxClientContext {
  sessionClient?: RequestSessionClient;
  tenantId?: string;
  supabaseAdmin?: AdminSupabaseClient;
  workerMode?: boolean;
}

export async function resolveEveSandboxNetworkDecision(
  client?: EveSandboxClientContext,
): Promise<EveSandboxNetworkDecision> {
  if (!client?.sessionClient && !client?.supabaseAdmin) {
    return evaluateEveSandboxNetwork(null);
  }

  try {
    const snapshot = await loadEveGovernanceSnapshot({
      sessionClient: client.sessionClient,
      tenantId: client.tenantId,
      supabaseAdmin: client.supabaseAdmin,
      workerMode: client.workerMode,
    });

    return evaluateEveSandboxNetwork(snapshot);
  } catch {
    return evaluateEveSandboxNetwork(null);
  }
}

export async function resolveEveSandboxWriteDecision(
  client?: EveSandboxClientContext,
): Promise<EveSandboxWriteDecision> {
  if (!client?.sessionClient && !client?.supabaseAdmin) {
    return evaluateEveSandboxWrite(null);
  }

  try {
    const snapshot = await loadEveGovernanceSnapshot({
      sessionClient: client.sessionClient,
      tenantId: client.tenantId,
      supabaseAdmin: client.supabaseAdmin,
      workerMode: client.workerMode,
    });

    return evaluateEveSandboxWrite(snapshot);
  } catch {
    return evaluateEveSandboxWrite(null);
  }
}

function resolveAuditStore(input: EveSandboxClientContext) {
  if (input.sessionClient && input.tenantId) {
    return createSessionEveAuditStore(input.sessionClient, input.tenantId);
  }

  if (input.supabaseAdmin) {
    return createEveAuditStore(input.supabaseAdmin);
  }

  return null;
}

export async function recordEveSandboxAction(
  input: EveSandboxClientContext & {
    action: "command" | "network_policy" | "write_file";
    command?: string;
    /**
     * The decision that actually gated this action. Callers that already
     * resolved one must pass it so the audit record and the enforcement come
     * from a single governance snapshot; re-resolving here can attribute a
     * different snapshot, or an unrelated network rationale, to the record.
     */
    decision?: EveSandboxNetworkDecision | EveSandboxWriteDecision;
    findings?: string[];
    result: EveAuditResult;
    actionId: string;
    sessionId: string;
    target?: string;
  },
): Promise<boolean> {
  const store = resolveAuditStore(input);

  if (!store) {
    return false;
  }

  const decision =
    input.decision ?? (await resolveEveSandboxNetworkDecision(input));

  const commandFingerprint = input.command
    ? fingerprintEveSandboxCommand(input.command)
    : undefined;

  try {
    await traceEveAuditEvent({
      store,
      event: {
        action: `sandbox.${input.action}`,
        change: {
          commandFingerprint,
          findings: input.findings ?? [],
        },
        decision: {
          rationale: decision.reason,
          risk: "sandbox engineering with writable checkout and network egress",
          reversalOrFollowUp:
            "Pause the run and enable the sandbox networking kill switch.",
        },
        evidence: {
          actionId: input.actionId,
          commandFingerprint,
          sessionId: input.sessionId,
        },
        identity: createServiceEveAuditIdentity({
          initiatorId: input.sessionId,
          initiatorType: "system",
          serviceId: "eve-sandbox-worker",
          tenantId: input.tenantId,
        }),
        policy: {
          governanceStateVersion: decision.governanceStateVersion,
          id: "eve-sandbox-governance-v1",
          status: decision.allowed ? "ready" : decision.reason,
        },
        result: input.result,
        target: input.target,
        toolName: input.action === "write_file" ? "write_file" : "bash",
      },
    });

    return true;
  } catch {
    return false;
  }
}
