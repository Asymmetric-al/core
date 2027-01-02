import { z } from "zod";

import type { SupportResource } from "./contract";
import type { RequestSessionClient } from "../../shared/request-session-client";

export const OPERATOR_SUPPORT_CAPABILITIES = Object.freeze([
  "admin.dashboard.access",
  "admin.reports.view",
] as const);

const contextSchema = z
  .strictObject({
    kind: z.literal("operator_support"),
    grant_id: z.guid(),
    tenant_id: z.guid(),
    operator_id: z.guid(),
    expires_at: z.string().min(1),
    capabilities: z.tuple([
      z.literal(OPERATOR_SUPPORT_CAPABILITIES[0]),
      z.literal(OPERATOR_SUPPORT_CAPABILITIES[1]),
    ]),
  })
  .nullable();

export interface SelectedSupport {
  readonly grantId: string;
  readonly tenantId: string;
  readonly operatorId: string;
}

export interface OperatorSupportContext extends SelectedSupport {
  readonly kind: "operator_support";
  readonly expiresAt: string;
  readonly capabilities: typeof OPERATOR_SUPPORT_CAPABILITIES;
}

export async function readSupportContext(
  client: RequestSessionClient,
  selected: SelectedSupport,
): Promise<OperatorSupportContext | null> {
  const { data, error } = await client.rpc("current_support_access");

  if (error) {
    throw new Error("The support access check failed.");
  }

  const context = contextSchema.parse(data);

  if (!context) {
    return null;
  }

  if (
    context.grant_id !== selected.grantId ||
    context.tenant_id !== selected.tenantId ||
    context.operator_id !== selected.operatorId
  ) {
    throw new Error("The support access check answered for another request.");
  }

  return Object.freeze({
    kind: "operator_support",
    grantId: context.grant_id,
    tenantId: context.tenant_id,
    operatorId: context.operator_id,
    expiresAt: context.expires_at,
    capabilities: OPERATOR_SUPPORT_CAPABILITIES,
  });
}

export const SUPPORT_PAGE_ROWS = 100;
const ASK = SUPPORT_PAGE_ROWS + 1;

export const SUPPORT_RESOURCES = Object.freeze({
  "approval-settings": (client: RequestSessionClient, tenantId: string) =>
    client
      .from("contribution_approval_policies")
      .select("ownership_mode, suppressed_gates, stronger_approval_categories")
      .eq("tenant_id", tenantId)
      .limit(ASK),
  funds: (client: RequestSessionClient, tenantId: string) =>
    client
      .from("funds")
      .select(
        "id, name, fund_kind, currency, is_active, public_visibility, created_at",
      )
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(ASK),
  "giving-source-codes": (client: RequestSessionClient, tenantId: string) =>
    client
      .from("giving_source_codes")
      .select("id, code, label, is_active, created_at")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(ASK),
  "legal-entities": (client: RequestSessionClient, tenantId: string) =>
    client
      .from("legal_entities")
      .select("id, name, country_code, currency, created_at")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(ASK),
  "posted-gifts": (client: RequestSessionClient, tenantId: string) =>
    client
      .from("posted_gifts")
      .select(
        "id, posting_kind, amount, currency, gift_date, receipt_eligibility, receipt_ineligibility_reason, recorded_outside_asym, posted_at",
      )
      .eq("tenant_id", tenantId)
      .order("posted_at", { ascending: false })
      .order("id")
      .limit(ASK),
  "receipt-deliveries": (client: RequestSessionClient, tenantId: string) =>
    client
      .from("email_send_logs")
      .select("id, purpose, status, error_code, requested_at, sent_at")
      .eq("tenant_id", tenantId)
      .in("purpose", ["receipt", "updated_receipt"])
      .order("requested_at", { ascending: false })
      .order("id")
      .limit(ASK),
  "receipt-settings": (client: RequestSessionClient, tenantId: string) =>
    client
      .from("contribution_receipt_delivery_policies")
      .select(
        "default_choice, allow_defer, defer_reason_required, require_delivery_action, email_capability, pdf_capability",
      )
      .eq("tenant_id", tenantId)
      .limit(ASK),
} satisfies Record<
  SupportResource,
  (client: RequestSessionClient, tenantId: string) => PromiseLike<object>
>);

export const isSupportResource = (name: string): name is SupportResource =>
  Object.hasOwn(SUPPORT_RESOURCES, name);
