import path from "node:path";
import type { PlaywrightTestConfig } from "@playwright/test";
import { expect, test } from "vitest";
import { isString } from "../helpers/workflow-values";
import admin from "../../../playwright.admin.config";
import ordinary from "../../../playwright.config";
import donor from "../../../playwright.donor.config";
import missionary from "../../../playwright.missionary.config";
import dedicated from "../../../playwright.public-release.config";

const file = path.resolve("tests/e2e/public-release.spec.ts");
const repositoryPath = path.relative(process.cwd(), file);

function matches(rule: PlaywrightTestConfig["testMatch"], fallback: boolean) {
  if (rule === undefined) {
    return fallback;
  }

  return [rule]
    .flat()
    .some((pattern) =>
      isString(pattern)
        ? path.matchesGlob(repositoryPath, pattern)
        : pattern.test(file),
    );
}

test.each([
  ["root", ordinary, false],
  ["admin", admin, false],
  ["donor", donor, false],
  ["missionary", missionary, false],
  ["public release", dedicated, true],
] as const)(
  "selects the public-release spec only in its dedicated project (%s)",
  (_name, config, wanted) => {
    const selected = config.projects?.filter((project) => {
      const dir = path.resolve(project.testDir ?? config.testDir ?? ".");

      return (
        file.startsWith(dir + path.sep) &&
        matches(project.testMatch ?? config.testMatch, true) &&
        !matches(project.testIgnore ?? config.testIgnore, false)
      );
    });

    expect(selected?.map((project) => project.name)).toEqual(
      wanted ? ["public-release"] : [],
    );
  },
);
