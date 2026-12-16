import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { installDemoSessionInBrowser } from "../../e2e/helpers/install-demo-session";

import type { Page, Route } from "@playwright/test";

function browserPage(answer?: {
  ok: boolean;
  role?: string;
  bypass?: boolean;
}) {
  const addCookies = vi.fn().mockResolvedValue(undefined);

  const route = vi
    .fn<
      (
        matches: (url: URL) => boolean,
        handler: (route: {
          request: () => { method: () => string; url: () => string };
          fulfill: Route["fulfill"];
          abort: () => Promise<void>;
        }) => Promise<void>,
      ) => ReturnType<Page["route"]>
    >()
    .mockResolvedValue({
      dispose: async () => undefined,
      [Symbol.asyncDispose]: async () => undefined,
    });

  const post = vi
    .fn<Parameters<typeof installDemoSessionInBrowser>[0]["request"]["post"]>()
    .mockResolvedValue({
      ok: () => true,
      status: () => 200,
      url: () => "http://127.0.0.1:3005/api/auth/demo-account",
      json: async () => answer ?? { ok: true, role: "donor", bypass: true },
    });

  const page = {
    request: { post },
    context: () => ({ addCookies }),
    route,
  };

  return { page, post, addCookies, route };
}

afterEach(() => vi.unstubAllEnvs());

