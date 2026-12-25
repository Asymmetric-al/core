import { z } from "zod";

const SERVER_KNOWS =
  /tenant|organi[sz]ation|legal[_-]?entity|(?:entity|org)[_-]?id|user|assignment|agent|(?<!contr|f)actor|membership|principal|service[_-]?account/iu;

const SAYS_WHAT_IT_TAKES = [
  "type",
  "enum",
  "const",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "$ref",
];

const node = z.record(z.string(), z.unknown());

const list = z.array(z.unknown());

export const ANY_FIELD = "any other field";

function takesAnything(schema: unknown) {
  const found = node.safeParse(schema);

  return (
    found.success &&
    !SAYS_WHAT_IT_TAKES.some((word) => Object.hasOwn(found.data, word))
  );
}

export function serverKnownFields(schema: unknown): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap(serverKnownFields);
  }

  const found = node.safeParse(schema);

  if (!found.success) {
    return [];
  }

  const { type, properties, additionalProperties, items } = found.data;

  const fields = node.safeParse(properties).data ?? {};

  const choices = Object.values(found.data).flatMap(
    (value) => list.safeParse(value).data ?? [],
  );

  return [
    ...Object.keys(fields).filter((name) => SERVER_KNOWS.test(name)),
    ...[...Object.values(fields), items, ...choices].flatMap((field) =>
      takesAnything(field) ? [ANY_FIELD] : [],
    ),
    ...(type === "object" && additionalProperties !== false ? [ANY_FIELD] : []),
    ...Object.values(found.data).flatMap(serverKnownFields),
  ];
}
