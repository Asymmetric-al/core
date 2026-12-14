import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { z } from "zod";

import { FIXTURE, gate } from "./helpers";

test.beforeEach(async ({ page, request }) => {
  await request.post(`${FIXTURE}/fixture/reset`);
  const network = await page.context().newCDPSession(page);
  await network.send("Network.enable");
  await network.send("Network.setCacheDisabled", { cacheDisabled: true });
  await network.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 500_000,
    uploadThroughput: 187_500,
  });
});

async function holdRead(page: Page, path: string) {
  const observed = gate();
  const held = gate();
  await page.route(
    (url) => url.pathname.endsWith(`/api/console/${path}`),
    async (route) => {
      observed.resolve();
      await held.promise;
      await route.fallback();
    },
    { times: 1 },
  );

  return { observed: observed.promise, release: held.resolve };
}

async function position(locator: Locator) {
  return await locator.evaluate((element) => {
    const bounds = element.getBoundingClientRect();

    return {
      x: bounds.x + window.scrollX,
      y: bounds.y + window.scrollY,
      width: bounds.width,
    };
  });
}

test("cold Factory overview places panels after the first observation", async ({
  page,
}) => {
  const snapshot = await holdRead(page, "snapshot");
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const factory = page.getByRole("heading", { name: "Factory", exact: true });
  const needs = page.getByRole("heading", { name: "Needs you" });
  const running = page.getByRole("heading", { name: "Running now" });

  try {
    await snapshot.observed;
    await expect(factory).toBeVisible();
    await expect(needs).toHaveCount(0, { timeout: 1000 });
    await expect(running).toHaveCount(0, { timeout: 1000 });
    const before = await position(factory);
    snapshot.release();
    await expect(needs).toBeVisible();
    await expect(running).toBeVisible();
    expect(await position(factory)).toEqual(before);
  } finally {
    snapshot.release();
  }
});

test("Factory control feedback keeps Overview controls and headings in place", async ({
  page,
}) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const pause = page.getByRole("button", { name: "Pause intake", exact: true });

  const resume = page.getByRole("button", {
    name: "Resume intake",
    exact: true,
  });

  const drain = page.getByRole("button", { name: "Drain the factory" });
  const stop = page.getByRole("button", { name: "Stop the factory" });
  const merge = page.getByRole("button", { name: "Hold merges" });
  const needs = page.getByRole("heading", { name: "Needs you" });
  const running = page.getByRole("heading", { name: "Running now" });
  const anchors = [drain, stop, merge, needs, running];
  const measure = () => Promise.all(anchors.map(position));
  await expect(pause).toBeEnabled();
  const control = await holdRead(page, "controls");

  try {
    const before = await measure();
    const intake = await position(pause);
    await pause.focus();
    await pause.press("Enter");
    await control.observed;
    expect(await measure()).toEqual(before);
    expect(await position(pause)).toEqual(intake);
    control.release();
    await expect(resume).toBeEnabled();
    await expect(resume).toBeFocused();
    expect(await measure()).toEqual(before);
    expect(await position(resume)).toEqual(intake);
    await page
      .getByRole("link", { name: "View control responses" })
      .press("Enter");

    const responses = page.getByRole("region", {
      name: "Factory control responses",
    });

    await expect(
      responses.getByText("the document records this request", {
        exact: false,
      }),
    ).toBeVisible();
    const calls = await page.request.get(`${FIXTURE}/fixture/calls`);
    expect(
      z
        .object({ calls: z.array(z.array(z.string())) })
        .parse(await calls.json()).calls,
    ).toHaveLength(1);
  } finally {
    control.release();
  }
});

test("Samson's conversation list stays anchored through its first read", async ({
  page,
}) => {
  const chat = await holdRead(page, "chat");
  await page.goto("/#chat", { waitUntil: "domcontentloaded" });

  const panel = page.getByRole("region", {
    name: "Conversations",
    exact: true,
  });

  const list = panel.getByRole("region", { name: "Conversation list" });
  const create = panel.getByRole("button", { name: "New conversation" });

  try {
    await chat.observed;
    await expect(list).toBeVisible();
    await expect(panel.getByText("Not read yet")).toBeVisible();
    const before = await Promise.all([list, create].map(position));
    chat.release();
    await expect(list.getByRole("list")).toBeVisible();
    expect(await Promise.all([list, create].map(position))).toEqual(before);
  } finally {
    chat.release();
  }
});

test("Samson's composer feedback stays in place when sending becomes waiting", async ({
  page,
}) => {
  await page.goto("/#chat", { waitUntil: "domcontentloaded" });
  const composer = page.getByLabel("Message to Samson");
  const send = page.getByRole("button", { name: "Send to Samson" });
  const sending = page.getByText("Sending to Samson…", { exact: true });

  const waiting = page.getByText(
    "Waiting for Samson's recorded reply to the previous message.",
    { exact: true },
  );

  await composer.fill("Please hold #104 while I look at it");
  await expect(send).toBeEnabled();
  const request = await holdRead(page, "chat/ask");

  try {
    await send.click();
    await request.observed;
    await expect(sending).toBeVisible();
    const before = await Promise.all([composer, send, sending].map(position));
    request.release();
    await expect(waiting).toBeVisible();
    expect(await Promise.all([composer, send, waiting].map(position))).toEqual(
      before,
    );
  } finally {
    request.release();
  }
});

test("Samson's conversation list keeps the same space when an age gains a digit", async ({
  page,
}) => {
  await page.goto("/#chat", { waitUntil: "domcontentloaded" });
  const list = page.getByRole("list", { name: "Conversations with Samson" });
  const row = list.getByRole("button", { name: /Hold #102/ });
  const age = row.locator("time");
  const ageSlot = age.locator("..");
  await expect(age).toBeVisible();
  const updatedAt = Date.parse((await age.getAttribute("datetime")) ?? "");
  expect(Number.isFinite(updatedAt)).toBe(true);
  await page.clock.setFixedTime(new Date(updatedAt + 1000));
  await expect(age).toHaveText("1s ago");
  const before = await position(ageSlot);
  await page.clock.setFixedTime(new Date(updatedAt + 10_000));
  await expect(age).toHaveText("10s ago");
  expect(await position(ageSlot)).toEqual(before);
});
