import { NextResponse } from "next/server";

export const SUPPORT_LIMIT = 100;

export function supportArgs(tenantId: string, donorIds: string[] | null) {
  return { p_tenant: tenantId, p_donor_ids: donorIds, p_limit: SUPPORT_LIMIT };
}

export const GET = async () =>
  NextResponse.json({ error: "Not built yet." }, { status: 501 });
