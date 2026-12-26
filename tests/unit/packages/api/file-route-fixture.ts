import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { assert, vi } from "vitest";

export const userId = "22222222-2222-4222-8222-222222222222";
export const tenant = "11111111-1111-4111-8111-111111111111";
export const assignment = "44444444-4444-4444-8444-444444444444";

export interface Caller {
  token: string;
  role: "staff" | "donor" | "missionary";
  userId: string;
  profileId: string;
  tenantId?: string;
  administrator?: boolean;
  staffRole?: "member_care" | "development";
}

export function callerTransport(caller: Caller, respond: typeof fetch) {
  const tenantId = caller.tenantId ?? tenant;

  return vi.fn<typeof fetch>(async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);

    if (
      url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      req.headers.get("authorization") !== `Bearer ${caller.token}` ||
      req.headers.get("apikey") !== "test-anon-key"
    ) {
      throw new Error("Unexpected caller or destination");
    }

    if (
      req.method === "GET" &&
      url.pathname === "/auth/v1/user" &&
      !url.search
    ) {
      return Response.json({ id: caller.userId });
    }

    if (
      req.method === "GET" &&
      url.pathname === "/rest/v1/profiles" &&
      url.searchParams.get("select") === "id" &&
      url.searchParams.get("user_id") === `eq.${caller.userId}` &&
      url.searchParams.size === 2
    ) {
      return Response.json({ id: caller.profileId });
    }

    if (
      req.method === "POST" &&
      url.pathname === "/rest/v1/rpc/current_user_assignments" &&
      !url.search
    ) {
      assert.deepEqual(await req.json(), {});

      return Response.json([
        {
          id: assignment,
          tenant_id: tenantId,
          user_id: caller.userId,
          role: caller.role,
          staff_role:
            caller.role === "staff"
              ? (caller.staffRole ?? "development")
              : null,
          is_tenant_admin: caller.administrator ?? false,
          updated_at: "1",
        },
      ]);
    }

    if (
      req.headers.get("x-asym-tenant") !== tenantId ||
      req.headers.get("x-asym-assignment") !== assignment
    ) {
      throw new Error("Lost the selected assignment");
    }

    return await respond(input, init);
  });
}

export function checkTransport(transport: ReturnType<typeof callerTransport>) {
  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
}

export function hasMethod<T extends object, K extends keyof T>(
  prototype: unknown,
  instance: T,
  name: K,
): prototype is Pick<T, K> {
  if (
    prototype === null ||
    typeof prototype !== "object" ||
    typeof instance[name] !== "function"
  ) {
    return false;
  }

  const method = Object.getOwnPropertyDescriptor(prototype, name);

  return method
    ? method.value === instance[name]
    : hasMethod(Reflect.getPrototypeOf(prototype), instance, name);
}

type ObservedDatabase = {
  public: {
    Tables: Pick<Database["public"]["Tables"], "posts" | "pdf_templates">;
    Views: Database["public"]["Views"];
    Functions: Pick<
      Database["public"]["Functions"],
      | "get_user_post_interactions"
      | "feed_post_authors"
      | "create_ministry_update"
      | "save_ministry_update"
      | "missionary_own_workspace_record"
      | "create_pdf_template"
      | "update_pdf_template"
      | "archive_pdf_template"
    >;
  };
};

export function observeSessionMethods() {
  const client = createServerClient<ObservedDatabase>(
    "https://observer.invalid",
    "observer",
    {
      cookies: { getAll: () => [] },
      global: {
        fetch: async () => {
          throw new Error("Observer must never send a request");
        },
      },
    },
  );

  const prototype = Reflect.getPrototypeOf(client);

  if (
    !hasMethod(prototype, client, "from") ||
    !hasMethod(prototype, client, "rpc")
  ) {
    throw new Error("Session methods unavailable");
  }

  return {
    reads: vi.spyOn(prototype, "from"),
    commands: vi.spyOn(prototype, "rpc"),
  };
}
