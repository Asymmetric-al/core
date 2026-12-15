import { z } from "zod";

import type { Json } from "./supabase.generated";

export type JsonObject = { [key: string]: Json | undefined };

export const jsonValueSchema: z.ZodType<Json> = z.json();

export const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  jsonValueSchema.optional(),
);

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- AL-2728 Serializing an untrusted workflow input precedes validation of the resulting JSON.
export function toJson(value: unknown): Json {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) {
    return null;
  }

  return jsonValueSchema.parse(JSON.parse(serialized));
}

// oxlint-disable-next-line anti-slop/no-object-parameters -- AL-2728 Typed RPC payloads need no index signature. The serialized value must pass the JSON object schema.
export function toJsonObject(value: object): JsonObject {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) {
    return {};
  }

  return jsonObjectSchema.parse(JSON.parse(serialized));
}

export function toJsonArray(value: readonly unknown[]): Json[] {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) {
    return [];
  }

  return z.array(jsonValueSchema).parse(JSON.parse(serialized));
}
