import { createHash } from "node:crypto";
import { z } from "zod";
import { ApiHttpError } from "../../../shared/api-http-error";
import {
  decodeListCursor,
  encodeListCursor,
  getNormalizedValues,
} from "../../shared/list-query";

const fieldSchema = z.enum(["startedAt", "type"]);
const directionSchema = z.enum(["asc", "desc"]);
const stateSchema = z.enum(["all", "current", "ended"]);

const queryKeys = new Set([
  "party",
  "q",
  "type",
  "state",
  "sort",
  "dir",
  "limit",
  "after",
]);

const text = z
  .string()
  .min(1)
  .refine((value) => !value.includes("\0") && !/\p{Surrogate}/u.test(value));

const filters = z.object({
  partyId: z.guid().toLowerCase().nullable(),
  term: text
    .refine((value) => !value.includes("\uFFFD") && [...value].length <= 100)
    .nullable(),
  typeKeys: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)),
  state: stateSchema,
  field: fieldSchema,
  direction: directionSchema,
  limit: z
    .string()
    .regex(/^0*[1-9]\d*$/u)
    .transform((value) => Math.min(100, Number(value))),
});

const cursorSchema = z.strictObject({
  id: text,
  value: text.nullable(),
  field: fieldSchema,
  direction: directionSchema,
  scope: z.string(),
});

export function parseEdgeQuery(params: URLSearchParams) {
  const seen = new Set<string>();

  for (const key of params.keys()) {
    if (!queryKeys.has(key) || seen.has(key)) {
      throw new ApiHttpError(400, "Invalid relationship query.");
    }

    seen.add(key);
  }

  const parsed = filters.safeParse({
    partyId: params.get("party"),
    term: params.get("q")?.trim() || null,
    typeKeys: getNormalizedValues(params, "type").sort(),
    state: params.get("state") ?? "current",
    field: params.get("sort") ?? "startedAt",
    direction: params.get("dir") ?? "asc",
    limit: params.get("limit") ?? "50",
  });

  if (!parsed.success || (params.has("type") && !parsed.data.typeKeys.length)) {
    throw new ApiHttpError(400, "Invalid relationship filters.");
  }

  const after = params.get("after");
  const cursor = decodeListCursor(after, cursorSchema);

  if (after !== null && (!cursor || !z.base64url().safeParse(after).success)) {
    throw new ApiHttpError(400, "Invalid relationship cursor.");
  }

  return { ...parsed.data, cursor };
}

export type EdgeQuery = ReturnType<typeof parseEdgeQuery>;

export function edgeCursor(tenantId: string, query: EdgeQuery) {
  const { field, direction, partyId, state, term, typeKeys, cursor } = query;

  const scope = createHash("sha256")
    .update(JSON.stringify([tenantId, partyId, state, term, typeKeys]))
    .digest("base64url");

  if (
    cursor &&
    (cursor.scope !== scope ||
      cursor.field !== field ||
      cursor.direction !== direction ||
      (field === "type" && cursor.value === null))
  ) {
    throw new ApiHttpError(
      400,
      "This cursor belongs to another relationship list.",
    );
  }

  return (row: {
    edge_key: string;
    type_label: string;
    started_at: string | null;
  }) =>
    encodeListCursor({
      id: row.edge_key,
      field,
      direction,
      value: field === "type" ? row.type_label : row.started_at,
      scope,
    });
}
