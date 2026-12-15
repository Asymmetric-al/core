export const STAFF_COMMITMENT_LIMIT = 50;

export function staffCommitmentsArgs(
  tenantId: string,
  filter: { donorId?: string | null; status?: string | null },
) {
  return {
    p_tenant: tenantId,
    p_donor: filter.donorId ?? null,
    p_status: filter.status ?? null,
    p_limit: STAFF_COMMITMENT_LIMIT,
  };
}

export function staffCancelArgs(
  tenantId: string,
  groupId: string,
  input: { reason: string; revision: number; key: string },
) {
  return {
    p_tenant: tenantId,
    p_group: groupId,
    p_reason: input.reason,
    p_rev: input.revision,
    p_key: input.key,
  };
}
