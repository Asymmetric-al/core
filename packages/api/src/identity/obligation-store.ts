import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

import type { IdentityService } from "./obligations";

function checked<T>(reply: { data: T; error: unknown }) {
  if (reply.error !== null) {
    throw new Error("identity_store_unavailable");
  }

  return reply.data;
}

export function identityService(
  client: AdminSupabaseClient,
  obligationId?: string,
): IdentityService {
  return {
    retryStops: async (limit) =>
      obligationId === undefined
        ? checked(await client.rpc("retry_identity_stops", { p_limit: limit }))
        : { stopped: 0, open: 0 },
    claim: async (kinds, limit) =>
      checked(
        await client.rpc("claim_identity_obligations", {
          p_kinds: [...kinds],
          p_limit: obligationId === undefined ? limit : 1,
          p_id: obligationId ?? null,
        }),
      ),
    finish: async (id, lease, error) =>
      checked(
        await client.rpc("finish_identity_obligation", {
          p_id: id,
          p_lease: lease,
          p_error: error,
        }),
      ),
    imageKeys: async (id, lease) =>
      checked(
        await client.rpc("identity_image_keys", { p_id: id, p_lease: lease }),
      ),
    remove: async (bucket, keys) =>
      await client.storage.from(bucket).remove(keys),
    deleteUser: async (id, soft) =>
      await client.auth.admin.deleteUser(id, soft),
    updateUserById: async (id, update) =>
      await client.auth.admin.updateUserById(id, {
        ban_duration: update.ban_duration,
      }),
  };
}
