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
import { isRecord } from "../shared/json-coerce";
import {
  RECEIPT_FILE_MAX_BYTES,
  readReceiptFile,
  receiptFileSha256,
  storeReceiptFileIfAbsent,
} from "../storage/receipt-file-store";
import type { ReceiptFileStoreClient } from "../storage/receipt-file-store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { DocRaptorClient } from "@asym/docraptor-client";

export const RECEIPT_FILE_JOB_LIMIT = 10;
export const RECEIPT_FILE_JOB_BUDGET_MS = 180_000;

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
  render(input: {
    html: string;
    title: string;
    fileId: string;
    tenantId: string;
  }): Promise<Uint8Array>;
}

export type ReceiptFileJobClient = ReceiptFileStoreClient & {
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

type ReceiptFileJobDbClient = AdminSupabaseClient | ReceiptFileJobClient;

type ReceiptFileRpcName =
  | "gift_receipt_file_hold"
  | "gift_receipt_file_claim"
  | "gift_receipt_file_finish"
  | "gift_receipt_file_fail";

type ReceiptFileRpcArgs = {
  gift_receipt_file_hold: Record<string, never>;
  gift_receipt_file_claim: { p_limit: number; p_max_template: number };
  gift_receipt_file_finish: {
    p_file_id: string;
    p_claim_token: string;
    p_sha256: string;
    p_byte_size: number;
  };
  gift_receipt_file_fail: {
    p_file_id: string;
    p_claim_token: string;
    p_reason: string;
  };
};

export type ReceiptFileJobResult =
  | { outcome: "held"; held: number }
  | {
      outcome: "ran";
      claimed: number;
      ready: number;
      failed: number;
      skipped: number;
    };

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
  })
  .refine(
    (row) =>
      row.template_version < 2 ||
      receiptFileTemplate(row.template_version) === null ||
      row.replaces_prior !== undefined,
    { message: "A template-2 claim states whether it replaces a receipt." },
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

      if (result.request?.test === true) {
        throw new Error("The PDF provider rendered in test mode.");
      }

      return result.pdf;
    },
  };
}

async function call<Fn extends ReceiptFileRpcName>(
  client: ReceiptFileJobDbClient,
  fn: Fn,
  args: ReceiptFileRpcArgs[Fn],
): Promise<Record<string, unknown>> {
  const { data, error } = await ("from" in client
    ? fn === "gift_receipt_file_hold"
      ? client.rpc("gift_receipt_file_hold")
      : fn === "gift_receipt_file_claim"
        ? client.rpc(
            "gift_receipt_file_claim",
            args as ReceiptFileRpcArgs["gift_receipt_file_claim"],
          )
        : fn === "gift_receipt_file_finish"
          ? client.rpc(
              "gift_receipt_file_finish",
              args as ReceiptFileRpcArgs["gift_receipt_file_finish"],
            )
          : client.rpc(
              "gift_receipt_file_fail",
              args as ReceiptFileRpcArgs["gift_receipt_file_fail"],
            )
    : client.rpc(fn, args));

  if (error || !isRecord(data)) {
    throw new Error(`${fn}: ${error?.message ?? "no answer"}`);
  }

  return data;
}

async function giveBack(
  client: ReceiptFileJobDbClient,
  file: ClaimIdentity,
  reason: "render_failed" | "template_unknown",
) {
  await call(client, "gift_receipt_file_fail", {
    p_file_id: file.id,
    p_claim_token: file.claimToken,
    p_reason: reason,
  }).catch(() => null);
}

type FileOutcome = "ready" | "failed" | "skipped";

async function makeFile(
  client: ReceiptFileJobDbClient,
  renderer: ReceiptRenderer,
  value: unknown,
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
    let bytes: Uint8Array | null;

    if (file.stored) {
      bytes = await readReceiptFile(client, file.storageKey);
    } else {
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
          file.input.lines
            .filter((line) => line.kind === "worker")
            .map((line) => [line.line_number, receiptFileLineName(line)]),
        ),
      );
      bytes = await readReceiptFile(client, file.storageKey);
    }

    if (!bytes) {
      throw new Error("No object is stored at the file's key.");
    }

    const finished = await call(client, "gift_receipt_file_finish", {
      p_file_id: file.id,
      p_claim_token: file.claimToken,
      p_sha256: receiptFileSha256(bytes),
      p_byte_size: bytes.byteLength,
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

    throw new Error(`gift_receipt_file_finish: ${String(finished.outcome)}`);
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
    const held = await call(client, "gift_receipt_file_hold", {});

    return {
      outcome: "held",
      held: typeof held.held === "number" ? held.held : 0,
    };
  }

  const now = input.now ?? Date.now;
  const limit = input.limit ?? RECEIPT_FILE_JOB_LIMIT;
  const deadline = now() + (input.budgetMs ?? RECEIPT_FILE_JOB_BUDGET_MS);

  const result = {
    outcome: "ran" as const,
    claimed: 0,
    ready: 0,
    failed: 0,
    skipped: 0,
  };

  while (result.claimed < limit && now() < deadline) {
    const claim = await call(client, "gift_receipt_file_claim", {
      p_limit: 1,
      p_max_template: RECEIPT_FILE_HIGHEST_TEMPLATE,
    });

    const rows = Array.isArray(claim.rows) ? claim.rows : [];

    if (rows.length === 0) {
      break;
    }

    result.claimed += rows.length;

    for (const value of rows) {
      result[await makeFile(client, renderer, value)] += 1;
    }
  }

  return result;
}
