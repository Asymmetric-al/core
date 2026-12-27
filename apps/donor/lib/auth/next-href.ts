export function hrefWithNext(path: string, nextPath: string | null): string {
  return nextPath ? `${path}?next=${encodeURIComponent(nextPath)}` : path;
}
