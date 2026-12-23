import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "../../../../apps/admin/app/auth/link/[selector]/route";
import { newLinkSecrets } from "../../../../packages/api/src/auth/link-seal";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-service");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
});

const HOST = "app.asymmetric.al";
const CSRF = "c".repeat(43);
const ADMIN_COOKIES = ["asym_web_studio_tenant", "asym_clipboard_reset"];

const provider = vi.fn<typeof fetch>();

function press(step: string) {
  const { selector, verifier } = newLinkSecrets();

  return POST(
    new Request(`https://${HOST}/auth/link/${selector}`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: `https://${HOST}`,
        "x-asym-role-class": "staff",
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
        cookie: `asym_doorway_csrf=${CSRF}`,
      },
      body: new URLSearchParams({ csrf: CSRF, step, verifier }).toString(),
    }),
    { params: Promise.resolve({ selector }) },
  );
}

const setCookies = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => cookie.startsWith(`${name}=`));

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "fixture-anon");
  vi.stubEnv("E2E_AUTH_BYPASS", "false");
  provider.mockReset().mockImplementation(async () => Response.json([]));
  vi.stubGlobal("fetch", provider);
  vi.spyOn(console, "error").mockReturnValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("AL-2671 R49b (FR-110): Sign out and continue on the admin app's doorway", () => {
  it.each(["0", "1"])(
    "clears the Web Studio organization and marks the clipboard, as the admin app's own sign-out does (CORE_SERVE_UNDER_PATHS=%s)",
    async (underPaths) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", underPaths);

      const { POST: signOut } =
        await import("../../../../apps/admin/lib/sign-out");

      const own = await signOut(
        new Request(`https://${HOST}/api/auth/signout`, {
          method: "POST",
          headers: { host: HOST, origin: `https://${HOST}` },
        }),
      );

      const response = await press("switch");
      expect(own.status).toBe(200);
      expect(response.status).toBe(303);

      for (const name of ADMIN_COOKIES) {
        expect(setCookies(response, name), name).toHaveLength(1);
        expect(setCookies(response, name), name).toEqual(setCookies(own, name));
      }

      expect(setCookies(response, "asym_web_studio_tenant")[0]).toMatch(
        /^asym_web_studio_tenant=;.*Max-Age=0/i,
      );
    },
  );

  it("leaves both alone when the sign-out fails", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const response = await press("switch");
    expect(response.status).toBe(503);
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it("leaves both alone on every other press", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

    for (const step of ["redeem", "accept", ""]) {
      const response = await press(step);
      expect(response.status, step).toBe(410);

      for (const name of ADMIN_COOKIES) {
        expect(setCookies(response, name), `${step} ${name}`).toEqual([]);
      }
    }
  });
});
