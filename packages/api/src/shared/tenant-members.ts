import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { STAFF_SUBROLES } from "../admin/members/command-answers";

import type {
  Database,
  MembershipRole,
  StaffSubrole,
} from "@asym/database/types";

/**
 * The people of one tenant, read from membership (AL-2675, the WP2a sweep;
 * plan 12 WP2, the WP2a paragraph; audit NR-68). A profile holds one tenant
 * at most and a person may now hold memberships in two, so no server query
 * filters `profiles` on `tenant_id` or `role`: it asks
 * `public.tenant_member_profiles` (service key only) which memberships the
 * tenant holds, then reads profiles by id.
 *
 * Council round 1 on WP2a, F7: the function filters by class and by the
 * administrator flag in SQL, and answers in pages ordered by membership id.
 * `listTenantMembers` reads every page, so a tenant with more members than
 * the Data API returns in one response (`max_rows`) is never cut silently.
 * It reads until a page comes back empty (council round 2 on WP2a, R2):
 * `max_rows` is a dashboard setting on hosted Supabase, so a short page does
 * not prove the end.
 */
export interface TenantMember {
  membershipId: string;
  userId: string;
  profileId: string;
  role: MembershipRole;
  staffRole: StaffSubrole | null;
  isTenantAdmin: boolean;
  /** Live: active and not revoked. Only `includeRevoked` returns others. */
  isLive: boolean;
}

export interface TenantMemberQuery {
  profileIds?: readonly string[];
  userIds?: readonly string[];
  /** Also return revoked memberships, for history a record keeps (an author). */
  includeRevoked?: boolean;
  /** Only rows of this membership class. */
  role?: MembershipRole;
  /** Only rows whose tenant-administrator flag is this (a staff row's flag). */
  tenantAdmin?: boolean;
}

/**
 * Rows asked for per call. The function returns 1,000 at most; the Data
 * API may return fewer (`max_rows`, 1,000 in supabase/config.toml, a
 * dashboard setting on hosted Supabase). The reader goes on after the last
 * row it received until a page comes back empty, so neither cap can cut it.
 */
export const TENANT_MEMBER_PAGE_SIZE = 500;

type TenantMemberProfilesArgs =
  Database["public"]["Functions"]["tenant_member_profiles"]["Args"];

const membershipRoleSchema: z.ZodType<MembershipRole> = z.enum([
  "donor",
  "missionary",
  "staff",
]);

const staffSubroleSchema = z.enum(STAFF_SUBROLES);

const tenantMemberRowSchema = z.object({
  membership_id: z.string(),
  user_id: z.string(),
  profile_id: z.string(),
  role: membershipRoleSchema,
  staff_role: staffSubroleSchema.nullable(),
  is_tenant_admin: z.boolean(),
  is_live: z.boolean(),
});

const tenantMemberPageSchema = z.array(tenantMemberRowSchema);

type TenantMemberResponse = {
  data: unknown;
  error: { message: string } | null;
};

/** Any service-key client: only its `rpc` is used. */
export interface TenantMemberClient {
  rpc: (
    fn: "tenant_member_profiles",
    args: TenantMemberProfilesArgs,
  ) => PromiseLike<TenantMemberResponse>;
}

export function parseTenantMemberRows({
  data,
  error,
}: TenantMemberResponse): TenantMember[] {
  if (error) {
    throw new Error(`tenant_member_profiles failed: ${error.message}`);
  }

  if (!Array.isArray(data)) {
    throw new TypeError("tenant_member_profiles returned a non-array result");
  }

  const parsed = tenantMemberPageSchema.safeParse(data);

  if (!parsed.success) {
    throw new TypeError(
      "tenant_member_profiles returned an invalid member row",
    );
  }

  return parsed.data.map((row) => ({
    membershipId: row.membership_id,
    userId: row.user_id,
    profileId: row.profile_id,
    role: row.role,
    staffRole: row.staff_role,
    isTenantAdmin: row.is_tenant_admin,
    isLive: row.is_live,
  }));
}

export async function listTenantMembers(
  client: TenantMemberClient,
  tenantId: string,
  query: TenantMemberQuery = {},
): Promise<TenantMember[]> {
  if (query.profileIds?.length === 0 || query.userIds?.length === 0) {
    return [];
  }

  const members: TenantMember[] = [];
  let after: string | null = null;

  for (;;) {
    const response = await client.rpc(
      "tenant_member_profiles",
      rpcArgs("tenant_member_profiles", {
        p_tenant_id: tenantId,
        p_profile_ids: query.profileIds ? [...new Set(query.profileIds)] : null,
        p_user_ids: query.userIds ? [...new Set(query.userIds)] : null,
        p_include_revoked: query.includeRevoked ?? false,
        p_role: query.role ?? null,
        p_tenant_admin: query.tenantAdmin ?? null,
        p_after_membership_id: after,
        p_limit: TENANT_MEMBER_PAGE_SIZE,
      }),
    );

    const page = parseTenantMemberRows(response);
    const lastRow = page.at(-1);

    if (!lastRow) {
      break;
    }

    members.push(...page);
    const last = lastRow.membershipId;

    if (last === after) {
      throw new Error("tenant_member_profiles returned the same page twice");
    }

    after = last;
  }

  return members;
}

/** Those of `profileIds` whose login holds a membership in the tenant. */
export async function tenantMemberProfileIds(
  client: TenantMemberClient,
  tenantId: string,
  profileIds: readonly (string | null | undefined)[],
  options: { includeRevoked?: boolean } = {},
): Promise<string[]> {
  const ids = [
    ...new Set(profileIds.filter((id): id is string => Boolean(id))),
  ];

  if (ids.length === 0) {
    return [];
  }

  const members = await listTenantMembers(client, tenantId, {
    profileIds: ids,
    includeRevoked: options.includeRevoked,
  });

  return [...new Set(members.map((member) => member.profileId))];
}

/** Whether the profile's login holds a live membership in the tenant. */
export async function isTenantMemberProfile(
  client: TenantMemberClient,
  tenantId: string,
  profileId: string,
): Promise<boolean> {
  return (
    (await tenantMemberProfileIds(client, tenantId, [profileId])).length > 0
  );
}
