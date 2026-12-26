import { NextRequest } from "next/server";

export function applyProxyForwardedHeaders(
  request: NextRequest,
  response: Response,
) {
  const overrides = response.headers.get("x-middleware-override-headers");
  const headers = new Headers(overrides ? undefined : request.headers);

  if (overrides) {
    for (const name of overrides.split(",")) {
      const key = name.trim();
      const value = response.headers.get(`x-middleware-request-${key}`);

      if (value !== null) {
        headers.set(key, value);
      }
    }
  }

  return new NextRequest(request.url, { method: request.method, headers });
}
