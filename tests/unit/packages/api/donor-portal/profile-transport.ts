import { callerFetch } from "../admin/organization-funds-fixture";

export const donorAssignment = "44444444-4444-4444-8444-444444444444";

export function profileTransport(input: {
  userId: string;
  tenantId: string;
  profile: { id: string };
  donor: { id: string };
  email?: string;
  command: typeof fetch;
}): typeof fetch {
  const { userId, tenantId, profile, donor, email = null, command } = input;

  const dispatch = callerFetch(
    {
      userId,
      tenantId,
      profileId: profile.id,
      assignmentId: donorAssignment,
      role: "donor",
      staffRole: null,
      isTenantAdmin: false,
      revision: "1",
      email,
    },
    async (url, request) => {
      const params = url.searchParams;

      if (request.method === "GET") {
        if (
          url.pathname === "/rest/v1/profiles" &&
          params.size === 2 &&
          params.get("id") === `eq.${profile.id}` &&
          params.get("select") ===
            "id,first_name,last_name,full_name,display_name,phone,avatar_url,user_id"
        ) {
          return Response.json({ ...profile, user_id: userId });
        }

        if (params.get("tenant_id") === `eq.${tenantId}`) {
          if (
            url.pathname === "/rest/v1/account_links" &&
            params.size === 3 &&
            params.get("select") === "party_id" &&
            params.get("user_id") === `eq.${userId}`
          ) {
            return Response.json([{ party_id: "party-1" }]);
          }

          if (
            url.pathname === "/rest/v1/donors" &&
            params.size === 4 &&
            params.get("party_id") === "eq.party-1" &&
            params.get("limit") === "2" &&
            params.get("select")?.startsWith("id,tenant_id,")
          ) {
            return Response.json([{ ...donor, tenant_id: tenantId }]);
          }
        }
      }

      if (
        request.method === "POST" &&
        !url.search &&
        url.pathname === "/rest/v1/rpc/donor_own_avatar_state"
      ) {
        return Response.json([]);
      }

      return await command(request);
    },
    "test-token",
  );

  return async (raw, init) => {
    const request = new Request(raw, init);
    const url = new URL(request.url);

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      request.headers.get("apikey") !== "test-anon-key" ||
      request.method !==
        (url.pathname.startsWith("/rest/v1/rpc/") ? "POST" : "GET")
    ) {
      throw new Error(`Unexpected profile operation ${url.pathname}`);
    }

    return await dispatch(request);
  };
}
