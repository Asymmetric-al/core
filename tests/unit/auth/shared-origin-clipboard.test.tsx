// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { PayloadClipboardGuard } from "../../../apps/admin/src/cms-ui/web-studio/shell/payload-clipboard";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const auth = vi.hoisted(() => ({
  exchangeCodeForSession: async () => ({ error: null }),
  getUser: async () => ({ data: { user: { id: "second-person" } } }),
  signInWithPassword: async () => ({ error: null }),
  signOut: async () => ({ error: null }),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: async () => ({ auth }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth }),
}));

vi.mock("@asym/env", async (original) => ({
  ...(await original<typeof import("@asym/env")>()),
  serverEnv: {
    ALLOW_DEMO_ACCOUNTS: true,
    DEMO_MISSIONARY_EMAIL: "fixture@example.test",
    DEMO_DONOR_EMAIL: "fixture@example.test",
    DEMO_PASSWORD: "fixture",
  },
}));

const mounts = {
  missionary: {
    callback: () => import("../../../apps/missionary/app/auth/callback/route"),
    recovery: () =>
      import("../../../apps/missionary/app/forgot-password/callback/route"),
    demo: () =>
      import("../../../apps/missionary/app/api/auth/demo-account/route"),
    signout: () =>
      import("../../../apps/missionary/app/api/auth/signout/route"),
  },
  donor: {
    callback: () => import("../../../apps/donor/app/auth/callback/route"),
    recovery: () =>
      import("../../../apps/donor/app/(auth)/forgot-password/callback/route"),
    demo: () => import("../../../apps/donor/app/api/auth/demo-account/route"),
    signout: () => import("../../../apps/donor/app/api/auth/signout/route"),
  },
};

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv(
    "https://example.supabase.co",
    "fixture",
  );

  localStorage.setItem("_payloadClipboard", "first person's copied block");
  document.cookie = "asym_clipboard_reset=; Path=/; Max-Age=0";
  vi.stubEnv("E2E_AUTH_BYPASS", "false");

  return restorePublicEnv;
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllEnvs();
});

describe.each(["missionary", "donor"] as const)(
  "%s session on the same browser",
  (app) => {
    describe.each(["1", "0"])("switch %s", (mode) => {
      it.each(["callback", "recovery", "demo", "signout"] as const)(
        "clears the previous person's copy on the next admin page after %s only on the shared origin",
        async (way) => {
          vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode);
          vi.stubEnv(
            "CORE_APP_BASE_PATH",
            mode === "1" && app === "missionary" ? "/missionary" : "",
          );
          const origin = "https://tenant.asymmetric.al";

          const posting = way === "demo" || way === "signout";

          const response = posting
            ? await (
                await mounts[app][way]()
              ).POST(
                new Request(`${origin}/api/auth/${way}`, {
                  method: "POST",
                  headers: { origin, "content-type": "application/json" },
                  body: JSON.stringify({ role: app }),
                }),
              )
            : await (
                await mounts[app][way]()
              ).GET(new Request(`${origin}/auth/callback?code=fixture`));

          expect(response.status).toBe(posting ? 200 : 307);

          const mark = response.headers
            .getSetCookie()
            .find((value) => value.startsWith("asym_clipboard_reset="));

          const reset: unknown = expect.stringMatching(
            /^asym_clipboard_reset=1; Path=\/; SameSite=lax$/i,
          );

          expect(mark).toEqual(mode === "1" ? reset : undefined);

          if (mode === "1") {
            assert.isDefined(mark);
            document.cookie = mark;
          }

          render(<PayloadClipboardGuard />);
          expect(localStorage.getItem("_payloadClipboard")).toBe(
            mode === "1" ? null : "first person's copied block",
          );
        },
      );
    });
  },
);
