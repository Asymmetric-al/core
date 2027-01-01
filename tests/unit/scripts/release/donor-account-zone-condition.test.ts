import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

const hosts: unknown = JSON.parse(
  readFileSync(`${root}/scripts/release/core-surface-hosts.json`, "utf-8"),
);

const serverSources = () =>
  execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "packages/api/src/*.ts"],
    { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\n")
    .filter((path) => path !== "" && !path.includes(".test."));

test("names a donor account zone only once the server gives each donor account its own login", () => {
  const namesZone = JSON.stringify(hosts).includes('"donor_account_zone"');

  const reservesLogins = () =>
    serverSources().some((path) =>
      readFileSync(`${root}/${path}`, "utf-8").includes(
        '"reserve_donor_login"',
      ),
    );

  expect(!namesZone || reservesLogins()).toBe(true);
});
