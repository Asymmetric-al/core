import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { findNextGuides } from "../../../scripts/next-guide.mjs";

const admin = "apps/admin/node_modules/next/dist/docs";
const donor = "apps/donor/node_modules/next/dist/docs";
const missionary = "apps/missionary/node_modules/next/dist/docs";

describe("findNextGuides", () => {
  it("looks in the requested app's App Router tree before the committed guides", () => {
    const installed = `${donor}/01-app/03-api-reference/04-functions/revalidateTag.mdx`;
    const fallback = ".next-docs/app/api-reference/functions/revalidateTag.mdx";

    const paths = [
      installed,
      fallback,
      `${admin}/app/api-reference/functions/revalidateTag.md`,
      `${missionary}/pages/api-reference/functions/revalidateTag.md`,
      `${missionary}/app/api-reference/functions/revalidatePath.md`,
      "node_modules/next/dist/docs/app/api-reference/functions/revalidateTag.md",
    ];

    expect(findNextGuides(paths, "donor", "revalidate tag")).toEqual([
      installed,
    ]);
    expect(findNextGuides(paths, "missionary", "revalidateTag")).toEqual([
      fallback,
    ]);
    expect(findNextGuides(paths, "committed", "revalidateTag")).toEqual([
      fallback,
    ]);
  });

  it.each([
    ["use client", "01-app/03-api-reference/01-directives/use-client.mdx"],
    ["ROUTE handlers", "app/getting-started/15-route-handlers.md"],
    ["generateMetadata", "app/api-reference/functions/generate-metadata.md"],
    ["functions index", "app/03-api-reference/04-functions/index.md"],
    ["layouts-and-pages", "app/getting-started/Layouts-and-Pages.MDX"],
    ["layout.js", "01-app/03-api-reference/02-file-conventions/layout.js.mdx"],
    ["cacheLife", "app/api-reference/functions/cacheLife.md"],
  ])("resolves %s across guide naming conventions", (topic, name) => {
    const guide = `${admin}/${name}`;

    expect(findNextGuides([guide], "admin", topic)).toEqual([guide]);
  });

  it("distinguishes file conventions from identically named functions", () => {
    const convention = `${admin}/app/api-reference/file-conventions/not-found.md`;
    const fn = `${admin}/app/api-reference/functions/not-found.md`;
    const paths = [fn, convention, convention];

    expect(findNextGuides(paths, "admin", "not-found.js")).toEqual([
      convention,
    ]);
    expect(findNextGuides(paths, "admin", "not-found")).toEqual([
      convention,
      fn,
    ]);
  });

  it("ignores non-guides, partial matches and paths outside the selected tree", () => {
    const paths = [
      `${admin}/app/guides/use-client.txt`,
      `${admin}/app/guides/use-client-tools.md`,
      `${admin}/app/../pages/use-client.md`,
      `${admin}/a-pp/use-client.md`,
      `${admin}/app.md`,
      `${donor}/app/api-reference/directives/use-client.md`,
      ".next-docs/pages/use-client.md",
    ];

    expect(findNextGuides(paths, "admin", "use client")).toEqual([]);
    expect(findNextGuides(paths, "admin", "app")).toEqual([]);
    expect(findNextGuides(paths, "committed", "use client")).toEqual([]);
    expect(findNextGuides(paths, "other", "use client")).toEqual([]);
  });
});

function runGuide(...args: string[]) {
  return spawnSync(process.execPath, ["scripts/next-guide.mjs", ...args], {
    encoding: "utf-8",
  });
}

describe("next-guide CLI", () => {
  it("reports matching committed paths for a multi-word topic", () => {
    const result = runGuide("committed", "use", "client");

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(
      /^\.next-docs\/(?:\d+-)?app\/.+\/use-client\.mdx?$/u,
    );
  });

  it("explains usage and distinguishes bad arguments from missing topics", () => {
    const help = runGuide("--help");

    expect(help.status).toBe(0);
    expect(help.stdout).toContain("committed");
    expect(runGuide("admin").status).toBe(2);
    expect(runGuide("../bad-app", "use-client").status).toBe(2);
    expect(runGuide("admin", "missing-guide-topic").status).toBe(1);
  });
});
