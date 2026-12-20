import { spawnSync } from "node:child_process";
import path from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import purify, { purifyFor } from "../../../../../packages/lib/html/purify";

describe("AL-2671 issue 2874 item 32, point 4: the server sanitizer fails closed", () => {
  it("loads on a window DOMPurify supports, and sanitizes", () => {
    expect(purify.isSupported).toBe(true);
    expect(purify.sanitize("<img src=x onerror=alert(1)>")).toBe(
      '<img src="x">',
    );
  });

  it("refuses a window DOMPurify reports unsupported, where sanitize would return its input unchanged", () => {
    const unsupported = new JSDOM().window;
    Object.defineProperty(unsupported, "Element", { value: undefined });
    expect(() => purifyFor(unsupported)).toThrow(
      /DOMPurify does not support this window/,
    );
  });

  it("accepts a whole window", () => {
    expect(
      purifyFor(new JSDOM("<!DOCTYPE html>").window).sanitize(
        "<b>ok</b><script>x</script>",
      ),
    ).toBe("<b>ok</b>");
  });
});

const ROOT = path.resolve(import.meta.dirname, "../../../../..");

const BUNDLE_WITH_BOTH_CONDITIONS = `
const built = await Bun.build({
  entrypoints: [process.env.SANITIZE_ENTRY],
  target: "node",
  format: "esm",
  conditions: ["browser", "node"],
});
const text = built.success
  ? (await Promise.all(built.outputs.map((output) => output.text()))).join("")
  : "";
process.stdout.write(
  JSON.stringify({
    success: built.success,
    jsdom: text.includes("JSDOM"),
    dompurify: text.includes("DOMPurify"),
  }),
);
`;

describe("AL-2671 issue 2874 item 32, point 6: no toolchain is led from the browser's sanitizer back to jsdom", () => {
  it("bundles the sanitizer with both the browser and the node conditions without jsdom", () => {
    const run = spawnSync("bun", ["-e", BUNDLE_WITH_BOTH_CONDITIONS], {
      cwd: ROOT,
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        SANITIZE_ENTRY: path.join(ROOT, "packages/lib/html/sanitize.ts"),
      },
    });

    const line = run.stdout.trim().split("\n").at(-1) ?? "";
    expect(line, run.stderr).toMatch(/^\{/);
    expect(JSON.parse(line)).toEqual({
      success: true,
      jsdom: false,
      dompurify: true,
    });
  }, 120_000);
});
