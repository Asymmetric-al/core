import { z } from "zod";

import { receiptProjectionDigest } from "./publication";
import {
  RECEIPT_FILE_HIGHEST_TEMPLATE,
  receiptFileFactsSchema,
  receiptFileLineSchema,
  receiptFileLineName,
  receiptFileTemplate,
} from "./template";
import {
  getPdfStudioDocRaptorClient,
  resolvePdfStudioDocRaptorRuntime,
} from "../pdf-templates/docraptor";
import { ApiHttpError } from "../shared/http-errors";
import {
  RECEIPT_FILE_MAX_BYTES,
  readReceiptFile,
  receiptFileSha256,
  storeReceiptFileIfAbsent,
} from "../storage/receipt-file-store";
import type { ReceiptFileStoreClient } from "../storage/receipt-file-store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Json, JsonObject } from "@asym/database/types";
import type { DocRaptorClient } from "@asym/docraptor-client";

export const RECEIPT_FILE_JOB_BUDGET_MS = 180_000;
export const RECEIPT_FILE_FAILURE_STOP = 10;

type RenderingEnv = Record<string, string | undefined>;

type PdfRuntime = { configured: boolean; mode?: string | null };

export function assertProductionReceiptRenderMode(
  mode: string | null | undefined,
): void {
  if (mode !== "production") {
    throw new ApiHttpError(
      503,
      "Updated receipt PDF rendering requires DocRaptor production mode (set PDF_STUDIO_DOCRAPTOR_MODE=production).",
    );
  }
}

export function receiptFileRenderingOn(
  options: { env?: RenderingEnv; runtime?: PdfRuntime } = {},
): boolean {
  if ((options.env ?? process.env).RECEIPT_FILE_RENDERING_ENABLED !== "true") {
    return false;
  }

  const runtime = options.runtime ?? resolvePdfStudioDocRaptorRuntime();

  if (!runtime.configured) {
    return false;
  }

  try {
    assertProductionReceiptRenderMode(runtime.mode ?? null);
  } catch {
    return false;
  }

  return true;
}

export interface ReceiptRenderer {
  render: (input: {
    html: string;
    title: string;
    fileId: string;
    tenantId: string;
  }) => Promise<Uint8Array>;
}

export type ReceiptFileJobClient = ReceiptFileStoreClient & {
  rpc: (
    fn: string,
    args?: JsonObject,
  ) => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

type ReceiptFileJobDbClient = AdminSupabaseClient | ReceiptFileJobClient;

type ReceiptFileRpcCall =
  | { fn: "gift_receipt_file_hold"; args: Record<string, never> }
  | {
      fn: "gift_receipt_file_claim";
      args: {
        p_limit: number;
        p_max_template: number;
        p_claimed: string[];
      };
    }
  | {
      fn: "gift_receipt_file_finish";
      args: {
        p_file_id: string;
        p_claim_token: string;
        p_sha256: string;
        p_byte_size: number;
      };
    }
  | {
      fn: "gift_receipt_file_fail";
      args: {
        p_file_id: string;
        p_claim_token: string;
        p_reason: string;
      };
    };

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  z.json().optional(),
);

export type ReceiptFileJobResult =
  | { outcome: "held"; held: number }
  | {
      outcome: "ran";
      claimed: number;
      ready: number;
      failed: number;
      skipped: number;
      due?: number | null;
      oldestDueSeconds?: number | null;
    };

const claimAnswerSchema = z.object({
  rows: z.array(z.json()).catch([]),
  put_off: z.number().catch(0),
  due: z.number().optional(),
  oldest_due_seconds: z.number().nullish(),
});

const claimedIdSchema = z.object({ id: z.string() });

const claimIdentitySchema = z.object({
  id: z.string().min(1),
  claim_token: z.string().min(1),
});

