import { createServerClient } from "@supabase/ssr";

import type { Database } from "@asym/database/types";
import type { z } from "zod";

export const FAKE_SUPABASE_URL = "https://example.supabase.co";

export function createFakeSupabaseClient(handler: typeof fetch) {
  return createServerClient<Database>(FAKE_SUPABASE_URL, "anon-key", {
    cookies: { getAll: () => [] },
    global: { fetch: handler },
  });
}

export function postgrestRequestUrl(input: RequestInfo | URL): URL {
  return new URL(input instanceof Request ? input.url : input);
}

export async function parsePostgrestJsonBody<T>(
  init: RequestInit | undefined,
  schema: z.ZodType<T>,
): Promise<T> {
  return schema.parse(await new Response(init?.body ?? "{}").json());
}
