import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import { once } from "node:events";
import { isString } from "../helpers/workflow-values";
import { createServer } from "node:http";

import { request } from "@playwright/test";
import { expect, test } from "vitest";

import { siteOf } from "../../e2e/helpers/web-studio";

test("finds the fixture Site after a single connection reset", async () => {
  let requests = 0;
  let path: string | undefined;

  const server = createServer((incoming, response) => {
    requests++;

    if (requests === 1) {
      incoming.socket.destroy();

      return;
    }

    path = incoming.url;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ sites: [{ id: "fixture-site" }] }));
  });

  const context = await request.newContext({ timeout: 5000 });

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();

    if (address === null || isString(address)) {
      throw new Error("Expected a loopback port for the fixture server.");
    }

    const origin = `http://127.0.0.1:${address.port}`;
    allowUnitLoopback(origin);
    await expect(siteOf({ request: context }, origin)).resolves.toBe(
      "fixture-site",
    );
    expect(requests).toBe(2);
    expect(path).toBe("/web-studio/api/web-studio/sites");
  } finally {
    await context.dispose();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
