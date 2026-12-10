import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

import { chromium, expect } from "@playwright/test";

function forLink(request, link) {
  const url = new URL(request.url);
  return (
    Boolean(request.prefetch) &&
    url.origin === link.origin &&
    (url.pathname === link.pathname ||
      url.pathname === link.pathname + ".rsc" ||
      url.pathname.startsWith(link.pathname + ".segments/"))
  );
}

export function directoryPrefetchCost(
  requests,
  target,
  linksPerView,
  readsPerRequest,
) {
  const link = new URL(target);
  const requestsPerLink = requests.filter((request) =>
    forLink(request, link),
  ).length;
  return {
    link: link.pathname,
    linksPerView,
    requestsPerLink,
    readsPerRequest,
    admissionReadsPerDirectoryView:
      requestsPerLink * linksPerView * readsPerRequest,
  };
}

async function observe(origin, path, readsPerRequest) {
  const site = new URL(origin);
  assert(
    site.hostname.endsWith(".localhost") &&
      site.protocol === "http:" &&
      site.origin === origin,
  );
  assert(Number.isFinite(readsPerRequest) && readsPerRequest > 0);
  const target = new URL("/privacy", site);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const requests = [];
    const failed = [];
    const observation = (req) => ({
      url: req.url(),
      prefetch: req.headers()["next-router-prefetch"],
    });
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === site.origin
        ? route.continue()
        : route.abort(),
    );
    page.on("request", (req) => requests.push(observation(req)));
    page.on("requestfailed", (req) => failed.push(observation(req)));
    page.on("response", (res) => {
      if (!res.ok() && res.status() !== 304)
        failed.push(observation(res.request()));
    });
    const response = await page.goto(new URL(path, site).href);
    assert.equal(response?.status(), 200);
    const links = page.locator('a[href="/privacy"]:visible');
    await links.first().scrollIntoViewIfNeeded();
    await expect
      .poll(() => requests.filter((req) => forLink(req, target)).length)
      .toBeGreaterThan(0);
    await page.waitForLoadState("networkidle");
    assert.equal(failed.filter((req) => forLink(req, target)).length, 0);
    const linksPerView = await links.count();
    assert.equal(
      linksPerView,
      1,
      "The stand-in measures one visible directory link.",
    );
    return directoryPrefetchCost(
      requests,
      target.href,
      linksPerView,
      readsPerRequest,
    );
  } finally {
    await browser.close();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  console.log(
    JSON.stringify(
      await observe(process.argv[2], process.argv[3], Number(process.argv[4])),
    ),
  );
}
