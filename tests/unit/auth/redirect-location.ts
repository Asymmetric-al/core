export function location(response: Response) {
  const value = response.headers.get("location");

  if (!value) {
    return null;
  }

  const url = new URL(value, "http://localhost:3330");

  return url.pathname + url.search;
}
