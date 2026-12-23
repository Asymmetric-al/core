// @vitest-environment node

import { createAuthRequests } from "./next-auth-request";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assert, afterEach, describe, expect, it, vi } from "vitest";

vi.stubEnv("SKIP_ENV_VALIDATION", "0");

const { QueryProvider } = await import("@asym/database/providers");

const { signOutClientSession } = await import("@asym/auth/client-session");

const pages = {
  "Mission Control": await import("../../../apps/admin/app/(auth)/login/page"),
  "the donor portal": await import("../../../apps/donor/app/(auth)/login/page"),
  "the missionary workspace":
    await import("../../../apps/missionary/app/(auth)/login/page"),
};

const requests = createAuthRequests();

const router = {
  bfcacheId: "login-page-end-reason",
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  prefetch: vi.fn(),
};

const EXPIRED = "Your session ended for security. Sign in again to continue.";

const SIGNED_OUT =
  "You signed out in this browser. Unsaved changes on open pages were not kept.";

async function markupOf(
  { default: LoginPage }: (typeof pages)[keyof typeof pages],
  reason: string,
) {
  let markup = "";
  const headers = new Headers({ host: "localhost" });

  await requests.inRequest(
    new Request("http://localhost/login", { headers }),
    async () => {
      const page: ReactElement = await LoginPage({
        searchParams: Promise.resolve({ reason }),
      });

      markup = renderToStaticMarkup(
        <AppRouterContext value={router}>
          <QueryProvider>{page}</QueryProvider>
        </AppRouterContext>,
      );

      return new Response(null);
    },
  );

  return markup;
}

afterEach(async () => {
  await requests.settle();
});

describe.each(Object.entries(pages))("the sign-in page of %s", (_app, page) => {
  it.each([
    ["expired", EXPIRED, SIGNED_OUT],
    ["signed_out", SIGNED_OUT, EXPIRED],
  ])("says why a session that %s ended", async (reason, told, other) => {
    const markup = await markupOf(page, reason);

    expect(markup).toContain(told);
    expect(markup).not.toContain(other);
  });

  it("says the person signed out, at the address Sign out goes to", async () => {
    const redirect = vi.fn<(href: string) => void>();

    const signedOut = await signOutClientSession({
      redirect,
      signOutOnServer: async () => ({ ok: true }),
    });

    expect(signedOut).toEqual({ ok: true, redirected: true });
    const address = redirect.mock.lastCall?.[0];
    assert.isDefined(address);
    const { pathname, searchParams } = new URL(address, "http://localhost");
    expect(pathname).toBe("/login");

    const markup = await markupOf(page, searchParams.get("reason") ?? "");
    expect(markup).toContain(SIGNED_OUT);
  });

  it("says nothing for a reason it does not know, and never repeats it", async () => {
    const markup = await markupOf(page, "Call-this-number");

    expect(markup).toContain("Password");
    expect(markup).not.toContain(EXPIRED);
    expect(markup).not.toContain(SIGNED_OUT);
    expect(markup).not.toContain("Call-this-number");
  });
});
