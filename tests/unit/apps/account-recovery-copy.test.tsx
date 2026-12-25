// @vitest-environment jsdom

import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStore } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { z } from "zod";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AdminForgotPasswordPage from "../../../apps/admin/app/(auth)/forgot-password/page";
import DonorForgotPasswordPage from "../../../apps/donor/app/(auth)/forgot-password/page";
import MissionaryLoginPage from "../../../apps/missionary/app/(auth)/login/page";
import MissionaryForgotPasswordPage from "../../../apps/missionary/app/forgot-password/page";
import { FullLoginCard } from "../../../packages/ui/components/auth/FullLoginCard";

await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  vi.stubGlobal("AsyncLocalStorage", AsyncLocalStorage);
});

async function anonymousLoginPage() {
  const work = createWorkStore({
    page: "/login/page",
    buildId: "unit",
    deploymentId: "unit",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheComponents: true,
      cacheLifeProfiles: { default: { stale: 0, revalidate: 60, expire: 300 } },
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        isRoutePPREnabled: true,
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: vi.fn<(callback: () => void) => void>(),
      onAfterTaskError: undefined,
    },
  });

  const request = createRequestStore({
    phase: "render",
    headers: new Headers(),
    url: { pathname: "/login" },
    rootParams: {},
    implicitTags: { tags: [], expirationsByCacheKind: new Map() },
    onUpdateCookies: undefined,
    previewProps: undefined,
    isHmrRefresh: undefined,
    serverComponentsHmrCache: undefined,
    resumeDataCache: null,
    hmrRefreshHash: undefined,
    stagedFallbackParams: null,
  });

  return await workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(request, () =>
      MissionaryLoginPage({ searchParams: Promise.resolve({}) }),
    ),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Every app resets a password by email through Supabase Auth (WP0b, A09).
// None has a support inbox or phone line, so no recovery page points at one.
describe("account recovery", () => {
  it.each([
    ["Mission Control", AdminForgotPasswordPage],
    ["the donor portal", DonorForgotPasswordPage],
    ["the missionary portal", MissionaryForgotPasswordPage],
  ])("lets a person on %s ask for a reset link", (_surface, Page) => {
    render(<Page />);
    expect(
      screen.getByRole("heading", { name: "Reset your password" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Send reset link" }),
    ).toBeTruthy();
    expect(screen.queryByText(/isn’t available|not available/i)).toBeNull();
    expect(screen.queryByText(/contact support/i)).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Back to sign in" })
        .getAttribute("href"),
    ).toBe("/login");
  });
});

describe("missionary sign-in", () => {
  // /register only says registration is unavailable, so the login page
  // explains invitations instead of linking there.
  it("explains invitations instead of linking to an unavailable register page", async () => {
    const unexpected = vi.fn(async () => {
      throw new Error("Anonymous sign-in must not make a network request");
    });

    vi.stubGlobal("fetch", unexpected);

    const element = await anonymousLoginPage();

    expect(unexpected).not.toHaveBeenCalled();

    const props = z
      .object({ showRegisterLink: z.boolean(), accountNote: z.string() })
      .parse(element.props);

    expect(props.showRegisterLink).toBe(false);
    expect(props.accountNote).toBe(
      "Missionary accounts are set up by invitation from your organization.",
    );
  });

  it("names the Missionary Workspace under the sign-in heading (AL-3338 UI-074)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Anonymous sign-in must not make a network request");
      }),
    );

    const element = await anonymousLoginPage();
    const props = z.object({ subtitle: z.string() }).parse(element.props);

    expect(props.subtitle).toBe("Access the Missionary Workspace");
  });

  it("shows the account note in place of the register link", () => {
    render(
      <FullLoginCard
        title="Sign In"
        email=""
        password=""
        showRegisterLink={false}
        accountNote="Accounts are set up by invitation."
        onEmailChange={vi.fn<() => void>()}
        onPasswordChange={vi.fn<() => void>()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("Accounts are set up by invitation.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Register" })).toBeNull();
  });
});
