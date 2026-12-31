import { randomUUID } from "node:crypto";

import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { readAuthMailEnv, warmUpRoutes } from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  signIn,
} from "./helpers/request-scope-reads";

const SETTINGS = `/${DEMO}/settings`;
const AGENTS = `${SETTINGS}/agents`;
const CONNECT = `${AGENTS}/connect`;
const API = "/api/admin/agents";

async function prepareStack(baseURL: string | undefined) {
  const env = readAuthMailEnv();

  if (!env?.dbUrl || !baseURL) {
    throw new Error("The agents journey needs the local stack and a base URL");
  }

  await warmUpRoutes(baseURL, ["/login", SETTINGS, AGENTS, CONNECT, API]);

  return env;
}

async function expectUsable(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();

  expect(violations).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

test("AL-2898: an administrator cannot grant access from a saved link while program connections are off", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "auth-mail-admin",
    "Requires a signed-in Mission Control administrator.",
  );

  const env = await prepareStack(baseURL);

  const admin = await createPerson(env, `agents-${randomUUID().slice(0, 6)}`, [
    { role: "staff", tenantId: DEMO, staffRole: "finance", admin: true },
  ]);

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, admin.email, admin.password);

    const main = page.getByRole("main");

    const listing = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === API,
    );

    await page.goto(SETTINGS);
    expect((await listing).status()).toBe(200);
    await expect(
      main.getByRole("heading", { name: "Administration" }),
    ).toBeVisible();
    await expect(main.getByRole("link", { name: /^Agents/ })).toHaveCount(0);

    await page.goto(AGENTS);
    await expect(
      main.getByText("Connecting programs is switched off", { exact: true }),
    ).toBeVisible();
    await expect(main.getByRole("button", { name: "New agent" })).toHaveCount(
      0,
    );
    await expectUsable(page);

    const query = new URLSearchParams({
      core_request: randomUUID(),
      response_type: "code",
      client_id: "https://program.example/oauth/client.json",
      state: "a b&c",
    });

    const start = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `${API}/connections/start`,
    );

    const consent = await page.goto(`${CONNECT}?${query.toString()}`);

    expect(consent?.headers()["referrer-policy"]).toBe("no-referrer");
    expect(consent?.headers()["cache-control"]).toContain("no-store");
    expect((await start).status()).toBe(409);
    await expect(
      main.getByText("The program can’t be connected now"),
    ).toBeVisible();
    await expect(main.getByRole("button", { name: /^Allow/ })).toHaveCount(0);
    await expectUsable(page);
  } finally {
    await deletePerson(env, admin);
  }
});