const claimedFileSchema = claimIdentitySchema
  .extend({
    tenant_id: z.string().min(1),
    template_version: z.number().int(),
    storage_key: z.string().min(1),
    stored: z.boolean(),
    facts: receiptFileFactsSchema,
    lines: z.array(receiptFileLineSchema),
    replaces_prior: z.boolean().optional(),
    follows_a_receipt: z.boolean().optional(),
  })
  .refine(
    (row) =>
      row.template_version < 2 ||
      receiptFileTemplate(row.template_version) === null ||
      row.replaces_prior !== undefined,
    { error: "A template-2 claim states whether it replaces a receipt." },
  )
  .refine(
    (row) =>
      row.template_version < 3 ||
      receiptFileTemplate(row.template_version) === null ||
      (row.follows_a_receipt !== undefined &&
        row.lines.every((line) => line.statement !== undefined)),
    { error: "A claim for a receipt with a statement carries its answers." },
  )
  .transform((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    templateVersion: row.template_version,
    storageKey: row.storage_key,
    claimToken: row.claim_token,
    stored: row.stored,
    input: {
      facts: row.facts,
      lines: row.lines,
      replacesPrior: row.replaces_prior ?? false,
      followsReceipt: row.follows_a_receipt ?? false,
    },
  }));

type ClaimedFile = z.infer<typeof claimedFileSchema>;

type ClaimIdentity = Pick<ClaimedFile, "id" | "claimToken">;

function isPdf(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength > 4 &&
    bytes.byteLength <= RECEIPT_FILE_MAX_BYTES &&
    new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-"
  );
}

export async function resolveProductionReceiptRenderer(
  options: {
    env?: RenderingEnv;
    runtime?: PdfRuntime;
    getClient?: () => Promise<DocRaptorClient | null | undefined>;
  } = {},
): Promise<ReceiptRenderer | null> {
  if (!receiptFileRenderingOn({ env: options.env, runtime: options.runtime })) {
    return null;
  }

  const client = await (options.getClient ?? getPdfStudioDocRaptorClient)();

  if (!client) {
    return null;
  }

  return {
    async render({ html, title, fileId, tenantId }) {
      const key = `gift-receipt-file/${tenantId}/${fileId}`;

      const result = await client.renderSync({
        html,
        media: "print",
        name: title,
        tag: key,
        idempotency: { key, scope: "gift-receipt-file", recordId: fileId },
      });

      if (result.request.test) {
        throw new Error("The PDF provider rendered in test mode.");
      }

      return result.pdf;
    },
  };
}

async function call(
  client: ReceiptFileJobDbClient,
  request: ReceiptFileRpcCall,
): Promise<JsonObject> {
  let response: {
    data: unknown;
    error: { code?: string; message?: string } | null;
  };

  if ("from" in client) {
    switch (request.fn) {
      case "gift_receipt_file_hold": {
        response = await client.rpc("gift_receipt_file_hold");
        break;
      }

      case "gift_receipt_file_claim": {
        response = await client.rpc("gift_receipt_file_claim", request.args);
        break;
      }

      case "gift_receipt_file_finish": {
        response = await client.rpc("gift_receipt_file_finish", request.args);
        break;
      }

      case "gift_receipt_file_fail": {
        response = await client.rpc("gift_receipt_file_fail", request.args);
        break;
      }

      default: {
        const exhaustive: never = request;

        throw new Error(
          `Unexpected receipt file RPC: ${JSON.stringify(exhaustive)}`,
        );
      }
    }
  } else {
    response = await client.rpc(request.fn, request.args);
  }

  const parsed = jsonObjectSchema.safeParse(response.data);

  if (response.error || !parsed.success) {
    throw new Error(`${request.fn}: ${response.error?.message ?? "no answer"}`);
  }

  return parsed.data;
}

async function giveBack(
  client: ReceiptFileJobDbClient,
  file: ClaimIdentity,
  reason: "render_failed" | "template_unknown",
) {
  await call(client, {
    fn: "gift_receipt_file_fail",
    args: {
      p_file_id: file.id,
      p_claim_token: file.claimToken,
      p_reason: reason,
    },
  }).catch(() => null);
}

type FileOutcome = "ready" | "failed" | "skipped";

