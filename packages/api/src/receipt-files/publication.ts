import { createHash } from "node:crypto";

import { z } from "zod";

import { loadWorkerReceiptNames } from "../admin/contribution-operations/worker-public-names";
import {
  RECEIPT_FILE_BUCKET,
  isNotStored,
} from "../storage/receipt-file-store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Json } from "@asym/database/types";

type PrintedWorker = readonly [number, string];

export function receiptProjectionDigest(lines: PrintedWorker[]) {
  return createHash("sha256")
    .update(JSON.stringify([...lines].sort(([a], [b]) => a - b)))
    .digest("hex");
}

const references = z
  .array(
    z.object({
      line_number: z.number().int().positive(),
      missionary_id: z.guid().nullish(),
      fund_id: z.guid().nullish(),
      label: z.string().nullable().catch(null).optional(),
    }),
  )
  .nonempty();

export const receiptJsonSchema: z.ZodType<Json> = z.json();

const storageInfoSchema = z.object({
  metadata: z
    .object({
      receiptProjection: receiptJsonSchema.optional(),
    })
    .nullish(),
});

function isString(value: Json | undefined): value is string {
  return typeof value === "string";
}

export async function receiptFilePublication(
  client: AdminSupabaseClient,
  tenantId: string,
  key: string,
  snapshot: Json | undefined,
) {
  const parsed = references.safeParse(snapshot);

  if (!parsed.success) {
    return "withheld";
  }

  const lines = parsed.data;

  const { data, error } = await client.storage
    .from(RECEIPT_FILE_BUCKET)
    .info(key);

  if (error) {
    return isNotStored(error) ? "missing" : "unavailable";
  }

  const parsedInfo = storageInfoSchema.safeParse(data);

  if (!parsedInfo.success) {
    return "missing";
  }

  const printed = parsedInfo.data.metadata?.receiptProjection;

  if (printed === undefined) {
    return lines.every((line) => !line.missionary_id && !line.fund_id)
      ? "permitted"
      : "withheld";
  }

  const fundIds = [
    ...new Set(
      lines.flatMap((line) =>
        line.fund_id && !line.missionary_id ? [line.fund_id] : [],
      ),
    ),
  ];

  const owners = new Map<string, string | null>();

  if (fundIds.length) {
    const { data: fundRows, error: fundError } = await client
      .from("funds")
      .select("id, missionary_id")
      .eq("tenant_id", tenantId)
      .in("id", fundIds);

    if (fundError) {
      throw new Error("Could not verify receipt fund ownership.");
    }

    for (const fund of fundRows ?? []) {
      owners.set(fund.id, fund.missionary_id);
    }

    if (owners.size !== fundIds.length) {
      return "withheld";
    }
  }

  const workers = lines.flatMap((line) => {
    const id =
      line.missionary_id ?? (line.fund_id ? owners.get(line.fund_id) : null);

    const frozenLabel =
      line.missionary_id && line.label !== null && line.label !== undefined
        ? line.label
        : null;

    return id ? [{ line: line.line_number, id, frozenLabel }] : [];
  });

  const name = await loadWorkerReceiptNames(
    client,
    tenantId,
    workers.map((worker) => worker.id),
  );

  const expected = receiptProjectionDigest(
    workers.map((worker) => [worker.line, name(worker.id)]),
  );

  if (printed === expected) {
    return "permitted";
  }

  if (
    !isString(printed) ||
    !workers.some(
      ({ id, frozenLabel }) =>
        frozenLabel !== null && frozenLabel !== "" && frozenLabel !== name(id),
    )
  ) {
    return "withheld";
  }

  const frozen = await client
    .from("gift_receipt_files")
    .select("receipt_file_frozen_projection")
    .eq("tenant_id", tenantId)
    .eq("storage_key", key)
    .maybeSingle();

  if (frozen.error) {
    throw new Error("Could not verify the frozen receipt projection.");
  }

  return frozen.data?.receipt_file_frozen_projection === printed
    ? "permitted"
    : "withheld";
}

export async function receiptFileMayBeReleased(
  ...input: Parameters<typeof receiptFilePublication>
) {
  return (await receiptFilePublication(...input)) === "permitted";
}
