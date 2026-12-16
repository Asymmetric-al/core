import { z } from "zod";

import { DEMO_PROFILE_ID } from "../../../packages/auth/constants";

import type { APIResponse, Page, Request, Route } from "@playwright/test";

const demoSessionPayloadSchema = z.object({
  ok: z.boolean().optional(),
  role: z.string().optional(),
  bypass: z.boolean().optional(),
});

/**
 * Demo roles accepted by POST /api/auth/demo-account.
 * Keeps call sites aligned with the API without importing app code.
 */
export type DemoAccountRole =
  | "admin"
  | "donor"
  | "missionary"
  | "delivery"
  | "ticketing"
  | "machinery";

type SessionRoute = Pick<Route, "abort" | "fulfill"> & {
  request: () => Pick<Request, "method" | "url">;
};

interface DemoSessionPage {
  request: {
    post: (
      url: string,
      options: { data: string; headers: Record<string, string> },
    ) => Promise<Pick<APIResponse<unknown>, "ok" | "status" | "url" | "json">>;
  };
  route: (
    matches: (url: URL) => boolean,
    handler: (route: SessionRoute) => Promise<void>,
  ) => ReturnType<Page["route"]>;
}

async function installHermeticClientIdentity(
  page: DemoSessionPage,
  origin: string,
  role: "admin" | "donor",
) {
  const userId = `e2e-${role}-user`;
  const user = { id: userId, email: `hermetic-${role}@example.test` };

  const profile = {
    id: DEMO_PROFILE_ID,
    user_id: userId,
    email: user.email,
    first_name: null,
    last_name: null,
    display_name: null,
    avatar_url: null,
  };

  await page.route(
    (url) => url.origin === origin && url.pathname === "/api/auth/session",
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.abort();

        return;
      }

      const withProfile =
        new URL(route.request().url()).searchParams.get("profile") === "1";

      await route.fulfill({
        json: withProfile ? { user, profile } : { user },
        headers: { "cache-control": "private, no-store" },
      });
    },
  );
}

/**
 * Install demo auth for the Playwright browser context.
 *
 * Uses `page.request` (same `APIRequestContext` / cookie jar as `page`) so
 * `Set-Cookie` from POST `/api/auth/demo-account` applies to subsequent
 * `page.goto` — unlike `fetch` inside `page.evaluate`, which can diverge from
 * `page.request` for host aliases (e.g. `127.0.0.1` vs `localhost`).
 */
export async function installDemoSessionInBrowser(
  page: DemoSessionPage,
  role: DemoAccountRole,
  baseURL?: string,
): Promise<{ ok: boolean; status: number; synthetic: boolean }> {
  const url = baseURL
    ? new URL("/api/auth/demo-account", baseURL).toString()
    : "/api/auth/demo-account";

  const source: Record<string, string> = baseURL
    ? { Origin: new URL(baseURL).origin }
    : { "Sec-Fetch-Site": "same-origin" };

  const res = await page.request.post(url, {
    data: JSON.stringify({ role }),
    headers: { ...source, "Content-Type": "application/json" },
  });

  const rawPayload: unknown = res.ok()
    ? await res.json().catch(() => null)
    : null;

  const parsedPayload = demoSessionPayloadSchema.safeParse(rawPayload);
  const payload = parsedPayload.success ? parsedPayload.data : null;

  if (
    res.ok() &&
    (role === "donor" || role === "admin") &&
    process.env.ASYM_E2E_REQUIRE_HERMETIC_SUPABASE === "1" &&
    process.env.E2E_AUTH_BYPASS === "true" &&
    process.env.NEXT_PUBLIC_SUPABASE_URL === "https://example.supabase.co"
  ) {
    const appURL = new URL(res.url());

    if (
      ["http:", "https:"].includes(appURL.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(appURL.hostname) &&
      !appURL.username &&
      !appURL.password &&
      payload?.ok === true &&
      payload.role === role &&
      payload.bypass === true
    ) {
      await installHermeticClientIdentity(page, appURL.origin, role);
    }
  }

  return {
    ok: res.ok(),
    status: res.status(),
    synthetic: payload?.bypass === true,
  };
}
