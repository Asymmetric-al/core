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

type Row = Record<string, unknown>;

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
  tables: Record<string, Row[]>;
  memberships: FakeMembership[];
}

/** `max_rows` in supabase/config.toml: the Data API's cut on any response. */
export const DATA_API_MAX_ROWS = 1000;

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
    from: tables.from,
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push(`rpc:${fn}`);

      if (fn === "tenant_member_directory") {
        return new StrictTableQuery(
          "tenant_member_directory",
          directoryRows(data, args.p_tenant_id as string),
        );
      }

      if (fn === "support_member_names") {
        const profileIds = (args.p_profile_ids as string[] | null) ?? [];
        const profiles = data.tables.profiles ?? [];
        const seen = new Set<string>();

        const rows = data.memberships
          .filter((m) => m.tenant_id === args.p_tenant_id)
          .flatMap((m) => {
            const profile = profiles.find((p) => p.user_id === m.user_id);

            if (!profile) {
              return [];
            }

            const id = profile.id as string;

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

      if (fn !== "tenant_member_profiles") {
        return Promise.resolve({
          data: null,
          error: { message: `unknown rpc ${fn}` },
        });
      }

      const profileIds = args.p_profile_ids as string[] | null;
      const userIds = args.p_user_ids as string[] | null;
      const role = (args.p_role ?? null) as string | null;
      const tenantAdmin = (args.p_tenant_admin ?? null) as boolean | null;
      const after = (args.p_after_membership_id ?? null) as string | null;
      const limit = Math.min(Math.max(Number(args.p_limit ?? 1000), 1), 1000);
      const profiles = data.tables.profiles ?? [];

      const rows = [...data.memberships]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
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

          if (profileIds && !profileIds.includes(profile.id as string)) {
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

/**
 * `public.tenant_member_directory(tenant)`'s rows, as the SQL function
 * returns them on the caller's token: every live member of the tenant with
 * its profile's display name and email (council round 1 on WP2a, F8). The
 * function's check of the caller's staff row is proved on the real stack.
 */
function directoryRows(data: FakeServiceData, tenantId: string) {
  const profiles = data.tables.profiles ?? [];

  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null;

  return data.memberships
    .filter((m) => m.tenant_id === tenantId && m.is_active)
    .map((m) => {
      const profile = profiles.find((p) => p.user_id === m.user_id);

      return {
        membership_id: m.id,
        user_id: m.user_id,
        profile_id: (profile?.id as string | undefined) ?? null,
        display_name:
          text(profile?.display_name) ??
          text(profile?.full_name) ??
          text(
            [profile?.first_name, profile?.last_name].filter(Boolean).join(" "),
          ),
        email: (profile?.email as string | undefined) ?? null,
        role: m.role,
        staff_role: m.staff_role,
        is_tenant_admin: m.is_tenant_admin,
        updated_at: m.updated_at ?? "2026-11-23T00:00:00.000Z",
      } as Row;
    });
}

/**
 * A mock `rpc` answer for `tenant_member_profiles`: `rows` as the first page
 * and an empty page once the reader passes a cursor, as the SQL function
 * answers. The reader goes on until a page comes back empty (council round 2
 * on WP2a, R2), so a mock that ignored the cursor would repeat its page.
 */
export function memberPages(rows: readonly Row[]) {
  return async (_fn?: string, args?: Record<string, unknown>) => ({
    data: args?.p_after_membership_id ? [] : [...rows],
    error: null,
  });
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
  return {
    membership_id: `membership-${input.profileId}`,
    user_id: input.userId ?? `user-${input.profileId}`,
    profile_id: input.profileId,
    role: input.role ?? "staff",
    staff_role:
      input.staffRole === undefined
        ? (input.role ?? "staff") === "staff"
          ? "development"
          : null
        : input.staffRole,
    is_tenant_admin: input.isTenantAdmin ?? false,
    is_live: input.isLive ?? true,
  };
}
