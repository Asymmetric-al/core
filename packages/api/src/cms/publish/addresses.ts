import type { PublishReadClient } from "./reads";

type Scope = { tenantId: string; siteId: string };

export async function isAddressSource(
  client: PublishReadClient,
  input: Scope,
  releaseId: string,
) {
  const { data, error } = await client.rpc("web_studio_address_source", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_release_id: releaseId,
  });

  return error ? undefined : data;
}

export function searchAddressTargets(
  client: PublishReadClient,
  input: Scope & { docId?: string | undefined; search: string; offset: number },
) {
  return client.rpc("web_studio_address_targets", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_page_doc_id: input.docId ?? null,
    p_search: input.search,
    p_offset: input.offset,
  });
}

export function readOldAddresses(
  client: PublishReadClient,
  input: Scope & { docId: string; offset: number },
) {
  return client.rpc("web_studio_old_addresses", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_page_doc_id: input.docId,
    p_offset: input.offset,
  });
}

export function repairAddress(
  client: PublishReadClient,
  input: Scope & {
    path: string;
    targetReleaseId: string | null;
    revision: string | null;
    requestKey: string;
  },
) {
  return client.rpc("repair_site_address", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_path: input.path,
    p_target_release_id: input.targetReleaseId,
    p_revision: input.revision,
    p_request_key: input.requestKey,
  });
}

export function withdrawToPage(
  client: PublishReadClient,
  input: Scope & {
    docId: string;
    reason: string;
    expectedReleaseId: string;
    replacementReleaseId: string;
  },
) {
  return client.rpc("withdraw_site_page_to", {
    p_tenant_id: input.tenantId,
    p_site_id: input.siteId,
    p_doc_id: input.docId,
    p_reason: input.reason,
    p_expected_release_id: input.expectedReleaseId,
    p_target_release_id: input.replacementReleaseId,
  });
}
