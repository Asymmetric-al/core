"use client";

export type CollectionRegistryKind =
  | "supabase-table"
  | "derived"
  | "server-read-helper"
  | "route-backed"
  | "local-only"
  | "legacy-temporary"
  | "server-only";

export type CollectionMutationPolicy =
  "collection-crud" | "server-command" | "read-only" | "local-only";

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
      "Per-donor preferences need ownership RLS before browser collection writes are allowed.",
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
      "Missionary task workflows can contain donor context and need role-scoped RLS before browser collections.",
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
      "Reads `/api/admin/locations`, which reads with the admin client inside the staff member's tenant. Signed-in roles hold no privilege on `locations` (AL-2680, WP7 part 4b), so no browser collection reads it.",
  },
  {
    name: "donorHistoryTransactionsCollection",
    kind: "route-backed",
    realtime: "not-applicable",
    rls: "not-applicable",
    mutationPolicy: "read-only",
    notes:
      "Currently derived from donor portal API; migrate to live query composition or keep as server read model for receipts/payment redaction.",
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
