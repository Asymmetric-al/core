import { membershipInvitationListSchema } from "@asym/api/admin/members/invitation-answer";
import type { MembershipInvitationSummary } from "@asym/api/admin/members/invitation-answer";
import { directoryUsersAnswerSchema } from "@asym/api/admin/users-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

export type StaffSubroleValue =
  | "development"
  | "finance"
  | "hr"
  | "member_care"
  | "mobilizer";

export interface StaffAccount {
  id: string;
  user_id?: string;
  membership_id?: string;
  display_name?: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  role: string;
  staff_role?: string | null;
  is_tenant_admin?: boolean;
  updated_at?: string;
}

export type PendingInvitation = MembershipInvitationSummary;

const routeRefusalSchema = z.object({
  error: z.string().optional().catch(undefined),
  code: z.string().optional().catch(undefined),
});

export interface RouteRefusal {
  error: string | null;
  code: string | null;
}

export function readRouteRefusal(cause: unknown): RouteRefusal {
  const parsed = routeRefusalSchema.safeParse(cause);

  if (!parsed.success) {
    return { error: null, code: null };
  }

  const { error, code } = parsed.data;

  return { error: error?.trim() ? error : null, code: code ?? null };
}

export function routeErrorText(cause: unknown): string | null {
  return readRouteRefusal(cause).error;
}

export const STAFF_SUBROLE_OPTIONS: readonly {
  value: StaffSubroleValue;
  label: string;
}[] = [
  { value: "development", label: "Fundraising" },
  { value: "finance", label: "Finance" },
  { value: "hr", label: "HR" },
  { value: "member_care", label: "Member care" },
  { value: "mobilizer", label: "Mobilizers" },
];

export const STAFF_ROLE_LABELS = {
  admin: "Administrator",
  staff: "Staff",
  missionary: "Missionary",
  finance: "Finance",
  fundraising: "Fundraising",
  member_care: "Member care",
  mobilizers: "Mobilizers",
  hr: "HR",
} satisfies Record<string, string>;

const STAFF_ROLE_LABELS_MAP = new Map<string, string>(
  Object.entries(STAFF_ROLE_LABELS),
);

const STAFF_SUBROLE_DISPLAY = new Map<string, string>([
  ["finance", "Finance"],
  ["development", "Fundraising"],
  ["member_care", "Member care"],
  ["mobilizer", "Mobilizers"],
  ["hr", "HR"],
]);

const DISPLAYED_MEMBER_ROLES = new Set(["admin", "staff", "missionary"]);

export function memberRowKey(account: StaffAccount): string {
  return account.membership_id ?? account.id;
}

export function staffSubroleLabel(subrole: string | null | undefined): string {
  if (!subrole) {
    return "Staff";
  }

  return STAFF_SUBROLE_DISPLAY.get(subrole) ?? subrole;
}

export function staffRoleLabel(account: StaffAccount): string {
  if (account.is_tenant_admin || account.role === "admin") {
    return "Administrator";
  }

  if (account.role === "missionary") {
    return "Missionary";
  }

  if (account.role !== "staff") {
    return STAFF_ROLE_LABELS_MAP.get(account.role) ?? account.role;
  }

  return (
    (account.staff_role && STAFF_SUBROLE_DISPLAY.get(account.staff_role)) ||
    STAFF_ROLE_LABELS.staff
  );
}

export function staffName(account: StaffAccount): string {
  return (
    account.display_name?.trim() ||
    account.full_name?.trim() ||
    [account.first_name, account.last_name].filter(Boolean).join(" ").trim() ||
    account.email ||
    `Member ${memberRowKey(account)}`
  );
}

export async function loadStaffAccounts(
  signal: AbortSignal,
): Promise<StaffAccount[]> {
  const accounts: StaffAccount[] = [];

  for (let offset = 0; ; offset += 100) {
    const params = new URLSearchParams({
      limit: "100",
      offset: String(offset),
      directory: "teams",
    });

    const response = await ownApiFetch(`/api/admin/users?${params}`, {
      signal,
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });

    if (!response.ok) {
      throw Object.assign(new Error("Could not load members."), {
        status: response.status,
      });
    }

    const parsed = directoryUsersAnswerSchema.safeParse(
      await response.json().catch(() => null),
    );

    if (!parsed.success) {
      throw new Error("Could not load members.", { cause: parsed.error });
    }

    const { users } = parsed.data;
    accounts.push(
      ...users.filter((account) => DISPLAYED_MEMBER_ROLES.has(account.role)),
    );

    if (users.length < 100) {
      break;
    }
  }

  return [
    ...new Map(
      accounts.map((account) => [memberRowKey(account), account]),
    ).values(),
  ];
}

export async function loadPendingInvitations(
  signal: AbortSignal,
): Promise<PendingInvitation[]> {
  const response = await ownApiFetch("/api/admin/members/invitations", {
    signal,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (!response.ok) {
    throw Object.assign(new Error("Could not load invitations."), {
      status: response.status,
    });
  }

  const parsed = membershipInvitationListSchema.safeParse(
    await response.json().catch(() => null),
  );

  if (!parsed.success) {
    throw new Error("Could not load invitations.", { cause: parsed.error });
  }

  return parsed.data.invitations;
}
