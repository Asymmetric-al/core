import type { Json } from "@asym/database/types";
import { isUsableId } from "@asym/lib/import/cells";
import { z } from "zod";

import {
  BINDING_ROLES,
  KIND_OF_ROLE,
  refuse,
  targetSchema,
} from "./source-binding-ports";
import type {
  BindingRole,
  BindingTarget,
  NamespaceReader,
  OwnerPorts,
  Refused,
  SourceNamespace,
  SourceRecord,
  SourceRecordBinding,
  UntargetedBinding,
} from "./source-binding-ports";

export interface SourceBindingPorts {
  readonly namespaces: NamespaceReader;
  readonly owners: OwnerPorts | undefined;
}

export const LIVE_OWNERS: OwnerPorts | undefined = undefined;

export interface ViewerContext {
  readonly tenantId: string;
  readonly actorId: string;
}

export interface RunContext extends ViewerContext {
  readonly runId: string;
}

const sourceFields = {
  namespaceId: z.guid(),
  recordFamily: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/),
  sourceId: z.string().refine(isUsableId),
};

const lookupSchema = z.strictObject(sourceFields);

const untargetedSchema = z.strictObject({
  ...sourceFields,
  bindingRole: z.enum(BINDING_ROLES),
});

const bindingSchema = untargetedSchema
  .extend({ target: targetSchema })
  .refine(
    ({ bindingRole, target }) => KIND_OF_ROLE[bindingRole] === target.kind,
  );

export type RecordResult =
  | {
      readonly outcome: "recorded" | "existing";
      readonly binding: SourceRecordBinding;
    }
  | { readonly outcome: "erased" }
  | Refused;

export type PrepareResult =
  | { readonly outcome: "prepared"; readonly binding: UntargetedBinding }
  | Refused;

export type LookupResult =
  | {
      readonly outcome: "bound";
      readonly targets: readonly {
        readonly bindingRole: BindingRole;
        readonly target: BindingTarget;
      }[];
    }
  | { readonly outcome: "unbound" | "erased" }
  | Refused;

export type MoneyResult =
  | { readonly outcome: "found"; readonly giftId: string }
  | { readonly outcome: "unknown" }
  | Refused;

export interface ProvenanceEntry {
  readonly namespace: Omit<SourceNamespace, "tenantId">;
  readonly recordFamily: string;
  readonly sourceId: string;
  readonly bindingRole: BindingRole;
  readonly runId: string;
}

export type ProvenanceResult =
  | {
      readonly outcome: "found";
      readonly bindings: readonly ProvenanceEntry[];
    }
  | Refused;

const sameTarget = (left: BindingTarget, right: BindingTarget) =>
  left.kind === right.kind && left.id === right.id;

const sameNamespace = (left: SourceNamespace, right: SourceNamespace) =>
  left.tenantId === right.tenantId &&
  left.environment === right.environment &&
  left.sourceSystem === right.sourceSystem &&
  left.installation === right.installation &&
  left.mode === right.mode;

async function openSource<T extends z.output<typeof lookupSchema>>(
  ports: SourceBindingPorts,
  tenantId: string,
  schema: z.ZodType<T>,
  request: Json,
) {
  if (ports.owners === undefined) {
    return refuse("no_real_carrier");
  }

  const parsed = schema.safeParse(request);

  if (!parsed.success) {
    return refuse("request_refused");
  }

  const { namespaceId, recordFamily, sourceId } = parsed.data;
  const answer = await ports.namespaces(tenantId, namespaceId);

  if (answer.outcome === "refused") {
    return answer;
  }

  if (answer.namespace.tenantId !== tenantId) {
    return refuse("unexpected_failure");
  }

  const source: SourceRecord = {
    namespace: answer.namespace,
    recordFamily,
    sourceId,
  };

  return {
    outcome: "open",
    owners: ports.owners,
    request: parsed.data,
    source,
  } as const;
}

export async function recordSourceBinding(
  ports: SourceBindingPorts,
  { tenantId, actorId, runId }: RunContext,
  request: Json,
): Promise<RecordResult> {
  const opened = await openSource(ports, tenantId, bindingSchema, request);

  if (opened.outcome === "refused") {
    return opened;
  }

  const { owners, source } = opened;
  const { bindingRole, target } = opened.request;

  const answer = await owners.bindingCommand.record({
    ...source,
    bindingRole,
    target,
    actorId,
    runId,
  });

  if (answer.outcome !== "different_target") {
    return answer;
  }

  const [remembered, asked] = await Promise.all([
    owners.survivors.survivorOf(tenantId, answer.binding.target),
    owners.survivors.survivorOf(tenantId, target),
  ]);

  return sameTarget(remembered, asked)
    ? { outcome: "existing", binding: answer.binding }
    : refuse("binding_target_conflict");
}

