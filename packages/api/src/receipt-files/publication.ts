import { createHash } from "node:crypto";

import { z } from "zod";

import { loadWorkerReceiptNames } from "../admin/contribution-operations/worker-public-names";
import {
  RECEIPT_FILE_BUCKET,
  isNotStored,
} from "../storage/receipt-file-store";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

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
      label: z.unknown().optional(),
    }),
  )
  .nonempty();

export async function receiptFilePublication(
  client: AdminSupabaseClient,
  tenantId: string,
  key: string,
  snapshot: unknown,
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

  if (!data) {
    return "missing";
  }

  const printed = data.metadata?.receiptProjection;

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
    const { data, error } = await client
      .from("funds")
      .select("id, missionary_id")
      .eq("tenant_id", tenantId)
      .in("id", fundIds);

    if (error) {
      throw new Error("Could not verify receipt fund ownership.");
    }

    for (const fund of data ?? []) {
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
      line.missionary_id && typeof line.label === "string" ? line.label : null;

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
    typeof printed !== "string" ||
    !workers.some(
      ({ id, frozenLabel }) => frozenLabel && frozenLabel !== name(id),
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