describe("installDemoSessionInBrowser hermetic client identity", () => {
  it.each([undefined, "http://orchard.localhost:3030"])(
    "provides a first-party browser source for demo login at %s",
    async (baseURL) => {
      const fixture = browserPage();
      await installDemoSessionInBrowser(fixture.page, "donor", baseURL);
      expect(fixture.post).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        expect.any(Object),
      );
      const [call] = fixture.post.mock.calls;
      assert.isDefined(call);
      expect(call[1]).toMatchObject({
        data: JSON.stringify({ role: "donor" }),
        headers: baseURL
          ? { Origin: new URL(baseURL).origin }
          : { "Sec-Fetch-Site": "same-origin" },
      });
    },
  );

  it.each([
    { answer: { ok: true, role: "donor", bypass: true }, synthetic: true },
    { answer: { ok: true }, synthetic: false },
    { answer: { ok: true, role: "donor", bypass: false }, synthetic: false },
  ])(
    "calls the session synthetic only when the demo route answers with its bypass: $answer",
    async ({ answer, synthetic }) => {
      const fixture = browserPage(answer);
      await expect(
        installDemoSessionInBrowser(fixture.page, "donor"),
      ).resolves.toEqual({ ok: true, status: 200, synthetic });
    },
  );

  it("installs no cookie a page script could read as a session, and one route: Core's session read on the app's own origin, by path (D-18, AL-2671 N6 PR 1: no page script reads a session or the profiles table)", async () => {
    vi.stubEnv("ASYM_E2E_REQUIRE_HERMETIC_SUPABASE", "1");
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    const fixture = browserPage();

    await expect(
      installDemoSessionInBrowser(fixture.page, "donor"),
    ).resolves.toEqual({ ok: true, status: 200, synthetic: true });

    expect(fixture.addCookies).not.toHaveBeenCalled();
    expect(fixture.route).toHaveBeenCalledOnce();
    const firstCall = fixture.route.mock.calls[0];
    assert.isDefined(firstCall);
    const [matches] = firstCall;
    expect(matches).toBeTypeOf("function");

    for (const address of [
      "http://127.0.0.1:3005/api/auth/session",
      "http://127.0.0.1:3005/api/auth/session?profile=1",
    ]) {
      expect(matches(new URL(address)), address).toBe(true);
    }

    for (const address of [
      "http://localhost:3005/api/auth/session",
      "http://127.0.0.1:3030/api/auth/session",
      "https://example.supabase.co/api/auth/session",
      "http://127.0.0.1:3005/api/auth/sessions",
      "http://127.0.0.1:3005/api/auth/session/other",
      "https://example.supabase.co/auth/v1/user",
      "https://example.supabase.co/rest/v1/profiles?user_id=eq.e2e-donor-user",
    ]) {
      expect(matches(new URL(address)), address).toBe(false);
    }
  });

  it.each([
    ["ASYM_E2E_REQUIRE_HERMETIC_SUPABASE", ""],
    ["E2E_AUTH_BYPASS", "false"],
    ["NEXT_PUBLIC_SUPABASE_URL", "https://real-project.supabase.co"],
    ["NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321"],
  ])("does not install fixtures when %s is %s", async (key, value) => {
    vi.stubEnv("ASYM_E2E_REQUIRE_HERMETIC_SUPABASE", "1");
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv(key, value);
    const fixture = browserPage();

    await installDemoSessionInBrowser(fixture.page, "donor");

    expect(fixture.addCookies).not.toHaveBeenCalled();
    expect(fixture.route).not.toHaveBeenCalled();
  });

  it.each([
    { url: "https://donor-preview.vercel.app/api/auth/demo-account" },
    { payload: { ok: true, role: "donor", bypass: false } },
    { payload: { ok: true, role: "admin", bypass: true } },
    { ok: false },
  ])("keeps non-hermetic or failed login unchanged: %j", async (scenario) => {
    vi.stubEnv("ASYM_E2E_REQUIRE_HERMETIC_SUPABASE", "1");
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    const fixture = browserPage();
    fixture.post.mockResolvedValue({
      ok: () => scenario.ok ?? true,
      status: () => (scenario.ok === false ? 401 : 200),
      url: () => scenario.url ?? "http://127.0.0.1:3005/api/auth/demo-account",
      json: async () =>
        scenario.payload ?? { ok: true, role: "donor", bypass: true },
    });

    await installDemoSessionInBrowser(fixture.page, "donor");

    expect(fixture.addCookies).not.toHaveBeenCalled();
    expect(fixture.route).not.toHaveBeenCalled();
  });

  it.each(["donor", "admin"] as const)(
    "serves the same synthetic %s identity as the demo login and aborts other methods (D-18, AL-2671 N6 PR 1, A8(c))",
    async (role) => {
      vi.stubEnv("ASYM_E2E_REQUIRE_HERMETIC_SUPABASE", "1");
      vi.stubEnv("E2E_AUTH_BYPASS", "true");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
      const fixture = browserPage({ ok: true, role, bypass: true });
      await installDemoSessionInBrowser(fixture.page, role);
      expect(fixture.route).toHaveBeenCalledOnce();
      const [call] = fixture.route.mock.calls;
      assert.isDefined(call);
      const sessionRoute = call[1];
      const fulfill = vi.fn().mockResolvedValue(undefined);
      const abort = vi.fn().mockResolvedValue(undefined);

      const ask = (method: string, address: string) =>
        sessionRoute({
          request: () => ({ method: () => method, url: () => address }),
          fulfill,
          abort,
        });

      const user = {
        id: `e2e-${role}-user`,
        email: `hermetic-${role}@example.test`,
      };

      await ask("GET", "http://127.0.0.1:3005/api/auth/session");
      expect(fulfill).toHaveBeenLastCalledWith({
        json: { user },
        headers: { "cache-control": "private, no-store" },
      });
      await ask("GET", "http://127.0.0.1:3005/api/auth/session?profile=1");
      expect(fulfill).toHaveBeenLastCalledWith({
        json: {
          user,
          profile: {
            id: "11111111-1111-1111-1111-111111111111",
            user_id: user.id,
            email: user.email,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
          },
        },
        headers: { "cache-control": "private, no-store" },
      });

      for (const method of ["POST", "PATCH", "DELETE"]) {
        await ask(method, "http://127.0.0.1:3005/api/auth/session");
      }

      expect(abort).toHaveBeenCalledTimes(3);
      expect(fulfill).toHaveBeenCalledTimes(2);
    },
  );
});
