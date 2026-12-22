import fs from "node:fs";
import path from "node:path";

import { chromium } from "@playwright/test";
import type { FullConfig } from "@playwright/test";

import { adminBaseURL, donorBaseURL } from "./base-urls";
import { documentScope } from "./helpers/tenant-address";
import { DEMO_TENANT_ID } from "../../packages/auth/constants";
import { parseTenantAddress } from "../../packages/auth/tenant-address";

const timeout = 120_000;

async function writeEmptyStorage(authFile: string) {
  const authDir = path.dirname(authFile);
  await fs.promises.mkdir(authDir, { recursive: true });
  await fs.promises.writeFile(
    authFile,
    JSON.stringify({ cookies: [], origins: [] }, null, 2),
  );
}

async function prepareAuthState({
  authFile,
  baseURL,
  email,
  password,
  tenantId,
  roleLabel,
}: {
  authFile: string;
  baseURL: string;
  email: string;
  password: string;
  tenantId: string;
  roleLabel: "admin" | "donor";
}) {
  if (!email || !password) {
    console.warn(
      `[e2e] Set credentials for ${roleLabel} auth state. Using empty storage state at ${path.basename(authFile)}.`,
    );

    return;
  }

  const browser = await chromium.launch();

  try {
    const page = await browser.newPage();
    const login = new URL(`${baseURL.replace(/\/$/, "")}/login`);
    const sessionRead = new URL("api/auth/session", login);
    await Promise.all([
      page.waitForRequest(sessionRead.href, { timeout }),
      page.goto(login.href, { waitUntil: "domcontentloaded", timeout }),
    ]);

    if (new URL(page.url()).origin !== login.origin) {
      throw new Error(`Unexpected ${roleLabel} login origin`);
    }

    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: /^Sign in$/i }).click();
    await page.waitForURL(
      (url) =>
        url.origin === login.origin &&
        (roleLabel === "admin"
          ? parseTenantAddress(url.pathname)?.innerPathname === "/"
          : url.pathname === "/donor-dashboard"),
      { timeout },
    );

    const scope = await documentScope(page);
    const expected = roleLabel === "admin" ? `/${tenantId}` : tenantId;

    if (scope.prefix !== expected) {
      throw new Error(
        `Expected ${roleLabel} tenant ${expected}, received ${scope.prefix}`,
      );
    }

    await page.context().storageState({ path: authFile });
  } finally {
    await browser.close();
  }
}

export default async function globalSetup(_config: FullConfig) {
  const donorAuthFile = path.join(process.cwd(), ".auth", "donor.json");
  const adminAuthFile = path.join(process.cwd(), ".auth", "admin.json");

  const clearStates = () =>
    Promise.all([
      writeEmptyStorage(donorAuthFile),
      writeEmptyStorage(adminAuthFile),
    ]);

  await clearStates();

  // `run-with-ci-env.mjs` sets E2E_AUTH_BYPASS=true so apps accept the E2E cookie without
  // real Supabase password grants. Skip expensive (and often impossible) real logins.
  if (
    process.env.E2E_AUTH_BYPASS === "true" ||
    process.env.E2E_AUTH_BYPASS === "1" ||
    process.env.SKIP_E2E_AUTH === "1"
  ) {
    return;
  }

  try {
    await prepareAuthState({
      authFile: donorAuthFile,
      baseURL: donorBaseURL,
      email: process.env.E2E_DONOR_EMAIL ?? process.env.DEMO_DONOR_EMAIL ?? "",
      password:
        process.env.E2E_DONOR_PASSWORD ?? process.env.DEMO_PASSWORD ?? "",
      tenantId: process.env.E2E_DONOR_TENANT_ID ?? DEMO_TENANT_ID,
      roleLabel: "donor",
    });

    await prepareAuthState({
      authFile: adminAuthFile,
      baseURL: adminBaseURL,
      email: process.env.E2E_ADMIN_EMAIL ?? process.env.DEMO_ADMIN_EMAIL ?? "",
      password:
        process.env.E2E_ADMIN_PASSWORD ?? process.env.DEMO_PASSWORD ?? "",
      tenantId: process.env.E2E_ADMIN_TENANT_ID ?? DEMO_TENANT_ID,
      roleLabel: "admin",
    });
  } catch (error) {
    await clearStates();
    throw error;
  }
}
