import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import {
  ACTIVATION_REGISTRY,
  IMPORT_REVERSAL,
  findGate,
} from "./activation-registry";
import type {
  ActivationRegistry,
  Gate,
  TargetRule,
} from "./activation-registry";
import type { OutcomeCode } from "./outcome-codes";
import { familiesWithoutWay } from "./reversal-families";
import {
  jobSwitchReader,
  parseSwitchStates,
  readSwitchStates,
} from "./switch-state";
import type { SwitchStates } from "./switch-state";

export type RecurringGiving = "yes" | "no" | "unknown";

export interface ActivationPorts {
  readonly registry: ActivationRegistry;
  readonly recurringGiving: (tenantId: string) => Promise<RecurringGiving>;
}

export const ACTIVATION_PORTS: ActivationPorts = {
  registry: ACTIVATION_REGISTRY,
  recurringGiving: async () => await Promise.resolve("unknown"),
};

export type ActivationActor =
  | { readonly kind: "operator"; readonly client: RpcClient }
  | {
      readonly kind: "monitor";
      readonly monitorId: string;
      readonly dispatchRequestId: string;
      readonly client: RpcClient;
    };

export interface SwitchChange {
  readonly tenantId: string;
  readonly target: string;
  readonly on: boolean;
  readonly expectedRevision: number;
}

export interface Refused {
  readonly outcome: "refused";
  readonly code: OutcomeCode;
  readonly missing: readonly string[];
}

export type ChangeResult =
  | { readonly outcome: "changed" | "unchanged"; readonly revision: number }
  | Refused;

export type EvidenceResult =
  | { readonly outcome: "recorded"; readonly evidenceId: string }
  | Refused;

export type OperatorRead =
  | { readonly outcome: "read"; readonly states: SwitchStates }
  | Refused;

const answerSchema = z.discriminatedUnion("outcome", [
  z.looseObject({ outcome: z.literal("changed"), revision: z.int() }),
  z.looseObject({ outcome: z.literal("unchanged"), revision: z.int() }),
  z.looseObject({ outcome: z.literal("stale") }),
  z.looseObject({
    outcome: z.literal("refused"),
    missing: z.array(z.string()),
  }),
]);

const recordedSchema = z.looseObject({
  outcome: z.literal("recorded"),
  evidence_id: z.guid(),
});

interface Reply {
  readonly data: Json | null;
  readonly error: { readonly code: string } | null;
}

const refuse = (
  code: OutcomeCode,
  missing: readonly string[] = [],
): Refused => ({ outcome: "refused", code, missing });

const UNKNOWN_ORGANIZATION = "P0002";

function failureCode(code: string, actor: ActivationActor): OutcomeCode {
  if (code === "42501" || code.startsWith("PGRST3")) {
    return actor.kind === "operator" ? "operator_needed" : "monitor_refused";
  }

  if (code === UNKNOWN_ORGANIZATION) {
    return "organization_unknown";
  }

  return /^2[23]/.test(code) ? "request_refused" : "temporarily_unavailable";
}

async function changed(
  actor: ActivationActor,
  reply: PromiseLike<Reply>,
): Promise<ChangeResult> {
  const { data, error } = await reply;

  if (error !== null) {
    return refuse(failureCode(error.code, actor));
  }

  const answer = answerSchema.safeParse(data).data;

  if (answer === undefined) {
    return refuse("unexpected_failure");
  }

  if (answer.outcome === "stale") {
    return refuse("changed_elsewhere");
  }

  if (answer.outcome === "refused") {
    return answer.missing.length > 0
      ? refuse("gates_missing", answer.missing)
      : refuse("import_reversal_needed");
  }

  return { outcome: answer.outcome, revision: answer.revision };
}

async function gatesOf(
  rule: TargetRule,
  tenantId: string,
  ports: ActivationPorts,
): Promise<readonly Gate[]> {
  if (rule.recurringGates.length === 0) {
    return rule.gates;
  }

  const recurring = await ports
    .recurringGiving(tenantId)
    .catch(() => "unknown" as const);

  return recurring === "no"
    ? rule.gates
    : [...rule.gates, ...rule.recurringGates];
}

