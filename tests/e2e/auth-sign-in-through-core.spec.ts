import { expect, test } from "@playwright/test";
import type { Page, Request } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  deleteUser,
  passwordSignInStatus,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
  warmUpRoutes,
} from "./helpers/auth-mail";
import type { AuthMailMembership } from "./helpers/auth-mail";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

const TENANT_HOME = buildTenantPrefix(AUTH_MAIL_TENANT_ID, null);

interface SurfaceDefinition {
  membership: AuthMailMembership;
  homePath: string;
  passwordPath: string;
  securityTab: boolean;
}

const SURFACES = {
  "auth-mail-donor": {
    membership: { role: "donor" },
    homePath: "/donor-dashboard",
    passwordPath: "/donor-dashboard/settings",
    securityTab: true,
  },
  "auth-mail-admin": {
    membership: {
      role: "staff",
      staffRole: "finance",
      tenantId: AUTH_MAIL_TENANT_ID,
    },
    homePath: TENANT_HOME,
    passwordPath: `${TENANT_HOME}/account`,
    securityTab: false,
  },
  "auth-mail-missionary": {
    membership: { role: "missionary", tenantId: AUTH_MAIL_TENANT_ID },
    homePath: TENANT_HOME,
    passwordPath: `${TENANT_HOME}/settings`,
    securityTab: false,
  },
} satisfies Record<string, SurfaceDefinition>;

const env = readAuthMailEnv();
const PASSWORD = "n4 browser sign-in phrase";
const NEW_PASSWORD = "n4 browser second phrase";

function getSurface(projectName: string): SurfaceDefinition | undefined {
  return Object.entries(SURFACES).find(([name]) => name === projectName)?.[1];
}

function requireSignInRun(projectName: string, baseURL: string | undefined) {
  const surface = getSurface(projectName);
  test.skip(!surface, "Runs only under playwright.auth-mail.config.ts.");
  test.skip(!env, "Needs a local Supabase stack.");
  test.skip(!baseURL, "Needs a baseURL.");

  if (!surface || !env || !baseURL) {
    throw new Error("Missing sign-in surface run configuration");
  }

  return { surface, activeEnv: env, baseURL };
}

function requireFirstRequest(requests: readonly Request[]): Request {
  const first = requests[0];

  if (!first) {
    throw new Error("Expected at least one matching sign-in request");
  }

  return first;
}

async function openSecurityTabIfPresent(page: Page, hasSecurityTab: boolean) {
  if (hasSecurityTab) {
    await page.getByRole("tab", { name: /security/i }).click();
  }
}

test.beforeAll(async () => {
  const { project } = test.info();
  const surface = getSurface(project.name);

  if (env && surface && project.use.baseURL) {
    await warmUpRoutes(project.use.baseURL, [
      "/login",
      surface.homePath,
      surface.passwordPath,
    ]);
  }
});

