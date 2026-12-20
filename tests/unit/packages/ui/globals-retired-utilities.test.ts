import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const rootRequire = createRequire(path.join(repoRoot, "package.json"));

const postcss: unknown = createRequire(
  rootRequire.resolve("@tailwindcss/postcss"),
)("postcss");

const parse = z
  .function({ input: [z.string()] })
  .parse(Object.getOwnPropertyDescriptor(postcss, "parse")?.value);

const cssNode = z.object({
  type: z.string(),
  selector: z.string().optional(),
  name: z.string().optional(),
  params: z.string().optional(),
  prop: z.string().optional(),
  get parent(): z.ZodOptional<typeof cssNode> {
    return cssNode.optional();
  },
});

type CssNode = z.infer<typeof cssNode>;

const sheetSchema = z.object({
  walk: z.function({
    input: [z.function({ input: [cssNode, z.number().optional()] })],
  }),
});

function nodes(): CssNode[] {
  const sheet = parse(
    readFileSync(
      path.join(repoRoot, "packages/ui/styles/globals.css"),
      "utf-8",
    ),
  );

  const { walk } = sheetSchema.parse(sheet);
  const result: CssNode[] = [];

  walk.call(sheet, (node) => {
    result.push(node);
  });

  return result;
}

function splitSelectorList(list: string) {
  const parts: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of list) {
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }

    if (char === "(") {
      depth++;
    } else if (char === ")") {
      depth--;
    }

    current += char;
  }

  parts.push(current.trim());

  return parts;
}

const all = nodes();

const selectorLists = all.flatMap((node) =>
  node.type === "rule" && node.selector
    ? [splitSelectorList(node.selector)]
    : [],
);

const selectors = new Set(selectorLists.flat());

const keyframes = new Set(
  all.flatMap((node) =>
    node.type === "atrule" && node.name === "keyframes" ? [node.params] : [],
  ),
);

const customProperties = new Set(
  all.flatMap((node) =>
    node.type === "decl" && node.prop?.startsWith("--") ? [node.prop] : [],
  ),
);

const RETIRED_SELECTORS = [
  ".gap-responsive-xs",
  ".gap-responsive-sm",
  ".gap-responsive-md",
  ".gap-responsive-lg",
  ".gap-responsive-xl",
  ".p-responsive-card",
  ".touch-spacing > * + *",
  ".safe-area-inset",
  ".truncate-3",
  ".prose-width",
  ".prose-narrow",
  ".prose-wide",
  ".aspect-card",
  ".aspect-hero",
  ".aspect-portrait",
  ".aspect-profile",
  ".stack-sm > * + *",
  ".stack-md > * + *",
  ".stack-lg > * + *",
  ".inline-sm > * + *",
  ".inline-md > * + *",
  ".inline-lg > * + *",
  ".animate-fade-in",
  ".animate-fade-in-up",
  ".animate-slide-in-from-bottom",
  ".animate-scale-in",
  ".stagger-1",
  ".stagger-2",
  ".stagger-3",
  ".stagger-4",
  ".stagger-5",
  ".nav-delay-1",
  ".nav-delay-2",
  ".nav-delay-3",
  ".nav-delay-4",
  ".card-responsive",
  ".btn-responsive",
  ".btn-responsive-lg",
  ".page-section",
  ".page-section-header",
  ".animate-marquee",
  ".react-email-builder-wrapper.absolute",
  ".react-email-builder-wrapper.inset-0",
];

const RETIRED_KEYFRAMES = [
  "fade-in",
  "fade-in-up",
  "slide-in-from-bottom",
  "scale-in",
  "marquee",
  "flip",
];

const KEPT_SELECTORS = [
  ".container-narrow",
  ".card-padding",
  ".py-responsive-section",
  ".touch-target-lg",
  ".safe-area-bottom",
  ".truncate-2",
  ".text-balance",
  ".page-header",
  ".react-email-builder-wrapper",
];

describe("packages/ui globals.css retired utilities (AL-3337)", () => {
  it.each(RETIRED_SELECTORS)("no longer declares %s", (selector) => {
    expect(selectors.has(selector)).toBe(false);
  });

  it.each(RETIRED_KEYFRAMES)("no longer declares @keyframes %s", (name) => {
    expect(keyframes.has(name)).toBe(false);
  });

  it("no longer declares the flip animation token", () => {
    expect(customProperties.has("--animate-flip")).toBe(false);
  });

  it.each(KEPT_SELECTORS)("keeps the documented or live %s", (selector) => {
    expect(selectors.has(selector)).toBe(true);
  });

  it("keeps the Base UI collapsible override of tw-animate-css", () => {
    expect(keyframes.has("collapsible-down")).toBe(true);
    expect(keyframes.has("collapsible-up")).toBe(true);
    expect(customProperties.has("--animate-collapsible-down")).toBe(true);
  });

  it("keeps the inline-link opt-out in the coarse-pointer minimum", () => {
    const controls = selectorLists.find((list) =>
      list.includes('[role="button"]'),
    );

    expect(controls).toContain("a:not(.inline-link)");
    expect(controls).not.toContain("a");
  });

  it("keeps the sidebar menu button class in the coarse-pointer minimum", () => {
    const navigation = selectorLists.find((list) => list.includes("nav a"));

    expect(navigation).toContain(".sidebar-menu-button");
  });
});
