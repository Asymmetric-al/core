const PER_PAGE = 100;
const MAX_PAGES = 30;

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

  throw new Error("Engineering monitor GitHub result window is incomplete.");
}
