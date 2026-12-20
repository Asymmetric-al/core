import { readFileSync } from "node:fs";
import path from "node:path";

import { glob } from "glob";
import { z } from "zod";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../../..");

const dependencyList = z.record(z.string(), z.string());

const manifestSchema = z.object({
  dependencies: dependencyList.optional(),
  devDependencies: dependencyList.optional(),
  peerDependencies: dependencyList.optional(),
  optionalDependencies: dependencyList.optional(),
});

function readManifest(file: string) {
  return manifestSchema.parse(
    JSON.parse(readFileSync(path.join(root, file), "utf-8")),
  );
}

const version = z
  .string()
  .parse(
    readManifest("packages/ui/package.json").dependencies?.["@base-ui/react"],
  );

describe("Base UI dependency contract", () => {
  it("pins the shared primitive version and keeps every direct consumer aligned", async () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);

    const manifests = await glob(
      ["apps/*/package.json", "packages/*/package.json"],
      { cwd: root },
    );

    const mismatches: string[] = [];

    for (const file of manifests) {
      const manifest = readManifest(file);

      for (const section of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ] satisfies (keyof typeof manifest)[]) {
        const declared = manifest[section]?.["@base-ui/react"];

        if (declared !== undefined && declared !== "" && declared !== version) {
          mismatches.push(`${file}: ${declared}`);
        }
      }
    }

    expect(mismatches).toEqual([]);
    const lock = readFileSync(path.join(root, "bun.lock"), "utf-8");
    expect(lock).toContain(`"@base-ui/react": ["@base-ui/react@${version}"`);
  });

  it("does not reintroduce direct competing Radix primitive dependencies", async () => {
    const manifests = await glob(
      ["apps/*/package.json", "packages/*/package.json"],
      { cwd: root },
    );

    const offenders: string[] = [];

    for (const file of manifests) {
      const manifest = readManifest(file);

      for (const section of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ] satisfies (keyof typeof manifest)[]) {
        for (const dependency of Object.keys(manifest[section] ?? {})) {
          if (
            dependency === "radix-ui" ||
            dependency.startsWith("@radix-ui/")
          ) {
            offenders.push(`${file}: ${dependency}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
