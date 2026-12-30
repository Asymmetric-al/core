import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import * as reader from "@asym/lib/import/text";

const folder = path.resolve("packages/lib/import/text");

const files = readdirSync(folder, { recursive: true, encoding: "utf-8" })
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({
    name,
    text: readFileSync(path.join(folder, name), "utf-8"),
  }));

describe("B5 purity", () => {
  it("imports only its own files and the rules for cells", () => {
    const imported = files.flatMap(({ text }) =>
      [
        ...text.matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/gu),
      ].map(([, target]) => target),
    );

    expect(imported.length).toBeGreaterThan(0);
    expect(
      imported.filter(
        (target) => target !== "../cells" && !target?.startsWith("./"),
      ),
    ).toEqual([]);
  });

  it.each(files)("$name has no network, clock or named profile", ({ text }) => {
    expect(text).not.toMatch(
      /\b(?:fetch|XMLHttpRequest|WebSocket|Date|performance|process|setTimeout)\b/u,
    );
    expect(text).not.toMatch(/preparation_contacts|d17|staff|switch_size/iu);
  });

  it("exports functions only, so no limit and no default profile", () => {
    expect(Object.keys(reader).toSorted()).toEqual([
      "assertPlanCurrent",
      "buildPlan",
      "headedColumns",
      "planInParts",
      "proposeSeparator",
      "proposeSeparatorInParts",
      "readFirstRows",
      "readRowsInOrder",
      "readText",
      "readTextInParts",
      "toWidth",
    ]);
    expect(reader.readText).toHaveLength(3);
    expect(reader.readTextInParts).toHaveLength(3);
  });

  it.each(files)("$name states none of the ratified limits", ({ text }) => {
    expect(text.replaceAll("_", "")).not.toMatch(
      /\b(?:10000|500000|32768|16384)\b/u,
    );
  });
});
