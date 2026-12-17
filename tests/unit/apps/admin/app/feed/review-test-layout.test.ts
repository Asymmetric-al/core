import { readFileSync, readdirSync } from "node:fs";
import { expect, test } from "vitest";

test("keeps review actions and notices in separate suites with the same route stand-in", () => {
  const directory = new URL(".", import.meta.url);

  const suites = [
    "update-review-actions.test.tsx",
    "update-review-notices.test.tsx",
  ];

  expect(readdirSync(directory)).toEqual(expect.arrayContaining(suites));

  for (const suite of suites) {
    const source = readFileSync(new URL(suite, directory), "utf-8");
    expect(source).toContain('from "./review-queue-fixture"');
    expect(source).not.toContain("function stubServer");
  }
});
