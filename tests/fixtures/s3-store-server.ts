import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

async function bodyOf(incoming: IncomingMessage) {
  const parts: Uint8Array[] = [];

  for await (const part of incoming) {
    parts.push(z.instanceof(Uint8Array).parse(part));
  }

  return Buffer.concat(parts);
}

export async function startS3StoreServer(bucket: string) {
  const held = new Map<string, string>();
  const refusals = new Set<string>();
  const waiting = new Map<string, () => Promise<void> | void>();

  const answer = async (
    incoming: IncomingMessage,
    outgoing: ServerResponse,
  ) => {
    const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
    const key = decodeURIComponent(url.pathname).slice(bucket.length + 2);
    const request = `${incoming.method} ${key}`;
    const work = waiting.get(request);
    waiting.delete(request);
    await work?.();

    if (!url.pathname.startsWith(`/${bucket}/`)) {
      outgoing.writeHead(404).end("<Error><Code>NoSuchBucket</Code></Error>");
    } else if (refusals.delete(request)) {
      incoming.resume();
      outgoing.writeHead(503).end("<Error><Code>SlowDown</Code></Error>");
    } else if (incoming.method === "PUT") {
      held.set(key, (await bodyOf(incoming)).toString());
      outgoing.writeHead(200).end();
    } else if (incoming.method === "DELETE") {
      held.delete(key);
      outgoing.writeHead(204).end();
    } else if (url.searchParams.has("list-type")) {
      const prefix = url.searchParams.get("prefix") ?? "";

      const files = [...held].flatMap(([name, text]) =>
        name.startsWith(prefix)
          ? [
              `<Contents><Key>${name}</Key><Size>${text.length}</Size></Contents>`,
            ]
          : [],
      );

      outgoing
        .writeHead(200)
        .end(
          `<ListBucketResult><IsTruncated>false</IsTruncated>${files.join("")}</ListBucketResult>`,
        );
    } else {
      const text = held.get(key);

      if (text === undefined) {
        outgoing.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
      } else {
        outgoing.writeHead(200).end(text);
      }
    }
  };

  const server = createServer((incoming, outgoing) => {
    answer(incoming, outgoing).catch(() => {
      outgoing.destroy();
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = z.object({ port: z.number() }).parse(server.address());

  return {
    endpoint: `http://127.0.0.1:${port}`,
    held,
    refuseOnce: (request: string) => refusals.add(request),
    onceBefore: (request: string, work: () => Promise<void> | void) =>
      waiting.set(request, work),
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
