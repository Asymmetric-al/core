import { describe, expect, it } from "vitest";

import { ensureJsonBody } from "../../../../../packages/api/src/shared/http-errors";

const LIMIT = { maxBytes: 64 };

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    ...(body instanceof ReadableStream && { duplex: "half" }),
  });

function endless() {
  const seen = { chunks: 0, cancelled: false };

  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.chunks += 1;
        controller.enqueue(new TextEncoder().encode("a".repeat(32)));
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );

  return { seen, stream };
}

describe("the JSON body of a route that names a limit", () => {
  it("reads a body within the limit, whatever letters it holds", async () => {
    const body = { text: "Grüße 你好" };

    await expect(
      ensureJsonBody(post(JSON.stringify(body)), LIMIT),
    ).resolves.toEqual(body);
  });

  it("refuses a longer one by its declared length, before it reads", async () => {
    const { seen, stream } = endless();

    await expect(
      ensureJsonBody(post(stream, { "content-length": "65" }), LIMIT),
    ).rejects.toMatchObject({ status: 413 });
    expect(seen.chunks).toBe(0);
  });

  it("stops reading one that says nothing about its length", async () => {
    const { seen, stream } = endless();

    await expect(ensureJsonBody(post(stream), LIMIT)).rejects.toMatchObject({
      status: 413,
    });
    expect(seen).toEqual({ chunks: 3, cancelled: true });
  });

  it("still refuses a body that is not JSON", async () => {
    await expect(
      ensureJsonBody(post("{}", { "content-type": "text/plain" }), LIMIT),
    ).rejects.toMatchObject({ status: 415 });
    await expect(ensureJsonBody(post("{"), LIMIT)).rejects.toMatchObject({
      status: 400,
    });
  });

  it("reads any length where the route names no limit", async () => {
    const body = { text: "a".repeat(1000) };

    await expect(ensureJsonBody(post(JSON.stringify(body)))).resolves.toEqual(
      body,
    );
  });
});
