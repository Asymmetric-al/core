import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import postcss from "../../../../apps/admin/node_modules/postcss";

const sheet = postcss.parse(
  readFileSync(
    new URL("../../../../packages/ui/styles/globals.css", import.meta.url),
    "utf-8",
  ),
);

const selectorLists: string[][] = [];
const keyframes = new Set<string>();
const customProperties = new Set<string>();

sheet.walkRules((rule) => {
  selectorLists.push(rule.selectors);
});

sheet.walkAtRules("keyframes", (rule) => {
  keyframes.add(rule.params);
});

sheet.walkDecls(/^--/, (declaration) => {
  customProperties.add(declaration.prop);
});

const selectors = new Set(selectorLists.flat());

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
