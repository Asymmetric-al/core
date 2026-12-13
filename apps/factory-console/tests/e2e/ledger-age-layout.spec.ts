import { expect, test } from "@playwright/test";

import { FIXTURE, panel, ready } from "./helpers";

test("Ledger record metadata stays put when an age gains a digit", async ({
  page,
  request,
}, testInfo) => {
  expect((await request.post(`${FIXTURE}/fixture/reset`)).ok()).toBe(true);
  const network = await page.context().newCDPSession(page);
  await network.send("Network.enable");
  await network.send("Network.setCacheDisabled", { cacheDisabled: true });
  await network.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 500_000,
    uploadThroughput: 187_500,
  });

  await ready(page, "/#history");

  const record = panel(page)
    .getByRole("list", { name: "History records" })
    .getByRole("listitem")
    .filter({ hasText: "Hold #107" });

  const author = record.getByText("By conrad", { exact: true });
  const issue = record.getByRole("button", { name: "#107", exact: true });
  const age = record.locator("time").last();
  await expect(author).toBeVisible();
  await expect(issue).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await record.scrollIntoViewIfNeeded();
  const recordedAt = Date.parse((await age.getAttribute("datetime")) ?? "");
  expect(Number.isFinite(recordedAt)).toBe(true);

  const positions = () =>
    Promise.all([author.boundingBox(), issue.boundingBox()]);

  await page.clock.setFixedTime(new Date(recordedAt + 1_000));
  await expect(age).toHaveText("1s ago");
  const before = await positions();
  await page.clock.setFixedTime(new Date(recordedAt + 10_000));
  await expect(age).toHaveText("10s ago");
  const after = await positions();
  await testInfo.attach("record-metadata-positions", {
    body: JSON.stringify({ before, after }),
    contentType: "application/json",
  });
  expect(after).toEqual(before);
});
