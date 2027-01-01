import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Canonical TanStack Query keys for Supabase table reads. A query whose key
 * starts with one of these is refreshed by `invalidateSupabaseTableQuery`.
 */
export const supabaseTableQueryKeys = {
  profiles: ["profiles"] as const,
  missionaries: ["missionaries"] as const,
  donors: ["donors"] as const,
  donor_activities: ["donor_activities"] as const,
  donor_pledges: ["donor_pledges"] as const,
  posts: ["posts"] as const,
  post_comments: ["post_comments"] as const,
  donations: ["donations"] as const,
  funds: ["funds"] as const,
  follows: ["follows"] as const,
} as const;

export const adminSurfaceQueryKeys = {
  memberCareDashboard: ["admin", "member-care", "dashboard"] as const,
  memberCareDetail: ["admin", "member-care", "detail"] as const,
  sealedCare: ["admin", "member-care", "sealed"] as const,
  locations: ["admin", "locations"] as const,
  emailTemplates: ["admin", "email-templates"] as const,
  locationLinkedEntities: ["admin", "locations", "linked-entities"] as const,
} as const;

/**
 * Canonical TanStack Query keys for the Support Hub feature. All hooks under
 * `apps/admin/features/support-hub/hooks` build on these so cache fan-out
 * stays consistent and a later phase can rename a key in exactly one place.
 */
export const supportHubQueryKeys = {
  root: ["admin", "support"] as const,
  conversations: ["admin", "support", "conversations"] as const,
  conversation: (id: string) =>
    ["admin", "support", "conversations", id] as const,
  unassignedAll: ["admin", "support", "unassigned"] as const,
  unassigned: (search: string) =>
    ["admin", "support", "unassigned", search] as const,
  messagesAll: ["admin", "support", "messages"] as const,
  messages: (conversationId: string) =>
    ["admin", "support", "messages", conversationId] as const,
  replyDesk: (conversationId: string) =>
    ["admin", "support", "reply-desk", conversationId] as const,
  labels: ["admin", "support", "labels"] as const,
  macros: ["admin", "support", "macros"] as const,
  cannedResponses: ["admin", "support", "canned-responses"] as const,
  savedViews: ["admin", "support", "saved-views"] as const,
  inboxes: ["admin", "support", "inboxes"] as const,
  inboxCover: ["admin", "support", "inbox-cover"] as const,
  inboxSettings: ["admin", "support", "inbox-settings"] as const,
  addressSetups: ["admin", "support", "address-setups"] as const,
  addressSetup: (id: string) =>
    ["admin", "support", "address-setups", id] as const,
  addressReview: (id: string) =>
    ["admin", "support", "address-setups", id, "review"] as const,
  addressConfirmation: (id: string) =>
    ["admin", "support", "address-setups", id, "confirmation"] as const,
  replyDestinations: (setupId: string) =>
    ["admin", "support", "address-setups", setupId, "destinations"] as const,
  heldMail: ["admin", "support", "held-mail"] as const,
  agents: ["admin", "support", "agents"] as const,
  teams: ["admin", "support", "teams"] as const,
  businessHours: ["admin", "support", "business-hours"] as const,
  slaPolicies: ["admin", "support", "sla-policies"] as const,
  signatures: ["admin", "support", "signatures"] as const,
  automationRules: ["admin", "support", "automation-rules"] as const,
  notificationPreferences: [
    "admin",
    "support",
    "notification-preferences",
  ] as const,
  reportsAll: ["admin", "support", "reports"] as const,
  reports: (slice: string, inboxId: string | null) =>
    ["admin", "support", "reports", slice, inboxId ?? "all"] as const,
} as const;

export const SUPPORT_HUB_COLLECTION_QUERY_TAG = "collection" as const;

export function supportHubCollectionQueryKey<
  const T extends readonly unknown[],
>(key: T): [...T, typeof SUPPORT_HUB_COLLECTION_QUERY_TAG] {
  return [...key, SUPPORT_HUB_COLLECTION_QUERY_TAG];
}

export type SupabaseTableQueryName = keyof typeof supabaseTableQueryKeys;

export type AdminSurfaceQueryName = keyof typeof adminSurfaceQueryKeys;

export function getSupabaseTableQueryKey(
  name: SupabaseTableQueryName,
): QueryKey {
  return [...supabaseTableQueryKeys[name]];
}

export function getAdminSurfaceQueryKey(name: AdminSurfaceQueryName): QueryKey {
  return [...adminSurfaceQueryKeys[name]];
}

export async function invalidateSupabaseTableQuery(
  queryClient: QueryClient,
  name: SupabaseTableQueryName,
): Promise<void> {
  await queryClient.invalidateQueries({
    queryKey: getSupabaseTableQueryKey(name),
  });
}

type InvalidationListener = (surface: AdminSurfaceQueryName) => void;

const adminInvalidations = new WeakMap<
  QueryClient,
  Set<InvalidationListener>
>();

export function subscribeToAdminInvalidations(
  queryClient: QueryClient,
  listener: InvalidationListener,
) {
  const listeners =
    adminInvalidations.get(queryClient) ?? new Set<InvalidationListener>();

  listeners.add(listener);
  adminInvalidations.set(queryClient, listeners);

  return () => {
    listeners.delete(listener);
  };
}

export async function invalidateAdminSurfaceQuery(
  queryClient: QueryClient,
  name: AdminSurfaceQueryName,
): Promise<void> {
  const refresh = queryClient.invalidateQueries({
    queryKey: getAdminSurfaceQueryKey(name),
  });

  for (const notify of adminInvalidations.get(queryClient) ?? []) {
    notify(name);
  }

  await refresh;
}
