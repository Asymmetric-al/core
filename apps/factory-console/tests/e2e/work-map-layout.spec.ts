import { expect, test } from "@playwright/test";

import { FIXTURE } from "./helpers";

test("work map actions keep their click targets as fonts arrive", async ({
  context,
  page,
  request,
}, testInfo) => {
  expect((await request.post(`${FIXTURE}/fixture/reset`)).ok()).toBe(true);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 4_000_000 / 8,
    uploadThroughput: 1_500_000 / 8,
  });
  const fonts = Promise.withResolvers<void>();
  await page.route("**/*.woff2", async (route) => {
    await fonts.promise;
    await route.continue();
  });

  try {
    await page.goto("/#map", { waitUntil: "domcontentloaded" });
    const lane = page.getByRole("region", {
      name: "#101 · round 2 · repair route",
    });
    const issue = lane.getByRole("button", { name: "Open issue #101" });
    const run = lane.getByRole("button", { name: "Open run", exact: true });
    const positions = () =>
      Promise.all([issue.boundingBox(), run.boundingBox()]);

    await expect(issue).toBeVisible();
    await expect(run).toBeVisible();
    await issue.scrollIntoViewIfNeeded();
    await expect
      .poll(() => page.evaluate(() => document.fonts.status))
      .toBe("loading");
    const before = await positions();

    fonts.resolve();
    await page.evaluate(() => document.fonts.ready);
    const after = await positions();
    await testInfo.attach("work-map-action-positions", {
      body: JSON.stringify({ before, after }),
      contentType: "application/json",
    });
    expect(after).toEqual(before);
  } finally {
    fonts.resolve();
  }
});
