import { ApiHttpError, ensureJsonBody } from "./http-errors";

import type { Json } from "@asym/database/types";

const TOO_LARGE_HEADERS = { "Cache-Control": "private, no-store" };

const tooLarge = () =>
  new ApiHttpError(
    413,
    "This request is too large.",
    TOO_LARGE_HEADERS,
    "too_large",
  );

export async function readJsonWithin(
  request: Request,
  maxBytes: number,
): Promise<Json> {
  const declared = Number(request.headers.get("content-length") ?? "0");

  if (!(declared <= maxBytes)) {
    throw tooLarge();
  }

  if (!request.body) {
    return await ensureJsonBody(request);
  }

  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = request.body.getReader();
  let size = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    size += value.byteLength;

    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);

      throw tooLarge();
    }

    chunks.push(value);
  }

  return await ensureJsonBody(
    new Request(request.url, {
      method: "POST",
      headers: { "content-type": request.headers.get("content-type") ?? "" },
      body: new Blob(chunks),
    }),
  );
}
