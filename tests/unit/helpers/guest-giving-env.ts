import { vi } from "vitest";

export function stubOpenGuestGiving() {
  vi.stubEnv("GUEST_GIVING_ENABLED", "true");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_51giving");
}