async function makeFile(
  client: ReceiptFileJobDbClient,
  renderer: ReceiptRenderer,
  value: Json,
): Promise<FileOutcome> {
  const parsed = claimedFileSchema.safeParse(value);

  if (!parsed.success) {
    const identity = claimIdentitySchema.safeParse(value);

    if (!identity.success) {
      return "skipped";
    }

    await giveBack(
      client,
      { id: identity.data.id, claimToken: identity.data.claim_token },
      "render_failed",
    );

    return "failed";
  }

  const file = parsed.data;

  try {
    if (!file.stored) {
      const template = receiptFileTemplate(file.templateVersion);

      if (!template) {
        await giveBack(client, file, "template_unknown");

        return "failed";
      }

      const { html, title } = template(file.input);

      const rendered = await renderer.render({
        html,
        title,
        fileId: file.id,
        tenantId: file.tenantId,
      });

      if (!isPdf(rendered)) {
        throw new Error("The renderer did not return a PDF.");
      }

      await storeReceiptFileIfAbsent(
        client,
        file.storageKey,
        rendered,
        receiptProjectionDigest(
          file.input.lines.flatMap((line) =>
            line.kind === "worker"
              ? [[line.line_number, receiptFileLineName(line)] as const]
              : [],
          ),
        ),
      );
    }

    const bytes = await readReceiptFile(client, file.storageKey);

    if (!bytes) {
      throw new Error("No object is stored at the file's key.");
    }

    const finished = await call(client, {
      fn: "gift_receipt_file_finish",
      args: {
        p_file_id: file.id,
        p_claim_token: file.claimToken,
        p_sha256: receiptFileSha256(bytes),
        p_byte_size: bytes.byteLength,
      },
    });

    if (finished.outcome === "ready" || finished.outcome === "already_ready") {
      return "ready";
    }

    if (
      finished.outcome === "stale_claim" ||
      finished.outcome === "not_found"
    ) {
      return "skipped";
    }

    throw new Error(
      `gift_receipt_file_finish: ${JSON.stringify(finished.outcome)}`,
    );
  } catch {
    await giveBack(client, file, "render_failed");

    return "failed";
  }
}

export async function runReceiptFileJob(input: {
  client: ReceiptFileJobDbClient;
  resolveRenderer: () => Promise<ReceiptRenderer | null>;
  limit?: number;
  budgetMs?: number;
  now?: () => number;
}): Promise<ReceiptFileJobResult> {
  const { client } = input;
  const renderer = await input.resolveRenderer();

  if (!renderer) {
    const held = await call(client, {
      fn: "gift_receipt_file_hold",
      args: {},
    });

    const heldCount = z.number().safeParse(held.held);

    return {
      outcome: "held",
      held: heldCount.success ? heldCount.data : 0,
    };
  }

  const now = input.now ?? Date.now;
  const limit = input.limit ?? Number.POSITIVE_INFINITY;
  const deadline = now() + (input.budgetMs ?? RECEIPT_FILE_JOB_BUDGET_MS);
  const claimedFiles: string[] = [];

  const claim = async (files: 0 | 1) =>
    claimAnswerSchema.parse(
      await call(client, {
        fn: "gift_receipt_file_claim",
        args: {
          p_limit: files,
          p_max_template: RECEIPT_FILE_HIGHEST_TEMPLATE,
          p_claimed: [...claimedFiles],
        },
      }),
    );

  const result = {
    outcome: "ran" as const,
    claimed: 0,
    ready: 0,
    failed: 0,
    skipped: 0,
  };

  let failuresInARow = 0;
  let queue: z.infer<typeof claimAnswerSchema> | null = null;

  while (
    result.claimed < limit &&
    failuresInARow < RECEIPT_FILE_FAILURE_STOP &&
    now() < deadline
  ) {
    const answer = await claim(1);

    if (answer.rows.length === 0 && answer.put_off === 0) {
      queue = answer;
      break;
    }

    result.claimed += answer.rows.length;

    for (const value of answer.rows) {
      const file = claimedIdSchema.safeParse(value);

      if (file.success) {
        claimedFiles.push(file.data.id);
      }

      const outcome = await makeFile(client, renderer, value);
      result[outcome] += 1;
      failuresInARow = outcome === "failed" ? failuresInARow + 1 : 0;
    }
  }

  queue ??= await claim(0).catch(() => null);

  return {
    ...result,
    due: queue ? queue.due : null,
    oldestDueSeconds: queue ? queue.oldest_due_seconds : null,
  };
}
