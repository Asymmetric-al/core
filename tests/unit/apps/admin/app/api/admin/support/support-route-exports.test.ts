import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
});

describe("admin support App Router exports", () => {
  it("re-exports GET and POST for support tickets", async () => {
    const route =
      await import("../../../../../../../../apps/admin/app/api/admin/support/tickets/route");

    const handlers = await import("@asym/api/admin/support/tickets");
    expect(route.GET).toBe(handlers.GET);
    expect(route.POST).toBe(handlers.POST);
    expect(route.GET).toEqual(expect.any(Function));
    expect(route.POST).toEqual(expect.any(Function));
  });
});
