import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { parseSync } from "oxc-parser";
import ts from "typescript";
import { expect, test } from "vitest";

import { CAPACITY_PROFILE } from "../../../packages/lib/cms/capacity-profile";

const ROOT = path.resolve(import.meta.dirname, "../../..");

const VISITOR_FOLDERS = [
  "apps/donor",
  "packages/api/src/cms/public",
  "packages/api/src/donate",
  "packages/lib/cms/public-*",
  "packages/ui/components/public",
];

const STAFF_ONLY = [
  "packages/api/src/cms/media/receipt.ts: picture.textCharacters",
  "packages/api/src/storage/media-constants.ts: purge.delayDays",
  "packages/api/src/storage/media-store.ts: picture.preparationTime",
  "packages/api/src/storage/media-store.ts: picture.storageReadTime",
  "packages/api/src/storage/media-store.ts: picture.transformWaitTime",
  "packages/api/src/storage/media-store.ts: purge.batchRows",
  "packages/api/src/storage/media-store.ts: purge.leaseSeconds",
];

const isSource = (file: string) =>
  /\.tsx?$/.test(file) && !/\.(?:test|d)\.tsx?$/.test(file);

function importsOf(file: string, source: string) {
  const { module } = parseSync(file, source);

  return [
    ...module.staticImports
      .filter(
        ({ entries }) =>
          entries.length === 0 || entries.some(({ isType }) => !isType),
      )
      .map(({ moduleRequest }) => moduleRequest.value),
    ...module.staticExports
      .flatMap(({ entries }) => entries)
      .flatMap(({ isType, moduleRequest }) =>
        isType || !moduleRequest ? [] : [moduleRequest.value],
      ),
    ...module.dynamicImports.map(({ moduleRequest }) =>
      source.slice(moduleRequest.start + 1, moduleRequest.end - 1),
    ),
  ];
}

function visitorFiles() {
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    paths: { "@/*": [path.join(ROOT, "apps/donor/*")] },
  };

  const cache = ts.createModuleResolutionCache(ROOT, (name) => name, options);

  const files = new Map<string, string>();

  const waiting = execFileSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...VISITOR_FOLDERS,
    ],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .split("\n")
    .filter(isSource)
    .map((file) => path.join(ROOT, file));

  for (const file of waiting) {
    if (files.has(file)) {
      continue;
    }

    const source = readFileSync(file, "utf-8");
    files.set(file, source);

    for (const wanted of importsOf(file, source)) {
      const found = ts.resolveModuleName(
        wanted,
        file,
        options,
        ts.sys,
        cache,
      ).resolvedModule;

      if (
        found &&
        isSource(found.resolvedFileName) &&
        !found.resolvedFileName.includes("/node_modules/")
      ) {
        waiting.push(found.resolvedFileName);
      }
    }
  }

  return files;
}

test("every limit that a visitor's request reaches is read with its fixed number for a broken list", () => {
  const list = path.join(ROOT, "packages/lib/cms/capacity-profile.ts");
  const names = new Set(Object.keys(CAPACITY_PROFILE.budgets));

  const readWithoutFixedNumber = [...visitorFiles()].flatMap(([file, source]) =>
    file === list
      ? []
      : [
          ...source.matchAll(/(?<!\bsafeLimit\(\s*)"([a-z]+\.[A-Za-z]+)"/g),
        ].flatMap(([, name = ""]) =>
          names.has(name) ? [`${path.relative(ROOT, file)}: ${name}`] : [],
        ),
  );

  expect([...new Set(readWithoutFixedNumber)].sort()).toEqual(STAFF_ONLY);
}, 120_000);
