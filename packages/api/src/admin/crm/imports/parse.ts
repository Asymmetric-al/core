import { createHash } from "node:crypto";

import { z } from "zod";

import {
  IMPORT_MAX_CHUNK_BYTES,
  IMPORT_MAX_ROW_BYTES,
  IMPORT_MAX_GIFT_CHUNK_ROWS,
  IMPORT_MAX_CHUNK_ROWS,
  IMPORT_MAX_GIFT_LINES,
} from "./contract";
import type { Claim, FileRow, Parsed, StageImportChunkArgs } from "./contract";

const text = z
  .string()
  .refine((value) => !value.includes("\0") && !/\p{Surrogate}/u.test(value));

const common = { source: text, external_id: text };

const rowSchema: z.ZodType<FileRow> = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("worker"),
    legal_name: text,
    alias: text.nullish(),
    security_level: z
      .enum(["standard", "sensitive", "restricted", "high_risk"])
      .nullish(),
    legal_entity_id: text.nullish(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("donor"),
    name: text,
    email: text.nullish(),
    type: z
      .enum(["individual", "church", "foundation", "organization"])
      .nullish(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("fund"),
    name: text,
    restriction_class: z.enum(["unrestricted", "purpose_restricted"]),
    legal_entity_id: text.nullish(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("gift"),
    amount: text,
    currency: text,
    donor_ref: text,
    gift_date: text,
    is_anonymous: z.boolean(),
    lines: z
      .array(
        z.strictObject({
          kind: z.enum(["worker", "fund"]),
          target_ref: text,
          amount: text,
        }),
      )
      .min(1)
      .max(IMPORT_MAX_GIFT_LINES),
  }),
]);

function hasDuplicateKeys(json: string) {
  const objects: Set<string>[] = [];

  for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/gu)) {
    const token = match[0];

    if (token === "{") {
      objects.push(new Set());
    } else if (token === "}") {
      objects.pop();
    } else if (
      json
        .slice(match.index + token.length)
        .trimStart()
        .startsWith(":")
    ) {
      const key = text.parse(JSON.parse(token));
      const keys = objects.at(-1);

      if (keys?.has(key)) {
        return true;
      }

      keys?.add(key);
    }
  }

  return false;
}

function parseLine(
  bytes: Uint8Array,
  row_no: number,
  end: "lf" | "eof" | "window",
): Parsed {
  const raw_hash = createHash("sha256").update(bytes).digest("hex");
  const reject = (code: string) => ({ row_no, raw_hash, row: null, code });

  if (end === "window") {
    return reject("row_too_large_remaining_rows_unchecked");
  }

  const payload =
    end === "lf" && bytes.at(-1) === 13 ? bytes.subarray(0, -1) : bytes;

  if (payload.length > IMPORT_MAX_ROW_BYTES) {
    return reject("row_too_large");
  }

  if (end === "eof") {
    return reject("truncated_row");
  }

  try {
    const json = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(payload);

    const parsed = rowSchema.safeParse(JSON.parse(json));

    if (!parsed.success) {
      const onlyType = parsed.error.issues.every(
        ({ path }) => path[0] === "type",
      );

      return reject(onlyType ? "invalid_donor_type" : "invalid_row");
    }

    if (hasDuplicateKeys(json)) {
      return reject("duplicate_field");
    }

    return { row_no, raw_hash, row: parsed.data, code: null };
  } catch {
    return reject("invalid_json");
  }
}

export function parseImportChunk(
  claim: Claim,
  { bytes, eof }: { bytes: Uint8Array; eof: boolean },
) {
  if (bytes.length > IMPORT_MAX_CHUNK_BYTES || (!eof && bytes.length === 0)) {
    throw new Error("invalid_range");
  }

  const rows: Parsed[] = [];
  const rangeEnd = eof ? "eof" : "window";
  let next = 0;
  let gifts = 0;
  let terminal = false;

  while (
    next < bytes.length &&
    rows.length < IMPORT_MAX_CHUNK_ROWS &&
    gifts < IMPORT_MAX_GIFT_CHUNK_ROWS
  ) {
    const lf = bytes.indexOf(10, next);

    if (lf === -1 && !eof && next > 0) {
      break;
    }

    if (lf === -1 && !eof && bytes.length < IMPORT_MAX_CHUNK_BYTES) {
      throw new Error("incomplete_range");
    }

    const parsed = parseLine(
      bytes.subarray(next, lf === -1 ? bytes.length : lf),
      claim.cursor + rows.length + 1,
      lf === -1 ? rangeEnd : "lf",
    );

    rows.push(parsed);

    if (lf === -1) {
      terminal = true;
      break;
    }

    if (parsed.row?.kind === "gift") {
      gifts++;
    }

    next = lf + 1;
  }

  return {
    p_batch_id: claim.batch_id,
    p_attempt: claim.attempt,
    p_offset: claim.byte_offset,
    p_next: claim.byte_offset + next,
    p_rows: rows,
    p_eof: terminal || (eof && next === bytes.length),
  } satisfies StageImportChunkArgs;
}
