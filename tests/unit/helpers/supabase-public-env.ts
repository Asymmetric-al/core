import { vi } from "vitest";

export function stubSupabasePublicEnv(
  url = "https://example.supabase.co",
  key = "anon-key",
) {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);

  return () => {
    vi.unstubAllEnvs();
  };
}
