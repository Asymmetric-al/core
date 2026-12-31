import type { Json, RpcClient } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { ACTIVATION_REGISTRY, IMPORT_REVERSAL } from "./activation-registry";
import type { ActivationRegistry } from "./activation-registry";
import type { OutcomeCode } from "./outcome-codes";
import { familiesWithoutWay } from "./reversal-families";

const stateSchema = z.looseObject({
  is_on: z.boolean(),
  revision: z.int().nonnegative(),
});

const statesSchema = z.looseObject({
  tenant_id: z.guid(),
  switches: z.array(
    stateSchema.extend({
      target: z.string(),
      checked_gates: z.array(z.string()),
    }),
  ),
  reversal_everywhere: stateSchema,
});

export type SwitchStates = z.output<typeof statesSchema>;

export type SwitchPause = (tenantId: string) => Promise<boolean>;

export const NO_SWITCH_PAUSE: SwitchPause = async () =>
  await Promise.resolve(false);

export type SwitchReader = (
  tenantId: string,
) => Promise<SwitchStates | undefined>;

export type SwitchAnswer =
  | { readonly on: true }
  | { readonly on: false; readonly code: OutcomeCode };

export type KindAnswer =
  | { readonly on: true; readonly checkedGates: readonly string[] }
  | { readonly on: false; readonly code: OutcomeCode };

export function parseSwitchStates({
  data,
  error,
}: {
  readonly data: Json | null;
  readonly error: { readonly code: string } | null;
}): SwitchStates | undefined {
  return error === null ? statesSchema.safeParse(data).data : undefined;
}

export const staffSwitchReader =
  (client: RpcClient): SwitchReader =>
  async (tenantId) =>
    parseSwitchStates(
      await client.rpc(
        "read_imports_switches",
        rpcArgs("read_imports_switches", { p_tenant_id: tenantId }),
      ),
    );

export const jobSwitchReader =
  (client: RpcClient, dispatchRequestId: string): SwitchReader =>
  async () =>
    parseSwitchStates(
      await client.rpc(
        "read_job_imports_switches",
        rpcArgs("read_job_imports_switches", {
          p_dispatch_request_id: dispatchRequestId,
        }),
      ),
    );

export async function readSwitchStates(
  read: SwitchReader,
  tenantId: string,
): Promise<SwitchStates | undefined> {
  try {
    const states = await read(tenantId);

    return states?.tenant_id === tenantId ? states : undefined;
  } catch {
    return undefined;
  }
}

const off = (code: OutcomeCode) => ({ on: false, code }) as const;

const PASSING: ReadonlySet<OutcomeCode> = new Set([
  "switch_unreadable",
  "correction_path_missing",
]);

export const isPassing = ({ code }: { readonly code: OutcomeCode }) =>
  PASSING.has(code);

export async function checkTarget(
  read: SwitchReader,
  tenantId: string,
  target: string,
  registry: ActivationRegistry = ACTIVATION_REGISTRY,
): Promise<KindAnswer> {
  const rule = registry.targets.get(target);

  if (rule === undefined) {
    return off("switch_unknown");
  }

  const states = await readSwitchStates(read, tenantId);

  if (states === undefined) {
    return off("switch_unreadable");
  }

  const recorded = states.switches.find((entry) => entry.target === target);

  if (recorded?.is_on !== true) {
    return off("not_switched_on");
  }

  const missing = await familiesWithoutWay(
    registry.families,
    { tenantId },
    rule.families,
  );

  return missing.length === 0
    ? { on: true, checkedGates: recorded.checked_gates }
    : off("correction_path_missing");
}

export async function checkAnyDataToolsKind(
  read: SwitchReader,
  tenantId: string,
  registry: ActivationRegistry = ACTIVATION_REGISTRY,
): Promise<SwitchAnswer> {
  const states = await readSwitchStates(read, tenantId);

  if (states === undefined) {
    return off("switch_unreadable");
  }

  return states.switches.some(
    (entry) =>
      entry.is_on && registry.targets.get(entry.target)?.dataTools === true,
  )
    ? { on: true }
    : off("not_switched_on");
}

export async function checkImportReversal(
  read: SwitchReader,
  tenantId: string,
): Promise<SwitchAnswer> {
  const states = await readSwitchStates(read, tenantId);

  if (states === undefined) {
    return off("switch_unreadable");
  }

  const own = states.switches.find((entry) => entry.target === IMPORT_REVERSAL);

  return states.reversal_everywhere.is_on && own?.is_on !== false
    ? { on: true }
    : off("import_reversal_off");
}
