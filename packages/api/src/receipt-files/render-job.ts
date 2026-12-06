import { receiptFileTemplate, type ReceiptFileInput } from "./template";
import { assertProductionReceiptRenderMode } from "../admin/contribution-operations/receipt-pdf";
import {
  getPdfStudioDocRaptorClient,
  resolvePdfStudioDocRaptorRuntime,
} from "../pdf-templates/docraptor";
import { asString, isRecord } from "../shared/json-coerce";
import {
  RECEIPT_FILE_MAX_BYTES,
  readReceiptFile,
  receiptFileSha256,
  storeReceiptFileIfAbsent,
  type ReceiptFileStoreClient,
} from "../storage/receipt-file-store";

import type { DocRaptorClient } from "@asym/docraptor-client";

export const RECEIPT_FILE_JOB_LIMIT = 10;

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

export function receiptFileJobClient(client: unknown): ReceiptFileJobClient {
  return client as ReceiptFileJobClient;
}

export type ReceiptFileJobResult =
  | { outcome: "held"; held: number }
  | {
      outcome: "ran";
      claimed: number;
      ready: number;
      failed: number;
      skipped: number;
    };

interface ClaimedFile {
  id: string;
  tenantId: string;
  templateVersion: number;
  storageKey: string;
  claimToken: string;
  stored: boolean;
  input: ReceiptFileInput;
}

function claimedFile(value: unknown): ClaimedFile | null {
  if (!isRecord(value)) return null;
  const id = asString(value.id);
  const tenantId = asString(value.tenant_id);
  const storageKey = asString(value.storage_key);
  const claimToken = asString(value.claim_token);
  const templateVersion = value.template_version;
  if (
    !id ||
    !tenantId ||
    !storageKey ||
    !claimToken ||
    typeof templateVersion !== "number" ||
    !isRecord(value.facts) ||
    !Array.isArray(value.lines)
  ) {
    return null;
  }
  return {
    id,
    tenantId,
    templateVersion,
    storageKey,
    claimToken,
    stored: value.stored === true,
    input: {
      facts: value.facts as unknown as ReceiptFileInput["facts"],
      lines: value.lines as ReceiptFileInput["lines"],
    },
  };
}

function isPdf(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength > 4 &&
    bytes.byteLength <= RECEIPT_FILE_MAX_BYTES &&
    new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-"
  );
}

export function receiptFileRenderingOn(
  runtime: {
    configured: boolean;
    mode?: string | null;
  } = resolvePdfStudioDocRaptorRuntime(),
): boolean {
  if (!runtime.configured) return false;
  try {
    assertProductionReceiptRenderMode(runtime.mode ?? null);
  } catch {
    return false;
  }
  return true;
}

export async function resolveProductionReceiptRenderer(
  options: {
    runtime?: { configured: boolean; mode?: string | null };
    getClient?: () => Promise<DocRaptorClient | null | undefined>;
  } = {},
): Promise<ReceiptRenderer | null> {
  if (!receiptFileRenderingOn(options.runtime)) return null;
  const client = await (options.getClient ?? getPdfStudioDocRaptorClient)();
  if (!client) return null;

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

async function call(
  client: ReceiptFileJobClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { data, error } = await client.rpc(fn, args);
  if (error || !isRecord(data)) {
    throw new Error(`${fn}: ${error?.message ?? "no answer"}`);
  }
  return data;
}

async function giveBack(
  client: ReceiptFileJobClient,
  file: ClaimedFile,
  reason: "render_failed" | "template_unknown",
) {
  await call(client, "gift_receipt_file_fail", {
    p_file_id: file.id,
    p_claim_token: file.claimToken,
    p_reason: reason,
  }).catch(() => null);
}

export async function runReceiptFileJob(input: {
  client: ReceiptFileJobClient;
  resolveRenderer: () => Promise<ReceiptRenderer | null>;
  limit?: number;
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

  const claim = await call(client, "gift_receipt_file_claim", {
    p_limit: input.limit ?? RECEIPT_FILE_JOB_LIMIT,
  });
  const rows = Array.isArray(claim.rows) ? claim.rows : [];
  const result = {
    outcome: "ran" as const,
    claimed: rows.length,
    ready: 0,
    failed: 0,
    skipped: 0,
  };

  for (const value of rows) {
    const file = claimedFile(value);
    if (!file) {
      result.skipped += 1;
      continue;
    }

    let bytes: Uint8Array | null;
    try {
      if (file.stored) {
        bytes = await readReceiptFile(client, file.storageKey);
      } else {
        const template = receiptFileTemplate(file.templateVersion);
        if (!template) {
          await giveBack(client, file, "template_unknown");
          result.failed += 1;
          continue;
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
        await storeReceiptFileIfAbsent(client, file.storageKey, rendered);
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
      if (
        finished.outcome === "ready" ||
        finished.outcome === "already_ready"
      ) {
        result.ready += 1;
      } else if (
        finished.outcome === "stale_claim" ||
        finished.outcome === "not_found"
      ) {
        result.skipped += 1;
      } else {
        throw new Error(
          `gift_receipt_file_finish: ${String(finished.outcome)}`,
        );
      }
    } catch {
      await giveBack(client, file, "render_failed");
      result.failed += 1;
    }
  }

  return result;
}
