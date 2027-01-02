import { randomUUID } from "node:crypto";

import type { Database, Json } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  ACTIVATION_PORTS,
  changeSwitch,
  recordGateEvidence,
} from "../../../../packages/api/src/admin/imports-migration/activation-operations";
import type {
  ActivationActor,
  ActivationPorts,
} from "../../../../packages/api/src/admin/imports-migration/activation-operations";
import type { Gate } from "../../../../packages/api/src/admin/imports-migration/activation-registry";
import { createRegistry } from "../../../../packages/api/src/admin/imports-migration/activation-registry";
import {
  jobSwitchReader,
  staffSwitchReader,
} from "../../../../packages/api/src/admin/imports-migration/switch-state";
import type { SwitchReader } from "../../../../packages/api/src/admin/imports-migration/switch-state";
import { WORKING_ROUTES } from "../issue-2589/owners";

export const MONITOR = "M-Q18-1";
export const NIL_UUID = "00000000-0000-0000-0000-000000000000";
export const SELF_IMPORT = "missionary_self_import";

export const REGISTRY = createRegistry({
  laterKinds: [
    {
      kind: SELF_IMPORT,
      families: [],
      gates: [
        { id: "phase_29_scanner", source: "Decision 43", scope: "global" },
        { id: "d17_qualification", source: "Decision 45", scope: "ministry" },
      ],
    },
  ],
  monitors: [MONITOR],
  families: WORKING_ROUTES,
});

export const PORTS: ActivationPorts = {
  ...ACTIVATION_PORTS,
  registry: REGISTRY,
};

export const WITHOUT_RECURRING: ActivationPorts = {
  registry: REGISTRY,
  recurringGiving: async () => await Promise.resolve("no"),
};

const callerSchema = z.union([
  z.enum(["operator", "nobody", "service"]),
  z.object({ staffOf: z.string() }),
]);

export type Caller = z.output<typeof callerSchema>;

export const staffTenant = (caller: Caller) =>
  z.object({ staffOf: z.string() }).safeParse(caller).data?.staffOf;

export type Arguments = Readonly<Record<string, Json>>;

export type Backend = (
  caller: Caller,
  name: string,
  args: Arguments,
) => Promise<{ data: Json } | { code: string }>;

const argumentsSchema = z.record(z.string(), z.json());

export async function answerRpc(
  backend: Backend,
  caller: Caller,
  request: Request,
): Promise<Response> {
  const answer = await backend(
    caller,
    new URL(request.url).pathname.split("/").at(-1) ?? "",
    argumentsSchema.parse(await request.json()),
  );

  return "code" in answer
    ? Response.json(
        { code: answer.code, message: "", details: null, hint: null },
        { status: 400 },
      )
    : Response.json(answer.data);
}

export function clientOf(backend: Backend, caller: Caller) {
  return createClient<Database>("http://127.0.0.1:54321", "test-anon-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) =>
        await answerRpc(backend, caller, new Request(input, init)),
    },
  });
}

export interface TrailRow {
  readonly tenant_id: string | null;
  readonly target: string;
  readonly revision: number;
  readonly was_on: boolean;
  readonly is_on: boolean;
  readonly operator_id: string | null;
  readonly monitor_id: string | null;
  readonly checked_gates: readonly string[];
}

export interface EvidenceRow {
  readonly tenant_id: string | null;
  readonly target: string;
  readonly gate_id: string;
  readonly evidence_reference: string;
  readonly operator_id: string;
}

export interface World {
  readonly A: string;
  readonly B: string;
  readonly operatorId: string;
  readonly backend: Backend;
  readonly requests: ReadonlyMap<string, string>;
  readonly trail: () => Promise<readonly TrailRow[]>;
  readonly evidence: () => Promise<readonly EvidenceRow[]>;
}

export const operator = ({ backend }: World): ActivationActor => ({
  kind: "operator",
  client: clientOf(backend, "operator"),
});

export const actorAs = (
  { backend }: World,
  caller: Caller,
): ActivationActor => ({ kind: "operator", client: clientOf(backend, caller) });

export const requestOf = ({ requests }: World, tenantId: string) =>
  requests.get(tenantId) ?? randomUUID();

export const monitor = (
  world: World,
  tenantId: string,
  monitorId: string = MONITOR,
): ActivationActor => ({
  kind: "monitor",
  monitorId,
  dispatchRequestId: requestOf(world, tenantId),
  client: clientOf(world.backend, "service"),
});

export const staff = ({ backend }: World, tenantId: string): SwitchReader =>
  staffSwitchReader(clientOf(backend, { staffOf: tenantId }));

export const job = (world: World, tenantId: string): SwitchReader =>
  jobSwitchReader(
    clientOf(world.backend, "service"),
    requestOf(world, tenantId),
  );

export function gatesOfTarget(target: string, recurring = true) {
  const rule = REGISTRY.targets.get(target);

  if (rule === undefined) {
    throw new TypeError(`No target ${target}`);
  }

  return recurring ? [...rule.gates, ...rule.recurringGates] : rule.gates;
}

export async function revisionOf(
  world: World,
  tenantId: string,
  target: string,
): Promise<number> {
  const rows = await world.trail();

  return Math.max(
    0,
    ...rows
      .filter((row) => row.tenant_id === tenantId && row.target === target)
      .map((row) => row.revision),
  );
}

export async function change(
  world: World,
  tenantId: string,
  target: string,
  on: boolean,
  {
    actor = operator(world),
    ports = PORTS,
  }: { actor?: ActivationActor; ports?: ActivationPorts } = {},
) {
  return await changeSwitch(
    actor,
    {
      tenantId,
      target,
      on,
      expectedRevision: await revisionOf(world, tenantId, target),
    },
    ports,
  );
}

export async function recordEvidence(
  world: World,
  tenantId: string,
  { id, scope, target }: Pick<Gate, "id" | "scope" | "target">,
): Promise<void> {
  const evidence = {
    target,
    gateId: id,
    reference: `docs/evidence/${target}/${id}.md`,
  };

  const result = await recordGateEvidence(
    operator(world),
    scope === "ministry" ? { ...evidence, tenantId } : evidence,
    PORTS,
  );

  if (result.outcome !== "recorded") {
    throw new Error(`${id}: ${result.code}`);
  }
}

export async function switchOn(
  world: World,
  tenantId: string,
  target: string,
): Promise<void> {
  const rows = await world.trail();

  const latest = rows.findLast(
    (row) => row.tenant_id === tenantId && row.target === target,
  );

  if (latest?.is_on === true) {
    return;
  }

  for (const gate of gatesOfTarget(target)) {
    await (gate.scope === "switch"
      ? switchOn(world, tenantId, gate.target)
      : recordEvidence(world, tenantId, gate));
  }

  const result = await change(world, tenantId, target, true);

  if (result.outcome !== "changed") {
    throw new Error(`${target}: ${JSON.stringify(result)}`);
  }
}

export async function satisfy(
  world: World,
  tenantId: string,
  gate: Gate,
): Promise<void> {
  await (gate.scope === "switch"
    ? switchOn(world, tenantId, gate.target)
    : recordEvidence(world, tenantId, gate));
}

export async function satisfyAll(
  world: World,
  tenantId: string,
  target: string,
  except: readonly string[] = [],
): Promise<void> {
  for (const gate of gatesOfTarget(target)) {
    if (!except.includes(gate.id)) {
      await satisfy(world, tenantId, gate);
    }
  }
}
