import { vi } from "vitest";

interface StudioAssignment {
  assignmentId: string;
  userId: string;
  tenantId: string;
  revision: string;
  membershipRole: string;
  staffRole: string | null;
  isTenantAdmin: boolean;
}

interface StudioSession {
  signedIn: {
    assignments: readonly StudioAssignment[];
    organizationNames: ReadonlyMap<string, string>;
  };
}

export function provideSession(
  state: StudioSession,
  userId: string,
  unexpected: string[],
) {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  unexpected.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      unexpected.push(input instanceof Request ? input.url : input.toString());
      const request = new Request(input, init);
      const operation = `${request.method} ${request.url}`;

      if (request.headers.get("authorization") === "Bearer studio-access") {
        if (operation === "GET https://example.supabase.co/auth/v1/user") {
          unexpected.pop();

          return Response.json({ id: userId, email: "staff@example.org" });
        }

        if (
          operation ===
          "POST https://example.supabase.co/rest/v1/rpc/current_user_assignments"
        ) {
          unexpected.pop();

          return Response.json(
            state.signedIn.assignments.map((assignmentRow) => ({
              id: assignmentRow.assignmentId,
              user_id: assignmentRow.userId,
              tenant_id: assignmentRow.tenantId,
              role: assignmentRow.membershipRole,
              staff_role: assignmentRow.staffRole,
              is_tenant_admin: assignmentRow.isTenantAdmin,
              updated_at: assignmentRow.revision,
            })),
          );
        }

        if (
          operation ===
          "POST https://example.supabase.co/rest/v1/rpc/current_user_organizations"
        ) {
          unexpected.pop();

          return Response.json(
            Array.from(
              state.signedIn.organizationNames,
              ([tenant_id, name]) => ({ tenant_id, name }),
            ),
          );
        }
      }

      throw new Error(operation);
    },
  );
}
