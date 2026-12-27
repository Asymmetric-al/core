import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { withStagedResetFiles } from "../../../scripts/cms/lib/supabase.mjs";

let root: string;
let migration: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "cms-reset-"));
  migration = path.join(root, "migration.sql");
  writeFileSync(migration, "original migration");

  return () => rmSync(root, { force: true, recursive: true });
});

test("restores earlier moves when a file disappears before staging completes", () => {
  const reset = vi.fn();

  expect(() =>
    withStagedResetFiles(root, [migration, path.join(root, "seed.sql")], reset),
  ).toThrow(/ENOENT/);

  expect(reset).not.toHaveBeenCalled();
  expect(readFileSync(migration, "utf-8")).toBe("original migration");
  expect(readdirSync(root)).toEqual(["migration.sql"]);
});

test("puts migrations and the seed back after a failed reset", () => {
  const seed = path.join(root, "seed.sql");
  writeFileSync(seed, "original seed");

  expect(() =>
    withStagedResetFiles(root, [migration, seed], () => {
      expect(existsSync(migration)).toBe(false);
      expect(existsSync(seed)).toBe(false);
      throw new Error("reset failed");
    }),
  ).toThrow("reset failed");

  expect(readFileSync(migration, "utf-8")).toBe("original migration");
  expect(readFileSync(seed, "utf-8")).toBe("original seed");
});