export async function prepareSourceBinding(
  ports: SourceBindingPorts,
  { tenantId, actorId, runId }: RunContext,
  request: Json,
): Promise<PrepareResult> {
  const opened = await openSource(ports, tenantId, untargetedSchema, request);

  if (opened.outcome === "refused") {
    return opened;
  }

  const { bindingRole } = opened.request;

  return {
    outcome: "prepared",
    binding: { ...opened.source, bindingRole, actorId, runId },
  };
}

export async function lookUpSource(
  ports: SourceBindingPorts,
  { tenantId }: ViewerContext,
  request: Json,
): Promise<LookupResult> {
  const opened = await openSource(ports, tenantId, lookupSchema, request);

  if (opened.outcome === "refused") {
    return opened;
  }

  const { owners, source } = opened;

  if (await owners.tombstones.isErased(source)) {
    return { outcome: "erased" };
  }

  const bindings = await owners.bindingLookup.bySource(source);

  if (bindings.length === 0) {
    return { outcome: "unbound" };
  }

  return {
    outcome: "bound",
    targets: await Promise.all(
      bindings.map(async ({ bindingRole, target }) => ({
        bindingRole,
        target: await owners.survivors.survivorOf(tenantId, target),
      })),
    ),
  };
}

const boundAmongSchema = lookupSchema.omit({ sourceId: true }).extend({
  personIds: z.array(z.guid()),
});

export type BoundPeopleResult =
  | { readonly outcome: "found"; readonly personIds: ReadonlySet<string> }
  | Refused;

export async function findBoundPeople(
  ports: SourceBindingPorts,
  { tenantId }: ViewerContext,
  request: Json,
): Promise<BoundPeopleResult> {
  const { owners } = ports;

  if (owners === undefined) {
    return refuse("no_real_carrier");
  }

  const parsed = boundAmongSchema.safeParse(request);

  if (!parsed.success) {
    return refuse("request_refused");
  }

  const { namespaceId, recordFamily, personIds } = parsed.data;
  const answer = await ports.namespaces(tenantId, namespaceId);

  if (answer.outcome === "refused") {
    return answer;
  }

  const { namespace } = answer;

  if (namespace.tenantId !== tenantId) {
    return refuse("unexpected_failure");
  }

  const records = await Promise.all(
    personIds.map(async (id) => {
      const person: BindingTarget = { kind: "person", id };

      return {
        id,
        targets: [
          person,
          ...(await owners.survivors.mergedInto(tenantId, person)),
        ],
      };
    }),
  );

  const bindings = await owners.bindingLookup.byTarget(
    tenantId,
    records.flatMap(({ targets }) => targets),
  );

  const own = bindings.filter(
    (binding) =>
      binding.recordFamily === recordFamily &&
      sameNamespace(binding.namespace, namespace),
  );

  return {
    outcome: "found",
    personIds: new Set(
      records
        .filter(({ targets }) =>
          own.some((binding) =>
            targets.some((target) => sameTarget(target, binding.target)),
          ),
        )
        .map(({ id }) => id),
    ),
  };
}

export async function lookUpMoneyReference(
  ports: SourceBindingPorts,
  { tenantId }: ViewerContext,
  request: Json,
): Promise<MoneyResult> {
  const opened = await openSource(ports, tenantId, lookupSchema, request);

  if (opened.outcome === "refused") {
    return opened;
  }

  const { namespace, recordFamily, sourceId } = opened.source;

  const found = await opened.owners.moneyIdentity.find({
    tenantId: namespace.tenantId,
    sourceSystem: namespace.sourceSystem,
    installation: namespace.installation,
    recordFamily,
    sourceObjectId: sourceId,
  });

  return found === undefined
    ? { outcome: "unknown" }
    : { outcome: "found", giftId: found.giftId };
}

export async function readProvenance(
  { owners }: Pick<SourceBindingPorts, "owners">,
  { tenantId, actorId }: ViewerContext,
  request: Json,
): Promise<ProvenanceResult> {
  if (owners === undefined) {
    return refuse("no_real_carrier");
  }

  const parsed = targetSchema.safeParse(request);

  if (!parsed.success) {
    return refuse("request_refused");
  }

  const survivor = await owners.survivors.survivorOf(tenantId, parsed.data);

  if (!(await owners.visibility.canSee({ tenantId, actorId }, survivor))) {
    return refuse("import_not_found");
  }

  const merged = await owners.survivors.mergedInto(tenantId, survivor);

  const bindings = await owners.bindingLookup.byTarget(tenantId, [
    survivor,
    ...merged,
  ]);

  return {
    outcome: "found",
    bindings: bindings.map(
      ({ namespace, recordFamily, sourceId, bindingRole, runId }) => ({
        namespace: {
          environment: namespace.environment,
          sourceSystem: namespace.sourceSystem,
          installation: namespace.installation,
          mode: namespace.mode,
        },
        recordFamily,
        sourceId,
        bindingRole,
        runId,
      }),
    ),
  };
}
