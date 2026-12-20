import { isObjectValue } from "./guards";

export function getBearerToken(
  request?: Pick<Request, "headers">,
): string | null {
  return (
    request?.headers
      .get("authorization")
      ?.trim()
      .match(/^Bearer +(\S+)$/i)?.[1] ?? null
  );
}

export function getUserBearerToken(
  request?: Pick<Request, "headers">,
): string | null {
  const token = getBearerToken(request);

  if (!token) {
    return null;
  }

  const [, payload] = token.split(".");

  if (payload === undefined) {
    return null;
  }

  try {
    const claims: unknown = JSON.parse(
      atob(payload.replaceAll("-", "+").replaceAll("_", "/")),
    );

    return isObjectValue(claims) &&
      "role" in claims &&
      claims.role === "authenticated"
      ? token
      : null;
  } catch {
    return null;
  }
}

export function hasServiceBearer(request: Request, expected: string): boolean {
  return request.headers.get("authorization") === `Bearer ${expected}`;
}
