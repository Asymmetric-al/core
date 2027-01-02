import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";
import type { Browser, Page, TestInfo } from "@playwright/test";
import { Client } from "pg";
import { z } from "zod";

import { adminBaseURL } from "./base-urls";
import { localLogin } from "./helpers/cms-local-login";
import {
  createDraftPage,
  deleteDocument,
  fixturePerson,
  signInAs,
  signsInThroughStub,
  switchOrganization,
  writeHeaders,
} from "./helpers/web-studio";

const strict = process.env.CMS_LOCAL_STRICT === "1";
const publishPath = "/web-studio/api/web-studio/publish";
const api = adminBaseURL + publishPath;
const publishBody = z.looseObject({ requestKey: z.guid() });
const receipt = z.object({ pageReleaseId: z.guid() });

async function signIn(page: Page, reviewer = false) {
  if (!strict) {
    await signInAs(page, "admin", "demoAdmin", adminBaseURL);

    const tenant = z
      .guid()
      .parse(fixturePerson("demoAdmin").memberships[0]?.tenantId);

    await switchOrganization(page, adminBaseURL, tenant);

    return;
  }

  const login = localLogin(reviewer ? "reviewer" : "admin");
  await page.goto(`${adminBaseURL}/login?next=%2Fweb-studio`);
  await page.getByRole("textbox", { name: "Email" }).fill(login.email);
  await page.getByLabel("Password", { exact: true }).fill(login.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/web-studio/);
  await expect(
    page.getByTestId("web-studio-native-shell").filter({ visible: true }),
  ).toBeVisible();
}

async function capture(page: Page, info: TestInfo, state: string) {
  for (const width of [390, 820, 1440]) {
    await page.setViewportSize({ width, height: 960 });
    await page.screenshot({
      path: info.outputPath(`${state}-${width}.png`),
      animations: "disabled",
    });
  }
}

async function publish(page: Page) {
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Publish page" });
  await dialog.getByRole("radio", { name: /^Listed/ }).click();
  await dialog.getByRole("button", { name: "Publish now" }).click();
}

async function releases(docId: string, simulated: Set<string>) {
  if (!strict) {
    return simulated.size;
  }

  const client = new Client({
    connectionString: process.env.PAYLOAD_DATABASE_URI,
  });

  await client.connect();

  try {
    const result = await client.query(
      "select id from public.site_releases where doc_id = $1",
      [docId],
    );

    return result.rowCount;
  } finally {
    await client.end();
  }
}

async function interceptPublication(
  page: Page,
  browser: Browser,
  slow = false,
) {
  const keys = new Set<string>();
  const sent: string[] = [];
  let dropAll = false;
  let replaced = false;
  let reads = 0;
  let lastRelease: string = randomUUID();
  const mockVersion = randomUUID();

  if (!strict) {
    await page.route("**/web-studio/api/web-studio/heads*", (route) =>
      route.fulfill({
        json: {
          canPublish: true,
          confirmationScope: mockVersion,
          orgDefaultReach: "listed",
          latestVersionId: mockVersion,
          plannedPath: "/about",
          head: keys.size
            ? {
                id: mockVersion,
                status: "live",
                releaseId: lastRelease,
                path: "/about",
              }
            : null,
          siteNavigations: [],
        },
      }),
    );
  }

  await page.route(api, async (route) => {
    const body = z.string().parse(route.request().postData());
    const { requestKey } = publishBody.parse(JSON.parse(body));
    const first = !keys.has(requestKey);
    keys.add(requestKey);
    sent.push(body);
    const response = strict ? await route.fetch() : null;

    expect(response?.status() ?? 200, "publish status").toBe(200);

    if (response) {
      lastRelease = receipt.parse(await response.json()).pageReleaseId;
    }

    if (slow) {
      await delay(6000);
    } else if (dropAll || first) {
      await route.abort("connectionreset");

      return;
    }

    await route.fulfill(
      response
        ? { response }
        : {
            json: {
              pageReleaseId: lastRelease,
              intentId: requestKey,
              alreadyFulfilled: !first,
            },
          },
    );
  });

  await page.route(`${api}-result`, async (route) => {
    reads += 1;

    if (dropAll) {
      await route.abort("connectionreset");
    } else if (strict) {
      await route.continue();
    } else {
      await route.fulfill({
        json: {
          status: "published",
          publishedAt: new Date().toISOString(),
          pageReleaseId: lastRelease,
          navigationReleaseId: null,
          pageHeadRevision: keys.size,
          navigationHeadRevision: null,
          pageState: replaced ? "replaced" : "current",
          navigationState: null,
        },
      });
    }
  });

  async function replace() {
    if (strict) {
      const colleague = await browser.newPage();

      try {
        await signIn(colleague, process.env.CMS_LOCAL_SECOND_PUBLISHER === "1");

        const original = publishBody.parse(
          JSON.parse(z.string().parse(sent.at(-1))),
        );

        const newer = await colleague.request.post(api, {
          headers: await writeHeaders(colleague, adminBaseURL),
          data: {
            ...original,
            requestKey: randomUUID(),
            reach: "link_only",
            expected: { pageReleaseId: lastRelease, navigationReleaseId: null },
          },
        });

        expect(newer.status()).toBe(200);
      } finally {
        await colleague.close();
      }
    } else {
      keys.add(randomUUID());
      replaced = true;
    }
  }

  return {
    replace,
    sent,
    keys,
    get reads() {
      return reads;
    },
    setOffline(value: boolean) {
      dropAll = value;
    },
  };
}

