import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

/**
 * Each CRM route names its browser tab from the same constant as its
 * PageShell heading, so the two cannot drift apart.
 */
test.each([
  ["crm/notes", "CRM_NOTES_PAGE_META"],
  ["crm/relationships", "CRM_RELATIONSHIPS_PAGE_META"],
  ["crm/duplicates", "CRM_DUPLICATES_PAGE_META"],
])("titles %s from %s", (route, meta) => {
  const source = readFileSync(
    new URL(
      `../../../../../apps/admin/app/(app)/${route}/page.tsx`,
      import.meta.url,
    ),
    "utf-8",
  );

  expect(source).toContain(
    `export const metadata: Metadata = { title: ${meta}.title };`,
  );
  expect(source).toContain("<Suspense fallback={<Loading />}>");
  expect(source).not.toContain('"use client"');
});

test("keeps the crm/tasks heading and title together outside the query boundary with zero route-segment config", () => {
  const source = readFileSync(
    new URL(
      "../../../../../apps/admin/app/(app)/crm/tasks/page.tsx",
      import.meta.url,
    ),
    "utf-8",
  );

  expect(source).toContain(
    "export const metadata: Metadata = { title: CRM_TASKS_PAGE_META.title };",
  );
  expect(source).toMatch(
    /CRM_TASKS_PAGE_META[\s\S]*<PageShell[\s\S]*<Suspense[\s\S]*<CrmTasksPageClient/,
  );
  expect(source).not.toContain('"use client"');
  expect(source).not.toMatch(
    /export\s+const\s+(dynamic|revalidate|fetchCache|runtime|dynamicParams|preferredRegion|maxDuration)\b/,
  );
});

test.each(["all", "people", "churches", "organizations", "households"])(
  "keeps the %s heading and title together outside the query boundary",
  (scope) => {
    const dir = new URL(
      "../../../../../apps/admin/app/(app)/crm/",
      import.meta.url,
    );

    const source = readFileSync(
      new URL(scope === "all" ? "page.tsx" : `${scope}/page.tsx`, dir),
      "utf-8",
    );

    expect(source).toContain(`title: CRM_LISTS.${scope}.title`);
    expect(source).toContain(`<ListPage scope="${scope}"`);
    expect(source).not.toContain('"use client"');
    const shell = readFileSync(new URL("list-page.tsx", dir), "utf-8");
    expect(shell).toMatch(
      /CRM_LISTS\[scope\][\s\S]*<PageShell[\s\S]*<Suspense[\s\S]*<PageClient/,
    );
  },
);
