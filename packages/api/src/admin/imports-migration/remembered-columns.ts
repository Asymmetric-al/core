import { matchHeaders } from "./column-matcher";
import type { FieldToMatch } from "./column-matcher";
import type {
  ImportColumn,
  ImportMapping,
  ImportRecord,
  RememberedVersion,
} from "./import-records";

interface Suggestions {
  readonly offer: RememberedVersion;
  readonly columns: readonly ImportColumn[];
}

export function rememberedColumns(
  { tenantId, sourceNamespaceId, kind }: ImportRecord,
  { remembered, confirmed, columns }: ImportMapping,
  fields: readonly FieldToMatch[],
): Suggestions | undefined {
  if (
    remembered === undefined ||
    confirmed ||
    sourceNamespaceId === undefined
  ) {
    return undefined;
  }

  const { saved, environment } = remembered;

  const matches = matchHeaders(
    columns.map(({ header }) => header),
    fields,
    {
      current: { tenantId, environment, kind, sourceId: sourceNamespaceId },
      saved,
    },
  );

  if (!matches.some((match) => match?.as === "remembered")) {
    return undefined;
  }

  return {
    offer: { id: saved.id, version: saved.version },
    columns: columns.map(({ proposedAs: _, ...column }, index) => {
      const match = matches[index];

      return {
        ...column,
        proposed: match?.field ?? null,
        ...(match && { proposedAs: match.as }),
      };
    }),
  };
}
