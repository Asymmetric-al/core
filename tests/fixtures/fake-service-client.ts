/**
 * AL-2675 (WP2a sweep): an in-memory stand-in for the service-key Supabase
 * client, enough for the queries the sweep moved to membership. `from(table)`
 * answers from fixture rows through the strict flat-row engine in
 * `packages/api/tests/fixtures/strict-table-client.ts`, which throws on an
 * unknown table, an embed or alias in `select` and a dotted column rather
 * than answer what it cannot model;
 * `rpc("tenant_member_directory")` answers as the member directory does, and
 * `rpc("tenant_member_profiles")`
 * answers from fixture memberships joined to profiles by login, as the SQL
 * function does: its filters, ordered by membership id, a page of `p_limit`
 * (1,000 at most) after `p_after_membership_id`. Like the Data API, that RPC
 * returns at most `maxRows` rows per response (`DATA_API_MAX_ROWS` unless
 * the test sets a lower cap) and cuts the rest without an error (council
 * round 1 on WP2a, F7; round 2, R2). The cap applies to that RPC only: `from()`
 * reads are not capped unless `capFromReads` asks for it. Every `from` and
 * `rpc` call is recorded.
 */
import {
  StrictTableQuery,
  strictTableClient,
} from "../../packages/api/tests/fixtures/strict-table-client";

import { isText } from "../../packages/auth/guards";
import type { JsonObject } from "../../packages/database/types/json";

type MemberFilters = {
  p_tenant_id?: string;
  p_profile_ids?: string[] | null;
  p_user_ids?: string[] | null;
  p_role?: string | null;
  p_tenant_admin?: boolean | null;
  p_include_revoked?: boolean | null;
  p_after_membership_id?: string | null;
  p_limit?: number | string | null;
};

type FakeLogin = { id: string; email: string | null };

export interface FakeMembership {
  id: string;
  user_id: string;
  tenant_id: string;
  role: "donor" | "missionary" | "staff";
  staff_role: string | null;
  is_tenant_admin: boolean;
  is_active: boolean;
  updated_at?: string;
}

export interface FakeServiceData {
  tables: Record<string, JsonObject[]> & {
    profiles?: (JsonObject & {
      id: string;
      first_name?: string | null;
      last_name?: string | null;
    })[];
  };
  memberships: FakeMembership[];
  logins?: FakeLogin[];
}

function loginEmail(data: FakeServiceData, userId: string) {
  return data.logins?.find((login) => login.id === userId)?.email ?? null;
}

/** `max_rows` in supabase/config.toml: the Data API's cut on any response. */
export const DATA_API_MAX_ROWS = 1000;

/**
 * `public.tenant_member_directory(tenant)`'s rows, as the SQL function
 * returns them on the caller's token: every live member of the tenant with
 * its profile's display name and its login's email (council round 1 on WP2a,
 * F8). The function's check of the caller's staff row is proved on the real
 * stack.
 */
function directoryRows(data: FakeServiceData, tenantId: string | undefined) {
  const profiles = data.tables.profiles ?? [];

  const text = (value: unknown) =>
    isText(value) && value.trim() ? value.trim() : null;

  return data.memberships
    .filter((m) => m.tenant_id === tenantId && m.is_active)
    .map((m) => {
      const profile = profiles.find((p) => p.user_id === m.user_id);

      return {
        membership_id: m.id,
        user_id: m.user_id,
        profile_id: profile?.id ?? null,
        display_name:
          text(profile?.display_name) ??
          text(profile?.full_name) ??
          text(
            [profile?.first_name, profile?.last_name].filter(Boolean).join(" "),
          ),
        email: loginEmail(data, m.user_id),
        role: m.role,
        staff_role: m.staff_role,
        is_tenant_admin: m.is_tenant_admin,
        updated_at: m.updated_at ?? "2026-11-23T00:00:00.000Z",
      };
    });
}

