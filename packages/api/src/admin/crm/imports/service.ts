import { z } from "zod";

import {
  IMPORT_SHA256_PATTERN,
  IMPORT_SLUG_PATTERN,
  importSummarySchema,
  importActivePhaseSchema,
} from "./contract";
import type {
  HumanImports,
  ImportStore,
  ImportPostRequest,
  Status,
  SignedUpload,
} from "./contract";
import type { Json } from "@asym/database/types";

const batch = { p_batch_id: z.guid() };
const reason = { ...batch, p_reason: z.string().trim().min(1) };

const methodSchema: z.ZodType<ImportPostRequest> = z.discriminatedUnion(
  "method",
  [
    z.strictObject({
      method: z.literal("issue_import_upload"),
      args: z.strictObject({
        p_request_id: z.guid(),
        p_source: z.string().regex(IMPORT_SLUG_PATTERN),
      }),
    }),
    z.strictObject({
      method: z.literal("start_import_dry_run"),
      args: z.strictObject(batch),
    }),
    z.strictObject({
      method: z.literal("commit_import"),
      args: z.strictObject({
        ...reason,
        p_digest: z.string().regex(IMPORT_SHA256_PATTERN),
        p_expected: importSummarySchema,
      }),
    }),
    z.strictObject({
      method: z.literal("reverse_import"),
      args: z.strictObject({
        ...reason,
        p_action: z.enum(["stop", "reverse"]),
      }),
    }),
    z.strictObject({
      method: z.literal("resume_import"),
      args: z.strictObject({ ...reason, p_phase: importActivePhaseSchema }),
    }),
    z.strictObject({
      method: z.literal("confirm_import_addresses"),
      args: z.strictObject({
        ...reason,
        p_action: z.enum(["confirm", "withdraw"]),
      }),
    }),
  ],
);

export function readImport(db: HumanImports, query: URLSearchParams) {
  if (query.size === 1 && query.get("active") === "true") {
    return db.read_active_import();
  }

  const args = z
    .strictObject({
      batch_id: z.guid(),
      after: z
        .string()
        .regex(/^\d+$/)
        .default("0")
        .transform(Number)
        .pipe(z.number().int().nonnegative()),
    })
    .parse(Object.fromEntries(query));

  return db.read_import_batch({
    p_batch_id: args.batch_id,
    p_after: args.after,
  });
}

async function runCommand(
  db: HumanImports,
  sign: ImportStore["sign"],
  command: ImportPostRequest,
): Promise<Status | SignedUpload> {
  switch (command.method) {
    case "issue_import_upload": {
      const upload = await db.issue_import_upload(command.args);
      const { signedUrl } = await sign(upload);

      return { batch_id: upload.batch_id, signedUrl };
    }

    case "start_import_dry_run": {
      return await db.start_import_dry_run(command.args);
    }

    case "commit_import": {
      return await db.commit_import(command.args);
    }

    case "reverse_import": {
      return await db.reverse_import(command.args);
    }

    case "resume_import": {
      return await db.resume_import(command.args);
    }

    case "confirm_import_addresses": {
      return await db.confirm_import_addresses(command.args);
    }

    default: {
      throw new SyntaxError("Invalid import request.");
    }
  }
}

export async function changeImport(
  db: HumanImports,
  sign: ImportStore["sign"],
  input: Json,
  onStarted?: (method: ImportPostRequest["method"], status: Status) => void,
): Promise<Status | SignedUpload> {
  const command = methodSchema.parse(input);
  const answer = await runCommand(db, sign, command);

  if ("state" in answer && command.method !== "confirm_import_addresses") {
    onStarted?.(command.method, answer);
  }

  return answer;
}
