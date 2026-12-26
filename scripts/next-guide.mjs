import { globSync } from "node:fs";
import path from "node:path";
import { invokedDirectly } from "./lib/invoked-directly.mjs";
import { FALLBACK_DIRECTORY } from "./sync-next-docs.mjs";

const apps = new Set(["admin", "donor", "missionary", "committed"]);
const repo = path.resolve(import.meta.dirname, "..");

const usage = `Usage: node scripts/next-guide.mjs <${[...apps].join("|")}> <topic...>
Search the app's installed App Router guides, then the committed fallback.
Use committed to search only the fallback. Example topic: route handlers`;

function guideRoots(app) {
  if (!apps.has(app)) {
    return [];
  }

  return app === "committed"
    ? [FALLBACK_DIRECTORY]
    : [`apps/${app}/node_modules/next/dist/docs`, FALLBACK_DIRECTORY];
}

function normalize(name) {
  return name.toLowerCase().replace(/^\d+-/u, "").replaceAll(/[-\s]/gu, "");
}

function matchesGuide(file, root, topic) {
  const relative = file.slice(root.length + 1);

  if (
    !file.startsWith(`${root}/`) ||
    !/^(?:\d+-)?app\/.+\.mdx?$/iu.test(relative) ||
    relative.includes("/../")
  ) {
    return false;
  }

  const parts = relative
    .replace(/\.mdx?$/iu, "")
    .split("/")
    .map(normalize);

  const name = parts.at(-1);

  return (
    name === topic ||
    parts.slice(-2).join("") === topic ||
    (parts.includes("fileconventions") &&
      name === topic.replace(/\.[jt]sx?$/u, ""))
  );
}

export function findNextGuides(paths, app, topic) {
  const query = normalize(topic).replace(/\.mdx?$/u, "");

  for (const root of guideRoots(app)) {
    const matches = paths.filter((file) => matchesGuide(file, root, query));

    if (matches.length > 0) {
      return [...new Set(matches)].sort();
    }
  }

  return [];
}

function listFiles(root) {
  return globSync(`${root}/**/*`, { cwd: repo, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(repo, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    );
}

function main([app, ...words]) {
  if (app === "--help") {
    console.log(usage);

    return 0;
  }

  const topic = words.join(" ").trim();

  if (!(apps.has(app) && topic)) {
    console.error(usage);

    return 2;
  }

  for (const root of guideRoots(app)) {
    const guides = findNextGuides(listFiles(root), app, topic);

    if (guides.length > 0) {
      console.log(guides.join("\n"));

      return 0;
    }
  }

  console.error(`No App Router guide found for ${topic} in ${app}.`);

  return 1;
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
