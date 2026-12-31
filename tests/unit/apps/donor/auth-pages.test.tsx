import "next/dist/server/node-environment-baseline";
import type { RegisterScreenProps } from "@asym/ui/components/auth/RegisterScreen";
import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import LoginPage from "../../../../apps/donor/app/(auth)/login/page";
import RegisterPage from "../../../../apps/donor/app/(auth)/register/page";

import { portalRequest } from "./portal-request";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "portal-service-key");
});

const portal = portalRequest();
const FUND = "40000000-0000-4000-8000-000000000001";
const GIFT = `/checkout?fund_id=${FUND}&amount=25.00&coverFees=1`;

type Page = (props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<React.ReactElement>;

async function propsOf(page: Page, next?: string) {
  const element: unknown = await portal.inPortal(() =>
    page({ searchParams: Promise.resolve(next === undefined ? {} : { next }) }),
  );

  if (!isValidElement<Partial<RegisterScreenProps>>(element)) {
    throw new Error("the page rendered no element");
  }

  return element.props;
}

beforeEach(() => {
  portal.begin();
  portal.state.role = "out";
  vi.stubEnv("DEMO_ONLY_LOGIN", "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await portal.end();
});

describe("registering starts from the organization's website (FR-96)", () => {
  it("offers the form when the website handed the visitor over", async () => {
    await expect(propsOf(RegisterPage)).resolves.toMatchObject({
      enabled: true,
      title: "Create donor account",
      subtitle:
        "Request a link by email to set your password. Finishing it creates your account with Harbor Trust and adds any giving history Harbor Trust can match to you by that address.",
    });
  });

  it("asks the visitor to try again, and for no address, while the organization's name can't be read", async () => {
    portal.state.organization = null;
    const props = await propsOf(RegisterPage);
    expect(props.enabled).toBe(false);
    expect(props.title).toBe("Create donor account");
    expect(props.subtitle).toBe("");
    expect(props.disabledNote).toBe(
      "We can’t start a registration right now. Try again in a few minutes.",
    );
  });

  it("without an entry Site, where no link can be sent to anyone, says where to start instead of asking for an address", async () => {
    portal.state.entry = false;
    const props = await propsOf(RegisterPage);
    expect(props.enabled).toBe(false);
    expect(props.title).toBe("Create donor account");
    expect(props.subtitle).toBe("");
    expect(props.disabledNote).toMatch(
      /start from your organization’s website/,
    );
  });

  it("shows registration unavailable with no email-link subtitle when demo-only login is enabled", async () => {
    vi.resetModules();
    vi.stubEnv("DEMO_ONLY_LOGIN", "true");
    vi.stubEnv("SKIP_ENV_VALIDATION", "0");

    const { default: ClosedRegisterPage } =
      await import("../../../../apps/donor/app/(auth)/register/page");

    const props = await propsOf(ClosedRegisterPage);
    expect(props.enabled).toBe(false);
    expect(props.title).toBe("Registration unavailable");
    expect(props.subtitle).toBe("");
    expect(props.disabledNote).toBeUndefined();
    vi.resetModules();
  });
});

describe("the sign-in page leads to the page that mails the address of an account", () => {
  it("on the shared address alone, once organizations have their own", async () => {
    await expect(propsOf(LoginPage)).resolves.toMatchObject({
      accountAddressHref: null,
    });

    vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:3000");
    await expect(propsOf(LoginPage)).resolves.toMatchObject({
      accountAddressHref: "/forgot-password/address",
    });
  });
});

describe("the return address goes with the visitor between sign-in and registration (FR-102)", () => {
  it("from sign-in to registration and back", async () => {
    await expect(propsOf(LoginPage, GIFT)).resolves.toMatchObject({
      nextPath: GIFT,
      registerHref: `/register?next=${encodeURIComponent(GIFT)}`,
    });
    await expect(propsOf(RegisterPage, GIFT)).resolves.toMatchObject({
      nextPath: GIFT,
      loginHref: `/login?next=${encodeURIComponent(GIFT)}`,
    });
  });

  it("without one, both links stay plain", async () => {
    await expect(propsOf(LoginPage)).resolves.toMatchObject({
      registerHref: "/register",
    });
    await expect(propsOf(RegisterPage)).resolves.toMatchObject({
      nextPath: null,
      loginHref: "/login",
    });
  });

  it.each([
    "https://evil.test",
    "//evil.test",
    "/\\evil.test",
    ["javascript", "alert(1)"].join(":"),
    "/%2f%2fevil.test",
  ])("drops %s", async (next) => {
    await expect(propsOf(LoginPage, next)).resolves.toMatchObject({
      nextPath: null,
      registerHref: "/register",
    });
    await expect(propsOf(RegisterPage, next)).resolves.toMatchObject({
      nextPath: null,
      loginHref: "/login",
    });
  });
});

describe("signing in on the shared donor address", () => {
  it("keeps today's screen and heading once organizations have their own", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:3000");
    await expect(propsOf(LoginPage)).resolves.toMatchObject({
      appId: "donor",
      title: "Sign In",
      subtitle: "Access the donor portal",
    });
  });
});
