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

  try {
    const claims = JSON.parse(
      atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/")),
    );

    return claims.role === "authenticated" ? token : null;
  } catch {
    return null;
  }
}

export function hasServiceBearer(request: Request, expected: string): boolean {
  return request.headers.get("authorization") === `Bearer ${expected}`;
}
