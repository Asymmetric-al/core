import "next/dist/server/node-environment-baseline";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AccountAddressPage from "../../../../apps/donor/app/(auth)/forgot-password/address/page";
import ForgotPasswordPage from "../../../../apps/donor/app/(auth)/forgot-password/page";
import ResetPasswordPage from "../../../../apps/donor/app/(auth)/forgot-password/reset/page";
import LoginPage from "../../../../apps/donor/app/(auth)/login/page";
import RegisterPage from "../../../../apps/donor/app/(auth)/register/page";
import DonorPortalHomePage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/page";
import SettingsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page";
import NoAccessPage from "../../../../apps/donor/app/no-access/page";
import { SetPasswordOffer } from "../../../../apps/donor/features/donor/components/set-password-offer";

import { stubOpenGuestGiving } from "../../helpers/guest-giving-env";
import { portalRequest } from "./portal-request";

import type { ReactNode } from "react";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "portal-service-key");
});

const HOST = "bethel.account.localhost:3000";
const NAME = "Bethel Mission";
const GIFT = "/checkout?amount=25.00";
const WEBSITE = "www.bethel-mission.org";
const portal = portalRequest();

const router = {
  bfcacheId: "address-pages",
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
};

const show = (page: () => ReactNode | Promise<ReactNode>) =>
  portal.show(async () => (
    <AppRouterContext value={router}>{await page()}</AppRouterContext>
  ));

async function wordsOf(page: () => ReactNode | Promise<ReactNode>) {
  const { markup, digests } = await show(page);
  expect(digests).toEqual([]);

  return markup
    .replaceAll(/<!--.*?-->/g, "")
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll(/\s+/g, " ");
}

const asking = (next?: string) => ({
  searchParams: Promise.resolve(next === undefined ? {} : { next }),
});

beforeEach(() => {
  portal.begin();
  portal.state.role = "out";
  portal.state.entry = false;
  portal.state.account = { host: HOST, name: NAME };
  vi.stubEnv("DEMO_ONLY_LOGIN", "");
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:3000");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await portal.end();
});

describe("signing in on an organization's donor address", () => {
  it("starts with the email address and names the organization", async () => {
    const words = await wordsOf(() => LoginPage(asking()));
    expect(words).toContain(`Sign in to ${NAME}`);
    expect(words).toContain("Access your donor account");
    expect(words).toContain("Email me a link");
    expect(words).not.toMatch(/Register|Forgot password|demo/i);
  });

  it.each(["sign-in=1", "__Host-sign-in=1"])(
    "opens at the code after a reload in the browser that asked (%s)",
    async (cookie) => {
      portal.state.cookies = [cookie];
      const words = await wordsOf(() => LoginPage(asking()));
      expect(words).toContain("Check your email");
      expect(words).toContain("If we can send to your address");
    },
  );

  it("shows no screen while the organization's name cannot be read", async () => {
    portal.state.account = { host: HOST, name: null };
    await expect(show(() => LoginPage(asking()))).rejects.toThrow(
      "organization",
    );
  });

  it.each([
    ["/register", RegisterPage],
    ["/forgot-password", ForgotPasswordPage],
    ["/forgot-password/address", AccountAddressPage],
  ] as const)("leads %s to the sign-in, with the task", async (_path, Page) => {
    const digestOf = async (next?: string) => {
      try {
        return (await show(() => Page(asking(next)))).digests;
      } catch (error) {
        return [
          error instanceof Error && "digest" in error ? error.digest : error,
        ];
      }
    };

    await expect(digestOf(GIFT)).resolves.toEqual([
      `NEXT_REDIRECT;replace;/login?next=${encodeURIComponent(GIFT)};307;`,
    ]);
    await expect(digestOf()).resolves.toEqual([
      "NEXT_REDIRECT;replace;/login;307;",
    ]);
    await expect(digestOf("//elsewhere.test/")).resolves.toEqual([
      "NEXT_REDIRECT;replace;/login;307;",
    ]);
  });

  it("keeps the page that finds an account on the shared address", async () => {
    portal.state.account = null;
    const words = await wordsOf(() => AccountAddressPage(asking()));
    expect(words).toContain("Find your donor account");
  });

  it("keeps the password mail on the shared address", async () => {
    portal.state.account = null;
    const words = await wordsOf(() => ForgotPasswordPage(asking()));
    expect(words).toContain("Reset your password");
    expect(words).toContain("link to choose a new password");
    expect(words).toContain("Send reset link");
    expect(words).not.toMatch(/n’t available|not available|contact support/i);
  });
});

