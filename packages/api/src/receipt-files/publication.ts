import { createHash } from "node:crypto";

import { z } from "zod";

import { loadWorkerReceiptNames } from "../admin/contribution-operations/worker-public-names";
import { RECEIPT_FILE_BUCKET } from "../storage/receipt-file-store";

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
      missionary_id: z.uuid().nullish(),
      fund_id: z.uuid().nullish(),
      restriction_class: z.string().nullish(),
      is_fee_cover: z.boolean().optional(),
    }),
  )
  .nonempty();

export async function receiptFileMayBeReleased(
  client: AdminSupabaseClient,
  tenantId: string,
  key: string,
  snapshot: unknown,
) {
  const parsed = references.safeParse(snapshot);
  if (!parsed.success) return false;
  const lines = parsed.data;
  const funds = [
    ...new Set(
      lines.flatMap((l) => (l.fund_id && !l.missionary_id ? [l.fund_id] : [])),
    ),
  ];
  const owners = new Map<string, string | null>();
  if (funds.length) {
    const { data, error } = await client
      .from("funds")
      .select("id, missionary_id")
      .eq("tenant_id", tenantId)
      .in("id", funds);
    if (error) throw new Error("Could not verify receipt fund ownership.");
    for (const fund of data ?? []) owners.set(fund.id, fund.missionary_id);
    if (owners.size !== funds.length) return false;
  }
  const workers = lines.flatMap((l) => {
    const id = l.missionary_id ?? (l.fund_id ? owners.get(l.fund_id) : null);
    return id ? [{ line: l.line_number, id }] : [];
  });
  const { data, error } = await client.storage
    .from(RECEIPT_FILE_BUCKET)
    .info(key);
  if (error || !data) return false;
  const printed = data.metadata?.receiptProjection;
  if (printed === undefined) {
    return (
      !workers.length &&
      lines.every(
        (line) => !line.fund_id || line.restriction_class || line.is_fee_cover,
      )
    );
  }
  const name = await loadWorkerReceiptNames(
    client,
    tenantId,
    workers.map((w) => w.id),
  );
  const expected = receiptProjectionDigest(
    workers.map((w) => [w.line, name(w.id)]),
  );
  return printed === expected;
}
