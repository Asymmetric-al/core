import { NextResponse } from "next/server";
import { z } from "zod";

import type { STAFF_SUBROLES } from "./members/command-answers";
import { directoryUserSchema } from "./users-answer";
import type { DirectoryUsersAnswer } from "./users-answer";
import { adminUsersListQuerySchema } from "../schemas/admin";
import { logApiError } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

/** One row of `public.tenant_member_directory`. */
const directoryRowsSchema = z.array(
  directoryUserSchema.omit({ id: true, tenant_id: true }).extend({
    profile_id: z.string().nullable(),
    role: z.enum(["donor", "missionary", "staff"]),
  }),
);

const STAFF_SUBROLE_LABELS = new Map<string, (typeof STAFF_SUBROLES)[number]>([
  ["finance", "finance"],
  ["mobilizer", "mobilizer"],
  ["mobilizers", "mobilizer"],
  ["development", "development"],
  ["fundraising", "development"],
  ["hr", "hr"],
  ["member_care", "member_care"],
]);

function roleLabelFilters(
  label: string | undefined,
): [string, string | boolean][] | null {
  if (!label) {
    return [];
  }

  if (label === "admin") {
    return [
      ["role", "staff"],
      ["is_tenant_admin", true],
    ];
  }

  if (label === "staff") {
    return [
      ["role", "staff"],
      ["is_tenant_admin", false],
    ];
  }

  if (label === "donor" || label === "missionary") {
    return [["role", label]];
  }

  const staffRole = STAFF_SUBROLE_LABELS.get(label);

  return staffRole === undefined
    ? null
    : [
        ["role", "staff"],
        ["staff_role", staffRole],
      ];
}

/**
 * The tenant's people, for Mission Control's staff screens (council round 1
 * on WP2a, F8; plan 5.1). They come from `public.tenant_member_directory` on
 * the caller's own token, under the row the resolver selected: the database
 * checks that row, and returns only the directory's named columns, each one
 * the field-policy manifest lets Mission Control see. The label filter and
 * the page are applied in SQL. The service-key client is not used.
 */
export const GET = withOperation(
  async ({ auth: ctx, request, sessionClient }) => {
    const { searchParams } = new URL(request.url);

    const parsed = adminUsersListQuerySchema.safeParse({
      limit: searchParams.get("limit") ?? "50",
      offset: searchParams.get("offset") ?? "0",
      role: searchParams.get("role")?.trim() || undefined,
    });

    if (!parsed.success) {
      const first = parsed.error.issues[0];

      return NextResponse.json(
        { error: first?.message ?? "Invalid query parameters" },
        { status: 400 },
      );
    }

    const { limit, offset, role } = parsed.data;

    const filters = roleLabelFilters(role);

    if (!filters) {
      return NextResponse.json({ users: [] } satisfies DirectoryUsersAnswer);
    }

    // Every request of the session client carries the resolved tenant and
    // assignment (WP2b, AL-2675), so the directory reads the row the
    // resolver selected.
    let query = sessionClient.rpc("tenant_member_directory", {
      p_tenant_id: ctx.tenantId,
    });

    if (searchParams.get("directory") === "teams") {
      query = query.in("role", ["staff", "missionary"]);
    }

    for (const [column, value] of filters) {
      query = query.eq(column, value);
    }

    const { data, error } = await query
      .order("display_name", { ascending: true, nullsFirst: false })
      .order("membership_id", { ascending: true })
      .range(offset, offset + limit - 1);

    if (error) {
      if (error.code === "42501") {
        return NextResponse.json(
          { error: "You do not have permission to view the member directory." },
          { status: 403 },
        );
      }

      logApiError("admin.users.list", error);

      return NextResponse.json(
        { error: "Failed to load users." },
        { status: 500 },
      );
    }

    const rows = directoryRowsSchema.safeParse(data ?? []);

    if (!rows.success) {
      logApiError("admin.users.list", rows.error);

      return NextResponse.json(
        { error: "Failed to load users." },
        { status: 500 },
      );
    }

    return NextResponse.json({
      users: rows.data.map((row) => ({
        // A login with no profile is listed under its login id.
        id: row.profile_id ?? row.user_id,
        user_id: row.user_id,
        membership_id: row.membership_id,
        display_name: row.display_name,
        email: row.email,
        tenant_id: ctx.tenantId,
        role: row.is_tenant_admin ? "admin" : row.role,
        staff_role: row.staff_role,
        is_tenant_admin: row.is_tenant_admin,
        updated_at: row.updated_at,
      })),
    } satisfies DirectoryUsersAnswer);
  },
  { roleClasses: ["staff"] },
);
