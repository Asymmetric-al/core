import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  AUTH_MAIL_TENANT_ID,
  createConfirmedUser,
  liveSessionCookies,
  readAuthMailEnv,
  uniqueTestEmail,
  waitForHydratedForm,
} from "./helpers/auth-mail";
import type { AuthMailMembership } from "./helpers/auth-mail";
import { coreMailFor } from "./helpers/auth-mail-core";
import { withOwner } from "./helpers/request-scope-reads";
import { buildTenantPrefix } from "../../packages/auth/tenant-address";

const env = readAuthMailEnv();
const mail = coreMailFor(env, () => [AUTH_MAIL_TENANT_ID]);
const tenantHome = buildTenantPrefix(AUTH_MAIL_TENANT_ID, null);

interface Surface {
  membership: AuthMailMembership;
  home: string;
  settings: string;
}

const surfaces = new Map<string, Surface>([
  [
    "auth-mail-donor",
    {
      membership: { role: "donor" },
      home: "/donor-dashboard",
      settings: "/donor-dashboard/settings",
    },
  ],
  [
    "auth-mail-admin",
    {
      membership: {
        role: "staff",
        staffRole: "finance",
        tenantId: AUTH_MAIL_TENANT_ID,
      },
      home: tenantHome,
      settings: `${tenantHome}/account`,
    },
  ],
  [
    "auth-mail-missionary",
    {
      membership: { role: "missionary", tenantId: AUTH_MAIL_TENANT_ID },
      home: tenantHome,
      settings: `${tenantHome}/settings`,
    },
  ],
]);

function requireRun(project: string, baseURL: string | undefined) {
  const surface = surfaces.get(project);

  if (!surface || !env?.dbUrl || !baseURL) {
    throw new Error("Run with the local auth-mail stack.");
  }

  return { surface, stack: env, origin: baseURL };
}

async function openSettings(page: Page, surface: Surface) {
  await page.goto(surface.settings);
  await waitForHydratedForm(page);

  if (surface.membership.role === "donor") {
    await page.getByRole("tab", { name: /security/i }).click();
  }
}

function capturedCode(email: string) {
  const messages = mail
    .stub()
    .sent.filter(
      ({ body }) =>
        body.to[0] === email &&
        body.subject === "Your code to close your account",
    );

  expect(messages.map(({ body }) => body.subject)).toHaveLength(1);

  const code = messages[0]?.body.text.match(/\b\d{4} \d{4}\b/u)?.[0];

  if (!code) {
    throw new Error("Expected a closure code in the captured email.");
  }

  return code;
}

test("a login closes with a mailed code and sees the outcome after sign-out", async ({
  page,
  baseURL,
}, testInfo) => {
  const { surface, stack, origin } = requireRun(testInfo.project.name, baseURL);

  const email = uniqueTestEmail(`closure-${surface.membership.role}`);
  const password = "close disposable account";

  const userId = await createConfirmedUser(stack, {
    email,
    password,
    membership: surface.membership,
  });

  const closureCount = () =>
    withOwner(stack, async (db) => {
      const result = await db.query(
        "select 1 from private.account_closures where user_id = $1",
        [userId],
      );

      return result.rowCount;
    });

  await page.goto("/login");
  await waitForHydratedForm(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new URL(surface.home, origin).toString());
  await openSettings(page, surface);

  await page.getByRole("button", { name: "Send a code", exact: true }).click();
  const input = page.getByLabel("Code from the email");
  await expect(input).toBeFocused();

  const code = capturedCode(email);

  await input.fill(code.replace(" ", ""));
  await page.getByRole("button", { name: "Check code" }).click();

  const proceed = page.getByRole("button", { name: "Continue to close" });
  await page.getByRole("button", { name: "Keep my account" }).click();
  await expect(proceed).toBeFocused();
  expect(await closureCount()).toBe(0);
  await proceed.click();
  await page.getByRole("button", { name: "Close my account" }).click();
  await expect(page).toHaveURL(/\/login\?closure=/u);
  await expect(
    page.getByRole("status").filter({ hasText: "Your account is closed" }),
  ).toBeFocused();
  expect(await liveSessionCookies(page)).toEqual([]);
  expect(await closureCount()).toBe(1);
  await page.goto("/login");
  await expect(page.getByText("Your account is closed")).toHaveCount(0);
});