export function fakeServiceClient(
  data: FakeServiceData,
  options: { maxRows?: number; capFromReads?: boolean } = {},
) {
  const maxRows = options.maxRows ?? DATA_API_MAX_ROWS;

  const tables = strictTableClient(data.tables, {
    cap: options.capFromReads ? maxRows : null,
  });

  const calls = tables.calls;

  const client = {
    calls,
    from: (table: string) => tables.from(table),
    rpc(fn: string, args: MemberFilters) {
      calls.push(`rpc:${fn}`);

      if (fn === "tenant_member_directory") {
        return new StrictTableQuery(
          "tenant_member_directory",
          directoryRows(data, args.p_tenant_id),
        );
      }

      if (fn === "support_member_names") {
        const profileIds = args.p_profile_ids ?? [];
        const profiles = data.tables.profiles ?? [];
        const seen = new Set<string>();

        const rows = data.memberships
          .filter((m) => m.tenant_id === args.p_tenant_id)
          .flatMap((m) => {
            const profile = profiles.find((p) => p.user_id === m.user_id);

            if (!profile) {
              return [];
            }

            const id = profile.id;

            if (!profileIds.includes(id) || seen.has(id)) {
              return [];
            }

            seen.add(id);

            return [
              {
                profile_id: id,
                first_name: profile.first_name ?? null,
                last_name: profile.last_name ?? null,
              },
            ];
          });

        return Promise.resolve({ data: rows, error: null });
      }

      if (fn === "tenant_login_emails") {
        const asked = args.p_user_ids ?? [];

        const members = new Set(
          data.memberships
            .filter((m) => m.tenant_id === args.p_tenant_id && m.is_active)
            .map((m) => m.user_id),
        );

        const rows = asked.flatMap((id) => {
          const email = members.has(id) ? loginEmail(data, id) : null;

          return email === null ? [] : [{ user_id: id, email }];
        });

        return Promise.resolve({ data: rows, error: null });
      }

      if (fn !== "tenant_member_profiles") {
        return Promise.resolve({
          data: null,
          error: { message: `unknown rpc ${fn}` },
        });
      }

      const profileIds = args.p_profile_ids;
      const userIds = args.p_user_ids;
      const role = args.p_role ?? null;
      const tenantAdmin = args.p_tenant_admin ?? null;
      const after = args.p_after_membership_id ?? null;
      const limit = Math.min(Math.max(Number(args.p_limit ?? 1000), 1), 1000);
      const profiles = data.tables.profiles ?? [];

      const rows = [...data.memberships]
        .sort((a, b) => {
          if (a.id === b.id) {
            return 0;
          }

          return a.id < b.id ? -1 : 1;
        })
        .filter(
          (m) =>
            m.tenant_id === args.p_tenant_id &&
            (args.p_include_revoked === true || m.is_active) &&
            (role === null || m.role === role) &&
            (tenantAdmin === null || m.is_tenant_admin === tenantAdmin) &&
            (after === null || m.id > after),
        )
        .flatMap((m) => {
          const profile = profiles.find((p) => p.user_id === m.user_id);

          if (!profile) {
            return [];
          }

          if (profileIds && !profileIds.includes(profile.id)) {
            return [];
          }

          if (userIds && !userIds.includes(m.user_id)) {
            return [];
          }

          return [
            {
              membership_id: m.id,
              user_id: m.user_id,
              profile_id: profile.id,
              role: m.role,
              staff_role: m.staff_role,
              is_tenant_admin: m.is_tenant_admin,
              is_live: m.is_active,
            },
          ];
        });

      return Promise.resolve({
        data: rows.slice(0, Math.min(limit, maxRows)),
        error: null,
      });
    },
  };

  return client;
}

/** One `tenant_member_profiles` row, for tests that mock `rpc` directly. */
export function memberRow(input: {
  profileId: string;
  userId?: string;
  role?: "donor" | "missionary" | "staff";
  staffRole?: string | null;
  isTenantAdmin?: boolean;
  isLive?: boolean;
}) {
  const role = input.role ?? "staff";
  const defaultStaffRole = role === "staff" ? "development" : null;

  return {
    membership_id: `membership-${input.profileId}`,
    user_id: input.userId ?? `user-${input.profileId}`,
    profile_id: input.profileId,
    role,
    staff_role:
      input.staffRole === undefined ? defaultStaffRole : input.staffRole,
    is_tenant_admin: input.isTenantAdmin ?? false,
    is_live: input.isLive ?? true,
  };
}
