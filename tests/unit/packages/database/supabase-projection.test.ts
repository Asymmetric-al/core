import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { diagnosticLocations } from "../../../setup/tsc-diagnostics";

const projection = readFileSync(
  new URL("fixtures/missionary-projection.ts.txt", import.meta.url),
  "utf-8",
);

const generated = process.env.CORE_SUPABASE_TYPES_FIXTURE;

const schema =
  generated ??
  new URL("fixtures/missionary-schema-control.ts.txt", import.meta.url);

const expected = ["wrongId", "wrongParty", "wrongRows"]
  .map((name) => {
    const line = projection
      .split(/\r?\n/)
      .findIndex((text) => text.includes(`const ${name}:`));

    if (line === -1) {
      throw new Error(`Missing projection control ${name}`);
    }

    return `projection.ts:${line + 1} TS2322`;
  })
  .sort();

function compile(compiler: string, client: string) {
  const scratch = mkdtempSync(
    path.join("node_modules", ".supabase-projection-"),
  );

  try {
    writeFileSync(path.join(scratch, "projection.ts"), projection);
    writeFileSync(path.join(scratch, "client.ts"), client);
    copyFileSync(schema, path.join(scratch, "schema.ts"));
    writeFileSync(
      path.join(scratch, "tsconfig.json"),
      JSON.stringify({
        extends: "../../packages/database/tsconfig.json",
        files: ["projection.ts"],
        include: [],
        compilerOptions: {
          rootDir: "../..",
          noEmit: true,
          incremental: false,
          types: ["node"],
        },
      }),
    );

    const result = spawnSync(
      process.execPath,
      [
        `node_modules/${compiler}/lib/tsc.js`,
        "--pretty",
        "false",
        "-p",
        scratch,
      ],
      { encoding: "utf-8", timeout: 30_000 },
    );

    if (result.error) {
      throw result.error;
    }

    const output = result.stdout + result.stderr;

    return {
      status: result.status,
      errors: diagnosticLocations(output, process.cwd(), scratch),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe.each(["typescript", "@typescript/native"])(
  "%s Supabase projection",
  (compiler) => {
    it("rejects both invalid IDs and the wrong row on AdminSupabaseClient after cutover", () => {
      const result = compile(
        compiler,
        'export type { AdminSupabaseClient as Client } from "@asym/database/supabase/admin";',
      );

      expect([1, 2]).toContain(result.status);
      expect(result.errors).toEqual(expected);
    });

    it(`rejects both invalid IDs and the wrong row with the ${generated === undefined ? "minimal control" : "supplied"} schema`, () => {
      const result = compile(
        compiler,
        `import type { SupabaseClient } from "@supabase/supabase-js";
       import type { Database } from "./schema";
       export type Client = SupabaseClient<Database>;`,
      );

      expect([1, 2]).toContain(result.status);
      expect(result.errors).toEqual(expected);
    });
  },
);
