import type { RequestSessionClient } from "../shared/request-session-client";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

import { isRecord } from "../shared/json-coerce";

async function latestInChain<T extends { id: string }>(
  read: (parent?: string) => Promise<T | null>,
) {
  let row = await read();
  const visited = new Set<string>();

  while (row) {
    if (visited.has(row.id)) {
      throw new Error("Receipt delivery history contains a cycle.");
    }

    visited.add(row.id);
    const child = await read(row.id);

    if (!child) {
      break;
    }

    row = child;
  }

  return row;
}

export async function readReceiptAttempt(
  client: AdminSupabaseClient,
  tenantId: string,
  stagedGiftId: string,
  key?: string,
) {
  const scoped = () =>
    client
      .from("email_send_logs")
      .select("id,status,idempotency_key,resend_of,metadata")
      .eq("tenant_id", tenantId)
      .eq("purpose", "receipt")
      .eq("staged_gift_id", stagedGiftId)
      .eq("source_kind", "staged_gift")
      .eq("source_id", stagedGiftId);

  const read = async (query: ReturnType<typeof scoped>) => {
    const { data, error } = await query
      .order("requested_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error("Could not read the receipt delivery history.");
    }

    return data;
  };

  if (key) {
    return await read(scoped().eq("idempotency_key", key));
  }

  return await latestInChain((parent) =>
    read(parent ? scoped().eq("resend_of", parent) : scoped()),
  );
}

export async function readGiftReceiptAttempt(
  client: AdminSupabaseClient,
  tenantId: string,
  stagedGiftId: string,
  id?: string,
) {
  const read = async (parent?: string) => {
    let query = client
      .from("email_send_logs")
      .select(
        "id,status,purpose,recipient_id,idempotency_key,resend_of,source_id,error_code,metadata",
      )
      .eq("tenant_id", tenantId)
      .eq("staged_gift_id", stagedGiftId)
      .in("purpose", ["receipt", "updated_receipt"]);

    if (id) {
      query = query.eq("id", id);
    }

    if (parent) {
      query = query.eq("resend_of", parent);
    }

    const { data, error } = await query
      .order("requested_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error("Could not read the gift's receipt delivery.");
    }

    return data;
  };

  return id ? await read() : await latestInChain(read);
}

export async function readStaffGiftReceiptAttempt(
  client: Pick<RequestSessionClient, "from">,
  tenantId: string,
  stagedGiftId: string,
  attemptId?: string,
) {
  const read = async (parent?: string) => {
    let query = client
      .from("email_send_logs")
      .select("id,status,purpose,recipient_id,resend_of,error_code")
      .eq("tenant_id", tenantId)
      .eq("staged_gift_id", stagedGiftId)
      .in("purpose", ["receipt", "updated_receipt"]);

    if (attemptId) {
      query = query.eq("id", attemptId);
    }

    if (parent) {
      query = query.eq("resend_of", parent);
    }

    const { data, error } = await query
      .order("requested_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error("Could not read the gift's receipt delivery.");
    }

    return data;
  };

  return attemptId ? await read() : await latestInChain(read);
}

export function isLinkedReceiptReplay(
  latest: Awaited<ReturnType<typeof readGiftReceiptAttempt>>,
  parentId: string,
  requestKey: string,
) {
  return (
    latest?.resend_of === parentId &&
    isRecord(latest.metadata) &&
    latest.metadata.receipt_resend_request_key === requestKey
  );
}
