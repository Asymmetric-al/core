const PER_PAGE = 100;
const MAX_PAGES = 30;

type MonitorReadFailure = "incomplete_read" | "stale_revision";

export class IncompleteMonitorReadError extends Error {
  readonly reason: MonitorReadFailure;

  constructor(message: string, reason: MonitorReadFailure = "incomplete_read") {
    super(message);
    this.name = "IncompleteMonitorReadError";
    this.reason = reason;
  }
}

export async function* monitorGithubPages<T>(
  path: string,
  read: (url: string) => Promise<T[]>,
) {
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const items = await read(`${path}?per_page=${PER_PAGE}&page=${page}`);

    yield items;

    if (items.length < PER_PAGE) {
      return;
    }
  }

  throw new IncompleteMonitorReadError(
    "Engineering monitor GitHub result window is incomplete.",
  );
}