async function checkWithdrawal(page: Page, info: TestInfo) {
  if (strict) {
    await page.reload();
    const calls: string[] = [];

    await page.route("**/web-studio/api/web-studio/withdraw", async (route) => {
      calls.push(z.string().parse(route.request().postData()));
      const answer = await route.fetch();
      expect(answer.status()).toBe(200);

      if (calls.length === 1) {
        await route.abort("connectionreset");

        return;
      }

      await route.fulfill({ response: answer });
    });

    await page.getByRole("button", { name: "Withdraw", exact: true }).click();
    await page.getByLabel("Reason", { exact: true }).fill("Outreach has ended");
    await page.getByRole("button", { name: "Withdraw now" }).click();

    const controls = page
      .getByRole("button", { name: "Publish", exact: true })
      .locator("..");

    await expect(
      controls.getByText("Withdrawn", { exact: true }),
    ).toBeVisible();
    expect(calls).toHaveLength(2);
    expect(new Set(calls).size).toBe(1);
    await capture(page, info, "withdrawn");
  }
}

async function removeFixture(page: Page, id: string) {
  if (!strict && !signsInThroughStub) {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();

    try {
      await client.query("delete from cms._pages_v where parent_id = $1", [id]);

      const deleted = await client.query(
        "delete from cms.pages where id = $1",
        [id],
      );

      return deleted.rowCount === 1;
    } finally {
      await client.end();
    }
  }

  const removed = await deleteDocument(page, adminBaseURL, "pages", id);

  return removed.ok();
}

test("@cms a lost reply cannot publish twice or replace another publisher's work", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(360_000);
  await signIn(page);

  const id = await createDraftPage(
    page,
    adminBaseURL,
    `Outreach ${Date.now()}`,
  );

  const edit = `${adminBaseURL}/web-studio/collections/pages/${id}`;
  const connection = await interceptPublication(page, browser);
  const { keys, sent } = connection;

  const status = page
    .getByRole("button", { name: "Publish", exact: true })
    .locator("..")
    .getByText("Published", { exact: true });

  const retry = page.getByRole("button", { name: "Try again", exact: true });

  let removed: boolean;

  try {
    await page.goto(edit);
    await publish(page);
    await expect(status).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(1);
    expect(await releases(id, keys)).toBe(1);
    await capture(page, info, "published");

    await page.reload();
    connection.setOffline(true);
    await publish(page);
    await expect(
      page.getByText(/We couldn't confirm whether this was published/),
    ).toBeVisible({ timeout: 25_000 });
    await expect(retry).toBeFocused();
    expect(sent).toHaveLength(6);
    expect(new Set(sent.slice(2)).size).toBe(1);
    expect(await releases(id, keys)).toBe(2);
    await capture(page, info, "unknown");

    const beforeReload = connection.reads;
    await page.reload();

    const checkAgain = page
      .getByRole("button", { name: "Withdraw", exact: true })
      .locator("..")
      .getByRole("button", { name: "Check again", exact: true });

    await expect(checkAgain).toBeVisible({ timeout: 90_000 });
    await expect(
      page.getByText(
        "We couldn't confirm this publication. Check again in a moment. The request can take up to five minutes.",
      ),
    ).toBeVisible();
    expect(connection.reads).toBe(beforeReload + 1);
    await capture(page, info, "reload");
    connection.setOffline(false);
    await checkAgain.click();
    await expect(status).toBeVisible();
    expect(sent).toHaveLength(6);
    await capture(page, info, "recovered");

    await page.reload();
    connection.setOffline(true);
    await publish(page);
    await expect(retry).toBeVisible({ timeout: 25_000 });

    await connection.replace();

    connection.setOffline(false);
    await retry.click();
    await expect(
      page
        .getByTestId("web-studio-native-shell")
        .getByText(/somebody else published a newer one/),
    ).toBeVisible();
    await expect(
      page
        .locator('[data-ui-sdk-announcer=""]')
        .filter({ hasText: /somebody else published a newer one/ }),
    ).toHaveCount(1);
    expect(await releases(id, keys)).toBe(4);
    await capture(page, info, "replaced");
    await checkWithdrawal(page, info);
  } finally {
    removed = await removeFixture(page, id);
  }

  expect(removed).toBe(true);
});

test("@cms a six-second publish waits for its first reply", async ({
  page,
  browser,
}, info) => {
  await signIn(page);

  const id = await createDraftPage(
    page,
    adminBaseURL,
    `Outreach ${Date.now()}`,
  );

  const connection = await interceptPublication(page, browser, true);

  try {
    await page.goto(`${adminBaseURL}/web-studio/collections/pages/${id}`);
    await publish(page);
    await expect(
      page
        .getByRole("dialog")
        .getByText("Still publishing. This can take a moment."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Publishing…" }),
    ).toBeDisabled();
    await expect(
      page
        .getByRole("button", { name: "Publish", exact: true })
        .locator("..")
        .getByText("Published", { exact: true }),
    ).toBeVisible();
    expect(connection.sent).toHaveLength(1);
    expect(connection.reads).toBe(0);
    expect(await releases(id, connection.keys)).toBe(1);
    await checkWithdrawal(page, info);
  } finally {
    await removeFixture(page, id);
  }
});
