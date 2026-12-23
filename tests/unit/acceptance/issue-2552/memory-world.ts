import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { z } from "zod";

import { staffTenant } from "./harness";
import type {
  Arguments,
  Caller,
  EvidenceRow,
  TrailRow,
  World,
} from "./harness";

const gatesSchema = z.array(
  z.object({ id: z.string(), scope: z.string(), target: z.string() }),
);

const changeSchema = z.object({
  p_tenant_id: z.string(),
  p_target: z.string(),
  p_on: z.boolean(),
  p_expected_revision: z.number(),
  p_gates: gatesSchema,
  p_needs_reversal: z.boolean(),
});

const evidenceSchema = z.object({
  p_tenant_id: z.string().optional(),
  p_target: z.string(),
  p_gate_id: z.string(),
  p_evidence_reference: z.string(),
});

const tenantSchema = z.object({ p_tenant_id: z.string() });
const requestSchema = z.object({ p_dispatch_request_id: z.string() });

const haltSchema = requestSchema.extend({
  p_monitor_id: z.string(),
  p_target: z.string(),
  p_expected_revision: z.number(),
});

const everywhereSchema = z.object({
  p_on: z.boolean(),
  p_expected_revision: z.number(),
});

const REVERSAL = "import_reversal";

const OPERATOR_COMMANDS = new Set([
  "change_imports_switch",
  "record_imports_gate_evidence",
  "record_global_imports_gate_evidence",
  "set_import_reversal_everywhere",
  "imports_switches",
]);

export function memoryWorld(): World {
  const A = randomUUID();
  const B = randomUUID();
  const operatorId = randomUUID();

  const requests = new Map([
    [A, randomUUID()],
    [B, randomUUID()],
  ]);

  const trail: TrailRow[] = [];
  const evidence: EvidenceRow[] = [];

  const latest = (tenant: string | null, target: string) =>
    trail.findLast((row) => row.tenant_id === tenant && row.target === target);

  const isOn = (tenant: string | null, target: string) =>
    latest(tenant, target)?.is_on ?? target === REVERSAL;

  const states = (tenant: string): Json => ({
    tenant_id: tenant,
    switches: [
      ...new Set(
        trail.flatMap((row) => (row.tenant_id === tenant ? [row.target] : [])),
      ),
    ].map((target) => ({
      target,
      is_on: isOn(tenant, target),
      revision: latest(tenant, target)?.revision ?? 0,
      checked_gates: [...(latest(tenant, target)?.checked_gates ?? [])],
    })),
    reversal_everywhere: {
      is_on: isOn(null, REVERSAL),
      revision: latest(null, REVERSAL)?.revision ?? 0,
    },
  });

  const write = (
    tenant: string | null,
    target: string,
    on: boolean,
    expected: number,
    monitorId: string | null,
    gates: z.output<typeof gatesSchema> = [],
    needsReversal = false,
  ): Json => {
    const revision = latest(tenant, target)?.revision ?? 0;
    const was = isOn(tenant, target);

    if (revision !== expected) {
      return { outcome: "stale", revision };
    }

    if (was === on) {
      return { outcome: "unchanged", revision };
    }

    const missing = gates.filter((gate) =>
      gate.scope === "switch"
        ? !isOn(tenant, gate.target)
        : !evidence.some(
            (row) =>
              row.tenant_id === (gate.scope === "global" ? null : tenant) &&
              row.target === gate.target &&
              row.gate_id === gate.id,
          ),
    );

    const reversalOff =
      on && needsReversal && !(isOn(tenant, REVERSAL) && isOn(null, REVERSAL));

    if (missing.length > 0 || reversalOff) {
      return {
        outcome: "refused",
        revision,
        missing: missing.map((gate) => gate.id),
        reversal_off: reversalOff,
      };
    }

    trail.push({
      tenant_id: tenant,
      target,
      revision: revision + 1,
      was_on: was,
      is_on: on,
      operator_id: monitorId === null ? operatorId : null,
      monitor_id: monitorId,
      checked_gates: on ? gates.map((gate) => gate.id) : [],
    });

    return { outcome: "changed", revision: revision + 1 };
  };

  const tenantOf = (request: string) =>
    [...requests].find(([, id]) => id === request)?.[0];

  const runOperator = (name: string, args: Arguments): Json => {
    switch (name) {
      case "change_imports_switch": {
        const input = changeSchema.parse(args);

        return write(
          input.p_tenant_id,
          input.p_target,
          input.p_on,
          input.p_expected_revision,
          null,
          input.p_gates,
          input.p_needs_reversal,
        );
      }

      case "set_import_reversal_everywhere": {
        const input = everywhereSchema.parse(args);

        return write(
          null,
          REVERSAL,
          input.p_on,
          input.p_expected_revision,
          null,
        );
      }

      case "imports_switches": {
        return states(tenantSchema.parse(args).p_tenant_id);
      }

      default: {
        const input = evidenceSchema.parse(args);
        evidence.push({
          tenant_id: input.p_tenant_id ?? null,
          target: input.p_target,
          gate_id: input.p_gate_id,
          evidence_reference: input.p_evidence_reference,
          operator_id: operatorId,
        });

        return { outcome: "recorded", evidence_id: randomUUID() };
      }
    }
  };

  const runService = (name: string, args: Arguments): Json => {
    const tenant = tenantOf(requestSchema.parse(args).p_dispatch_request_id);

    if (tenant === undefined) {
      return { outcome: "unknown_anchor" };
    }

    if (name === "read_job_imports_switches") {
      return states(tenant);
    }

    const input = haltSchema.parse(args);

    return write(
      tenant,
      input.p_target,
      false,
      input.p_expected_revision,
      input.p_monitor_id,
    );
  };

  const allowed = (caller: Caller, name: string, args: Arguments) => {
    if (OPERATOR_COMMANDS.has(name)) {
      return caller === "operator";
    }

    if (name === "read_imports_switches") {
      return staffTenant(caller) === tenantSchema.parse(args).p_tenant_id;
    }

    return caller === "service";
  };

  return {
    A,
    B,
    operatorId,
    requests,
    trail: async () => await Promise.resolve([...trail]),
    evidence: async () => await Promise.resolve([...evidence]),
    backend: async (caller, name, args) => {
      await Promise.resolve();

      if (!allowed(caller, name, args)) {
        return { code: "42501" };
      }

      if (OPERATOR_COMMANDS.has(name)) {
        const tenant = args.p_tenant_id;

        if (tenant !== undefined && tenant !== A && tenant !== B) {
          return { code: "P0002" };
        }

        return { data: runOperator(name, args) };
      }

      return {
        data:
          name === "read_imports_switches"
            ? states(tenantSchema.parse(args).p_tenant_id)
            : runService(name, args),
      };
    },
  };
}