async function signInThroughTheForm(
  page: Page,
  email: string,
  password: string,
) {
  await page.goto("/login");
  await waitForHydratedForm(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("the sign-in form sends the password to Core's route alone, and no provider token or user request leaves the browser during sign-in or a signed-in page load (AL-2671 N4)", async ({
  page,
  baseURL,
}, testInfo) => {
  const {
    surface,
    activeEnv,
    baseURL: activeBaseURL,
  } = requireSignInRun(testInfo.project.name, baseURL);

  const email = uniqueTestEmail(`n4-sign-in-${surface.membership.role}`);

  const userId = await createConfirmedUser(activeEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  const requests: Request[] = [];
  page.on("request", (request) => requests.push(request));

  try {
    await signInThroughTheForm(page, email, PASSWORD);
    await expect(page).toHaveURL(
      new URL(surface.homePath, activeBaseURL).toString(),
    );
    await page.reload();
    await waitForHydratedForm(page);

    const carriedPassword = requests.filter((request) =>
      (request.postData() ?? "").includes(PASSWORD),
    );

    expect(
      carriedPassword.map((request) => new URL(request.url()).pathname),
    ).toEqual(["/api/auth/sign-in"]);
    expect(new URL(requireFirstRequest(carriedPassword).url()).origin).toBe(
      new URL(activeBaseURL).origin,
    );

    const providerOrigin = new URL(activeEnv.supabaseUrl).origin;

    const toTheProvider = requests.flatMap((request) => {
      const url = new URL(request.url());

      return url.origin === providerOrigin &&
        url.pathname.startsWith("/auth/v1/")
        ? [url.pathname]
        : [];
    });

    expect(toTheProvider).toEqual([]);
    expect(
      requests.some((request) =>
        new URL(request.url()).pathname.endsWith("/api/auth/session"),
      ),
    ).toBe(true);
  } finally {
    await deleteUser(activeEnv, userId);
  }
});

test("each surface changes the password only by the current one (AL-2671 N4)", async ({
  page,
  baseURL,
}, testInfo) => {
  const {
    surface,
    activeEnv,
    baseURL: activeBaseURL,
  } = requireSignInRun(testInfo.project.name, baseURL);

  const email = uniqueTestEmail(`n4-change-${surface.membership.role}`);

  const userId = await createConfirmedUser(activeEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  try {
    await signInThroughTheForm(page, email, PASSWORD);
    await expect(page).toHaveURL(
      new URL(surface.homePath, activeBaseURL).toString(),
    );
    await page.goto(surface.passwordPath);
    await waitForHydratedForm(page);
    await openSecurityTabIfPresent(page, surface.securityTab);

    const form = page.getByRole("form", { name: "Change password" });
    await expect(form).toBeVisible();

    await form.getByLabel("Current password").fill("n4 not the phrase");
    await form.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
    await form.getByLabel("Confirm new password").fill(NEW_PASSWORD);
    await form.getByRole("button", { name: "Change password" }).click();
    await expect(
      form.getByText("That isn’t your current password."),
    ).toBeVisible();
    expect(await passwordSignInStatus(activeEnv, email, PASSWORD)).toBe(200);

    await form.getByLabel("Current password").fill(PASSWORD);
    await form.getByRole("button", { name: "Change password" }).click();
    await expect(form.getByRole("status")).toContainText(
      "Your password has been changed.",
    );
    expect(await passwordSignInStatus(activeEnv, email, NEW_PASSWORD)).toBe(
      200,
    );
    expect(await passwordSignInStatus(activeEnv, email, PASSWORD)).toBe(400);
  } finally {
    await deleteUser(activeEnv, userId);
  }
});

test("a refused sign-in from the Sign in button returns focus to the form, and leaves it where the person moved it (KB-13)", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, activeEnv } = requireSignInRun(
    testInfo.project.name,
    baseURL,
  );

  const email = uniqueTestEmail(`kb13-refused-${surface.membership.role}`);

  const userId = await createConfirmedUser(activeEnv, {
    email,
    password: PASSWORD,
    membership: surface.membership,
  });

  const held: (() => void)[] = [];
  let signInRequests = 0;

  await page.route("**/api/auth/sign-in", async (route) => {
    signInRequests += 1;
    await new Promise<void>((resolve) => {
      held.push(resolve);
    });
    await route.continue();
  });

  async function releaseHeldSignIn() {
    await expect.poll(() => held.length).toBe(1);
    held.shift()?.();
  }

  try {
    await page.goto("/login");
    await waitForHydratedForm(page);

    const form = page.locator("form").filter({ has: page.locator("#email") });
    const emailField = form.getByLabel("Email");
    const passwordField = form.getByLabel("Password", { exact: true });
    const showPassword = form.getByRole("button", { name: "Show password" });
    const signIn = form.getByRole("button", { name: "Sign in" });
    const refusal = page.locator('[data-slot="alert"][role="alert"]');

    await emailField.fill(email);
    await passwordField.fill(NEW_PASSWORD);

    await signIn.focus();
    await page.keyboard.press("Enter");
    await expect(signIn).toBeDisabled();
    await releaseHeldSignIn();
    await expect(refusal).toBeVisible();
    await expect(signIn).toBeEnabled();
    await expect(emailField).toBeFocused();
    await expect(emailField).toHaveAttribute("aria-invalid", "true");
    await expect(emailField).toHaveAttribute(
      "aria-describedby",
      String(await refusal.getAttribute("id")),
    );
    await page.keyboard.press("Tab");
    await expect(form.locator(":focus")).toHaveCount(1);

    await signIn.focus();
    await page.keyboard.press("Enter");
    await expect(signIn).toBeDisabled();
    await page.keyboard.press("Shift+Tab");
    await expect(showPassword).toBeFocused();
    await releaseHeldSignIn();
    await expect(refusal).toBeVisible();
    await expect(signIn).toBeEnabled();
    await expect(showPassword).toBeFocused();

    await passwordField.press("Enter");
    await expect(signIn).toBeDisabled();
    await passwordField.press("Enter");
    await releaseHeldSignIn();
    await expect(refusal).toBeVisible();
    await expect(signIn).toBeEnabled();
    await expect(passwordField).toBeFocused();
    expect(signInRequests).toBe(3);
  } finally {
    await deleteUser(activeEnv, userId);
  }
});
