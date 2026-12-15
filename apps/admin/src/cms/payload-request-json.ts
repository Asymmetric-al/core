import { ensureJsonBody } from "@asym/api/shared/http-errors";

import type { z } from "zod";

export type PayloadJsonBodyRequest =
  | Request
  | {
      readonly method?: string;
      readonly url?: string;
      readonly headers?: HeadersInit;
      readonly body?: BodyInit | null;
      readonly text?: () => Promise<string>;
    };

async function toWebRequest(req: PayloadJsonBodyRequest): Promise<Request> {
  if (req instanceof Request) {
    return req;
  }

  const init: RequestInit = {
    method: req.method ?? "POST",
    headers: req.headers,
  };

  if (req.body !== undefined && req.body !== null) {
    init.body = req.body;
  } else if (req.text) {
    const text = await req.text();

    if (text.length > 0) {
      init.body = text;
    }
  }

  return new Request(req.url ?? "https://admin.local/", init);
}

export async function parsePayloadJsonBody<T>(
  req: PayloadJsonBodyRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const request = await toWebRequest(req);
  const raw = await ensureJsonBody(request);

  return schema.parse(raw);
}
