import { createHash } from "node:crypto";

import { z } from "zod";

import {
  IMPORT_MAX_CHUNK_BYTES,
  IMPORT_MAX_ROW_BYTES,
  IMPORT_MAX_GIFT_CHUNK_ROWS,
  IMPORT_MAX_CHUNK_ROWS,
  IMPORT_MAX_GIFT_LINES,
} from "./contract";
import { isText } from "../../../shared/json-coerce";
import type {
  Claim,
  FileRow,
  ImportRowDetail,
  Parsed,
  StageImportChunkArgs,
} from "./contract";

const MAX_SHOWN_VALUE_LENGTH = 64;

const SHOWN_FIELDS = new Set(["kind", "restriction_class", "type"]);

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

function findRepeatedKey(json: string) {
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
        return key;
      }

      keys?.add(key);
    }
  }

  return null;
}

const kindSchema = z.object({ kind: z.unknown() });

function rejectedInput(issue: z.core.$ZodIssue) {
  return issue.code === "invalid_union"
    ? kindSchema.safeParse(issue.input).data?.kind
    : issue.input;
}

function rejectReason(issue: z.core.$ZodIssue): string {
  const input = rejectedInput(issue);

  if (issue.code === "unrecognized_keys") {
    return "unknown_field";
  }

  if (input === undefined) {
    return "missing";
  }

  if (issue.code === "too_small" || issue.code === "too_big") {
    return "count";
  }

  if (issue.code === "custom") {
    return "characters";
  }

  const isOutsideList =
    issue.code === "invalid_value" ||
    (issue.code === "invalid_union" && isText(input));

  return isOutsideList ? "not_allowed" : "wrong_type";
}

function explainIssue(issue: z.core.$ZodIssue): ImportRowDetail {
  const detail: ImportRowDetail = { reason: rejectReason(issue) };
  const extraKeys = issue.code === "unrecognized_keys" ? issue.keys : [];

  const path = [...issue.path, ...extraKeys.slice(0, 1)].map((part) =>
    Number.isInteger(part) ? Number(part) + 1 : String(part),
  );

  const field = text.safeParse(path.join(".")).data;

  if (field) {
    detail.field = field;
  }

  if (
    detail.reason === "not_allowed" &&
    SHOWN_FIELDS.has(String(path.at(-1)))
  ) {
    const value = z
      .string()
      .transform((input) => input.slice(0, MAX_SHOWN_VALUE_LENGTH))
      .pipe(text)
      .safeParse(rejectedInput(issue)).data;

    if (value) {
      detail.value = value;
    }
  }

  return detail;
}

function parseLine(
  bytes: Uint8Array,
  row_no: number,
  end: "lf" | "eof" | "window",
): Parsed {
  const raw_hash = createHash("sha256").update(bytes).digest("hex");

  const reject = (code: string, detail?: ImportRowDetail): Parsed => {
    const rejected = { row_no, raw_hash, row: null, code };

    return detail ? { ...rejected, detail } : rejected;
  };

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

    const parsed = rowSchema.safeParse(JSON.parse(json), { reportInput: true });

    if (!parsed.success) {
      const [issue] = parsed.error.issues;

      const onlyType = parsed.error.issues.every(
        ({ path }) => path[0] === "type",
      );

      return reject(
        onlyType ? "invalid_donor_type" : "invalid_row",
        issue && explainIssue(issue),
      );
    }

    const repeatedKey = findRepeatedKey(json);

    if (repeatedKey !== null) {
      return reject("duplicate_field", {
        field: repeatedKey,
        reason: "repeated",
      });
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
