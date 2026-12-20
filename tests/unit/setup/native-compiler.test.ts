import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { inNativeScratch } from "../../setup/native-compiler";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

describe("the scratch folder of a native compile", () => {
  it.each(["tests/unit/packages", "packages/database", ".", "..cache"])(
    "refuses %s, a folder in the tracked tree, where a killed run would leave it for format:check to read",
    (folder) => {
      expect(() => inNativeScratch(folder, () => 0)).toThrow(/tracked tree/);
    },
  );

  it("makes it in the system temporary folder and removes it after the work", () => {
    const temporary = realpathSync(tmpdir());

    const scratch = inNativeScratch(temporary, (folder) => {
      expect(existsSync(folder)).toBe(true);

      return folder;
    });

    expect(path.dirname(scratch)).toBe(temporary);
    expect(existsSync(scratch)).toBe(false);
  });

  it("makes it in a node_modules folder, which git and every formatter and linter skip", () => {
    const scratch = inNativeScratch("node_modules", (folder) => folder);

    expect(path.dirname(scratch)).toBe(path.join(REPO_ROOT, "node_modules"));
    expect(existsSync(scratch)).toBe(false);
  });

  it("removes it when the work throws", () => {
    let made = "";

    expect(() =>
      inNativeScratch(realpathSync(tmpdir()), (folder) => {
        made = folder;
        throw new Error("the work failed");
      }),
    ).toThrow("the work failed");
    expect(made).not.toBe("");
    expect(existsSync(made)).toBe(false);
  });
});
