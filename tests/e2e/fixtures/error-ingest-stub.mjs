import { createServer } from "node:http";

const port = Number(process.env.CONTENT_POLICY_ERROR_PORT ?? 24_598);
const MAX_BYTES = 8 * 1024 * 1024;
const ENVELOPE_PATH = /^\/api\/\d+\/envelope\/$/;
const PROOF_MARKER = /content policy proof ([0-9a-f-]{36})/;

const VISITOR_HEADERS = [
  "cookie",
  "origin",
  "referer",
  "authorization",
  "x-forwarded-for",
];

const received = [];

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");

  if (request.method === "GET" && url.pathname === "/received") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(received));

    return;
  }

  if (request.method !== "POST" || !ENVELOPE_PATH.test(url.pathname)) {
    response.writeHead(404);
    response.end();

    return;
  }

  const chunks = [];
  let size = 0;
  request.on("data", (chunk) => {
    size += chunk.length;

    if (size <= MAX_BYTES) {
      chunks.push(chunk);
    }
  });
  request.on("end", () => {
    received.push({
      path: url.pathname,
      query: url.search,
      type: request.headers["content-type"] ?? null,
      visitorHeaders: VISITOR_HEADERS.filter(
        (name) => request.headers[name] !== undefined,
      ),
      marker:
        PROOF_MARKER.exec(Buffer.concat(chunks).toString("utf-8"))?.[1] ?? null,
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
}).listen(port, "127.0.0.1");
