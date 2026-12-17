import type { SqlArgumentRules } from "./sql-null-arguments.mts";

const PLATFORM_MODEL_POLICY =
  "The model policy is platform-wide (scope platform, tenant_id IS NULL) and the tenant is written only to the audit event, so a null tenant records the action with no organization.";

const ADMIN_MEMORY_OWNER =
  "Null looks unintended: assert_eve_admin_memory_owner matches m.tenant_id = p_tenant_id, which a null tenant never satisfies, so the call always fails with eve_admin_memory_owner_tenant_mismatch.";

export const sqlArgumentRules: SqlArgumentRules = {
  tenantIds: {
    reason:
      "A tenant id keeps the non-null type the CLI wrote, so no call can send SQL a null tenant unless its function is listed below with what a null tenant means there.",
    suffix: "_tenant_id",
    otherNames: [
      {
        name: "p_tenant",
        reason:
          "The tenant-guarded recurring-giving functions take their tenant id as p_tenant uuid.",
      },
      {
        name: "target_tenant",
        reason:
          "current_user_memberships takes its tenant id as target_tenant uuid.",
      },
    ],
  },
  tenantArgumentsAcceptingNull: [
    {
      function: "activate_eve_model_policy",
      argument: "p_tenant_id",
      nullTenant: "intended",
      meaning: PLATFORM_MODEL_POLICY,
    },
    {
      function: "apply_eve_model_budget_override",
      argument: "p_tenant_id",
      nullTenant: "intended",
      meaning:
        "The tenant is written only to the audit events and compared with IS NOT DISTINCT FROM when an earlier override is reused, so a null tenant records and matches the override with no organization.",
    },
    {
      function: "check_staff_session",
      argument: "p_tenant_id",
      nullTenant: "intended",
      meaning:
        "A null tenant checks the staff session with no organization. A user with no active staff membership and no staff session is answered unrestricted (with a tenant: forbidden), which the session gates read as not subject to staff-session limits. Otherwise there is no per-organization membership or proof check, the session deadlines still apply, and only this form touches the session's last-seen time.",
    },
    {
      function: "claim_media_generation_purges",
      argument: "p_disposable_tenant_id",
      nullTenant: "intended",
      meaning:
        "A null disposable tenant claims purges in every organization, which is the scheduled sweep; a tenant restricts the claim to that organization.",
    },
    {
      function: "claim_media_staging_sweeps",
      argument: "p_disposable_tenant_id",
      nullTenant: "intended",
      meaning:
        "A null disposable tenant claims staging sweeps in every organization, which is the scheduled sweep; a tenant restricts the claim to that organization.",
    },
    {
      function: "create_eve_admin_memory",
      argument: "p_tenant_id",
      nullTenant: "unintended",
      meaning: ADMIN_MEMORY_OWNER,
    },
    {
      function: "create_eve_model_policy_draft",
      argument: "p_tenant_id",
      nullTenant: "intended",
      meaning: PLATFORM_MODEL_POLICY,
    },
    {
      function: "delete_eve_admin_memory",
      argument: "p_tenant_id",
      nullTenant: "unintended",
      meaning: ADMIN_MEMORY_OWNER,
    },
    {
      function: "evaluate_eve_model_policy_draft",
      argument: "p_tenant_id",
      nullTenant: "intended",
      meaning: PLATFORM_MODEL_POLICY,
    },
    {
      function: "fail_abandoned_media_uploads",
      argument: "p_disposable_tenant_id",
      nullTenant: "intended",
      meaning:
        "A null disposable tenant marks abandoned uploads failed and retires unused care media and replaced donor avatars in every organization, which is the scheduled sweep; a tenant restricts the sweep to that organization and is refused outside a disposable environment.",
    },
    {
      function: "rollback_eve_model_policy",
      argument: "p_tenant_id",
      nullTenant: "intended",
      meaning: PLATFORM_MODEL_POLICY,
    },
    {
      function: "set_eve_admin_memory_auto_save",
      argument: "p_tenant_id",
      nullTenant: "unintended",
      meaning: ADMIN_MEMORY_OWNER,
    },
    {
      function: "set_eve_kill_switch",
      argument: "p_tenant_id",
      nullTenant: "intended",
      meaning:
        "The kill switch is the one global row and the tenant is written only to the audit event, whose tenant_id may be null, so a null tenant records the switch with no organization.",
    },
    {
      function: "set_eve_kill_switch_for_operator",
      argument: "p_tenant_id",
      nullTenant: "unintended",
      meaning:
        "Null looks unintended: platform.set_eve_kill_switch resolves the operator through private.eve_operator_active_member_profile, which raises 42501 (platform: tenant context is required) for a null tenant, so the call always fails.",
    },
    {
      function: "update_eve_admin_memory",
      argument: "p_tenant_id",
      nullTenant: "unintended",
      meaning: ADMIN_MEMORY_OWNER,
    },
  ],
  bigintArgumentsAcceptingDecimalText: [
    {
      function: "record_website_recheck",
      argument: "p_generation",
      reason:
        "The generation is a Postgres bigint that a JavaScript number cannot hold above 2^53, so the caller sends it as decimal text, which Postgres reads as bigint.",
    },
    {
      function: "website_recheck_page",
      argument: "p_after",
      reason:
        "The cursor is a Postgres bigint generation that a JavaScript number cannot hold above 2^53, so the caller sends it as decimal text, which Postgres reads as bigint.",
    },
  ],
};
