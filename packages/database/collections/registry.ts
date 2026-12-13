"use client";

export type CollectionRegistryKind =
  | "derived"
  | "server-read-helper"
  | "route-backed"
  | "legacy-temporary"
  | "server-only";

export type CollectionMutationPolicy =
  | "collection-crud"
  | "server-command"
  | "read-only";

export interface CollectionRegistryEntry {
  name: string;
  kind: CollectionRegistryKind;
  tableName?: string;
  primaryKeys?: string[];
  realtime: "enabled" | "disabled" | "not-applicable";
  rls:
    | "production-safe"
    | "staff-scoped"
    | "demo-review-required"
    | "not-applicable";
  mutationPolicy: CollectionMutationPolicy;
  notes: string;
}

export const collectionRegistry = [
  {
    name: "tenants",
    kind: "server-only",
    tableName: "tenants",
    primaryKeys: ["id"],
    realtime: "disabled",
    rls: "demo-review-required",
    mutationPolicy: "server-command",
    notes:
      "Tenant rows include Stripe secrets and tenant-wide settings; expose only redacted views or server read models.",
  },
  {
    name: "donorFeedPreferences",
    kind: "server-only",
    tableName: "donor_feed_preferences",
    primaryKeys: ["id"],
    realtime: "disabled",
    rls: "demo-review-required",
    mutationPolicy: "server-command",
    notes:
      "Per-donor preferences stay server-only; page code reaches them only through its own app's API.",
  },
  {
    name: "followerRequests",
    kind: "server-only",
    tableName: "follower_requests",
    primaryKeys: ["id"],
    realtime: "disabled",
    rls: "demo-review-required",
    mutationPolicy: "server-command",
    notes:
      "Follower request approval changes are permission-sensitive and stay behind server commands.",
  },
  {
    name: "missionaryTasks",
    kind: "server-only",
    tableName: "missionary_tasks",
    primaryKeys: ["id"],
    realtime: "disabled",
    rls: "demo-review-required",
    mutationPolicy: "server-command",
    notes:
      "Missionary task workflows can contain donor context; they stay server-only, and page code reaches them only through its own app's API.",
  },
  {
    name: "pdfTemplates",
    kind: "server-only",
    tableName: "pdf_templates",
    primaryKeys: ["id"],
    realtime: "disabled",
    rls: "demo-review-required",
    mutationPolicy: "server-command",
    notes:
      "PDF templates include design/html and document workflow state; use server routes until staff-scoped redaction is explicit.",
  },
  {
    name: "adminLocationsCollection",
    kind: "route-backed",
    realtime: "not-applicable",
    rls: "not-applicable",
    mutationPolicy: "server-command",
    notes:
      "Reads `/api/admin/locations`, which reads through the staff member's session: the `locations staff tenant select` policy admits only staff of the request's own organization, and writes go through the `upsert_admin_location` and `delete_admin_location` commands (AL-2677). No browser collection reads the table directly.",
  },
  {
    name: "donorHistoryTransactionsCollection",
    kind: "route-backed",
    realtime: "not-applicable",
    rls: "not-applicable",
    mutationPolicy: "read-only",
    notes:
      "Reads `/api/donor/portal`, the donor portal's server read model, which keeps receipts and payment details redacted.",
  },
  {
    name: "supportHubCollections",
    kind: "route-backed",
    realtime: "not-applicable",
    rls: "not-applicable",
    mutationPolicy: "server-command",
    notes:
      "Reads `/api/admin/support/**`. Privileged writes stay server-command owned. Tenant isolation lives on the route + adapter, not in the browser collection. Thread messages stay on the conversation messages route; there is no tenant-wide messages collection.",
  },
  {
    name: "querySupabaseCollectionOnce",
    kind: "server-read-helper",
    realtime: "not-applicable",
    rls: "not-applicable",
    mutationPolicy: "read-only",
    notes:
      "Approved one-shot server read helper for bounded shared query shapes; not for commands or heavy reporting.",
  },
] as const satisfies readonly CollectionRegistryEntry[];
