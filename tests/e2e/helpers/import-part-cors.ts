import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";

import type { Page } from "@playwright/test";
import { z } from "zod";

import { FILE_BUCKET } from "../../../packages/api/src/admin/imports-migration/import-answers";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = z.object({ port: z.number() }).parse(server.address());

  return `http://127.0.0.1:${port}`;
}

export async function checkPartCors(page: Page) {
  const requests: {
    denied: boolean;
    method: string | undefined;
    origin: string | undefined;
    requestedMethod: string | undefined;
    requestedHeaders: string | undefined;
    bytes: number;
  }[] = [];

  const client = createServer();
  const storage = createServer();

  try {
    const origin = await listen(client);
    const store = await listen(storage);

    const module = execFileSync("bun", [
      "--no-env-file",
      "build",
      "packages/database/signed-upload.ts",
      "--target=browser",
      "--minify",
      "--define",
      `process.env.NEXT_PUBLIC_SUPABASE_URL=${JSON.stringify(store)}`,
      "--define",
      'process.env.NODE_ENV="production"',
    ]);

    client.on("request", (request, response) => {
      if (request.url === "/upload.js") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(module);
      } else {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>Import file</title>");
      }
    });

    storage.on("request", (request, response) => {
      const { method, headers } = request;
      let bytes = 0;

      request.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
      });
      request.on("end", () => {
        const denied = request.url?.includes("/deny?") === true;
        requests.push({
          denied,
          method,
          origin: headers.origin,
          requestedMethod: headers["access-control-request-method"],
          requestedHeaders: headers["access-control-request-headers"],
          bytes,
        });

        if (denied) {
          response.writeHead(403);
        } else {
          response.writeHead(204, {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "PUT",
            "access-control-allow-headers": "content-type",
          });
        }

        response.end();
      });
    });

    await page.unrouteAll();
    await page.goto(origin);

    const results = await page.evaluate(
      async ({ bucket, destination, script }) => {
        const isUploader = (
          value: unknown,
        ): value is typeof import("../../../packages/database/signed-upload") =>
          Object.prototype.toString.call(value) === "[object Module]";

        const loaded: unknown = await import(script);

        if (!isUploader(loaded)) {
          throw new Error("The upload script did not load");
        }

        const { putToSignedAddress } = loaded;

        const put = async (name: string) =>
          await putToSignedAddress(
            `${destination}/storage/v1/object/upload/sign/${bucket}/${name}?token=fixture`,
            {
              bucket,
              contentType: "application/octet-stream",
              body: Uint8Array.of(1, 2, 3).buffer,
              signal: new AbortController().signal,
            },
          );

        return [await put("deny"), await put("allow")];
      },
      { bucket: FILE_BUCKET, destination: store, script: "/upload.js" },
    );

    return { results, requests, origin };
  } finally {
    for (const server of [storage, client]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  }
}