async function haltByMonitor(
  actor: Extract<ActivationActor, { kind: "monitor" }>,
  change: SwitchChange,
  { registry }: ActivationPorts,
): Promise<ChangeResult> {
  const rule = registry.targets.get(change.target);

  if (
    !registry.monitors.has(actor.monitorId) ||
    change.on ||
    rule?.needsImportReversal !== true
  ) {
    return refuse("monitor_refused");
  }

  const states = await readSwitchStates(
    jobSwitchReader(actor.client, actor.dispatchRequestId),
    change.tenantId,
  );

  if (states === undefined) {
    return refuse("switch_unreadable");
  }

  return await changed(
    actor,
    actor.client.rpc(
      "halt_imports_kind",
      rpcArgs("halt_imports_kind", {
        p_dispatch_request_id: actor.dispatchRequestId,
        p_monitor_id: actor.monitorId,
        p_target: change.target,
        p_expected_revision: change.expectedRevision,
      }),
    ),
  );
}

export async function changeSwitch(
  actor: ActivationActor,
  change: SwitchChange,
  ports: ActivationPorts = ACTIVATION_PORTS,
): Promise<ChangeResult> {
  if (actor.kind === "monitor") {
    return await haltByMonitor(actor, change, ports);
  }

  const rule = ports.registry.targets.get(change.target);

  if (rule === undefined && change.target !== IMPORT_REVERSAL) {
    return refuse("switch_unknown");
  }

  if (rule !== undefined && change.on) {
    const missing = await familiesWithoutWay(
      ports.registry.families,
      { tenantId: change.tenantId },
      rule.families,
    );

    if (missing.length > 0) {
      return refuse("correction_path_missing", missing);
    }
  }

  const gates =
    rule !== undefined && change.on
      ? await gatesOf(rule, change.tenantId, ports)
      : [];

  return await changed(
    actor,
    actor.client.rpc(
      "change_imports_switch",
      rpcArgs("change_imports_switch", {
        p_tenant_id: change.tenantId,
        p_target: change.target,
        p_on: change.on,
        p_expected_revision: change.expectedRevision,
        p_gates: gates.map(({ id, scope, target }) => ({ id, scope, target })),
        p_needs_reversal: rule?.needsImportReversal ?? false,
      }),
    ),
  );
}

export async function setImportReversalEverywhere(
  actor: ActivationActor,
  change: { readonly on: boolean; readonly expectedRevision: number },
): Promise<ChangeResult> {
  if (actor.kind === "monitor") {
    return refuse("monitor_refused");
  }

  return await changed(
    actor,
    actor.client.rpc(
      "set_import_reversal_everywhere",
      rpcArgs("set_import_reversal_everywhere", {
        p_on: change.on,
        p_expected_revision: change.expectedRevision,
      }),
    ),
  );
}

export async function recordGateEvidence(
  actor: ActivationActor,
  evidence: {
    readonly target: string;
    readonly gateId: string;
    readonly reference: string;
    readonly tenantId?: string;
  },
  { registry }: ActivationPorts = ACTIVATION_PORTS,
): Promise<EvidenceResult> {
  if (actor.kind === "monitor") {
    return refuse("monitor_refused");
  }

  const gate = findGate(registry, evidence.target, evidence.gateId);

  if (
    gate === undefined ||
    (gate.scope === "global") !== (evidence.tenantId === undefined)
  ) {
    return refuse("request_refused");
  }

  const entry = {
    p_target: gate.target,
    p_gate_id: gate.id,
    p_evidence_reference: evidence.reference,
  };

  const { data, error }: Reply =
    evidence.tenantId === undefined
      ? await actor.client.rpc(
          "record_global_imports_gate_evidence",
          rpcArgs("record_global_imports_gate_evidence", entry),
        )
      : await actor.client.rpc(
          "record_imports_gate_evidence",
          rpcArgs("record_imports_gate_evidence", {
            ...entry,
            p_tenant_id: evidence.tenantId,
          }),
        );

  if (error !== null) {
    return refuse(failureCode(error.code, actor));
  }

  const recorded = recordedSchema.safeParse(data).data;

  return recorded === undefined
    ? refuse("unexpected_failure")
    : { outcome: "recorded", evidenceId: recorded.evidence_id };
}

export async function readSwitchesAsOperator(
  client: RpcClient,
  tenantId: string,
): Promise<OperatorRead> {
  let code: OutcomeCode = "switch_unreadable";

  const states = await readSwitchStates(async () => {
    const reply = await client.rpc(
      "imports_switches",
      rpcArgs("imports_switches", { p_tenant_id: tenantId }),
    );

    if (reply.error?.code === UNKNOWN_ORGANIZATION) {
      code = "organization_unknown";
    }

    return parseSwitchStates(reply);
  }, tenantId);

  return states === undefined ? refuse(code) : { outcome: "read", states };
}
