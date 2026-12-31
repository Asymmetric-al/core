import { randomUUID } from "node:crypto";

import type {
  BindingKey,
  BindingTarget,
  MoneyIdentity,
  NamespaceReader,
  OwnerPorts,
  SourceNamespace,
  SourceRecord,
  SourceRecordBinding,
} from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import { keepMap } from "../issue-2586/pending-writes";

export interface World {
  readonly A: string;
  readonly B: string;
  readonly owners: OwnerPorts;
  readonly namespaces: NamespaceReader;
  readonly addNamespace: (
    tenantId: string,
    parts?: Partial<Omit<SourceNamespace, "tenantId">>,
  ) => { readonly id: string; readonly namespace: SourceNamespace };
  readonly saved: () => readonly SourceRecordBinding[];
  readonly merge: (
    tenantId: string,
    loser: BindingTarget,
    survivor: BindingTarget,
  ) => void;
  readonly erase: (source: SourceRecord) => void;
  readonly eraseTarget: (tenantId: string, target: BindingTarget) => void;
  readonly show: (
    tenantId: string,
    actorId: string,
    target: BindingTarget,
  ) => void;
  readonly saveGift: (identity: MoneyIdentity) => string;
  readonly holdFromFirstImport: (binding: SourceRecordBinding) => void;
  readonly calls: () => readonly string[];
  readonly snapshot: () => () => void;
}

const sourceText = ({ namespace, recordFamily, sourceId }: SourceRecord) =>
  JSON.stringify([
    namespace.tenantId,
    namespace.environment,
    namespace.sourceSystem,
    namespace.installation,
    namespace.mode,
    recordFamily,
    sourceId,
  ]);

const keyText = (key: BindingKey) => `${sourceText(key)}${key.bindingRole}`;
const targetText = ({ kind, id }: BindingTarget) => `${kind}:${id}`;

const recordText = (tenantId: string, target: BindingTarget) =>
  `${tenantId}${targetText(target)}`;

const moneyText = (identity: MoneyIdentity) =>
  JSON.stringify([
    identity.tenantId,
    identity.sourceSystem,
    identity.installation,
    identity.recordFamily,
    identity.sourceObjectId,
  ]);

export function ownerDoubles(): World {
  const spaces = new Map<string, SourceNamespace>();
  const bindings = new Map<string, SourceRecordBinding>();
  const survivors = new Map<string, BindingTarget>();
  const merged = new Map<string, BindingTarget[]>();
  const erased = new Set<string>();
  const visible = new Set<string>();
  const gifts = new Map<string, string>();
  const calls: string[] = [];

  const survivorOf = (
    tenantId: string,
    target: BindingTarget,
  ): BindingTarget => {
    const next = survivors.get(recordText(tenantId, target));

    return next === undefined ? target : survivorOf(tenantId, next);
  };

  const mergedInto = (tenantId: string, survivor: BindingTarget) =>
    (merged.get(tenantId) ?? []).filter(
      (loser) =>
        targetText(survivorOf(tenantId, loser)) === targetText(survivor),
    );

  const boundTo = (tenantId: string, targets: readonly BindingTarget[]) =>
    [...bindings.values()].filter(
      (binding) =>
        binding.namespace.tenantId === tenantId &&
        targets.some(
          (target) => targetText(target) === targetText(binding.target),
        ),
    );

  const answer = async <T>(call: string, value: () => T) => {
    calls.push(call);

    return await Promise.resolve(value());
  };

  return {
    A: randomUUID(),
    B: randomUUID(),
    namespaces: async (tenantId, namespaceId) =>
      await answer("namespaces", () => {
        const namespace = spaces.get(namespaceId);

        return namespace?.tenantId === tenantId
          ? ({ outcome: "found", namespace } as const)
          : ({ outcome: "refused", code: "import_not_found" } as const);
      }),
    owners: {
      bindingCommand: {
        record: async (binding) =>
          await answer("record", () => {
            if (erased.has(sourceText(binding))) {
              return { outcome: "erased" } as const;
            }

            const known = bindings.get(keyText(binding));

            if (known === undefined) {
              bindings.set(keyText(binding), structuredClone(binding));

              return { outcome: "recorded", binding } as const;
            }

            return {
              outcome:
                targetText(known.target) === targetText(binding.target)
                  ? "existing"
                  : "different_target",
              binding: known,
            } as const;
          }),
      },
      bindingLookup: {
        bySource: async (source) =>
          await answer("bySource", () =>
            [...bindings.values()].filter(
              (binding) => sourceText(binding) === sourceText(source),
            ),
          ),
        byTarget: async (tenantId, targets) =>
          await answer("byTarget", () => boundTo(tenantId, targets)),
      },
      survivors: {
        survivorOf: async (tenantId, target) =>
          await answer("survivorOf", () => survivorOf(tenantId, target)),
        mergedInto: async (tenantId, survivor) =>
          await answer("mergedInto", () => mergedInto(tenantId, survivor)),
      },
      tombstones: {
        isErased: async (source) =>
          await answer("isErased", () => erased.has(sourceText(source))),
      },
      moneyIdentity: {
        find: async (identity) =>
          await answer("money", () => {
            const giftId = gifts.get(moneyText(identity));

            return giftId === undefined ? undefined : { giftId };
          }),
      },
      visibility: {
        canSee: async ({ tenantId, actorId }, target) =>
          await answer("canSee", () =>
            visible.has(`${tenantId}${actorId}${targetText(target)}`),
          ),
      },
    },
    addNamespace: (tenantId, parts = {}) => {
      const id = randomUUID();

      const namespace: SourceNamespace = {
        environment: "preview",
        sourceSystem: "sitestacker",
        installation: "main",
        mode: "live",
        ...parts,
        tenantId,
      };

      spaces.set(id, namespace);

      return { id, namespace };
    },
    saved: () => [...bindings.values()],
    merge: (tenantId, loser, survivor) => {
      survivors.set(recordText(tenantId, loser), survivor);
      merged.set(tenantId, [...(merged.get(tenantId) ?? []), loser]);
    },
    erase: (source) => {
      erased.add(sourceText(source));
    },
    eraseTarget: (tenantId, target) => {
      const records = [target, ...mergedInto(tenantId, target)];

      for (const binding of boundTo(tenantId, records)) {
        erased.add(sourceText(binding));
      }
    },
    show: (tenantId, actorId, target) => {
      visible.add(`${tenantId}${actorId}${targetText(target)}`);
    },
    saveGift: (identity) => {
      const giftId = randomUUID();
      gifts.set(moneyText(identity), giftId);

      return giftId;
    },
    holdFromFirstImport: (binding) => {
      bindings.set(keyText(binding), binding);
    },
    calls: () => calls,
    snapshot: keepMap(bindings),
  };
}
