import type { Database } from "../../../packages/database/types/supabase.generated";

export const censusTables = [
  "tenants",
  "profiles",
  "funds",
] satisfies (keyof Database["public"]["Tables"])[];

export function databaseFactories(
  client: (typeof import("@supabase/supabase-js"))["createClient"],
  server: (typeof import("@supabase/ssr"))["createServerClient"],
) {
  return {
    createClient: client<Database>,
    createServerClient: server<Database>,
  };
}
