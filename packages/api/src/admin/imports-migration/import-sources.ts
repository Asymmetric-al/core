import type {
  BindingRole,
  BindingTarget,
  NamespaceReader,
} from "./source-binding-ports";
import { refuse } from "./source-binding-ports";
import {
  LIVE_OWNERS,
  lookUpSource,
  recordSourceBinding,
} from "./source-bindings";
import type {
  LookupResult,
  RecordResult,
  RunContext,
  ViewerContext,
} from "./source-bindings";
import type { KnownSource } from "./source-namespaces";

interface SourceRow {
  readonly namespaceId: string;
  readonly recordFamily: string;
  readonly sourceId: string;
}

interface BoundRow extends SourceRow {
  readonly bindingRole: BindingRole;
  readonly target: BindingTarget;
}

export interface ImportSources {
  readonly lookUp: (
    namespaces: NamespaceReader,
    viewer: ViewerContext,
    row: SourceRow,
  ) => Promise<LookupResult>;
  readonly record: (
    namespaces: NamespaceReader,
    run: RunContext,
    row: BoundRow,
  ) => Promise<RecordResult>;
}

export const LIVE_IMPORT_SOURCES: ImportSources = {
  lookUp: async (namespaces, viewer, row) =>
    await lookUpSource({ namespaces, owners: LIVE_OWNERS }, viewer, {
      ...row,
    }),
  record: async (namespaces, run, { target, ...row }) =>
    await recordSourceBinding({ namespaces, owners: LIVE_OWNERS }, run, {
      ...row,
      target: { ...target },
    }),
};

const PERSON_ROW = { recordFamily: "person" } as const;

export function openSource(
  sources: ImportSources,
  { id, namespace }: KnownSource,
) {
  const namespaces: NamespaceReader = async (tenantId, namespaceId) =>
    await Promise.resolve(
      tenantId === namespace.tenantId && namespaceId === id
        ? ({ outcome: "found", namespace } as const)
        : refuse("import_not_found"),
    );

  return {
    lookUp: async (viewer: ViewerContext, sourceId: string) =>
      await sources.lookUp(namespaces, viewer, {
        ...PERSON_ROW,
        namespaceId: id,
        sourceId,
      }),

    bind: async (run: RunContext, sourceId: string, personId: string) =>
      await sources.record(namespaces, run, {
        ...PERSON_ROW,
        namespaceId: id,
        sourceId,
        bindingRole: "person_1",
        target: { kind: "person", id: personId },
      }),
  };
}
