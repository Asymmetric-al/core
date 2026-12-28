import {
  partyFiltersSchema,
  partyKindSchema,
  partyLifecycleSchema,
  partyScopeSchema,
  partySortSchema,
} from "@asym/database/types";
import type { PartyScope, PartySort } from "@asym/database/types";
import { z } from "zod";
import { crmCursorEnvelope, decodeCursor, encodeCursor } from "../cursor";
import { parseLimit } from "../../shared/list-query";
import { ApiHttpError } from "../../../shared/api-http-error";

const instant = z.iso.datetime({ offset: true });

const text = z
  .string()
  .min(1)
  .refine((value) => !value.includes("\0") && value.isWellFormed());

const cursorValues = {
  name: text,
  kind: partyKindSchema,
  lifecycleStatus: partyLifecycleSchema,
  createdAt: instant,
  lastTouchAt: instant,
};

const cursorSchema = z
  .strictObject({
    ...crmCursorEnvelope.shape,
    id: z.guid(),
    field: partySortSchema.shape.field,
    scope: partyScopeSchema,
    value: z.string().nullable(),
  })
  .refine(
    (cursor) => cursorValues[cursor.field].safeParse(cursor.value).success,
  );

export type PartyCursor = z.infer<typeof cursorSchema>;

export function encodePartyCursor(
  scope: PartyScope,
  sort: PartySort,
  id: string,
  value: string | null,
) {
  return encodeCursor(
    cursorSchema.parse({
      id,
      field: sort.field,
      direction: sort.dir,
      value,
      scope,
    }),
  );
}

function parseAfter(after: string | null, scope: PartyScope, sort: PartySort) {
  if (after === null) {
    return null;
  }

  const cursor = decodeCursor(after, cursorSchema);

  if (
    !cursor ||
    cursor.scope !== scope ||
    cursor.field !== sort.field ||
    cursor.direction !== sort.dir ||
    !z.base64url().safeParse(after).success
  ) {
    throw new ApiHttpError(400, "Invalid party cursor.");
  }

  return cursor;
}

function parseFilters(value: string | null) {
  if (value === null) {
    return partyFiltersSchema.parse({ and: [] });
  }

  try {
    return partyFiltersSchema.parse(JSON.parse(value));
  } catch {
    throw new ApiHttpError(400, "Invalid party filter.");
  }
}

export function parsePartyScope(params: URLSearchParams) {
  return partyScopeSchema.parse(params.get("scope") ?? "all");
}

export function parsePartyQuery(params: URLSearchParams) {
  const scope = parsePartyScope(params);

  const sort = partySortSchema.parse({
    field: params.get("sort") ?? "name",
    dir: params.get("dir") ?? "asc",
  });

  const search = params.get("q")?.trim();

  return {
    scope,
    sort,
    search: search ? text.parse(search) : null,
    filters: parseFilters(params.get("filter")),
    cursor: parseAfter(params.get("after"), scope, sort),
    limit: parseLimit(params.get("limit")),
  };
}

export type PartyQuery = ReturnType<typeof parsePartyQuery>;