describe("setting a password after signing in by email", () => {
  beforeEach(() => {
    portal.state.role = "donor";
  });

  it.each(["otp", "recovery"] as const)(
    "is open for an hour after a mailed %s",
    async (method) => {
      portal.state.proof = { method, minutesAgo: 10 };
      const words = await wordsOf(ResetPasswordPage);
      expect(words).toContain("Choose a new password");
      expect(words).toContain(`For donor@example.test at ${NAME}.`);
    },
  );

  it.each([
    { method: "otp", minutesAgo: 61 },
    { method: "password", minutesAgo: 10 },
  ] as const)(
    "asks for a new sign-in by email otherwise ($method, $minutesAgo minutes ago)",
    async (proof) => {
      portal.state.proof = proof;
      const words = await wordsOf(ResetPasswordPage);
      expect(words).toContain(NAME);
      expect(words).toContain("Sign in by email again");
      expect(words).not.toMatch(/reset link|New password/);
    },
  );

  it("stays closed to a mailed sign-in on the shared address", async () => {
    portal.state.account = null;
    portal.state.proof = { method: "otp", minutesAgo: 10 };
    await expect(wordsOf(ResetPasswordPage)).resolves.toContain(
      "Open your reset link",
    );
  });

  it("is offered in the portal only while it is open", async () => {
    const offer = () => <SetPasswordOffer>Set a password</SetPasswordOffer>;
    portal.state.proof = { method: "otp", minutesAgo: 10 };
    await expect(wordsOf(offer)).resolves.toContain("Set a password");
    portal.state.proof = { method: "otp", minutesAgo: 61 };
    await expect(wordsOf(offer)).resolves.toBe("");
    portal.state.proof = { method: "password", minutesAgo: 1 };
    await expect(wordsOf(offer)).resolves.toBe("");
    portal.state.account = null;
    portal.state.proof = { method: "otp", minutesAgo: 10 };
    await expect(wordsOf(offer)).resolves.toBe("");
  });

  it.each([
    ["the portal's home", DonorPortalHomePage],
    ["the password card in Settings", SettingsPage],
  ])("is offered on %s", (_place, Page) => {
    const holdsOffer = (node: ReactNode): boolean =>
      Array.isArray(node)
        ? node.some(holdsOffer)
        : isValidElement<{ children?: ReactNode; setPassword?: ReactNode }>(
            node,
          ) &&
          (node.type === SetPasswordOffer ||
            holdsOffer(node.props.children) ||
            holdsOffer(node.props.setPassword));

    expect(holdsOffer(Page())).toBe(true);
  });
});

describe("a signed-in person whom the organization has no giving history for", () => {
  beforeEach(() => {
    portal.state.role = "none";
  });

  it("says so, whom to ask and how to use another account", async () => {
    const words = await wordsOf(NoAccessPage);
    expect(words).toContain("No giving history yet");
    expect(words).toContain(
      `${NAME} has no giving history to show for donor@example.test yet.`,
    );
    expect(words).toContain(
      `ask ${NAME} to check the email address on your record`,
    );
    expect(words).toContain(`To give, go to ${NAME}’s website.`);
    expect(words).toContain("Switch account");
    expect(words).not.toContain("does not have permission");
  });

  it("offers giving on the website the person came from", async () => {
    stubOpenGuestGiving();
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
    portal.state.entry = true;
    portal.state.website = WEBSITE;
    portal.state.entryReturn = `https://${WEBSITE}/`;
    const { markup } = await show(NoAccessPage);
    expect(markup).toContain(`href="https://${WEBSITE}/"`);
    expect(markup).toContain(`Give on ${WEBSITE}`);
  });

  it.each(["operator", "pastDonor"] as const)(
    "keeps the general words for others who are refused (%s)",
    async (kind) => {
      portal.state[kind] = true;
      const words = await wordsOf(NoAccessPage);
      expect(words).toContain(
        "Your account does not have permission to view this page.",
      );
      expect(words).toContain(NAME);
      expect(words).not.toContain("giving history");
    },
  );
});
