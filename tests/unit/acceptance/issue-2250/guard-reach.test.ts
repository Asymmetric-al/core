import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test } from "vitest";

import { isText } from "../../../../packages/auth/guards";
import { readGuardReach } from "./guard-reach";

const directories: string[] = [];

function folder() {
  const directory = mkdtempSync(path.join(tmpdir(), "guard-reach-"));
  directories.push(directory);

  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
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
    path.join(directory, `${name}.json`),
    JSON.stringify({ entries, reasons }),
  );
}

test("compares the entire catalog with the sorted union, including missing and extra grants", () => {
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

test("rejects two fragments recording the same grant", () => {
  const dir = folder();
  fragment(dir, "one", [known]);
  fragment(dir, "two", [known]);
  expect(() => readGuardReach(dir)).toThrow(/(?:one|two)\.json: duplicate/i);
});

test.each([[], [" "]])(
  "rejects a fragment without a D-18 reason (%#)",
  (...reason) => {
    const dir = folder();
    fragment(dir, "one", [known], reason.filter(isText));
    expect(() => readGuardReach(dir)).toThrow(
      /one\.json: missing D-18 reason/i,
    );
  },
);

test("rejects an empty fragment folder", () => {
  const dir = folder();
  expect(() => readGuardReach(dir)).toThrow(`${dir}: no guard-reach fragments`);
});

test("rejects a non-JSON file beside a valid fragment", () => {
  const dir = folder();
  fragment(dir, "valid", [known]);
  writeFileSync(path.join(dir, "notes.txt"), "");
  expect(() => readGuardReach(dir)).toThrow(
    /Unexpected guard-reach file: notes\.txt/,
  );
});

test("identifies a subfolder as an unexpected inventory entry even with a .json suffix", () => {
  const dir = folder();
  fragment(dir, "valid", [known]);
  mkdirSync(path.join(dir, "nested.json"));
  expect(() => readGuardReach(dir)).toThrow(
    /Unexpected guard-reach file: nested\.json/,
  );
});

test("rejects a fragment that is not valid JSON", () => {
  const dir = folder();
  fragment(dir, "valid", [known]);
  writeFileSync(path.join(dir, "broken.json"), "{");
  expect(() => readGuardReach(dir)).toThrow(SyntaxError);
  expect(() => readGuardReach(dir)).toThrow(/broken\.json/);
});

test.each([
  { label: "empty entries", entries: [], error: /at least one catalog grant/ },
  { label: "a blank grant", entries: [" "], error: /invalid catalog grant/ },
  {
    label: "an untrimmed grant",
    entries: [`${other} `],
    error: /invalid catalog grant/,
  },
  {
    label: "a repeated grant within one fragment",
    entries: [other, other],
    error: /duplicate grant/,
  },
])("rejects $label", ({ entries, error }) => {
  const dir = folder();
  fragment(dir, "valid", [known]);
  fragment(dir, "invalid", entries);
  expect(() => readGuardReach(dir)).toThrow(error);
  expect(() => readGuardReach(dir)).toThrow(/invalid\.json:/);
});

test.each([
  null,
  [],
  { reasons: ["why"], entries: [17] },
  { reasons: [17], entries: [known] },
])("names the fragment when its JSON has the wrong shape", (value) => {
  const dir = folder();
  writeFileSync(path.join(dir, "wrong-shape.json"), JSON.stringify(value));
  expect(() => readGuardReach(dir)).toThrow(/wrong-shape\.json/);
});
