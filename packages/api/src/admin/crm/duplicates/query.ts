import {
  duplicateConfidenceSchema,
  duplicateKindFilterSchema,
  partyInstantSchema,
} from "@asym/database/types";
import type {
  DuplicateConfidence,
  DuplicateKindFilter,
} from "@asym/database/types";
import { z } from "zod";
import { ApiHttpError } from "../../../shared/api-http-error";
import { crmCursorEnvelope, decodeCursor, encodeCursor } from "../cursor";

const DEFAULT_DUPLICATE_LIMIT = 25;
const MAX_DUPLICATE_LIMIT = 100;

const ALLOWED_KEYS = new Set([
  "confidence",
  "kind",
  "donorId",
  "after",
  "limit",
]);

const uuidSchema = z.guid();

const duplicateCursorEnvelopeSchema = crmCursorEnvelope
  .extend({
    field: z.literal("priority"),
    direction: z.literal("desc"),
    value: z.string().min(1),
    scope: z.string().min(1),
  })
  .strict();

export interface DuplicateCursorScope {
  confidence: readonly DuplicateConfidence[] | null;
  kinds: readonly DuplicateKindFilter[] | null;
  donorId: string | null;
}

export interface DuplicateCursorPosition {
  pairId: string;
  confidenceRank: 1 | 2 | 3;
  foundAt: string;
}

export interface DuplicatePairsQuery {
  confidence: DuplicateConfidence[] | null;
  kinds: DuplicateKindFilter[] | null;
  donorId: string | null;
  limit: number;
  cursor: DuplicateCursorPosition | null;
}

function scopeKey(scope: DuplicateCursorScope): string {
  const conf = scope.confidence ? [...scope.confidence].sort().join(",") : "*";
  const kinds = scope.kinds ? [...scope.kinds].sort().join(",") : "*";

  return `${conf}|${kinds}|${scope.donorId ?? "*"}`;
}

export function encodeDuplicateCursor(
  scope: DuplicateCursorScope,
  position: DuplicateCursorPosition,
): string {
  return encodeCursor(
    duplicateCursorEnvelopeSchema.parse({
      id: position.pairId,
      field: "priority",
      direction: "desc",
      value: `${position.confidenceRank}|${position.foundAt}`,
      scope: scopeKey(scope),
    }),
  );
}

function parseRank(raw: string): 1 | 2 | 3 | null {
  if (raw === "1") {
    return 1;
  }

  if (raw === "2") {
    return 2;
  }

  if (raw === "3") {
    return 3;
  }

  return null;
}

function parseCursorValue(value: string): {
  confidenceRank: 1 | 2 | 3;
  foundAt: string;
} | null {
  const separator = value.indexOf("|");

  if (separator === -1) {
    return null;
  }

  const confidenceRank = parseRank(value.slice(0, separator));
  const foundAtRaw = value.slice(separator + 1);

  if (confidenceRank === null) {
    return null;
  }

  const parsedInstant = partyInstantSchema.safeParse(foundAtRaw);

  if (!parsedInstant.success) {
    return null;
  }

  return {
    confidenceRank,
    foundAt: parsedInstant.data,
  };
}

export function decodeDuplicateCursor(
  after: string | null,
  scope: DuplicateCursorScope,
): DuplicateCursorPosition | null {
  if (after === null) {
    return null;
  }

  if (after.length === 0 || after.length > 2048) {
    throw new ApiHttpError(400, "Invalid duplicate cursor.");
  }

  const envelope = decodeCursor(after, duplicateCursorEnvelopeSchema);

  if (!envelope || envelope.scope !== scopeKey(scope)) {
    throw new ApiHttpError(400, "Invalid duplicate cursor.");
  }

  const idParsed = uuidSchema.safeParse(envelope.id);
  const valueParsed = parseCursorValue(envelope.value);

  if (!idParsed.success || !valueParsed) {
    throw new ApiHttpError(400, "Invalid duplicate cursor.");
  }

  return {
    pairId: idParsed.data,
    confidenceRank: valueParsed.confidenceRank,
    foundAt: valueParsed.foundAt,
  };
}

function parseEnumList<T extends string>(
  raw: string | null,
  schema: z.ZodType<T>,
  label: string,
): T[] | null {
  if (raw === null) {
    return null;
  }

  const trimmed = raw.trim();

  if (trimmed === "") {
    throw new ApiHttpError(400, `Invalid duplicate ${label} filter.`);
  }

  const parts = trimmed.split(",").map((part) => part.trim());
  const parsed: T[] = [];
  const seen = new Set<T>();

  for (const part of parts) {
    const result = schema.safeParse(part);

    if (!result.success) {
      throw new ApiHttpError(400, `Invalid duplicate ${label} filter.`);
    }

    if (!seen.has(result.data)) {
      seen.add(result.data);
      parsed.push(result.data);
    }
  }

  return parsed;
}

export function parseDuplicatePairsQuery(
  params: URLSearchParams,
): DuplicatePairsQuery {
  const seenKeys = new Set<string>();

  for (const key of params.keys()) {
    if (!ALLOWED_KEYS.has(key) || seenKeys.has(key)) {
      throw new ApiHttpError(400, "Invalid duplicate query.");
    }

    seenKeys.add(key);
  }

  const confidence = parseEnumList(
    params.get("confidence"),
    duplicateConfidenceSchema,
    "confidence",
  );

  const kinds = parseEnumList(
    params.get("kind"),
    duplicateKindFilterSchema,
    "kind",
  );

  const donorRaw = params.get("donorId");
  let donorId: string | null = null;

  if (donorRaw !== null) {
    const parsedDonor = uuidSchema.safeParse(donorRaw);

    if (!parsedDonor.success) {
      throw new ApiHttpError(400, "Invalid donor filter.");
    }

    donorId = parsedDonor.data;
  }

  const limitRaw = params.get("limit");
  let limit = DEFAULT_DUPLICATE_LIMIT;

  if (limitRaw !== null) {
    if (!/^[1-9]\d*$/u.test(limitRaw)) {
      throw new ApiHttpError(400, "Invalid duplicate limit.");
    }

    const numeric = Number(limitRaw);

    if (!Number.isSafeInteger(numeric) || numeric > MAX_DUPLICATE_LIMIT) {
      throw new ApiHttpError(400, "Invalid duplicate limit.");
    }

    limit = numeric;
  }

  const cursor = decodeDuplicateCursor(params.get("after"), {
    confidence,
    kinds,
    donorId,
  });

  return {
    confidence,
    kinds,
    donorId,
    limit,
    cursor,
  };
}
