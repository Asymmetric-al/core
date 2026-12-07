import { loadWorkerReceiptNames } from "../admin/contribution-operations/worker-public-names";
import {
  resolveSharedFundDisplayName,
  SHARED_GENERAL_FUND_NAME,
  SHARED_FEE_COVER_FUND_NAME,
} from "../admin/contribution-shared/row-contract";

import type { ReceiptSnapshotContentV1 } from "../admin/contribution-operations/receipt-delivery";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export async function projectLegacyReceiptMail(
  client: AdminSupabaseClient,
  tenantId: string,
  content: ReceiptSnapshotContentV1,
) {
  const lines = content.designationLines;
  const ids = [
    ...new Set(lines.flatMap((line) => (line.fundId ? [line.fundId] : []))),
  ].filter((id) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  );
  const result = ids.length
    ? await client
        .from("funds")
        .select("id, name, system_purpose, missionary_id")
        .eq("tenant_id", tenantId)
        .in("id", ids)
    : { data: [], error: null };
  if (result.error)
    throw new Error("Could not verify the funds on the corrected receipt.");
  const funds = new Map((result.data ?? []).map((f) => [f.id, f]));
  const publicName = await loadWorkerReceiptNames(client, tenantId, [
    ...lines.map((line) => line.missionaryId),
    ...Array.from(funds.values(), (f) => f.missionary_id),
  ]);
  let changed = false;
  const designationLines = lines.map((line) => {
    const fund = line.fundId ? funds.get(line.fundId) : null;
    const fundName = fund
      ? fund.missionary_id
        ? publicName(fund.missionary_id)
        : resolveSharedFundDisplayName(fund)
      : !line.fundId &&
          [SHARED_GENERAL_FUND_NAME, SHARED_FEE_COVER_FUND_NAME].includes(
            line.fundName,
          )
        ? line.fundName
        : "Project";
    const missionaryName =
      line.missionaryId && line.missionaryName
        ? publicName(line.missionaryId)
        : null;
    if (fundName === line.fundName && missionaryName === line.missionaryName)
      return line;
    changed = true;
    return { ...line, fundName, missionaryName };
  });
  return changed ? { ...content, designationLines } : content;
}
