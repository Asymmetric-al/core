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

export function hasServiceBearer(request: Request, expected: string): boolean {
  return request.headers.get("authorization") === `Bearer ${expected}`;
}
