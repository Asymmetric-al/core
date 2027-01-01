import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../../../..");

const OWNER_FUNCTION =
  /FUNCTION\s+private\.(?:mail_receiving_|mail_reply_|support_route_matches)/i;

const filesIn = (folder: string, suffix: RegExp) =>
  readdirSync(path.join(ROOT, folder), { recursive: true, encoding: "utf-8" })
    .filter((file) => !file.includes("node_modules") && suffix.test(file))
    .map((file) => path.join(folder, file));

const holding = (files: string[], pattern: RegExp) =>
  files.filter((file) =>
    pattern.test(readFileSync(path.join(ROOT, file), "utf-8")),
  );

const migrationsOfTheGuide = filesIn(
  "supabase/migrations",
  /^(?:rollback_)?20270357366(?:82|83)\d_al1806_support_address_.*\.sql$/,
);

describe("the owners an address setup depends on", () => {
  it("are never replaced by a stand-in in a file that ships", () => {
    const shipped = [
      ...filesIn("supabase", /\.sql$/),
      ...filesIn("packages/api/src", /\.tsx?$/),
      ...filesIn("scripts", /\.(?:mts|mjs|ts|sh)$/),
    ];

    expect(holding(shipped, /address_owner_doubles/)).toStrictEqual([]);
  });

  it("are looked up by the migrations of the setup and never defined there", () => {
    expect(migrationsOfTheGuide.length).toBeGreaterThan(1);
    expect(holding(migrationsOfTheGuide, OWNER_FUNCTION)).toStrictEqual([]);
  });
});
