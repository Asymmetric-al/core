import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, assert, expect, it } from "vitest";

import {
  SHADCN_REVIEW_BASELINE,
  shadcnDiffInputs,
  shadcnTsconfigChain,
} from "../../../scripts/verify/shadcn-diff.mjs";

const created: string[] = [];
const linked: string[] = [];

afterEach(() => {
  for (const link of linked.splice(0)) {
    rmSync(link, { force: true });
  }

  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the tsconfig extends chain the CLI follows", () => {
  it("adds the chain of packages/ui/tsconfig.json to the review's inputs", () => {
    const chain = shadcnTsconfigChain(process.cwd());
    expect(chain).toEqual(
      expect.arrayContaining([
        "tooling/typescript-config/package.json",
        "tooling/typescript-config/library-transitional.json",
        "tooling/typescript-config/base.json",
      ]),
    );
    assert.isNotNull(chain);

    const baseline: unknown = JSON.parse(
      readFileSync(SHADCN_REVIEW_BASELINE, "utf-8"),
    );

    expect(shadcnDiffInputs(baseline)).toEqual(expect.arrayContaining(chain));
    expect(
      shadcnDiffInputs(baseline, { tsconfigChain: ["x/base.json"] }),
    ).toContain("x/base.json");
    // An unresolved chain means the inputs cannot be told.
    expect(shadcnDiffInputs(baseline, { tsconfigChain: null })).toBeNull();
  });

  function project(
    files: Record<string, { name?: string; extends?: string | string[] }>,
  ) {
    const root = mkdtempSync(path.join(os.tmpdir(), "core-shadcn-tsconfig-"));
    created.push(root);

    for (const [relative, value] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      writeFileSync(path.join(root, relative), JSON.stringify(value));
    }

    return root;
  }

  function link(root: string, relative: string, target: string) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    symlinkSync(target, path.join(root, relative), "junction");
    linked.push(path.join(root, relative));
  }

  it("follows relative and package extends, arrays included", () => {
    const root = project({
      "packages/ui/tsconfig.json": {
        extends: ["../../tsconfig.shared.json", "@x/cfg/strict.json"],
      },
      "tsconfig.shared.json": { extends: "./tsconfig.deep" },
      "tsconfig.deep.json": {},
      "tooling/cfg/package.json": { name: "@x/cfg" },
      "tooling/cfg/strict.json": { extends: "./base.json" },
      "tooling/cfg/base.json": {},
    });

    link(root, "node_modules/@x/cfg", path.join(root, "tooling", "cfg"));
    expect(shadcnTsconfigChain(root)?.sort()).toEqual(
      [
        "tsconfig.shared.json",
        "tsconfig.deep.json",
        "tooling/cfg/package.json",
        "tooling/cfg/strict.json",
        "tooling/cfg/base.json",
      ].sort(),
    );
  });

  it("cannot tell when a link is missing, unreadable or outside the checkout", () => {
    expect(
      shadcnTsconfigChain(
        project({ "packages/ui/tsconfig.json": { extends: "./missing.json" } }),
      ),
    ).toBeNull();
    expect(
      shadcnTsconfigChain(
        project({ "packages/ui/tsconfig.json": { extends: "@x/absent/a" } }),
      ),
    ).toBeNull();
    const outside = project({ "base.json": {} });

    const root = project({
      "packages/ui/tsconfig.json": { extends: "@x/ext/base.json" },
    });

    link(root, "node_modules/@x/ext", outside);
    expect(shadcnTsconfigChain(root)).toBeNull();
    const broken = project({});
    mkdirSync(path.join(broken, "packages", "ui"), { recursive: true });
    writeFileSync(path.join(broken, "packages", "ui", "tsconfig.json"), "{");
    expect(shadcnTsconfigChain(broken)).toBeNull();
  });
});
