import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readGuardReach } from "./guard-reach";

const directories: string[] = [];
function folder() {
  const directory = mkdtempSync(join(tmpdir(), "guard-reach-"));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const known = "test.lookup(uuid) EXECUTE";
const other = "test.resolve(uuid) EXECUTE";
function fragment(
  directory: string,
  name: string,
  entries: string[],
  reasons: string[] = ["Added a guarded lookup."],
) {
  writeFileSync(
    join(directory, name + ".json"),
    JSON.stringify({ entries, reasons }),
  );
}

it("compares the entire catalog with the sorted union, including missing and extra grants", () => {
  const dir = folder();
  const catalog = [known, other].join(", ");
  fragment(dir, "a", [other]);
  fragment(dir, "b", [known]);
  expect(readGuardReach(dir).join(", ")).toBe(catalog);
  fragment(dir, "a", ["test.another(uuid) EXECUTE"]);
  expect(readGuardReach(dir)).not.toContain(other);
  expect(readGuardReach(dir).join(", ")).not.toBe(catalog);
  fragment(dir, "a", [other, "test.gone(uuid) EXECUTE"]);
  expect(readGuardReach(dir)).toContain("test.gone(uuid) EXECUTE");
  expect(readGuardReach(dir).join(", ")).not.toBe(catalog);
});
it("rejects two fragments recording the same grant", () => {
  const dir = folder();
  fragment(dir, "one", [known]);
  fragment(dir, "two", [known]);
  expect(() => readGuardReach(dir)).toThrow(/duplicate/i);
});
it.each([[], [" "]])(
  "rejects a fragment without a D-18 reason (%#)",
  (...reason) => {
    const dir = folder();
    fragment(
      dir,
      "one",
      [known],
      reason.filter((v) => typeof v === "string"),
    );
    expect(() => readGuardReach(dir)).toThrow(/reason/i);
  },
);
it("rejects an empty fragment folder", () => {
  expect(() => readGuardReach(folder())).toThrow(/empty|no .*fragments/i);
});
