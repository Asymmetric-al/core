import { visitorAddress } from "@asym/auth/visitor-address";
import { createAdminClient } from "@asym/database/supabase/admin";
import { rpcArgs, toJson } from "@asym/database/types";

import type { AuthenticatedContext } from "@asym/auth/context";

export type AuditAction =
  | "create"
  | "update"
  | "delete"
  | "login"
  | "logout"
  | "role_change"
  | "donation_created"
  | "donation_completed"
  | "donation_failed"
  | "donation_refunded"
  | "donation_initiated"
  | "import_rows_downloaded"
  | "import_results_downloaded"
  | "crm_export_created"
  | "support_report_exported"
  | "receipt_file_downloaded"
  | "accounting_year_exported"
  | "reimbursement_package_downloaded"
  | "post_created"
  | "post_updated"
  | "post_deleted"
  | "post_draft_created"
  | "post_approved"
  | "post_hidden"
  | "post_flagged"
  | "post_restored"
  | "post_pinned"
  | "post_unpinned"
  | "post_deleted_by_admin"
  | "org_post_created"
  | "comment_moderated"
  | "comment_deleted_by_admin"
  | "profile_updated"
  | "email_send_suppressed";

export type ExportAuditAction = Extract<
  AuditAction,
  | "import_rows_downloaded"
  | "import_results_downloaded"
  | "crm_export_created"
  | "support_report_exported"
  | "receipt_file_downloaded"
  | "accounting_year_exported"
  | "reimbursement_package_downloaded"
>;

const NAMES_NO_BROWSER: ReadonlySet<ExportAuditAction> = new Set([
  "import_rows_downloaded",
  "import_results_downloaded",
] as const);

export type AuditDetailValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly AuditDetailValue[]
  | { readonly [key: string]: AuditDetailValue };

export type AuditDetailRecord = Record<string, AuditDetailValue>;

const EXPORT_AUDIT_FAILED = "Audit write failed";

export function createAuditLogger(
  context: AuthenticatedContext,
  request?: Request,
) {
  const ipAddress = (request ? visitorAddress(request) : null) || null;
  const userAgent = request?.headers.get("user-agent") || null;

  return {
    logExport: async (
      action: ExportAuditAction,
      resourceType: string,
      resourceId?: string,
      details?: AuditDetailRecord,
    ): Promise<void> => {
      const membershipId = context.assignment?.assignmentId;

      if (!membershipId) {
        throw new Error(EXPORT_AUDIT_FAILED);
      }

      const supabaseAdmin = createAdminClient();

      if (!supabaseAdmin) {
        throw new Error(EXPORT_AUDIT_FAILED);
      }

      const { error } = await supabaseAdmin.rpc(
        "record_export_audit",
        rpcArgs("record_export_audit", {
          p_membership_id: membershipId,
          p_actor_user_id: context.userId,
          p_action: action,
          p_resource_type: resourceType,
          p_resource_id: resourceId ?? null,
          p_details: toJson(details ?? {}),
          p_ip_address: NAMES_NO_BROWSER.has(action) ? null : ipAddress,
          p_user_agent: NAMES_NO_BROWSER.has(action) ? null : userAgent,
        }),
      );

      if (error) {
        throw new Error(EXPORT_AUDIT_FAILED);
      }
    },
  };
}
