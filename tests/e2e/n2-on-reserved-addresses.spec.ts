import { expect, test } from "@playwright/test";

import { proofReady } from "./helpers/n2-on";

test.skip(!proofReady(), "run through bun run test:e2e:n2-on");

const REFUSED_PATHS = [
  "/api/nope",
  "/auth/nope",
  "/web-studio/x",
  "/invite/x",
  "/api/nope.png",
  "/web-studio/x.js",
  "/api/checkout/nope",
];

const YEAR_LONG = /immutable|max-age=31536000/;

test("reserved addresses no donor route serves answer HTTP 404, uncached, before anything renders", async ({
  page,
}) => {
  for (const path of REFUSED_PATHS) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    const cacheControl = response?.headers()["cache-control"] ?? "";
    expect(cacheControl, path).toContain("no-store");
    expect(cacheControl, path).not.toMatch(YEAR_LONG);
  }

  for (const path of ["/api/nope", "/auth/nope", "/web-studio/x"]) {
    const answer = await page.evaluate(async (address) => {
      const response = await fetch(address, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });

      return {
        status: response.status,
        cacheControl: response.headers.get("cache-control") ?? "",
      };
    }, path);

    expect(answer.status, `POST ${path}`).toBe(404);
    expect(answer.cacheControl, `POST ${path}`).toContain("no-store");
  }
});

test("on an organization's name, a route under a reserved segment that serves the public still answers, and the sign-in callback and closed giving are refused with HTTP 404, uncached (guard)", async ({
  page,
}) => {
  expect((await page.goto("/api/health"))?.status()).toBe(200);
  const callback = await page.goto("/auth/callback");
  expect(callback?.request().redirectedFrom()).toBeNull();
  expect(callback?.status()).toBe(404);
  expect(callback?.headers()["cache-control"] ?? "").toContain("no-store");
  expect(new URL(page.url()).pathname).toBe("/auth/callback");

  const config = await page.evaluate(async () => {
    const response = await fetch("/api/checkout/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    return {
      status: response.status,
      cacheControl: response.headers.get("cache-control") ?? "",
      body: await response.text(),
    };
  });

  expect(config).toEqual({ status: 404, cacheControl: "no-store", body: "" });
});

test("a miss under a code route, which only the public catch-all would answer, is HTTP 404, uncached", async ({
  page,
}) => {
  for (const path of ["/privacy/x", "/about-us"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    expect(response?.headers()["cache-control"] ?? "", path).toContain(
      "no-store",
    );
  }
});
