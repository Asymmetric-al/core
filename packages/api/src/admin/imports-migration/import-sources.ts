import type { BindingRole, NamespaceReader } from "./source-binding-ports";
import { refuse } from "./source-binding-ports";
import {
  findBoundPeople,
  LIVE_OWNERS,
  lookUpSource,
  prepareSourceBinding,
} from "./source-bindings";
import type {
  BoundPeopleResult,
  LookupResult,
  PrepareResult,
  RunContext,
  ViewerContext,
} from "./source-bindings";
import type { KnownSource } from "./source-namespaces";

interface SourceRow {
  readonly namespaceId: string;
  readonly recordFamily: string;
  readonly sourceId: string;
}

type PeopleToFind = Omit<SourceRow, "sourceId"> & {
  readonly personIds: readonly string[];
};

interface RowToBind extends SourceRow {
  readonly bindingRole: BindingRole;
}

export interface ImportSources {
  readonly lookUp: (
    namespaces: NamespaceReader,
    viewer: ViewerContext,
    row: SourceRow,
  ) => Promise<LookupResult>;
  readonly boundPeople: (
    namespaces: NamespaceReader,
    viewer: ViewerContext,
    people: PeopleToFind,
  ) => Promise<BoundPeopleResult>;
  readonly prepare: (
    namespaces: NamespaceReader,
    run: RunContext,
    row: RowToBind,
  ) => Promise<PrepareResult>;
}

export const LIVE_IMPORT_SOURCES: ImportSources = {
  lookUp: async (namespaces, viewer, row) =>
    await lookUpSource({ namespaces, owners: LIVE_OWNERS }, viewer, {
      ...row,
    }),
  boundPeople: async (namespaces, viewer, { personIds, ...source }) =>
    await findBoundPeople({ namespaces, owners: LIVE_OWNERS }, viewer, {
      ...source,
      personIds: [...personIds],
    }),
  prepare: async (namespaces, run, row) =>
    await prepareSourceBinding({ namespaces, owners: LIVE_OWNERS }, run, {
      ...row,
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

    boundPeople: async (viewer: ViewerContext, personIds: readonly string[]) =>
      await sources.boundPeople(namespaces, viewer, {
        ...PERSON_ROW,
        namespaceId: id,
        personIds,
      }),

    prepare: async (run: RunContext, sourceId: string) =>
      await sources.prepare(namespaces, run, {
        ...PERSON_ROW,
        namespaceId: id,
        sourceId,
        bindingRole: "person_1",
      }),
  };
}
