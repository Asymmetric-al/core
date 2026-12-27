type AdmittedEveRouteExample = {
  status: number;
  error: string | null;
} & ({ firstCall: string | null } | { requiredReads: [string, ...string[]] });

const examples = {
  "GET /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "POST /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "PATCH /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "DELETE /api/admin/eve/admin-memory": {
    status: 403,
    firstCall: "rpc tenant_member_directory",
    error:
      "Private memory requires a tenant-bound profile matching the authenticated tenant.",
  },
  "GET /api/admin/eve/approval-budget": {
    status: 400,
    firstCall: "from eve_budget_usage_windows",
    error: "Invalid input: expected object, received array",
  },
  "POST /api/admin/eve/approval-budget": {
    status: 400,
    firstCall: null,
    error:
      "Invalid discriminator value. Expected 'execute' | 'request_approval' | 'decide_approval' | 'override_budget'",
  },
  "GET /api/admin/eve/engineering-monitors": {
    status: 200,
    firstCall: "from eve_engineering_monitor_configs",
    error: null,
  },
  "GET /api/admin/eve/governance": {
    status: 200,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: null,
  },
  "POST /api/admin/eve/governance": {
    status: 201,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: null,
  },
  "PATCH /api/admin/eve/governance": {
    status: 400,
    firstCall: null,
    error:
      'Invalid option: expected one of "all_automation"|"active_runs"|"github_actions"|"production_writes"|"sandbox_networking"|"dynamic_workflows"|"model_policy_changes"|"force_approval"',
  },
  "GET /api/admin/eve/launch-readiness/operators": {
    status: 200,
    firstCall: "rpc tenant_operators",
    error: null,
  },
  "GET /api/admin/eve/launch-readiness": {
    status: 200,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: null,
  },
  "POST /api/admin/eve/launch-readiness": {
    status: 400,
    firstCall: null,
    error: "Invalid Eve launch request.",
  },
  "GET /api/admin/eve/model-policy": {
    status: 400,
    firstCall: "rpc read_eve_model_policy_catalog",
    error: "Invalid input: expected object, received array",
  },
  "POST /api/admin/eve/model-policy": {
    status: 400,
    firstCall: null,
    error: "Invalid input: expected object, received undefined",
  },
  "PATCH /api/admin/eve/model-policy": {
    status: 400,
    firstCall: null,
    error:
      "Invalid discriminator value. Expected 'evaluate' | 'activate' | 'rollback' | 'override_budget'",
  },
  "GET /api/admin/eve/notifications": {
    status: 500,
    firstCall: "rpc read_eve_governance_snapshot_for_session",
    error: "Internal error",
  },
  "PATCH /api/admin/eve/notifications": {
    status: 400,
    firstCall: null,
    error: "Invalid Eve notification request.",
  },
  "GET /api/admin/eve/retention": {
    status: 200,
    requiredReads: [
      "rpc read_eve_retention_categories_for_session",
      "from eve_retention_holds eq.active",
      "from eve_retention_holds eq.cleared",
    ],
    error: null,
  },
  "POST /api/admin/eve/retention": {
    status: 400,
    firstCall: null,
    error:
      "Invalid discriminator value. Expected 'store_artifact' | 'download_artifact' | 'set_hold' | 'clear_hold' | 'run_expiry'",
  },
} satisfies Record<string, AdmittedEveRouteExample>;

export const admittedEveRouteExamples = Object.fromEntries(
  Object.entries(examples),
);
