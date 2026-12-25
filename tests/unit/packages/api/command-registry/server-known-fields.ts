import { z } from "zod";

const SERVER_KNOWS =
  /tenant|organi[sz]ation|legal[_-]?entity|user|assignment|agent/iu;

const node = z.record(z.string(), z.unknown());

export const ANY_FIELD = "any other field";

export function serverKnownFields(schema: unknown): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap(serverKnownFields);
  }

  const found = node.safeParse(schema);

  if (!found.success) {
    return [];
  }

  const { type, properties, additionalProperties } = found.data;

  const names = Object.keys(node.safeParse(properties).data ?? {}).filter(
    (name) => SERVER_KNOWS.test(name),
  );

  return [
    ...names,
    ...(type === "object" && additionalProperties !== false ? [ANY_FIELD] : []),
    ...Object.values(found.data).flatMap(serverKnownFields),
  ];
}
