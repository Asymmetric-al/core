import type { Json } from "@asym/database/types";
import { z } from "zod";

const schemaNode = z.object({
  properties: z.record(z.string(), z.json()).optional(),
  items: z.json().optional(),
  oneOf: z.array(z.json()).optional(),
  anyOf: z.array(z.json()).optional(),
});

function partsOf(schema: Json) {
  const node = schemaNode.safeParse(schema);
  const { properties = {}, items, oneOf = [], anyOf = [] } = node.data ?? {};

  return {
    properties: Object.entries(properties),
    lists: items === undefined ? [] : [items],
    choices: [...oneOf, ...anyOf],
  };
}

export function fieldPaths(schema: Json, before = ""): readonly string[] {
  const { properties, lists, choices } = partsOf(schema);

  const own = properties.flatMap(([name, child]) => [
    `${before}${name}`,
    ...fieldPaths(child, `${before}${name}.`),
  ]);

  const inside = [...lists, ...choices].flatMap((part) =>
    fieldPaths(part, before),
  );

  return [...new Set([...own, ...inside])];
}

export function holdsLists(schema: Json): boolean {
  const { properties, lists, choices } = partsOf(schema);

  return (
    lists.length > 0 ||
    choices.some(holdsLists) ||
    properties.some(([, child]) => holdsLists(child))
  );
}

const isObject = (value: Json): value is { [name: string]: Json | undefined } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: Json | undefined): value is string =>
  typeof value === "string";

const isFixed = (schema: Json | undefined) =>
  schema !== undefined && isObject(schema) && Object.hasOwn(schema, "const");

export function answerWithRoom(schema: Json): Json {
  if (Array.isArray(schema)) {
    return schema.map(answerWithRoom);
  }

  if (!isObject(schema)) {
    return schema;
  }

  const { properties, required } = schema;

  const fields =
    properties !== undefined && isObject(properties) ? properties : {};

  const changed = Object.fromEntries(
    Object.entries(schema).flatMap(([name, child = null]) =>
      name === "additionalProperties" && child === false
        ? []
        : [[name, answerWithRoom(child)]],
    ),
  );

  return Array.isArray(required)
    ? {
        ...changed,
        required: required.filter(
          (name) => isText(name) && isFixed(fields[name]),
        ),
      }
    : changed;
}

export function keepFields(value: Json, paths: readonly string[]): Json {
  if (Array.isArray(value)) {
    return value.map((row) => keepFields(row, paths));
  }

  if (!isObject(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).flatMap(([name, child = null]) => {
      if (name === "state" || paths.includes(name)) {
        return [[name, child]];
      }

      const deeper = paths.flatMap((path) =>
        path.startsWith(`${name}.`) ? [path.slice(name.length + 1)] : [],
      );

      return deeper.length > 0 ? [[name, keepFields(child, deeper)]] : [];
    }),
  );
}

export function longestList(value: Json): number {
  if (Array.isArray(value)) {
    return value.length;
  }

  return isObject(value)
    ? Math.max(
        0,
        ...Object.values(value).map((child = null) => longestList(child)),
      )
    : 0;
}

export function rowsFrom(value: Json, from: number, to: number): Json {
  if (Array.isArray(value)) {
    return value.slice(from, to);
  }

  return isObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([name, child = null]) => [
          name,
          rowsFrom(child, from, to),
        ]),
      )
    : value;
}
